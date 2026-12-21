import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { createPluginUpdater } from './updater.mjs'

export const name = 'dsh-remote-agy-bridge'
export const inject = ['llm']

// Optional DSH native Settings schema: lets users configure Server URL, Invite Code, and Model Whitelist directly in DSH Settings.
export let Config
try {
  const mod = await import('@deepseek-ai/schemastery')
  const z = mod?.default || mod
  if (z && typeof z.object === 'function' && typeof z.string === 'function') {
    const strField = (desc, secret = false) => {
      let s = z.string().default('')
      if (secret && typeof s.role === 'function') s = s.role('secret')
      if (typeof s.description === 'function') s = s.description(desc)
      return s
    }
    Config = z.object({
      gatewayUrl: strField('远程模型网关服务器地址（必填，例如 https://your-gateway.example.com）'),
      inviteCode: strField('限次邀请码（首次接入必填，自动向服务器换领专属令牌并持久化）', true),
      deviceName: strField('本机设备名称（可选，默认使用系统主机名）'),
      enabledModels: strField('可选模型白名单（逗号分隔，如 deepseek/deepseek-flash,antigravity/gemini-4-argon；留空表示跟随服务端全量放行）'),
      token: strField('设备专属令牌（可选；使用邀请码换领后自动保存至 ~/.dsh/remote-agy.json，无需手填）', true),
    })
  }
} catch {
  // @deepseek-ai/schemastery not present outside DSH runtime; skip schema export.
}

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const MODEL_REFRESH_MS = 60_000
const AUTO_UPDATE_INITIAL_DELAY_MS = 30_000
const AUTO_UPDATE_INTERVAL_MS = 6 * 3600_000
const RPC_PREFIX = 'remote-agy-bridge.'
const REQUEST_COMPRESS_MIN_BYTES = 2048
const IMAGE_TARGET_MAX_EDGE = 1568
const IMAGE_TARGET_MAX_BYTES = 512 * 1024
const CLIENT_IMAGE_CACHE_MAX_ITEMS = 512
const STREAM_PRE_BYTE_RETRY_DELAYS_MS = [1000, 2000, 4000, 6000]
const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504])
const EMPTY_CATALOG_GRACE_MS = 3 * 60_000

function isAbortError(err, signal) {
  return Boolean(signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ABORT_ERR'
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('Request aborted'), { name: 'AbortError' }))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('Request aborted'), { name: 'AbortError' }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

export async function fetchStreamWithRetry(
  url,
  init,
  { retryDelaysMs = STREAM_PRE_BYTE_RETRY_DELAYS_MS, fetchImpl = fetch } = {},
) {
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : []
  const totalAttempts = delays.length + 1
  const signal = init?.signal
  let lastResp = null
  let lastErr = null

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    try {
      const resp = await fetchImpl(url, init)
      if (!TRANSIENT_HTTP_STATUSES.has(resp.status) || attempt === totalAttempts - 1) {
        return resp
      }
      lastResp = resp
      try {
        await resp.body?.cancel?.()
      } catch {
        // ignore
      }
    } catch (err) {
      if (isAbortError(err, signal)) throw err
      lastErr = err
      if (attempt === totalAttempts - 1) throw err
    }
    await sleepWithSignal(delays[attempt], signal)
  }
  if (lastResp) return lastResp
  throw lastErr || new Error('Remote gateway unreachable')
}
const gzipAsync = promisify(zlib.gzip)
const zstdCompressAsync = typeof zlib.zstdCompress === 'function' ? promisify(zlib.zstdCompress) : null

function computeImageRequestTarget(image) {
  const origW = Number(image?.width) || IMAGE_TARGET_MAX_EDGE
  const origH = Number(image?.height) || IMAGE_TARGET_MAX_EDGE
  const maxDim = Math.max(origW, origH, 1)
  const scale = Math.min(1, IMAGE_TARGET_MAX_EDGE / maxDim)
  return {
    width: Math.max(1, Math.round(origW * scale)),
    height: Math.max(1, Math.round(origH * scale)),
    maxBytes: IMAGE_TARGET_MAX_BYTES,
  }
}

export async function encodeRequestBody(payload, capabilities) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8')
  const algos = Array.isArray(capabilities?.requestCompression) ? capabilities.requestCompression : []
  if (raw.length >= REQUEST_COMPRESS_MIN_BYTES && algos.length > 0) {
    if (algos.includes('zstd') && zstdCompressAsync) {
      try {
        const compressed = await zstdCompressAsync(raw)
        if (compressed.length < raw.length) {
          return { body: compressed, encoding: 'zstd', rawBytes: raw.length, wireBytes: compressed.length }
        }
      } catch {
        // fall through to gzip/raw
      }
    }
    if (algos.includes('gzip')) {
      try {
        const compressed = await gzipAsync(raw, { level: 6 })
        if (compressed.length < raw.length) {
          return { body: compressed, encoding: 'gzip', rawBytes: raw.length, wireBytes: compressed.length }
        }
      } catch {
        // fall through to raw
      }
    }
  }
  return { body: raw, encoding: null, rawBytes: raw.length, wireBytes: raw.length }
}

export function hydrateMissingImageRefs(messages, missingHashes, refPayloadsByHash) {
  if (!Array.isArray(messages) || !(refPayloadsByHash instanceof Map) || refPayloadsByHash.size === 0) {
    return { messages, hydratedHashes: [] }
  }
  const missingSet =
    Array.isArray(missingHashes) && missingHashes.length > 0
      ? new Set(missingHashes.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean))
      : null
  const hydratedHashes = new Set()
  const inlinedThisPass = new Set()
  const nextMessages = messages.map((msg) => {
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.content)) return msg
    let changed = false
    const nextContent = msg.content.map((block) => {
      if (!block || typeof block !== 'object' || block.type !== 'ent-inline-image-ref') return block
      const sha256 = String(block.sha256 || '').trim().toLowerCase()
      if (!sha256) return block
      if (missingSet !== null && !missingSet.has(sha256)) return block
      // Only need to inline the first missing occurrence per sha256; gateway caches pass-1 and hydrates duplicates in pass-2
      if (inlinedThisPass.has(sha256)) return block
      const payload = refPayloadsByHash.get(sha256)
      if (!payload) return block
      changed = true
      inlinedThisPass.add(sha256)
      hydratedHashes.add(sha256)
      return {
        type: 'ent-inline-image',
        sha256,
        mediaType: payload.mediaType,
        dataBase64: payload.dataBase64,
        ...(payload.name ? { name: payload.name } : {}),
      }
    })
    return changed ? { ...msg, content: nextContent } : msg
  })
  return { messages: nextMessages, hydratedHashes: [...hydratedHashes] }
}

