// Dev-only stand-in for the Tauri engine commands (src-tauri/src/engine.rs, models.rs), so the
// browser preview can run the real llama.cpp router. Served at POST /__engine/<command> with the
// same JSON shapes as the Rust commands. Node built-ins only; never part of the app bundle.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from 'vite'

// --- shared contract (mirrors the Rust side) ---------------------------------

const HF_PREFIX = 'https://huggingface.co/'

const ALLOWED_ARGS = [
  'sleep-idle-seconds',
  'parallel',
  'flash-attn',
  'temp',
  'dry-multiplier',
  'dry-base',
  'dry-allowed-length',
  'dry-penalty-last-n',
  'dry-sequence-breaker',
  'reasoning-format',
  'jinja',
  'n-gpu-layers',
  'cache-type-k',
  'cache-type-v',
  'batch-size',
  'ubatch-size',
  'image-min-tokens',
  'image-max-tokens',
]

interface ModelSpec {
  alias: string
  model: string
  mmproj?: string
  ctx: number
  args?: Record<string, unknown>
}

interface ConfigureReq {
  models: ModelSpec[]
  maxLoaded: number
}

interface Endpoint {
  baseUrl: string
  apiKey: string
}

interface ModelFile {
  name: string
  sha256: string
  size: number
}

interface DownloadRequest extends ModelFile {
  url: string
}

type Phase = 'cloning' | 'downloading' | 'verifying' | 'done'

function validateAlias(alias: string): void {
  if (!/^[a-z0-9-]{1,64}$/.test(alias)) throw new Error(`invalid alias: ${alias}`)
}

function validateFileName(name: string): void {
  if (
    typeof name !== 'string' ||
    name === '' ||
    name.startsWith('.') ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('..') ||
    name.includes('\0') ||
    name.length > 200
  ) {
    throw new Error(`invalid file name: ${name}`)
  }
}

function validateSha(sha: string): string {
  const s = String(sha).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('invalid sha256')
  return s
}

function iniValue(v: unknown): string {
  if (typeof v === 'string') {
    if (/[\n\r\0]/.test(v)) throw new Error('invalid argument value')
    return v
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  throw new Error('invalid argument value')
}

function buildPreset(models: ModelSpec[], dir: string): string {
  let out = 'version = 1\n'
  const seen = new Set<string>()
  for (const m of models) {
    validateAlias(m.alias)
    if (seen.has(m.alias)) throw new Error(`duplicate alias: ${m.alias}`)
    seen.add(m.alias)
    validateFileName(m.model)
    if (m.mmproj !== undefined && m.mmproj !== null) validateFileName(m.mmproj)
    if (!Number.isInteger(m.ctx) || m.ctx <= 0) throw new Error('ctx must be > 0')
    out += `\n[${m.alias}]\n`
    out += `model = ${path.join(dir, m.model)}\n`
    if (m.mmproj) out += `mmproj = ${path.join(dir, m.mmproj)}\n`
    out += `ctx-size = ${m.ctx}\n`
    for (const [k, v] of Object.entries(m.args ?? {})) {
      if (!ALLOWED_ARGS.includes(k)) throw new Error(`argument not allowed: ${k}`)
      out += `${k} = ${iniValue(v)}\n`
    }
  }
  return out
}

// --- paths ---------------------------------------------------------------

function readIdentifier(): string {
  try {
    const conf = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src-tauri', 'tauri.conf.json'), 'utf8')) as {
      identifier?: unknown
    }
    if (typeof conf.identifier === 'string' && /^[A-Za-z0-9._-]+$/.test(conf.identifier)) return conf.identifier
  } catch {
    // fall through to the default
  }
  return 'app.papertiger'
}

const APP_SUPPORT = path.join(os.homedir(), 'Library', 'Application Support')
const APP_DATA = path.join(APP_SUPPORT, readIdentifier())
const LEGACY_APP_DATA = path.join(APP_SUPPORT, 'com.tauri.dev')
const MODELS_DIR = path.join(APP_DATA, 'models')
const ENGINE_DIR = path.join(APP_DATA, 'engine-dev')

let root = process.cwd()

