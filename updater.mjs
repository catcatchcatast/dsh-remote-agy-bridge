import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const MAX_TGZ_BYTES = 5 * 1024 * 1024
const MAX_UNCOMPRESSED_BYTES = 8 * 1024 * 1024
const MAX_ARCHIVE_FILES = 64
const REQUIRED_FILES = ['package.json', 'index.mjs', 'client.js', 'cordis.patch.yml']
const ALLOWED_EXT_RE = /\.(?:mjs|cjs|js|json|yml|yaml|md|txt|css)$/i

export function parseSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '')
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  }
}

export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i++) {
    const sa = pa.pre[i]
    const sb = pb.pre[i]
    if (sa === undefined) return -1
    if (sb === undefined) return 1
    const na = /^\d+$/.test(sa) ? Number(sa) : null
    const nb = /^\d+$/.test(sb) ? Number(sb) : null
    if (na !== null && nb !== null) {
      if (na !== nb) return na > nb ? 1 : -1
    } else if (na !== null) {
      return -1
    } else if (nb !== null) {
      return 1
    } else if (sa !== sb) {
      return sa > sb ? 1 : -1
    }
  }
  return 0
}

function readTarString(buf, start, end) {
  let stop = start
  while (stop < end && buf[stop] !== 0) stop++
  return buf.subarray(start, stop).toString('utf8')
}

function parseTarSize(buf, start, end) {
  // Support standard ASCII octal and GNU base-256
  if ((buf[start] & 0x80) !== 0) {
    let n = 0
    for (let i = start + 1; i < end; i++) {
      n = n * 256 + buf[i]
    }
    return n
  }
  const str = readTarString(buf, start, end).trim()
  if (!str) return 0
  const n = parseInt(str, 8)
  return Number.isFinite(n) && n >= 0 ? n : -1
}

function parsePaxPath(dataBuf) {
  const txt = dataBuf.toString('utf8')
  let idx = 0
  while (idx < txt.length) {
    const sp = txt.indexOf(' ', idx)
    if (sp < 0) break
    const len = parseInt(txt.slice(idx, sp), 10)
    if (!Number.isFinite(len) || len <= 0) break
    const rec = txt.slice(sp + 1, idx + len)
    const eq = rec.indexOf('=')
    if (eq > 0) {
      const k = rec.slice(0, eq)
      const v = rec.slice(eq + 1).replace(/\n$/, '')
      if (k === 'path') return v
    }
    idx += len
  }
  return null
}

function sanitizeArchiveRelPath(rawPath) {
  const norm = String(rawPath || '').replace(/^\.\//, '')
  if (!norm || norm.includes('\0') || norm.includes('\\')) return null
  if (!norm.startsWith('package/')) return null
  const rel = norm.slice('package/'.length)
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return null
  const parts = rel.split('/')
  if (parts.length > 3) return null
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') return null
  }
  const base = parts[parts.length - 1]
  if (base !== 'LICENSE' && !ALLOWED_EXT_RE.test(base)) return null
  return rel
}