const FAMILY_META = {
  antigravity: { defaultLocalId: 'remote-agy', defaultLabel: 'Remote Antigravity' },
  codex: { defaultLocalId: 'remote-gpt', defaultLabel: 'Remote GPT (Codex)' },
  deepseek: { defaultLocalId: 'remote-deepseek', defaultLabel: 'Remote DeepSeek' },
}

function normalizeGatewayUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.origin + u.pathname.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

function maskToken(tok) {
  const s = String(tok || '')
  if (!s) return ''
  if (s.length <= 12) return '***'
  return `${s.slice(0, 6)}...${s.slice(-6)}`
}

/**
 * Parse enabledModels whitelist:
 * - null / undefined / empty string => null (allow ALL models from server)
 * - explicit array (including empty []) => string[] (strict allowlist; [] hides all remote models)
 * - comma-separated string => string[]
 */
function parseEnabledModels(raw) {
  if (raw === null || raw === undefined) return null
  if (Array.isArray(raw)) {
    const out = []
    const seen = new Set()
    for (const item of raw) {
      const s = String(item || '').trim()
      if (!s || seen.has(s)) continue
      seen.add(s)
      out.push(s)
    }
    return out
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (trimmed === '*' || trimmed.toLowerCase() === 'all') return null
    if (trimmed.toLowerCase() === 'none') return []
    return trimmed
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return null
}

function isModelAllowed(family, modelId, enabledModels) {
  if (enabledModels === null || enabledModels === undefined) return true
  if (enabledModels.length === 0) return false
  const f = String(family || '').trim().toLowerCase()
  const m = String(modelId || '').trim().toLowerCase()
  const full = `${f}/${m}`
  for (const ruleRaw of enabledModels) {
    const rule = String(ruleRaw || '').trim().toLowerCase()
    if (!rule) continue
    if (rule === '*' || rule === 'all') return true
    if (rule === full || rule === m) return true
    if (rule === `${f}/*` || rule === `${f}:*`) return true
    if (rule.endsWith('*') && (full.startsWith(rule.slice(0, -1)) || m.startsWith(rule.slice(0, -1)))) return true
  }
  return false
}

function readJsonFileSafe(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    }
  } catch {
    // ignore malformed file
  }
  return {}
}

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // ignore on Windows
  }
}

function resolveBridgeConfig(config = {}) {
  const dshHome = String(process.env.DSH_HOME || path.join(os.homedir(), '.dsh')).trim()
  const configFile = String(config.configFile || process.env.DSH_REMOTE_AGY_CONFIG || path.join(dshHome, 'remote-agy.json')).trim()
  const fileCfg = readJsonFileSafe(configFile)

  const explicitUrl = normalizeGatewayUrl(config.gatewayUrl || process.env.DSH_REMOTE_AGY_URL || '')
  const fileUrl = normalizeGatewayUrl(fileCfg.gatewayUrl || '')
  const gatewayUrl = explicitUrl || fileUrl

  // Only reuse persisted file token when it belongs to the same gateway server
  const sameServerAsFile = Boolean(gatewayUrl && fileUrl && gatewayUrl === fileUrl)
  const explicitToken = String(config.token || process.env.DSH_REMOTE_AGY_TOKEN || '').trim()
  const fileToken = sameServerAsFile ? String(fileCfg.token || '').trim() : ''
  const token = explicitToken || fileToken

  const inviteCode = String(
    config.inviteCode || process.env.DSH_REMOTE_AGY_INVITE_CODE || (sameServerAsFile || !explicitUrl ? fileCfg.inviteCode : '') || '',
  ).trim()

  const clientId = sameServerAsFile ? String(fileCfg.clientId || '').trim() : ''
  const deviceName = String(
    config.deviceName || fileCfg.deviceName || process.env.DSH_REMOTE_AGY_DEVICE_NAME || os.hostname(),
  ).trim()
  const providerId = String(
    config.providerId || fileCfg.providerId || process.env.DSH_REMOTE_AGY_PROVIDER_ID || 'remote-agy',
  ).trim()
  const providerName = String(
    config.providerName || fileCfg.providerName || process.env.DSH_REMOTE_AGY_PROVIDER_NAME || 'Remote Antigravity',
  ).trim()

  // Model whitelist precedence: fileCfg.enabledModels (set via Web UI / remote-agy.json) -> config.enabledModels -> env
  let enabledModels = null
  if (Object.prototype.hasOwnProperty.call(fileCfg, 'enabledModels')) {
    enabledModels = parseEnabledModels(fileCfg.enabledModels)
  } else if (config.enabledModels !== undefined && config.enabledModels !== '') {
    enabledModels = parseEnabledModels(config.enabledModels)
  } else if (process.env.DSH_REMOTE_AGY_MODELS !== undefined && process.env.DSH_REMOTE_AGY_MODELS !== '') {
    enabledModels = parseEnabledModels(process.env.DSH_REMOTE_AGY_MODELS)
  }

  let autoUpdate = true
  if (typeof fileCfg.autoUpdate === 'boolean') {
    autoUpdate = fileCfg.autoUpdate
  } else if (process.env.DSH_REMOTE_AGY_AUTO_UPDATE === '0' || process.env.DSH_REMOTE_AGY_AUTO_UPDATE === 'false') {
    autoUpdate = false
  }

  return { gatewayUrl, token, inviteCode, clientId, deviceName, providerId, providerName, enabledModels, autoUpdate, configFile, fileCfg }
}

let enrollInFlight = null