// One-time move from the old placeholder identifier folder (same rules as src-tauri/src/migrate.rs).
let migrated = false
function migrateLegacyDataDir(): void {
  if (migrated) return
  migrated = true
  try {
    if (!fs.statSync(LEGACY_APP_DATA, { throwIfNoEntry: false })?.isDirectory()) return
    if (!fs.existsSync(APP_DATA)) {
      fs.mkdirSync(path.dirname(APP_DATA), { recursive: true })
      fs.renameSync(LEGACY_APP_DATA, APP_DATA)
      return
    }
    const moveIfAbsent = (from: string, to: string) => {
      try {
        if (!fs.existsSync(to)) fs.renameSync(from, to)
      } catch {
        // skip this file
      }
    }
    const oldModels = path.join(LEGACY_APP_DATA, 'models')
    if (fs.statSync(oldModels, { throwIfNoEntry: false })?.isDirectory()) {
      const newModels = path.join(APP_DATA, 'models')
      fs.mkdirSync(newModels, { recursive: true })
      for (const name of fs.readdirSync(oldModels)) {
        if (!name.endsWith('.gguf') && !name.endsWith('.gguf.part')) continue
        const from = path.join(oldModels, name)
        if (fs.statSync(from, { throwIfNoEntry: false })?.isFile()) moveIfAbsent(from, path.join(newModels, name))
      }
    }
    const oldSources = path.join(LEGACY_APP_DATA, 'sources.json')
    if (fs.statSync(oldSources, { throwIfNoEntry: false })?.isFile()) {
      moveIfAbsent(oldSources, path.join(APP_DATA, 'sources.json'))
    }
  } catch {
    // never block the dev server
  }
}

function sidecarPath(): string {
  const triple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  const p = path.join(root, 'src-tauri', 'binaries', `llama-server-${triple}`)
  if (!fs.existsSync(p)) throw new Error(`engine binary not found at ${p} (run npm run fetch:engine)`)
  return p
}

function engineEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DYLD_FALLBACK_LIBRARY_PATH: path.join(root, 'src-tauri', 'binaries', 'lib'),
    LLAMA_CACHE: path.join(ENGINE_DIR, 'cache'),
  }
}

function ollamaBlob(sha: string): string {
  return path.join(os.homedir(), '.ollama', 'models', 'blobs', `sha256-${sha}`)
}

async function fileLen(p: string): Promise<number | null> {
  try {
    const st = await fsp.stat(p)
    return st.isFile() ? st.size : null
  } catch {
    return null
  }
}

// --- router lifecycle ------------------------------------------------------

interface Router {
  child: ChildProcess
  pgid: number
  endpoint: Endpoint
  fingerprint: string
  exited: boolean
}

let router: Router | null = null
let gate: Promise<unknown> = Promise.resolve()
let hooksInstalled = false

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

async function killGroup(pgid: number): Promise<void> {
  if (pgid <= 1) return
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {
    return
  }
  const start = Date.now()
  while (groupAlive(pgid) && Date.now() - start < 2000) await new Promise(r => setTimeout(r, 50))
  if (groupAlive(pgid)) {
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}

function killSync(): void {
  if (router) {
    try {
      process.kill(-router.pgid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
}

function installHooks(): void {
  if (hooksInstalled) return
  hooksInstalled = true
  process.on('exit', killSync)
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      killSync()
      process.kill(process.pid, sig)
    })
  }
}

function pidFile(): string {
  return path.join(ENGINE_DIR, 'router.pid')
}

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err && !stdout && !stderr) reject(err)
      else resolve(`${stdout}\n${stderr}`)
    })
  })
}

