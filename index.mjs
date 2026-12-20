import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-remote-agy-bridge'
export const inject = ['llm']

// Optional DSH native Settings schema: lets users enter Server URL + Invite Code directly in DSH Settings UI.
// Loaded dynamically so standalone / non-DSH environments need zero extra dependencies.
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
      token: strField('设备专属令牌（可选；使用邀请码换领后自动保存至 ~/.dsh/remote-agy.json，无需手填）', true),
    })
  }
} catch {
  // @deepseek-ai/schemastery not present outside DSH runtime; skip schema export.
}

const MODEL_REFRESH_MS = 60_000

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

  const deviceName = String(
    config.deviceName || fileCfg.deviceName || process.env.DSH_REMOTE_AGY_DEVICE_NAME || os.hostname(),
  ).trim()
  const providerId = String(
    config.providerId || fileCfg.providerId || process.env.DSH_REMOTE_AGY_PROVIDER_ID || 'remote-agy',
  ).trim()
  const providerName = String(
    config.providerName || fileCfg.providerName || process.env.DSH_REMOTE_AGY_PROVIDER_NAME || 'Remote Antigravity',
  ).trim()

  return { gatewayUrl, token, inviteCode, deviceName, providerId, providerName, configFile, fileCfg }
}

let enrollInFlight = null

async function ensureEnrolledToken(config = {}) {
  const cfg = resolveBridgeConfig(config)
  if (!cfg.gatewayUrl) return cfg
  if (cfg.token) return cfg
  if (!cfg.inviteCode) return cfg

  if (enrollInFlight) return enrollInFlight
  enrollInFlight = (async () => {
    const resp = await fetch(`${cfg.gatewayUrl}/api/v1/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        inviteCode: cfg.inviteCode,
        deviceName: cfg.deviceName || os.hostname(),
        hostname: os.hostname(),
        platform: process.platform,
      }),
    })
    const json = await resp.json().catch(() => null)
    if (!resp.ok || !json?.ok || !json.token) {
      const msg = json?.error?.message || `Enroll HTTP ${resp.status}`
      throw new Error(`Invite enrollment failed: ${msg}`)
    }
    const nextFileCfg = {
      ...cfg.fileCfg,
      gatewayUrl: cfg.gatewayUrl,
      clientId: json.clientId,
      token: json.token,
    }
    delete nextFileCfg.inviteCode
    atomicWriteJson(cfg.configFile, nextFileCfg)
    console.log(`[dsh-remote-agy-bridge] enrolled as ${json.clientId} on ${cfg.gatewayUrl}; saved dedicated token to ${cfg.configFile}`)
    return {
      ...cfg,
      token: json.token,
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

async function serializeMessagesForGateway(messages, ctx) {
  if (!Array.isArray(messages)) return []
  const attachments = ctx.get?.('attachments')
  const llm = ctx.get?.('llm')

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
          if (attachments && typeof attachments.imageHostPath === 'function') {
            const hostPath = attachments.imageHostPath(block.attachment)
            if (typeof hostPath === 'string' && fs.existsSync(hostPath)) {
              buf = fs.readFileSync(hostPath)
            }
          }
          if (!buf && attachments && typeof attachments.readImageRequest === 'function') {
            const derived = await attachments.readImageRequest(block.attachment, {
              width: block.attachment.width || 1280,
              height: block.attachment.height || 1280,
              maxBytes: 4 * 1024 * 1024,
            })
            if (derived?.data) {
              buf = Buffer.isBuffer(derived.data) ? derived.data : Buffer.from(derived.data)
              if (derived.mediaType) mediaType = derived.mediaType
            }
          }
          if (buf && buf.length > 0) {
            nextContent.push({
              type: 'ent-inline-image',
              mediaType,
              dataBase64: buf.toString('base64'),
              ...(typeof block.attachment.name === 'string' ? { name: block.attachment.name } : {}),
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
  return out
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

export function apply(ctx, config = {}) {
  const guidance = buildCrossPlatformGuidance()
  let modelsByLocalProvider = new Map()
  let resolvedByKey = new Map()
  let localToFamily = new Map()
  let localProviderNames = new Map()
  let warnedUnconfigured = false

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

  async function refreshCatalog() {
    const cfg = await ensureEnrolledToken(config)
    if (!cfg.gatewayUrl || !cfg.token) {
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
    })
    if (!resp.ok) {
      throw new Error(`Remote gateway HTTP ${resp.status}`)
    }
    const json = await resp.json()
    if (!json?.ok || !Array.isArray(json.models)) {
      throw new Error(json?.error?.message || 'Invalid models payload')
    }

    const nextByLocal = new Map()
    const nextResolved = new Map()
    const nextLocalToFamily = new Map()
    const nextNames = new Map()

    for (const m of json.models) {
      if (!m || typeof m.id !== 'string') continue
      const family = String(m.providerFamily || m.provider || 'antigravity').trim().toLowerCase()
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
    return {
      changed: prevSig !== nextSig,
      providerIds,
    }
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
      return { width: image.width, height: image.height, maxBytes: image.bytes }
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
              message: `请配置服务器地址 (gatewayUrl) 与邀请码 (inviteCode)：在 DSH 设置、${cfg.configFile} 或运行 enroll 工具完成接入`,
            },
          },
        }
        return
      }

      const serialized = await serializeMessagesForGateway(options.messages, ctx)
      const isAux =
        typeof options.purpose === 'string' &&
        options.purpose.length > 0 &&
        options.purpose !== 'agent' &&
        options.purpose !== 'chat'
      const prepared = isAux
        ? { messages: serialized, system: options.system }
        : prependGuidance(serialized, options.system, guidance)

      const clientSessionId = isAux
        ? options.purpose === 'session-title'
          ? 'aux_session_title'
          : sanitizeClientSessionId(`aux_${options.purpose}_${crypto.randomBytes(4).toString('hex')}`)
        : sanitizeClientSessionId(options.sessionId)

      const upstreamFamily = localToFamily.get(options.provider) || options.provider || 'antigravity'

      const payload = {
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

      const resp = await fetch(`${cfg.gatewayUrl}/api/v1/llm/stream`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify(payload),
        signal: options.signal,
      })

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

    const syncOnce = async () => {
      if (disposed) return
      try {
        const { providerIds } = await refreshCatalog()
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
      } catch (err) {
        console.warn('[dsh-remote-agy-bridge] catalog refresh failed:', err?.message || err)
      }
    }

    void syncOnce()
    const bootRetry = setTimeout(() => {
      if (!regHandle) void syncOnce()
    }, 3000)
    bootRetry.unref?.()
    const timer = setInterval(() => void syncOnce(), MODEL_REFRESH_MS)
    timer.unref?.()

    return () => {
      disposed = true
      clearTimeout(bootRetry)
      clearInterval(timer)
      try {
        regHandle?.()
      } catch {
        // ignore
      }
    }
  })
}