async function performEnrollment({ gatewayUrl, inviteCode, deviceName, configFile, existingFileCfg = {} }) {
  const normUrl = normalizeGatewayUrl(gatewayUrl)
  if (!normUrl) throw new Error('服务器地址格式无效，请填写以 https:// 或 http:// 开头的完整 URL')
  const code = String(inviteCode || '').trim()
  if (!code) throw new Error('请填写限次邀请码')

  const resp = await fetch(`${normUrl}/api/v1/enroll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      inviteCode: code,
      deviceName: deviceName || os.hostname(),
      hostname: os.hostname(),
      platform: process.platform,
    }),
  })
  const json = await resp.json().catch(() => null)
  if (!resp.ok || !json?.ok || !json.token) {
    const msg = json?.error?.message || `Enroll HTTP ${resp.status}`
    throw new Error(`邀请码换领失败：${msg}`)
  }

  const nextFileCfg = {
    ...existingFileCfg,
    gatewayUrl: normUrl,
    clientId: json.clientId,
    deviceName: deviceName || os.hostname(),
    token: json.token,
  }
  delete nextFileCfg.inviteCode
  atomicWriteJson(configFile, nextFileCfg)
  console.log(`[dsh-remote-agy-bridge] enrolled as ${json.clientId} on ${normUrl}; saved dedicated token to ${configFile}`)
  return nextFileCfg
}

async function ensureEnrolledToken(config = {}) {
  const cfg = resolveBridgeConfig(config)
  if (!cfg.gatewayUrl) return cfg
  if (cfg.token) return cfg
  if (!cfg.inviteCode) return cfg

  if (enrollInFlight) return enrollInFlight
  enrollInFlight = (async () => {
    const nextFileCfg = await performEnrollment({
      gatewayUrl: cfg.gatewayUrl,
      inviteCode: cfg.inviteCode,
      deviceName: cfg.deviceName,
      configFile: cfg.configFile,
      existingFileCfg: cfg.fileCfg,
    })
    return {
      ...cfg,
      clientId: nextFileCfg.clientId,
      token: nextFileCfg.token,
      inviteCode: '',
      fileCfg: nextFileCfg,
    }
  })().finally(() => {
    enrollInFlight = null
  })
  return enrollInFlight
}

function sanitizeClientSessionId(raw) {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128)
  return cleaned || `s_${crypto.randomBytes(6).toString('hex')}`
}

export async function serializeMessagesForGateway(messages, ctx, dedupOpts = null) {
  if (!Array.isArray(messages)) {
    return {
      messages: [],
      uploadedHashesInThisRequest: new Set(),
      usedRefHashes: new Set(),
      refPayloadsByHash: new Map(),
    }
  }
  const attachments = ctx?.get?.('attachments')
  const llm = ctx?.get?.('llm')
  const imageDedupEnabled = dedupOpts?.imageDedupEnabled === true
  const knownUploadedHashes = dedupOpts?.uploadedHashes instanceof Map ? dedupOpts.uploadedHashes : null
  const signal = dedupOpts?.signal

  const uploadedHashesInThisRequest = new Set()
  const usedRefHashes = new Set()
  const refPayloadsByHash = new Map()
  const seenInThisRequest = new Set()

  const out = []
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.content)) {
      out.push(msg)
      continue
    }
    const nextContent = []
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') {
        nextContent.push(block)
        continue
      }
      if (block.type === 'image' && block.attachment) {
        if (block.offloaded === true) {
          nextContent.push({
            type: 'text',
            text: `[earlier image offloaded: ${block.attachment.name || block.attachment.id || 'image'}]`,
          })
          continue
        }
        try {
          let buf = null
          let mediaType = block.attachment.mediaType || 'image/png'
          // Prefer DSH's cached, quality-ladder request derivation (lossless passthrough for <= 512KB images;
          // smart WebP/JPEG compression for large PNG screenshots) before falling back to raw file bytes.
          if (attachments && typeof attachments.readImageRequest === 'function') {
            try {
              const target = computeImageRequestTarget(block.attachment)
              const derived = await attachments.readImageRequest(block.attachment, target, signal)
              if (derived?.data) {
                buf = Buffer.isBuffer(derived.data) ? derived.data : Buffer.from(derived.data)
                if (derived.mediaType) mediaType = derived.mediaType
              }
            } catch {
              // fall back to imageHostPath below
            }
          }
          if (!buf && attachments && typeof attachments.imageHostPath === 'function') {
            const hostPath = attachments.imageHostPath(block.attachment)
            if (typeof hostPath === 'string' && fs.existsSync(hostPath)) {
              buf = fs.readFileSync(hostPath)
            }
          }
          if (buf && buf.length > 0) {
            const name = typeof block.attachment.name === 'string' && block.attachment.name.length > 0
              ? block.attachment.name
              : undefined
            const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
            const alreadyOnGateway = imageDedupEnabled && knownUploadedHashes !== null && knownUploadedHashes.has(sha256)
            const duplicateInSameRequest = imageDedupEnabled && seenInThisRequest.has(sha256)

            if (alreadyOnGateway || duplicateInSameRequest) {
              usedRefHashes.add(sha256)
              if (!refPayloadsByHash.has(sha256)) {
                refPayloadsByHash.set(sha256, {
                  mediaType,
                  dataBase64: buf.toString('base64'),
                  ...(name ? { name } : {}),
                })
              }
              nextContent.push({
                type: 'ent-inline-image-ref',
                sha256,
                mediaType,
                ...(name ? { name } : {}),
              })
              continue
            }

            seenInThisRequest.add(sha256)
            uploadedHashesInThisRequest.add(sha256)
            nextContent.push({
              type: 'ent-inline-image',
              ...(imageDedupEnabled ? { sha256 } : {}),
              mediaType,
              dataBase64: buf.toString('base64'),
              ...(name ? { name } : {}),
            })
            continue
          }
        } catch {
          // fall through
        }
        nextContent.push({
          type: 'text',
          text: `[local image unavailable: ${block.attachment.name || block.attachment.id || 'image'}]`,
        })
        continue
      }
      if (block.type === 'file' && block.attachment) {
        let handleText = ''
        try {
          if (llm && typeof llm.fileRequestText === 'function') {
            handleText = llm.fileRequestText(block.attachment)
          } else if (attachments && typeof attachments.fileHostPath === 'function') {
            const hp = attachments.fileHostPath(block.attachment)
            handleText = `[Attached file: ${block.attachment.name || path.basename(hp)} at local path ${hp}]`
          }
        } catch {
          handleText = `[Attached file: ${block.attachment.name || block.attachment.id || 'file'}]`
        }
        nextContent.push({ type: 'text', text: handleText })
        continue
      }
      nextContent.push(block)
    }
    out.push({ ...msg, content: nextContent })
  }
  return {
    messages: out,
    uploadedHashesInThisRequest,
    usedRefHashes,
    refPayloadsByHash,
  }
}

function buildCrossPlatformGuidance() {
  const plat = process.platform
  const osLabel =
    plat === 'win32'
      ? 'Windows (PowerShell / Windows paths)'
      : plat === 'darwin'
        ? 'macOS (POSIX paths / zsh-bash)'
        : 'Linux (POSIX paths / bash)'
  return [
    '[Remote Model Bridge — Local Execution Environment]',
    `- Real tool execution host: ${osLabel}. All file and shell tools run on the user's local machine, NOT inside the remote model container.`,
    '- Ignore any remote container placeholder path. Always use the user workspace paths reported by local DSH.',
    '- For searching files/content on the local machine, prefer local DSH tools rather than unavailable container paths.',
  ].join('\n')
}