async function cleanupStale(): Promise<void> {
  try {
    const pid = Number((await fsp.readFile(pidFile(), 'utf8')).trim())
    if (pid > 1) {
      const comm = await run('ps', ['-p', String(pid), '-o', 'comm=']).catch(() => '')
      if (comm.includes('llama-server')) await killGroup(pid)
    }
  } catch {
    // no stale router
  }
  await fsp.rm(pidFile(), { force: true })
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

async function logTail(): Promise<string> {
  const text = await fsp.readFile(path.join(ENGINE_DIR, 'router.log'), 'utf8').catch(() => '')
  return text.split('\n').slice(-20).join('\n')
}

async function startRouter(preset: string, maxLoaded: number, fingerprint: string): Promise<Router> {
  await fsp.mkdir(ENGINE_DIR, { recursive: true })
  const ini = path.join(ENGINE_DIR, 'preset.ini')
  await fsp.writeFile(ini, preset)
  const port = await freePort()
  const key = randomBytes(16).toString('hex')
  const log = fs.openSync(path.join(ENGINE_DIR, 'router.log'), 'w')
  const child = spawn(
    sidecarPath(),
    ['--models-preset', ini, '--models-max', String(maxLoaded), '--host', '127.0.0.1', '--port', String(port), '--api-key', key],
    { env: engineEnv(), stdio: ['ignore', log, log], detached: true },
  )
  fs.closeSync(log)
  const r: Router = {
    child,
    pgid: child.pid ?? 0,
    endpoint: { baseUrl: `http://127.0.0.1:${port}`, apiKey: key },
    fingerprint,
    exited: false,
  }
  child.on('exit', () => {
    r.exited = true
  })
  child.on('error', () => {
    r.exited = true
  })
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  await fsp.writeFile(pidFile(), String(r.pgid))

  const start = Date.now()
  while (Date.now() - start < 20000) {
    if (r.exited) {
      await fsp.rm(pidFile(), { force: true })
      throw new Error(`engine exited:\n${await logTail()}`)
    }
    try {
      const res = await fetch(`${r.endpoint.baseUrl}/health`, { signal: AbortSignal.timeout(2000) })
      if (res.status === 200) return r
    } catch {
      // not up yet
    }
    await new Promise(res => setTimeout(res, 250))
  }
  await killGroup(r.pgid)
  await fsp.rm(pidFile(), { force: true })
  throw new Error(`engine did not become ready in 20 s:\n${await logTail()}`)
}

async function stopRouter(): Promise<void> {
  const r = router
  router = null
  if (r) await killGroup(r.pgid)
  await fsp.rm(pidFile(), { force: true })
}

function serialised<T>(fn: () => Promise<T>): Promise<T> {
  const p = gate.then(fn, fn)
  gate = p.catch(() => {})
  return p
}

async function engineConfigure(req: ConfigureReq): Promise<Endpoint> {
  if (!req || !Array.isArray(req.models)) throw new Error('invalid request')
  if (!Number.isInteger(req.maxLoaded) || req.maxLoaded < 1 || req.maxLoaded > 16) throw new Error('maxLoaded must be 1-16')
  await fsp.mkdir(MODELS_DIR, { recursive: true })
  const preset = buildPreset(req.models, MODELS_DIR)
  for (const m of req.models) {
    for (const name of [m.model, m.mmproj]) {
      if (name && (await fileLen(path.join(MODELS_DIR, name))) === null) throw new Error(`missing:${name}`)
    }
  }
  const fingerprint = `${preset}\nmax=${req.maxLoaded}`
  return serialised(async () => {
    if (router && !router.exited && router.fingerprint === fingerprint) return router.endpoint
    if (router) await stopRouter()
    else await cleanupStale()
    installHooks()
    router = await startRouter(preset, req.maxLoaded, fingerprint)
    return router.endpoint
  })
}

let infoCache: { version: string; arch: 'arm64' | 'x64'; metal: boolean } | null = null

async function engineInfo() {
  if (infoCache) return infoCache
  const text = await run(sidecarPath(), ['--version'], engineEnv())
  const m = /build (\d+)/.exec(text) ?? /version:\s*(\d{3,})/.exec(text)
  if (!m) throw new Error(`unrecognised version output: ${text}`)
  const arm = process.arch === 'arm64'
  infoCache = { version: `b${m[1]}`, arch: arm ? 'arm64' : 'x64', metal: arm }
  return infoCache
}

// --- model files -----------------------------------------------------------

async function modelFilesStatus(files: ModelFile[]) {
  await fsp.mkdir(MODELS_DIR, { recursive: true })
  const out = []
  for (const f of files) {
    validateFileName(f.name)
    const sha = validateSha(f.sha256)
    let state: 'present' | 'partial' | 'missing' | 'ollama'
    let bytes = 0
    const present = await fileLen(path.join(MODELS_DIR, f.name))
    const part = await fileLen(path.join(MODELS_DIR, `${f.name}.part`))
    const blob = await fileLen(ollamaBlob(sha))
    if (present === f.size) {
      state = 'present'
      bytes = f.size
    } else if (part !== null) {
      state = 'partial'
      bytes = part
    } else if (blob === f.size) {
      state = 'ollama'
      bytes = f.size
    } else {
      state = 'missing'
    }
    out.push({ name: f.name, state, bytes })
  }
  return out
}

async function diskFree(): Promise<number> {
  await fsp.mkdir(MODELS_DIR, { recursive: true })
  const st = await fsp.statfs(MODELS_DIR)
  return Number(st.bavail) * Number(st.bsize)
}

async function modelsDirInfo() {
  await fsp.mkdir(MODELS_DIR, { recursive: true })
  let bytes = 0
  for (const name of await fsp.readdir(MODELS_DIR)) {
    if (name.endsWith('.gguf')) bytes += (await fileLen(path.join(MODELS_DIR, name))) ?? 0
  }
  return { path: MODELS_DIR, bytes }
}

const active = new Map<string, AbortController>()

async function sha256OfPrefix(file: string, hash: ReturnType<typeof createHash>, signal: AbortSignal): Promise<number> {
  let n = 0
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) {
    if (signal.aborted) throw new Error('cancelled')
    hash.update(chunk as Buffer)
    n += (chunk as Buffer).length
  }
  return n
}

