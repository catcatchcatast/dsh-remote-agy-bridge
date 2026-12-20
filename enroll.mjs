#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'

function parseArgs(argv) {
  const out = { server: '', code: '', name: '', models: '', config: '', help: false }
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '-h' || a === '--help') out.help = true
    else if ((a === '--server' || a === '-s') && argv[i + 1]) out.server = argv[++i]
    else if ((a === '--code' || a === '-c') && argv[i + 1]) out.code = argv[++i]
    else if ((a === '--name' || a === '-n') && argv[i + 1]) out.name = argv[++i]
    else if ((a === '--models' || a === '-m') && argv[i + 1]) out.models = argv[++i]
    else if (a === '--config' && argv[i + 1]) out.config = argv[++i]
    else if (!a.startsWith('-')) positional.push(a)
  }
  if (!out.server && positional[0]) out.server = positional[0]
  if (!out.code && positional[1]) out.code = positional[1]
  if (!out.name && positional[2]) out.name = positional[2]
  return out
}

function normalizeServerUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '')
  if (!s) return ''
  let u
  try {
    u = new URL(s)
  } catch {
    return ''
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  return u.origin + u.pathname.replace(/\/+$/, '')
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log(`dsh-remote-agy-enroll — 远程模型网关自助接入工具

用法：
  dsh-remote-agy-enroll                          # 交互式输入服务器地址与邀请码
  dsh-remote-agy-enroll --server <URL> --code <邀请码> [--name <设备名>] [--models <白名单>]
  node enroll.mjs <服务器URL> <邀请码> [设备名]

参数：
  --models <列表>        可选，逗号分隔的模型白名单（如 deepseek/deepseek-flash,antigravity/gemini-4-argon），留空则全部放行

环境变量：
  DSH_HOME               DSH 配置目录（默认 ~/.dsh）
  DSH_REMOTE_AGY_CONFIG  输出配置文件路径（默认 $DSH_HOME/remote-agy.json）`)
  process.exit(0)
}

let rawServer = args.server || process.env.DSH_REMOTE_AGY_URL || ''
let rawCode = args.code || process.env.DSH_REMOTE_AGY_INVITE_CODE || ''
let rawName = args.name || process.env.DSH_REMOTE_AGY_DEVICE_NAME || ''
let rawModels = args.models || process.env.DSH_REMOTE_AGY_MODELS || ''

if (!rawServer || !rawCode) {
  if (!input.isTTY) {
    console.error('错误：必须同时提供服务器地址 (--server) 与邀请码 (--code)。')
    console.error('示例：node enroll.mjs --server https://your-gateway.example.com --code AGY-XXXX-XXXX-XXXX')
    process.exit(1)
  }
  const rl = readline.createInterface({ input, output })
  try {
    if (!rawServer) {
      rawServer = (await rl.question('请输入模型网关服务器地址 (如 https://your-gateway.example.com): ')).trim()
    }
    if (!rawCode) {
      rawCode = (await rl.question('请输入限次邀请码 (如 AGY-XXXX-XXXX-XXXX): ')).trim()
    }
    if (!rawName) {
      const defHost = os.hostname()
      const entered = (await rl.question(`请输入设备备注名 [默认 ${defHost}]: `)).trim()
      rawName = entered || defHost
    }
  } finally {
    rl.close()
  }
}

const gatewayUrl = normalizeServerUrl(rawServer)
const inviteCode = String(rawCode || '').trim()
const deviceName = String(rawName || os.hostname()).trim()

if (!gatewayUrl) {
  console.error('错误：服务器地址格式无效，请提供以 https:// 或 http:// 开头的完整 URL。')
  process.exit(1)
}
if (!inviteCode) {
  console.error('错误：邀请码不能为空。')
  process.exit(1)
}

const dshHome = String(process.env.DSH_HOME || path.join(os.homedir(), '.dsh')).trim()
const configFile = String(args.config || process.env.DSH_REMOTE_AGY_CONFIG || path.join(dshHome, 'remote-agy.json')).trim()

const resp = await fetch(`${gatewayUrl}/api/v1/enroll`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    inviteCode,
    deviceName,
    hostname: os.hostname(),
    platform: process.platform,
  }),
})
const json = await resp.json().catch(() => null)
if (!resp.ok || !json?.ok || !json.token) {
  console.error('接入失败:', json?.error?.message || `HTTP ${resp.status}`)
  process.exit(1)
}

fs.mkdirSync(path.dirname(configFile), { recursive: true })
const payload = {
  gatewayUrl,
  clientId: json.clientId,
  deviceName,
  token: json.token,
}
if (rawModels && rawModels.trim()) {
  payload.enabledModels = rawModels
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

const tmp = `${configFile}.tmp.${process.pid}.${Date.now()}`
fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
fs.renameSync(tmp, configFile)
try {
  fs.chmodSync(configFile, 0o600)
} catch {
  // ignore on Windows
}

console.log(`接入成功！设备 ID: ${json.clientId}`)
console.log(`服务器地址: ${gatewayUrl}`)
console.log(`专属令牌已安全保存至: ${configFile} (mode 0600)`)
if (payload.enabledModels) {
  console.log(`已启用模型白名单: ${payload.enabledModels.join(', ')}`)
}

// Quick connectivity & available models/pool check
try {
  const sResp = await fetch(`${gatewayUrl}/api/v1/status`, {
    headers: { authorization: `Bearer ${json.token}` },
  })
  const sJson = await sResp.json().catch(() => null)
  if (sResp.ok && sJson?.ok) {
    const providers = (sJson.providers || []).map((p) => `${p.name}(${p.nodesOnline ?? 1}节点)`).join(', ')
    const models = (sJson.catalog || []).map((m) => `${m.providerFamily}/${m.id}`)
    console.log(`连通性校验通过：服务端提供 ${models.length} 个模型${providers ? ` [${providers}]` : '（待管理员在服务端登录账号后自动出现）'}`)
    if (models.length > 0) console.log(`可用模型清单: ${models.join(', ')}`)
    if (sJson.pool?.deepseek?.balanceAvailable) {
      console.log(`总库 DeepSeek 余额: ${sJson.pool.deepseek.currency || 'CNY'} ${Number(sJson.pool.deepseek.totalBalance).toFixed(2)}`)
    }
  }
} catch {
  // best-effort check
}