function prependGuidance(messages, system, guidance) {
  if (!guidance) return { messages, system }
  const cloned = messages.map((m) => (m && typeof m === 'object' ? { ...m } : m))
  const marker = '[Remote Model Bridge — Local Execution Environment]'

  const instIdx = cloned.findIndex(
    (m) => m && typeof m === 'object' && m.role === 'user' && m.source?.kind === 'agent-instructions',
  )
  if (instIdx >= 0) {
    const m = { ...cloned[instIdx] }
    if (Array.isArray(m.content)) {
      const hasIt = m.content.some((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.includes(marker))
      if (!hasIt) {
        m.content = [{ type: 'text', text: `<system-reminder>\n${guidance}\n</system-reminder>` }, ...m.content]
      }
    }
    cloned[instIdx] = m
  } else {
    const firstNonSys = cloned.findIndex((m) => m && typeof m === 'object' && m.role !== 'system')
    const insertAt = firstNonSys >= 0 ? firstNonSys : cloned.length
    cloned.splice(insertAt, 0, {
      role: 'user',
      source: { kind: 'agent-instructions' },
      content: [{ type: 'text', text: `<system-reminder>\n${guidance}\n</system-reminder>` }],
    })
  }
  return { messages: cloned, system }
}

function readRpcEnvelope(body) {
  if (!body || typeof body !== 'object') return null
  if (body.type !== 'client-request' || typeof body.rpcId !== 'string' || typeof body.method !== 'string') return null
  return { rpcId: body.rpcId, method: body.method, payload: body.payload ?? {} }
}

function rpcResponse(rpcId, result) {
  return Response.json({ type: 'server-response', rpcId, result })
}

export function apply(ctx, config = {}) {
  const guidance = buildCrossPlatformGuidance()
  let fullServerCatalog = [] // unfiltered server catalog
  let modelsByLocalProvider = new Map() // filtered models exposed to local DSH
  let resolvedByKey = new Map()
  let localToFamily = new Map()
  let localProviderNames = new Map()
  let warnedUnconfigured = false
  let triggerSync = async () => {}

  // Short cache for gateway /api/v1/status so dock badge + settings stay responsive
  let statusCache = { fetchedAt: 0, gatewayUrl: '', token: '', data: null }
  let emptyCatalogSince = 0
  const gatewayStateByKey = new Map()

  function getGatewayRuntimeState(cfg) {
    const tokenHash = crypto.createHash('sha256').update(String(cfg.token || '')).digest('hex').slice(0, 16)
    const key = `${cfg.gatewayUrl || ''}::${tokenHash}`
    let state = gatewayStateByKey.get(key)
    if (!state) {
      state = { capabilities: null, bootId: null, uploadedHashes: new Map() }
      gatewayStateByKey.set(key, state)
    }
    return state
  }

  function observeGatewayCapabilities(cfg, capabilities, bootIdHeader = null) {
    if (!cfg?.gatewayUrl || !cfg?.token) return
    const state = getGatewayRuntimeState(cfg)
    if (capabilities && typeof capabilities === 'object') {
      state.capabilities = capabilities
    }
    const nextBootId =
      (typeof capabilities?.gatewayBootId === 'string' && capabilities.gatewayBootId.trim()) ||
      (typeof bootIdHeader === 'string' && bootIdHeader.trim()) ||
      null
    if (nextBootId) {
      if (state.bootId && state.bootId !== nextBootId) {
        state.uploadedHashes.clear()
      }
      state.bootId = nextBootId
    }
  }

  function rememberUploadedHashes(cfg, hashes) {
    if (!hashes || hashes.size === 0) return
    const state = getGatewayRuntimeState(cfg)
    const now = Date.now()
    for (const h of hashes) {
      if (state.uploadedHashes.has(h)) state.uploadedHashes.delete(h)
      state.uploadedHashes.set(h, now)
    }
    while (state.uploadedHashes.size > CLIENT_IMAGE_CACHE_MAX_ITEMS) {
      const oldest = state.uploadedHashes.keys().next().value
      state.uploadedHashes.delete(oldest)
    }
  }
  const pluginUpdater = createPluginUpdater({ pluginDir: PLUGIN_DIR, pkgName: name })

  function localProviderSpecForFamily(family, cfg) {
    if (family === 'antigravity') {
      return {
        localId: cfg.providerId || FAMILY_META.antigravity.defaultLocalId,
        label: cfg.providerName || FAMILY_META.antigravity.defaultLabel,
      }
    }
    const meta = FAMILY_META[family] || { defaultLocalId: `remote-${family}`, defaultLabel: `Remote ${family}` }
    return { localId: meta.defaultLocalId, label: meta.defaultLabel }
  }

  function rebuildFilteredCatalog(cfg) {
    const nextByLocal = new Map()
    const nextResolved = new Map()
    const nextLocalToFamily = new Map()
    const nextNames = new Map()

    for (const m of fullServerCatalog) {
      if (!m || typeof m.id !== 'string') continue
      const family = String(m.providerFamily || m.provider || 'antigravity').trim().toLowerCase()
      if (!isModelAllowed(family, m.id, cfg.enabledModels)) continue
      const spec = localProviderSpecForFamily(family, cfg)
      nextLocalToFamily.set(spec.localId, family)
      nextNames.set(spec.localId, spec.label)

      const entry = {
        provider: spec.localId,
        id: m.id,
        name: m.name || m.id,
        ...(m.description !== undefined ? { description: m.description } : {}),
        ...(Array.isArray(m.inputModalities) ? { inputModalities: [...m.inputModalities] } : {}),
        ...(m.badge !== undefined ? { badge: m.badge } : {}),
      }
      if (!nextByLocal.has(spec.localId)) nextByLocal.set(spec.localId, [])
      nextByLocal.get(spec.localId).push(entry)
      nextResolved.set(`${spec.localId}::${m.id}`, {
        ...entry,
        ...(m.context !== undefined ? { context: m.context } : {}),
        ...(m.defaultMaxTokens !== undefined ? { defaultMaxTokens: m.defaultMaxTokens } : {}),
        ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
        ...(m.systemPromptUpdate !== undefined ? { systemPromptUpdate: m.systemPromptUpdate } : {}),
        ...(m.toolUpdate !== undefined ? { toolUpdate: m.toolUpdate } : {}),
      })
    }

    const prevSig = JSON.stringify([...modelsByLocalProvider.entries()].map(([p, list]) => [p, list.map((m) => m.id)]))
    const nextSig = JSON.stringify([...nextByLocal.entries()].map(([p, list]) => [p, list.map((m) => m.id)]))
    modelsByLocalProvider = nextByLocal
    resolvedByKey = nextResolved
    localToFamily = nextLocalToFamily
    localProviderNames = nextNames
    const providerIds = [...nextByLocal.keys()]
    return { changed: prevSig !== nextSig, providerIds }
  }

  async function refreshCatalog(opts = {}) {
    const cfg = await ensureEnrolledToken(config)
    if (!cfg.gatewayUrl || !cfg.token) {
      emptyCatalogSince = 0
      fullServerCatalog = []
      modelsByLocalProvider = new Map()
      resolvedByKey = new Map()
      if (!warnedUnconfigured) {
        warnedUnconfigured = true
        console.log(
          `[dsh-remote-agy-bridge] waiting for server URL (gatewayUrl) and inviteCode (or token) in DSH Settings or ${cfg.configFile}`,
        )
      }
      return { changed: false, providerIds: [] }
    }
    warnedUnconfigured = false

    const resp = await fetch(`${cfg.gatewayUrl}/api/v1/llm/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(12_000),
    })
    if (!resp.ok) {
      throw new Error(`Remote gateway HTTP ${resp.status}`)
    }
    const json = await resp.json()
    if (!json?.ok || !Array.isArray(json.models)) {
      throw new Error(json?.error?.message || 'Invalid models payload')
    }

    observeGatewayCapabilities(cfg, json.capabilities)
    const graceMs =
      typeof opts.emptyGraceMs === 'number' && Number.isFinite(opts.emptyGraceMs)
        ? opts.emptyGraceMs
        : typeof config?.emptyCatalogGraceMs === 'number' && Number.isFinite(config.emptyCatalogGraceMs)
          ? config.emptyCatalogGraceMs
          : EMPTY_CATALOG_GRACE_MS

    if (json.models.length === 0 && fullServerCatalog.length > 0 && !opts.bypassEmptyGrace) {
      const now = Date.now()
      if (!emptyCatalogSince) {
        emptyCatalogSince = now
        console.warn('[dsh-remote-agy-bridge] gateway temporarily returned 0 models; preserving cached catalog during grace window')
      }
      if (now - emptyCatalogSince < graceMs) {
        return { ...rebuildFilteredCatalog(cfg), preservedStale: true }
      }
    } else {
      emptyCatalogSince = 0
    }

    fullServerCatalog = json.models
    return rebuildFilteredCatalog(cfg)
  }

  async function fetchGatewayStatus(force = false) {
    const cfg = await ensureEnrolledToken(config)
    if (!cfg.gatewayUrl || !cfg.token) {
      return {
        configured: false,
        gatewayUrl: cfg.gatewayUrl || '',
        clientId: cfg.clientId || '',
        deviceName: cfg.deviceName || os.hostname(),
        tokenMasked: '',
        configFile: cfg.configFile,
        enabledModels: cfg.enabledModels,
        catalog: [],
        me: null,
        pool: null,
        pluginUpdate: pluginUpdater.getSnapshot(cfg.autoUpdate),
        fetchedAt: new Date().toISOString(),
        error: null,
      }
    }

    const now = Date.now()
    if (
      !force &&
      statusCache.data &&
      statusCache.gatewayUrl === cfg.gatewayUrl &&
      statusCache.token === cfg.token &&
      now - statusCache.fetchedAt < 10_000
    ) {
      const cached = statusCache.data
      return {
        ...cached,
        enabledModels: cfg.enabledModels,
        pluginUpdate: pluginUpdater.getSnapshot(cfg.autoUpdate),
        catalog: (cached.catalog || []).map((m) => ({
          ...m,
          key: `${m.providerFamily}/${m.id}`,
          enabled: isModelAllowed(m.providerFamily, m.id, cfg.enabledModels),
        })),
      }
    }

    let remoteData = null
    let remoteError = null
    try {
      const resp = await fetch(`${cfg.gatewayUrl}/api/v1/status`, {
        method: 'GET',
        headers: { authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(12_000),
      })
      const json = await resp.json().catch(() => null)
      if (!resp.ok || !json?.ok) {
        remoteError = json?.error?.message || `Gateway HTTP ${resp.status}`
      } else {
        observeGatewayCapabilities(cfg, json.capabilities)
        remoteData = json
      }
    } catch (err) {
      remoteError = err?.message || String(err)
    }

    const rawCatalog = Array.isArray(remoteData?.catalog)
      ? remoteData.catalog
      : fullServerCatalog.map((m) => ({
          providerFamily: m.providerFamily || m.provider || 'antigravity',
          providerName: m.providerName || m.providerFamily || m.provider,
          id: m.id,
          name: m.name || m.id,
          ...(m.description ? { description: m.description } : {}),
        }))

    const result = {
      configured: true,
      gatewayUrl: cfg.gatewayUrl,
      clientId: remoteData?.client?.id || cfg.clientId || '',
      deviceName: remoteData?.client?.name || cfg.deviceName || os.hostname(),
      tokenMasked: maskToken(cfg.token),
      configFile: cfg.configFile,
      enabledModels: cfg.enabledModels,
      catalog: rawCatalog.map((m) => ({
        ...m,
        key: `${m.providerFamily}/${m.id}`,
        enabled: isModelAllowed(m.providerFamily, m.id, cfg.enabledModels),
      })),
      me: remoteData?.me || null,
      pool: remoteData?.pool || null,
      pluginRelease: remoteData?.pluginRelease || null,
      pluginUpdate: remoteData?.pluginRelease
        ? pluginUpdater.observeRelease(remoteData.pluginRelease, cfg, { autoApply: true })
        : pluginUpdater.getSnapshot(cfg.autoUpdate),
      fetchedAt: new Date().toISOString(),
      error: remoteError,
    }
    if (!remoteError) {
      statusCache = { fetchedAt: now, gatewayUrl: cfg.gatewayUrl, token: cfg.token, data: result }
    }
    return result
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: localProviderNames.get(provider) || provider }
    },
    providerRetryPolicy() {
      return undefined
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(_provider, _model, image) {
      return computeImageRequestTarget(image)
    },
    async listModels(provider) {
      if (provider && modelsByLocalProvider.has(provider)) {
        return modelsByLocalProvider.get(provider).map((m) => ({
          ...m,
          ...(m.inputModalities ? { inputModalities: [...m.inputModalities] } : {}),
        }))
      }
      const all = []
      for (const list of modelsByLocalProvider.values()) {
        for (const m of list) {
          all.push({
            ...m,
            ...(m.inputModalities ? { inputModalities: [...m.inputModalities] } : {}),
          })
        }
      }
      return all
    },
    async resolveModel(provider, model) {
      const hit = resolvedByKey.get(`${provider}::${model}`)
      if (hit) return { ...hit }
      return { provider, id: model, name: model }
    },
    async prepareCall(provider, model) {
      return {
        model: await this.resolveModel(provider, model),
        stream: (options) => this.stream({ ...options, provider: options.provider || provider }),
      }
    },
    async *stream(options) {
      let cfg
      try {
        cfg = await ensureEnrolledToken(config)
      } catch (err) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'ENROLL_FAILED', message: err?.message || String(err) },
          },
        }
        return
      }
      if (!cfg.gatewayUrl || !cfg.token) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'BRIDGE_NOT_CONFIGURED',
              message: `请配置服务器地址 (gatewayUrl) 与邀请码 (inviteCode)：在 DSH 设置「远程模型」、${cfg.configFile} 或运行 enroll 工具完成接入`,
            },
          },
        }
        return
      }

      const gwState = getGatewayRuntimeState(cfg)
      const imageDedupEnabled = gwState.capabilities?.imageDedup === true
      const serializedResult = await serializeMessagesForGateway(options.messages, ctx, {
        imageDedupEnabled,
        uploadedHashes: gwState.uploadedHashes,
        signal: options.signal,
      })
      const isAux =
        typeof options.purpose === 'string' &&
        options.purpose.length > 0 &&
        options.purpose !== 'agent' &&
        options.purpose !== 'chat'
      const prepared = isAux
        ? { messages: serializedResult.messages, system: options.system }
        : prependGuidance(serializedResult.messages, options.system, guidance)

      const clientSessionId = isAux
        ? options.purpose === 'session-title'
          ? 'aux_session_title'
          : sanitizeClientSessionId(`aux_${options.purpose}_${crypto.randomBytes(4).toString('hex')}`)
        : sanitizeClientSessionId(options.sessionId)

      const upstreamFamily = localToFamily.get(options.provider) || options.provider || 'antigravity'

      let payload = {
        provider: upstreamFamily,
        model: options.model,
        clientSessionId,
        messages: prepared.messages,
        ...(prepared.system !== undefined ? { system: prepared.system } : {}),
        ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(Array.isArray(options.tools) ? { tools: options.tools } : {}),
        ...(options.toolHistory !== undefined ? { toolHistory: options.toolHistory } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(Array.isArray(options.stop) ? { stop: options.stop } : {}),
        ...(isAux && options.purpose !== undefined ? { purpose: options.purpose } : {}),
      }

      const retryDelaysMs = Array.isArray(config?.streamRetryDelaysMs)
        ? config.streamRetryDelaysMs
        : STREAM_PRE_BYTE_RETRY_DELAYS_MS

      const sendStreamRequest = async (reqPayload) => {
        const encoded = await encodeRequestBody(reqPayload, gwState.capabilities)
        const headers = {
          'content-type': 'application/json',
          authorization: `Bearer ${cfg.token}`,
          ...(encoded.encoding ? { 'content-encoding': encoded.encoding } : {}),
        }
        return fetchStreamWithRetry(
          `${cfg.gatewayUrl}/api/v1/llm/stream`,
          {
            method: 'POST',
            headers,
            body: encoded.body,
            signal: options.signal,
          },
          { retryDelaysMs },
        )
      }

      let resp
      try {
        resp = await sendStreamRequest(payload)
      } catch (err) {
        yield {
          type: 'finish',
          reason: isAbortError(err, options.signal)
            ? { kind: 'aborted', failure: { code: 'ABORTED', message: err?.message || 'Request aborted' } }
            : {
                kind: 'error',
                failure: {
                  code: 'GATEWAY_NETWORK_ERROR',
                  message: err?.cause?.message || err?.message || String(err),
                },
              },
        }
        return
      }
      let respBootId = resp.headers?.get?.('x-gateway-boot-id') || null
      if (respBootId) observeGatewayCapabilities(cfg, null, respBootId)

      // Transparent single retry on 409 IMAGE_CACHE_MISS (e.g. gateway restarted or LRU evicted)
      if (resp.status === 409 && serializedResult.usedRefHashes.size > 0) {
        let missJson = null
        try {
          missJson = await resp.json()
        } catch {
          missJson = null
        }
        if (missJson?.error?.code === 'IMAGE_CACHE_MISS') {
          const missing = Array.isArray(missJson.error.missingHashes)
            ? missJson.error.missingHashes
            : [...serializedResult.usedRefHashes]
          for (const h of missing) {
            gwState.uploadedHashes.delete(String(h || '').trim().toLowerCase())
          }
          const hydrated = hydrateMissingImageRefs(payload.messages, missing, serializedResult.refPayloadsByHash)
          for (const h of hydrated.hydratedHashes) {
            serializedResult.uploadedHashesInThisRequest.add(h)
          }
          payload = { ...payload, messages: hydrated.messages }
          try {
            resp = await sendStreamRequest(payload)
          } catch (err) {
            yield {
              type: 'finish',
              reason: isAbortError(err, options.signal)
                ? { kind: 'aborted', failure: { code: 'ABORTED', message: err?.message || 'Request aborted' } }
                : {
                    kind: 'error',
                    failure: {
                      code: 'GATEWAY_NETWORK_ERROR',
                      message: err?.cause?.message || err?.message || String(err),
                    },
                  },
            }
            return
          }
          respBootId = resp.headers?.get?.('x-gateway-boot-id') || null
          if (respBootId) observeGatewayCapabilities(cfg, null, respBootId)
        } else {
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: {
                code: String(missJson?.error?.code || 'GATEWAY_HTTP_409'),
                message: String(missJson?.error?.message || 'Remote gateway returned HTTP 409'),
                status: 409,
              },
            },
          }
          return
        }
      }

      if (!resp.ok || !resp.body) {
        let code = `GATEWAY_HTTP_${resp.status}`
        let message = `Remote gateway returned HTTP ${resp.status}`
        try {
          const j = await resp.json()
          if (j?.error?.code) code = String(j.error.code)
          if (j?.error?.message) message = String(j.error.message)
        } catch {
          // ignore
        }
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code, message, status: resp.status } },
        }
        return
      }

      if (gwState.capabilities?.imageDedup === true) {
        rememberUploadedHashes(cfg, serializedResult.uploadedHashesInThisRequest)
      }

      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let sawFinish = false

      const parseLine = (line) => {
        const t = line.trim()
        if (!t) return null
        try {
          return JSON.parse(t)
        } catch {
          return null
        }
      }

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            buf += decoder.decode(value, { stream: true })
            let nl = buf.indexOf('\n')
            while (nl >= 0) {
              const ev = parseLine(buf.slice(0, nl))
              buf = buf.slice(nl + 1)
              nl = buf.indexOf('\n')
              if (!ev || ev.type === 'ping') continue
              if (ev.type === 'chunk' && ev.chunk) {
                if (ev.chunk.type === 'finish') sawFinish = true
                yield ev.chunk
              } else if (ev.type === 'error') {
                sawFinish = true
                yield {
                  type: 'finish',
                  reason:
                    ev.code === 'ABORTED' || options.signal?.aborted
                      ? { kind: 'aborted', failure: { code: 'ABORTED', message: ev.message || 'Aborted' } }
                      : { kind: 'error', failure: { code: ev.code || 'STREAM_ERROR', message: ev.message || 'Stream error' } },
                }
                return
              }
            }
          }
        }
        if (buf.trim()) {
          const ev = parseLine(buf)
          if (ev?.type === 'chunk' && ev.chunk) {
            if (ev.chunk.type === 'finish') sawFinish = true
            yield ev.chunk
          }
        }
        if (!sawFinish) {
          yield {
            type: 'finish',
            reason: options.signal?.aborted
              ? { kind: 'aborted', failure: { code: 'ABORTED', message: 'Stream aborted' } }
              : { kind: 'stop' },
          }
        }
      } finally {
        statusCache.fetchedAt = 0 // invalidate cached usage so dock/settings show updated cost immediately
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
      }
    },
  }

  ctx.inject(['llm'], (injected) => {
    const llm = injected.get('llm')
    if (!llm || typeof llm.registerAdapter !== 'function') return

    let regHandle = null
    let disposed = false
    let registeredKey = ''

    const applyProvidersToLlm = (providerIds) => {
      if (disposed) return
      const nextKey = providerIds.join(',')
      if (providerIds.length === 0) {
        if (regHandle) {
          regHandle()
          regHandle = null
          registeredKey = ''
        }
        return
      }
      if (!regHandle) {
        regHandle = llm.registerAdapter(providerIds, adapter)
        registeredKey = nextKey
        console.log(`[dsh-remote-agy-bridge] registered remote providers: ${nextKey}`)
      } else if (registeredKey !== nextKey) {
        regHandle.replace(providerIds)
        registeredKey = nextKey
        console.log(`[dsh-remote-agy-bridge] updated remote providers: ${nextKey}`)
      } else {
        for (const pid of providerIds) {
          try {
            ctx.emit?.('llm/models-updated', pid)
          } catch {
            // ignore
          }
        }
      }
    }

    const syncOnce = async () => {
      if (disposed) return
      try {
        const { providerIds } = await refreshCatalog()
        applyProvidersToLlm(providerIds)
      } catch (err) {
        console.warn('[dsh-remote-agy-bridge] catalog refresh failed:', err?.message || err)
      }
    }

    triggerSync = async () => {
      statusCache.fetchedAt = 0
      await syncOnce()
    }

    void syncOnce()
    const bootRetry = setTimeout(() => {
      if (!regHandle) void syncOnce()
    }, 3000)
    bootRetry.unref?.()
    const timer = setInterval(() => void syncOnce(), MODEL_REFRESH_MS)
    timer.unref?.()

    const runBackgroundUpdateCheck = async () => {
      if (disposed) return
      try {
        const cfg = resolveBridgeConfig(config)
        if (!cfg.gatewayUrl || !cfg.token) return
        await fetchGatewayStatus(true)
      } catch {
        // silent background check
      }
    }
    const updateBootTimer = setTimeout(() => void runBackgroundUpdateCheck(), AUTO_UPDATE_INITIAL_DELAY_MS)
    updateBootTimer.unref?.()
    const updateTimer = setInterval(() => void runBackgroundUpdateCheck(), AUTO_UPDATE_INTERVAL_MS)
    updateTimer.unref?.()

    return () => {
      disposed = true
      clearTimeout(bootRetry)
      clearInterval(timer)
      clearTimeout(updateBootTimer)
      clearInterval(updateTimer)
      try {
        regHandle?.()
      } catch {
        // ignore
      }
    }
  })

  // Optional Web UI RPC channel for DSH Settings tab & composer dock badge
  ctx.inject(['connection'], (scope) => {
    const connection = scope.get('connection')
    const register = connection?.fetch?.register
    if (typeof register !== 'function') return

    const handleEndpoint = async (endpoint, payload) => {
      if (endpoint === 'status') {
        const force = Boolean(payload?.force)
        return await fetchGatewayStatus(force)
      }
      if (endpoint === 'connect') {
        const cur = resolveBridgeConfig(config)
        const rawUrl = String(payload?.gatewayUrl || '').trim()
        const normUrl = normalizeGatewayUrl(rawUrl)
        if (!normUrl) throw new Error('请输入有效的服务器地址（以 https:// 或 http:// 开头）')
        const rawToken = String(payload?.token || '').trim()
        const rawInvite = String(payload?.inviteCode || '').trim()
        const devName = String(payload?.deviceName || cur.deviceName || os.hostname()).trim()
        if (rawToken) {
          const nextFileCfg = {
            ...cur.fileCfg,
            gatewayUrl: normUrl,
            deviceName: devName,
            token: rawToken,
          }
          delete nextFileCfg.inviteCode
          atomicWriteJson(cur.configFile, nextFileCfg)
        } else if (rawInvite) {
          await performEnrollment({
            gatewayUrl: normUrl,
            inviteCode: rawInvite,
            deviceName: devName,
            configFile: cur.configFile,
            existingFileCfg: cur.fileCfg,
          })
        } else {
          throw new Error('请同时输入限次邀请码（或已签发的专属令牌）')
        }
        await triggerSync()
        return await fetchGatewayStatus(true)
      }
      if (endpoint === 'setModels') {
        const cur = resolveBridgeConfig(config)
        const nextFileCfg = { ...cur.fileCfg }
        if (payload?.enabledModels === null || payload?.enabledModels === undefined) {
          delete nextFileCfg.enabledModels
        } else {
          nextFileCfg.enabledModels = parseEnabledModels(payload.enabledModels) ?? []
        }
        atomicWriteJson(cur.configFile, nextFileCfg)
        await triggerSync()
        return await fetchGatewayStatus(false)
      }
      if (endpoint === 'disconnect') {
        const cur = resolveBridgeConfig(config)
        const nextFileCfg = { ...cur.fileCfg }
        delete nextFileCfg.token
        delete nextFileCfg.inviteCode
        delete nextFileCfg.clientId
        delete nextFileCfg.gatewayUrl
        atomicWriteJson(cur.configFile, nextFileCfg)
        await triggerSync()
        return await fetchGatewayStatus(true)
      }
      if (endpoint === 'checkUpdate' || endpoint === 'applyUpdate') {
        const st = await fetchGatewayStatus(true)
        const cfg = resolveBridgeConfig(config)
        const rel = st?.pluginRelease || pluginUpdater.getLatestRelease()
        const shouldApply = endpoint === 'applyUpdate' || Boolean(payload?.apply) || cfg.autoUpdate !== false
        if (rel && shouldApply) {
          const snap = await pluginUpdater.applyRelease(rel, cfg)
          return { ...st, pluginUpdate: snap }
        }
        return { ...st, pluginUpdate: pluginUpdater.getSnapshot(cfg.autoUpdate) }
      }
      if (endpoint === 'setAutoUpdate') {
        const enabled = Boolean(payload?.enabled)
        const cur = resolveBridgeConfig(config)
        const nextFileCfg = { ...cur.fileCfg, autoUpdate: enabled }
        atomicWriteJson(cur.configFile, nextFileCfg)
        const st = await fetchGatewayStatus(true)
        if (enabled) {
          const rel = st?.pluginRelease || pluginUpdater.getLatestRelease()
          if (rel) {
            const snap = await pluginUpdater.applyRelease(rel, { ...cur, autoUpdate: true })
            return { ...st, pluginUpdate: snap }
          }
        }
        return { ...st, pluginUpdate: pluginUpdater.getSnapshot(enabled) }
      }
      throw new Error(`Unknown remote-agy-bridge endpoint: ${endpoint}`)
    }

    const endpoints = ['status', 'connect', 'setModels', 'disconnect', 'checkUpdate', 'applyUpdate', 'setAutoUpdate']
    for (const ep of endpoints) {
      const method = `${RPC_PREFIX}${ep}`
      scope.effect(
        () =>
          register({
            path: `/api/${method}`,
            methods: ['POST'],
            requestBody: 'buffered',
            fetch: async (request) => {
              const ct = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
              if (ct !== 'application/json') return new Response('content type must be application/json', { status: 415 })
              let body
              try {
                body = await request.json()
              } catch {
                return new Response('body is not JSON', { status: 400 })
              }
              const env = readRpcEnvelope(body)
              if (!env) {
                return rpcResponse(typeof body?.rpcId === 'string' ? body.rpcId : 'invalid-request', {
                  ok: false,
                  error: { code: 'INVALID_ENVELOPE', message: 'Invalid RPC envelope' },
                })
              }
              try {
                const value = await handleEndpoint(ep, env.payload)
                return rpcResponse(env.rpcId, { ok: true, value })
              } catch (err) {
                return rpcResponse(env.rpcId, {
                  ok: false,
                  error: { code: 'REMOTE_BRIDGE_ERROR', message: err?.message || String(err) },
                })
              }
            },
          }),
        `dsh-remote-agy-bridge: /api/${method} route`,
      )
    }
  })
}