async function runDownload(file: DownloadRequest, emit: (phase: Phase, received: number, total: number) => void, signal: AbortSignal): Promise<void> {
  validateFileName(file.name)
  if (typeof file.url !== 'string' || !file.url.startsWith(HF_PREFIX)) {
    throw new Error('only https://huggingface.co/ downloads are allowed')
  }
  const sha = validateSha(file.sha256)
  await fsp.mkdir(MODELS_DIR, { recursive: true })
  const total = file.size
  const finalPath = path.join(MODELS_DIR, file.name)
  const part = `${finalPath}.part`

  if ((await fileLen(finalPath)) === total) {
    emit('done', total, total)
    return
  }

  const blob = ollamaBlob(sha)
  if ((await fileLen(blob)) === total) {
    emit('cloning', 0, total)
    await fsp.rm(part, { force: true })
    try {
      await run('/bin/cp', ['-c', blob, part])
    } catch {
      await fsp.rm(part, { force: true })
      await fsp.copyFile(blob, part)
    }
    await fsp.rename(part, finalPath)
    emit('done', total, total)
    return
  }

  let existing = (await fileLen(part)) ?? 0
  if (existing > total) {
    await fsp.rm(part, { force: true })
    existing = 0
  }
  let hash = createHash('sha256')
  let received = 0
  let append = false
  if (existing > 0) {
    received = await sha256OfPrefix(part, hash, signal)
    append = true
  }

  if (received < total) {
    const headers: Record<string, string> = { 'User-Agent': 'papertiger' }
    if (append) headers.Range = `bytes=${received}-`
    const resp = await fetch(file.url, { headers, signal }).catch(e => {
      if (signal.aborted) throw new Error('cancelled')
      throw new Error(`network error: ${e instanceof Error ? e.message : String(e)}`)
    })
    if (resp.status === 416) {
      await fsp.rm(part, { force: true })
      throw new Error('server refused the resume range; try again')
    }
    if (!resp.ok || !resp.body) throw new Error(`download failed: HTTP ${resp.status}`)
    if (resp.status === 200) {
      hash = createHash('sha256')
      received = 0
      append = false
    }
    const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' })
    let writeErr: Error | null = null
    out.on('error', e => {
      writeErr = e
    })
    const reader = resp.body.getReader()
    let last = 0
    emit('downloading', received, total)
    // Flush what was written so far and close the file; never rejects.
    const closeOut = (): Promise<void> =>
      new Promise<void>(res => {
        if (out.closed || out.destroyed) return res()
        out.once('close', () => res())
        out.once('error', () => res())
        out.end()
      })
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (writeErr) throw writeErr
        hash.update(value)
        if (!out.write(value)) {
          await new Promise<void>(res => {
            const fin = (): void => {
              out.off('drain', fin)
              out.off('error', fin)
              out.off('close', fin)
              res()
            }
            out.once('drain', fin)
            out.once('error', fin)
            out.once('close', fin)
          })
          if (writeErr) throw writeErr
        }
        received += value.length
        const now = Date.now()
        if (now - last >= 200) {
          last = now
          emit('downloading', received, total)
        }
      }
    } catch (e) {
      try {
        await reader.cancel()
      } catch {
        // already closed
      }
      await closeOut()
      if (writeErr) throw new Error(`disk write failed: ${(writeErr as Error).message}`)
      if (signal.aborted) throw new Error('cancelled')
      throw new Error(`network error: ${e instanceof Error ? e.message : String(e)}`)
    }
    await closeOut()
    if (writeErr) throw new Error(`disk write failed: ${(writeErr as Error).message}`)
  }

  if (received !== total) throw new Error(`incomplete download (${received} of ${total} bytes); retry to resume`)
  emit('verifying', received, total)
  if (hash.digest('hex') !== sha) {
    await fsp.rm(part, { force: true })
    throw new Error('checksum mismatch')
  }
  await fsp.rename(part, finalPath)
  emit('done', total, total)
}