export function extractTgzPackageFiles(tgzBuf) {
  if (!Buffer.isBuffer(tgzBuf) || tgzBuf.length === 0) {
    throw new Error('Empty plugin archive')
  }
  if (tgzBuf.length > MAX_TGZ_BYTES) {
    throw new Error(`Plugin archive exceeds ${MAX_TGZ_BYTES} bytes limit`)
  }
  const tarBuf = zlib.gunzipSync(tgzBuf, { maxOutputLength: MAX_UNCOMPRESSED_BYTES })
  const files = new Map()
  let offset = 0
  let nextPaxPath = null
  let nextGnuLongName = null

  while (offset + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(offset, offset + 512)
    let allZero = true
    for (let i = 0; i < 512; i++) {
      if (hdr[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const size = parseTarSize(hdr, 124, 136)
    if (size < 0 || offset + 512 + size > tarBuf.length) {
      throw new Error('Corrupted tar entry size')
    }
    const typeFlag = String.fromCharCode(hdr[156])
    const rawName = readTarString(hdr, 0, 100)
    const prefix = readTarString(hdr, 345, 500)
    const entryName = nextPaxPath || nextGnuLongName || (prefix ? `${prefix}/${rawName}` : rawName)
    nextPaxPath = null
    nextGnuLongName = null

    const dataStart = offset + 512
    const dataEnd = dataStart + size
    const data = Buffer.from(tarBuf.subarray(dataStart, dataEnd))
    const padded = Math.ceil(size / 512) * 512
    offset = dataStart + padded

    if (typeFlag === 'x') {
      nextPaxPath = parsePaxPath(data)
      continue
    }
    if (typeFlag === 'g') {
      continue
    }
    if (typeFlag === 'L') {
      nextGnuLongName = data.toString('utf8').replace(/\0+$/, '')
      continue
    }
    if (typeFlag === '5') {
      continue
    }
    if (typeFlag !== '0' && typeFlag !== '\0') {
      throw new Error(`Unsupported tar entry type: ${typeFlag}`)
    }

    const rel = sanitizeArchiveRelPath(entryName)
    if (!rel) {
      throw new Error(`Unsafe or unsupported archive entry path: ${entryName}`)
    }
    files.set(rel, data)
    if (files.size > MAX_ARCHIVE_FILES) {
      throw new Error('Too many files in plugin archive')
    }
  }

  for (const reqFile of REQUIRED_FILES) {
    if (!files.has(reqFile)) {
      throw new Error(`Plugin archive missing required file: ${reqFile}`)
    }
  }
  return files
}

export function readInstalledVersion(pluginDir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'))
    return typeof pkg?.version === 'string' ? pkg.version.trim() : null
  } catch {
    return null
  }
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

function resolveFileDepPath(profileDir, spec) {
  if (typeof spec !== 'string' || !spec.startsWith('file:')) return null
  let target = spec.slice('file:'.length).trim()
  if (!target) return null
  if (target.startsWith('///')) {
    target = target.slice(2)
  }
  if (/^\/[A-Za-z]:\//.test(target)) {
    target = target.slice(1)
  }
  return path.isAbsolute(target) ? path.normalize(target) : path.resolve(profileDir, target)
}

export function discoverInstallTargets(pluginDir, pkgName = 'dsh-remote-agy-bridge') {
  const installDirs = []
  const seenDirs = new Set()
  const artifactTgzPaths = []
  const seenTgz = new Set()
  const profileDirs = []
  const seenProfiles = new Set()

  const addDir = (dir) => {
    if (!dir) return
    const rp = safeRealpath(dir)
    if (seenDirs.has(rp)) return
    if (fs.existsSync(path.join(rp, 'package.json'))) {
      seenDirs.add(rp)
      installDirs.push(rp)
    }
  }

  addDir(pluginDir)

  // Walk up to locate enclosing DSH profile package.json
  let cursor = path.dirname(safeRealpath(pluginDir))
  for (let depth = 0; depth < 6; depth++) {
    const pkgPath = path.join(cursor, 'package.json')
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
        const depSpec = pkg?.dependencies?.[pkgName] || pkg?.optionalDependencies?.[pkgName]
        if (typeof depSpec === 'string') {
          const rpProfile = safeRealpath(cursor)
          if (!seenProfiles.has(rpProfile)) {
            seenProfiles.add(rpProfile)
            profileDirs.push(rpProfile)
          }
          const directMod = path.join(cursor, 'node_modules', pkgName)
          if (fs.existsSync(directMod)) addDir(directMod)
          if (depSpec.startsWith('file:')) {
            const resolved = resolveFileDepPath(cursor, depSpec)
            if (resolved && resolved.toLowerCase().endsWith('.tgz')) {
              const normTgz = path.resolve(resolved)
              if (!seenTgz.has(normTgz) && (fs.existsSync(normTgz) || fs.existsSync(path.dirname(normTgz)))) {
                seenTgz.add(normTgz)
                artifactTgzPaths.push(normTgz)
              }
            }
          }
          break
        }
      } catch {
        // ignore invalid parent package.json
      }
    }
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }

  return { installDirs, artifactTgzPaths, profileDirs }
}

function writeFileSafe(targetPath, data) {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.upd-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`)
  fs.writeFileSync(tmpPath, data)
  try {
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EXDEV')) {
      try {
        fs.copyFileSync(tmpPath, targetPath)
      } finally {
        try {
          fs.unlinkSync(tmpPath)
        } catch {
          // ignore
        }
      }
    } else {
      try {
        fs.unlinkSync(tmpPath)
      } catch {
        // ignore
      }
      throw err
    }
  }
}

function checkDirWritable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

export function computeSriSha512(buf) {
  return `sha512-${crypto.createHash('sha512').update(buf).digest('base64')}`
}

function updateLockEntryMetadata(entry, parsedPkg) {
  if (!entry || typeof entry !== 'object' || !parsedPkg || typeof parsedPkg !== 'object') return false
  let changed = false
  const syncField = (field) => {
    const hasNext = Object.prototype.hasOwnProperty.call(parsedPkg, field) && parsedPkg[field] !== undefined
    const nextVal = hasNext ? parsedPkg[field] : undefined
    const prevJson = Object.prototype.hasOwnProperty.call(entry, field) ? JSON.stringify(entry[field]) : undefined
    const nextJson = hasNext ? JSON.stringify(nextVal) : undefined
    if (prevJson !== nextJson) {
      if (hasNext) {
        entry[field] = nextVal
      } else {
        delete entry[field]
      }
      changed = true
    }
  }
  syncField('license')
  syncField('bin')
  syncField('dependencies')
  syncField('optionalDependencies')
  syncField('peerDependencies')
  syncField('peerDependenciesMeta')
  syncField('engines')
  return changed
}

export function syncNpmLockfile(lockPath, { pkgName, version, integrity, parsedPkg }) {
  if (!lockPath || !fs.existsSync(lockPath)) return false
  const dir = path.dirname(lockPath)
  if (!checkDirWritable(dir)) return false
  let lock
  try {
    lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  } catch {
    return false
  }
  if (!lock || typeof lock !== 'object') return false

  let changed = false
  const exactKey = `node_modules/${pkgName}`
  const nestedSuffix = `/node_modules/${pkgName}`

  if (lock.packages && typeof lock.packages === 'object') {
    for (const [k, entry] of Object.entries(lock.packages)) {
      if (k !== exactKey && !k.endsWith(nestedSuffix)) continue
      if (!entry || typeof entry !== 'object') continue
      if (entry.version !== version) {
        entry.version = version
        changed = true
      }
      if (integrity && entry.integrity !== integrity) {
        entry.integrity = integrity
        changed = true
      }
      if (parsedPkg && updateLockEntryMetadata(entry, parsedPkg)) {
        changed = true
      }
    }
  }

  // Lockfile v2 legacy top-level dependencies block
  if (lock.dependencies && typeof lock.dependencies === 'object') {
    const depEntry = lock.dependencies[pkgName]
    if (depEntry && typeof depEntry === 'object') {
      if (typeof depEntry.version === 'string' && !depEntry.version.startsWith('file:') && depEntry.version !== version) {
        depEntry.version = version
        changed = true
      }
      if (integrity && depEntry.integrity !== integrity) {
        depEntry.integrity = integrity
        changed = true
      }
    }
  }

  if (changed) {
    writeFileSafe(lockPath, JSON.stringify(lock, null, 2) + '\n')
  }
  return changed
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function syncPnpmLockfile(lockPath, { pkgName, integrity }) {
  if (!lockPath || !integrity || !fs.existsSync(lockPath)) return false
  const dir = path.dirname(lockPath)
  if (!checkDirWritable(dir)) return false
  let raw
  try {
    raw = fs.readFileSync(lockPath, 'utf8')
  } catch {
    return false
  }
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  const pkgHeaderRe = new RegExp(`^(\\s{2,4})['"]?/?${escapeRegExp(pkgName)}@.+:\\s*$`)
  let inTargetBlock = false
  let targetIndent = 0
  let changed = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = pkgHeaderRe.exec(line)
    if (m) {
      inTargetBlock = true
      targetIndent = m[1].length
      continue
    }
    if (inTargetBlock) {
      const trimmed = line.trim()
      if (trimmed.length > 0) {
        const indent = line.length - line.trimStart().length
        if (indent <= targetIndent) {
          inTargetBlock = false
          continue
        }
        if (/integrity:\s*sha(?:256|384|512)-[A-Za-z0-9+/=]+/.test(line)) {
          const updated = line.replace(/integrity:\s*sha(?:256|384|512)-[A-Za-z0-9+/=]+/, `integrity: ${integrity}`)
          if (updated !== line) {
            lines[i] = updated
            changed = true
          }
        }
      }
    }
  }

  if (changed) {
    writeFileSafe(lockPath, lines.join(eol))
  }
  return changed
}

export function syncProfileLockfiles({ profileDirs, pkgName, version, integrity, parsedPkg }) {
  const syncedLockfilePaths = []
  if (!Array.isArray(profileDirs) || profileDirs.length === 0) {
    return { lockfilesSynced: 0, syncedLockfilePaths }
  }
  for (const profileDir of profileDirs) {
    const npmLocks = [
      path.join(profileDir, 'package-lock.json'),
      path.join(profileDir, 'node_modules', '.package-lock.json'),
    ]
    for (const lp of npmLocks) {
      try {
        if (syncNpmLockfile(lp, { pkgName, version, integrity, parsedPkg })) {
          syncedLockfilePaths.push(lp)
        }
      } catch {
        // Best-effort lockfile sync
      }
    }
    const pnpmLocks = [
      path.join(profileDir, 'pnpm-lock.yaml'),
      path.join(profileDir, 'node_modules', '.pnpm', 'lock.yaml'),
    ]
    for (const lp of pnpmLocks) {
      try {
        if (syncPnpmLockfile(lp, { pkgName, integrity })) {
          syncedLockfilePaths.push(lp)
        }
      } catch {
        // Best-effort lockfile sync
      }
    }
  }
  return { lockfilesSynced: syncedLockfilePaths.length, syncedLockfilePaths }
}

/**
 * Startup self-heal: if an earlier updater version (0.7.0-0.7.2) upgraded
 * node_modules and plugin-artifacts/*.tgz without updating package-lock.json,
 * reconcile the lockfiles on first boot into v0.7.3+ so npm/pnpm never
 * downgrades the plugin back to an old cached tarball when another plugin
 * is installed or upgraded.
 */
export function reconcileProfileLockfiles({ pluginDir, pkgName = 'dsh-remote-agy-bridge' }) {
  try {
    const installedPkgPath = path.join(pluginDir, 'package.json')
    if (!fs.existsSync(installedPkgPath)) return { healed: false, syncedLockfilePaths: [] }
    const installedPkg = JSON.parse(fs.readFileSync(installedPkgPath, 'utf8'))
    const installedVersion = typeof installedPkg?.version === 'string' ? installedPkg.version.trim() : ''
    if (!installedVersion || !parseSemver(installedVersion)) return { healed: false, syncedLockfilePaths: [] }

    const { artifactTgzPaths, profileDirs } = discoverInstallTargets(pluginDir, pkgName)
    if (profileDirs.length === 0 || artifactTgzPaths.length === 0) {
      return { healed: false, syncedLockfilePaths: [] }
    }

    for (const tgzPath of artifactTgzPaths) {
      if (!fs.existsSync(tgzPath)) continue
      try {
        const tgzBuf = fs.readFileSync(tgzPath)
        const files = extractTgzPackageFiles(tgzBuf)
        const archivePkg = JSON.parse(files.get('package.json').toString('utf8'))
        if (archivePkg?.name !== pkgName) continue
        if (String(archivePkg?.version || '').trim() !== installedVersion) continue
        const integrity = computeSriSha512(tgzBuf)
        const res = syncProfileLockfiles({
          profileDirs,
          pkgName,
          version: installedVersion,
          integrity,
          parsedPkg: archivePkg,
        })
        return { healed: res.lockfilesSynced > 0, version: installedVersion, integrity, syncedLockfilePaths: res.syncedLockfilePaths }
      } catch {
        // Ignore unreadable/mismatched artifact
      }
    }
  } catch {
    // Best-effort startup reconciliation
  }
  return { healed: false, syncedLockfilePaths: [] }
}

export function stageArchiveToTargets({ tgzBuf, expectedVersion, expectedSha256, pluginDir, pkgName = 'dsh-remote-agy-bridge' }) {
  const actualSha = crypto.createHash('sha256').update(tgzBuf).digest('hex')
  if (expectedSha256 && actualSha !== String(expectedSha256).trim().toLowerCase()) {
    throw new Error(`SHA-256 mismatch (expected ${String(expectedSha256).slice(0, 12)}, got ${actualSha.slice(0, 12)})`)
  }

  const files = extractTgzPackageFiles(tgzBuf)
  const parsedPkg = JSON.parse(files.get('package.json').toString('utf8'))
  if (parsedPkg?.name !== pkgName) {
    throw new Error(`Unexpected package name in archive: ${parsedPkg?.name}`)
  }
  const archiveVersion = String(parsedPkg?.version || '').trim()
  if (!parseSemver(archiveVersion)) {
    throw new Error(`Invalid package version in archive: ${archiveVersion}`)
  }
  if (expectedVersion && archiveVersion !== String(expectedVersion).trim()) {
    throw new Error(`Archive version mismatch (expected ${expectedVersion}, got ${archiveVersion})`)
  }

  const integrity = computeSriSha512(tgzBuf)
  const { installDirs, artifactTgzPaths, profileDirs } = discoverInstallTargets(pluginDir, pkgName)

  const diskVersion = readInstalledVersion(pluginDir)
  if (diskVersion && compareSemver(archiveVersion, diskVersion) <= 0) {
    let lockRes = { lockfilesSynced: 0, syncedLockfilePaths: [] }
    if (compareSemver(archiveVersion, diskVersion) === 0) {
      let artifactSynced = false
      for (const tgzPath of artifactTgzPaths) {
        try {
          const parent = path.dirname(tgzPath)
          if (checkDirWritable(parent)) {
            const existingSha = fs.existsSync(tgzPath)
              ? crypto.createHash('sha256').update(fs.readFileSync(tgzPath)).digest('hex')
              : ''
            if (existingSha !== actualSha) {
              writeFileSafe(tgzPath, tgzBuf)
            }
            artifactSynced = true
          }
        } catch {
          // ignore
        }
      }
      lockRes = syncProfileLockfiles({ profileDirs, pkgName, version: archiveVersion, integrity, parsedPkg })
      return {
        updated: false,
        reason: 'already-up-to-date',
        version: archiveVersion,
        sha256: actualSha,
        integrity,
        installDirs: [],
        artifactSynced,
        lockfilesSynced: lockRes.lockfilesSynced,
        syncedLockfilePaths: lockRes.syncedLockfilePaths,
      }
    }
    return {
      updated: false,
      reason: 'already-up-to-date',
      version: archiveVersion,
      sha256: actualSha,
      integrity,
      installDirs: [],
      artifactSynced: false,
      lockfilesSynced: 0,
      syncedLockfilePaths: [],
    }
  }
  if (installDirs.length === 0) {
    throw new Error('No writable plugin installation directory found')
  }
  for (const dir of installDirs) {
    if (!checkDirWritable(dir)) {
      const err = new Error(`插件目录不可写：${dir}`)
      err.code = 'READ_ONLY_INSTALL'
      throw err
    }
  }

  // Write non-package.json files first, and package.json last so disk version advances atomically at the end.
  const orderedEntries = [...files.entries()].sort(([a], [b]) => {
    if (a === 'package.json') return 1
    if (b === 'package.json') return -1
    return a.localeCompare(b)
  })

  for (const dir of installDirs) {
    for (const [rel, buf] of orderedEntries) {
      writeFileSafe(path.join(dir, rel), buf)
    }
  }

  let artifactSynced = false
  for (const tgzPath of artifactTgzPaths) {
    try {
      const parent = path.dirname(tgzPath)
      if (checkDirWritable(parent)) {
        writeFileSafe(tgzPath, tgzBuf)
        artifactSynced = true
      }
    } catch {
      // Best-effort artifact sync; node_modules is already updated
    }
  }

  const lockRes = syncProfileLockfiles({
    profileDirs,
    pkgName,
    version: archiveVersion,
    integrity,
    parsedPkg,
  })

  return {
    updated: true,
    version: archiveVersion,
    sha256: actualSha,
    integrity,
    installDirs,
    artifactSynced,
    artifactTgzPaths,
    lockfilesSynced: lockRes.lockfilesSynced,
    syncedLockfilePaths: lockRes.syncedLockfilePaths,
  }
}

export function createPluginUpdater({ pluginDir, pkgName = 'dsh-remote-agy-bridge', fetchFn = globalThis.fetch, log = console }) {
  const runningVersion = readInstalledVersion(pluginDir) || '0.0.0'
  const initHeal = reconcileProfileLockfiles({ pluginDir, pkgName })
  if (initHeal.healed) {
    log?.log?.(
      `[dsh-remote-agy-bridge] reconciled profile lockfiles for v${initHeal.version} (${initHeal.syncedLockfilePaths.length} file(s))`,
    )
  }
  let latestRelease = null
  let status = 'idle'
  let lastCheckedAt = null
  let lastUpdatedAt = null
  let artifactSynced = false
  let lastError = null
  let inFlight = null

  function getDiskVersion() {
    return readInstalledVersion(pluginDir) || runningVersion
  }

  function getSnapshot(autoUpdateEnabled = true) {
    const diskVersion = getDiskVersion()
    const restartRequired = compareSemver(diskVersion, runningVersion) > 0
    const latestVersion = latestRelease?.version || null
    const updateAvailable = Boolean(latestVersion && compareSemver(latestVersion, diskVersion) > 0)
    let effectiveStatus = status
    if (restartRequired && effectiveStatus !== 'updating') {
      effectiveStatus = 'updated-pending-restart'
    } else if (updateAvailable && effectiveStatus !== 'updating' && effectiveStatus !== 'error') {
      effectiveStatus = 'available'
    } else if (!updateAvailable && latestVersion && effectiveStatus !== 'updating' && effectiveStatus !== 'error') {
      effectiveStatus = 'up-to-date'
    }
    return {
      currentVersion: runningVersion,
      diskVersion,
      stagedVersion: restartRequired ? diskVersion : null,
      latestVersion,
      updateAvailable,
      restartRequired,
      autoUpdate: Boolean(autoUpdateEnabled),
      status: effectiveStatus,
      lastCheckedAt,
      lastUpdatedAt,
      artifactSynced,
      error: lastError,
    }
  }

  async function applyRelease(release, cfg) {
    if (!release?.version || !release?.sha256 || !cfg?.gatewayUrl) {
      return getSnapshot(cfg?.autoUpdate !== false)
    }
    const diskVersion = getDiskVersion()
    if (compareSemver(release.version, diskVersion) <= 0) {
      lastError = null
      status = compareSemver(diskVersion, runningVersion) > 0 ? 'updated-pending-restart' : 'up-to-date'
      return getSnapshot(cfg?.autoUpdate !== false)
    }
    if (inFlight) return await inFlight

    inFlight = (async () => {
      status = 'updating'
      lastError = null
      try {
        const dlPath =
          typeof release.downloadPath === 'string' && release.downloadPath.startsWith('/')
            ? release.downloadPath
            : '/download/client-plugin.tgz'
        const dlUrl = `${cfg.gatewayUrl.replace(/\/+$/, '')}${dlPath}`
        const headers = {}
        if (cfg.token) headers.authorization = `Bearer ${cfg.token}`
        const resp = await fetchFn(dlUrl, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(25_000),
        })
        if (!resp.ok) {
          throw new Error(`下载插件失败 (HTTP ${resp.status})`)
        }
        const ab = await resp.arrayBuffer()
        const tgzBuf = Buffer.from(ab)
        const res = stageArchiveToTargets({
          tgzBuf,
          expectedVersion: release.version,
          expectedSha256: release.sha256,
          pluginDir,
          pkgName,
        })
        if (res.updated) {
          artifactSynced = Boolean(res.artifactSynced)
          lastUpdatedAt = new Date().toISOString()
          status = 'updated-pending-restart'
          log?.log?.(
            `[dsh-remote-agy-bridge] auto-updated v${runningVersion} -> v${res.version} (artifactSynced=${artifactSynced}, lockfilesSynced=${res.lockfilesSynced || 0}; restart DSH to activate)`,
          )
        } else {
          status = compareSemver(getDiskVersion(), runningVersion) > 0 ? 'updated-pending-restart' : 'up-to-date'
        }
      } catch (err) {
        status = 'error'
        lastError = err?.message || String(err)
        log?.warn?.('[dsh-remote-agy-bridge] plugin auto-update failed:', lastError)
      } finally {
        inFlight = null
      }
      return getSnapshot(cfg?.autoUpdate !== false)
    })()

    return await inFlight
  }

  function observeRelease(release, cfg, { autoApply = true } = {}) {
    lastCheckedAt = new Date().toISOString()
    if (release && typeof release === 'object' && typeof release.version === 'string' && parseSemver(release.version)) {
      latestRelease = {
        version: release.version.trim(),
        sha256: typeof release.sha256 === 'string' ? release.sha256.trim().toLowerCase() : '',
        downloadPath: typeof release.downloadPath === 'string' ? release.downloadPath : '/download/client-plugin.tgz',
      }
    }
    const diskVersion = getDiskVersion()
    const hasNewer = Boolean(latestRelease && compareSemver(latestRelease.version, diskVersion) > 0)
    if (hasNewer && autoApply && cfg?.autoUpdate !== false && latestRelease.sha256) {
      void applyRelease(latestRelease, cfg)
    } else if (!hasNewer && status !== 'updating') {
      lastError = null
      status = compareSemver(diskVersion, runningVersion) > 0 ? 'updated-pending-restart' : 'up-to-date'
    }
    return getSnapshot(cfg?.autoUpdate !== false)
  }

  return {
    runningVersion,
    getSnapshot,
    observeRelease,
    applyRelease,
    getLatestRelease: () => latestRelease,
  }
}