// --- http plumbing ---------------------------------------------------------

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 1 << 20) throw new Error('request too large')
    chunks.push(c as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body ?? null))
}

async function handle(command: string, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
  switch (command) {
    case 'engine_info':
      return sendJson(res, 200, await engineInfo())
    case 'engine_configure':
      return sendJson(res, 200, await engineConfigure(body.req as ConfigureReq))
    case 'engine_endpoint':
      return sendJson(res, 200, router && !router.exited ? router.endpoint : null)
    case 'engine_stop':
      await serialised(stopRouter)
      return sendJson(res, 200, null)
    case 'model_files_status':
      return sendJson(res, 200, await modelFilesStatus(body.files as ModelFile[]))
    case 'disk_free':
      return sendJson(res, 200, await diskFree())
    case 'models_dir_info':
      return sendJson(res, 200, await modelsDirInfo())
    case 'reveal_models_dir':
      await fsp.mkdir(MODELS_DIR, { recursive: true })
      const opener = spawn('open', [MODELS_DIR], { stdio: 'ignore', detached: true })
      opener.on('error', () => {})
      opener.unref()
      return sendJson(res, 200, null)
    case 'cancel_download':
      active.get(String(body.name))?.abort()
      return sendJson(res, 200, null)
    case 'download_model_file': {
      const file = body.file as DownloadRequest
      validateFileName(file?.name)
      if (active.has(file.name)) throw new Error('already downloading')
      const controller = new AbortController()
      active.set(file.name, controller)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/x-ndjson')
      res.setHeader('Cache-Control', 'no-cache')
      res.flushHeaders()
      // The client going away cancels the download; the .part file stays for a resume.
      res.on('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      res.on('error', () => controller.abort())
      const send = (obj: unknown): void => {
        if (res.writableEnded || res.destroyed) return
        try {
          res.write(`${JSON.stringify(obj)}\n`)
        } catch {
          // client gone
        }
      }
      try {
        await runDownload(file, (phase, received, total) => send({ phase, received, total }), controller.signal)
      } catch (e) {
        send({ error: e instanceof Error ? e.message : String(e) })
      } finally {
        active.delete(file.name)
        if (!res.writableEnded && !res.destroyed) res.end()
      }
      return
    }
    default:
      return sendJson(res, 404, { error: `unknown command: ${command}` })
  }
}

export function engineDev(): Plugin {
  return {
    name: 'papertiger-engine-dev',
    apply: 'serve',
    configResolved(config) {
      root = config.root
    },
    configureServer(server) {
      server.httpServer?.once('close', () => {
        killSync()
      })
      server.middlewares.use('/__engine/', (req, res, next) => {
        req.on('error', () => {})
        res.on('error', () => {})
        if (req.method !== 'POST') return next()
        const command = (req.url ?? '').replace(/^\//, '').split('?')[0]
        void (async () => {
          try {
            migrateLegacyDataDir()
            await handle(command, await readJson(req), res)
          } catch (e) {
            try {
              if (res.writableEnded || res.destroyed) return
              if (!res.headersSent) sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) })
              else res.end()
            } catch {
              // response already gone
            }
          }
        })().catch(() => {})
      })
    },
  }
}
