// The built-in model engine: a llama.cpp `llama-server` router managed by Rust (Tauri) or, in the
// browser preview, by the Vite dev middleware (`vite/engineDev.ts`). Both speak the same commands.
import { Channel, invoke } from '@tauri-apps/api/core'
import { isTauri } from './tauri'
import { getHardwareInfo } from './hardware'
import { OCR_MODELS, fileUrl, writerById, OCR_NUM_CTX, WRITER_NUM_CTX, type ModelFile } from './models'
import type { Quant } from './hardware'
import { readSettings } from './settings'

export interface Endpoint {
  baseUrl: string
  apiKey: string
}

export interface EngineInfo {
  version: string
  arch: 'arm64' | 'x64'
  metal: boolean
}

export type FileState = 'present' | 'partial' | 'missing' | 'ollama'

export interface FileStatus {
  name: string
  state: FileState
  bytes: number
}

export interface DownloadEvent {
  phase: 'cloning' | 'downloading' | 'verifying' | 'done'
  received: number
  total: number
}

export interface ModelSpec {
  alias: string
  model: string
  mmproj?: string
  ctx: number
  args?: Record<string, string | number | boolean>
}

// --- transport -----------------------------------------------------------

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (isTauri()) {
    try {
      return await invoke<T>(command, args)
    } catch (e) {
      throw e instanceof Error ? e : new Error(String(e))
    }
  }
  const res = await fetch(`/__engine/${command}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  })
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    throw new Error(`Engine dev server returned an invalid response (${res.status}).`)
  }
  if (!res.ok) {
    const msg = (data as { error?: unknown } | null)?.error
    throw new Error(typeof msg === 'string' ? msg : `Engine command ${command} failed (${res.status}).`)
  }
  return data as T
}

export const engineInfo = (): Promise<EngineInfo> => call<EngineInfo>('engine_info')
export const diskFree = (): Promise<number> => call<number>('disk_free')
export const modelsDirInfo = (): Promise<{ path: string; bytes: number }> => call('models_dir_info')
export const revealModelsDir = (): Promise<void> => call<void>('reveal_models_dir')
export const engineEndpoint = (): Promise<Endpoint | null> => call<Endpoint | null>('engine_endpoint')

export async function engineStop(): Promise<void> {
  current = null
  await call<void>('engine_stop')
}

export async function filesStatus(files: ModelFile[]): Promise<FileStatus[]> {
  if (files.length === 0) return []
  return call<FileStatus[]>('model_files_status', {
    files: files.map(f => ({ name: f.name, sha256: f.sha256, size: f.size })),
  })
}

/**
 * Downloads one file (resumes a `.part`, clones a matching Ollama blob). Aborting `signal`
 * cancels it and rejects with an AbortError; the partial file is kept for a later resume.
 */
export async function downloadFile(
  file: ModelFile,
  onEvent: (e: DownloadEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const payload = { name: file.name, url: fileUrl(file), sha256: file.sha256, size: file.size }
  const abortError = () => new DOMException('cancelled', 'AbortError')
  if (signal?.aborted) throw abortError()
  const onAbort = () => void call<void>('cancel_download', { name: file.name }).catch(() => {})
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (isTauri()) {
      const channel = new Channel<DownloadEvent>()
      channel.onmessage = onEvent
      try {
        await invoke('download_model_file', { file: payload, onEvent: channel })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (msg === 'cancelled' || signal?.aborted) throw abortError()
        throw new Error(msg)
      }
      return
    }
    // Browser preview: NDJSON events streamed by the dev middleware.
    const res = await fetch('/__engine/download_model_file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: payload }),
      signal,
    }).catch(e => {
      if (e instanceof DOMException && e.name === 'AbortError') throw abortError()
      throw e
    })
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    const handle = (line: string) => {
      if (!line.trim()) return
      const ev = JSON.parse(line) as DownloadEvent & { error?: string }
      if (ev.error) {
        if (ev.error === 'cancelled') throw abortError()
        throw new Error(ev.error)
      }
      onEvent(ev)
    }
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl = buf.indexOf('\n')
        while (nl >= 0) {
          handle(buf.slice(0, nl))
          buf = buf.slice(nl + 1)
          nl = buf.indexOf('\n')
        }
      }
      handle(buf)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw abortError()
      throw e
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

// --- catalog helpers -----------------------------------------------------

/** The files a settings choice needs, OCR first (model, then projector), then the writer. */
export function filesFor(choice: { ocrQuant: Quant | null; writerId: string | null }): ModelFile[] {
  const out: ModelFile[] = []
  if (choice.ocrQuant) out.push(...OCR_MODELS[choice.ocrQuant].files)
  const w = choice.writerId ? writerById(choice.writerId) : undefined
  if (w) out.push(...w.files)
  return out
}

/** Configured files that are not fully on disk (`present`). Includes ones that can be cloned or resumed. */
export async function missingFilesForSettings(): Promise<ModelFile[]> {
  const s = readSettings()
  const files = filesFor({ ocrQuant: s.ocrQuant, writerId: s.writerSkipped ? null : s.writerId })
  const status = await filesStatus(files)
  const present = new Set(status.filter(x => x.state === 'present').map(x => x.name))
  return files.filter(f => !present.has(f.name))
}

// --- aliases and presets -------------------------------------------------

export const WRITER_ALIASES = [
  { alias: 'writer', ctx: WRITER_NUM_CTX },
  { alias: 'writer-16k', ctx: 16384 },
  { alias: 'writer-32k', ctx: 32768 },
] as const

/** Smallest writer alias whose context holds `numCtx` tokens (capped at 32k). */
export function writerAliasFor(numCtx?: number): string {
  const n = numCtx ?? WRITER_NUM_CTX
  for (const a of WRITER_ALIASES) if (n <= a.ctx) return a.alias
  return WRITER_ALIASES[WRITER_ALIASES.length - 1].alias
}

const OCR_ARGS = {
  parallel: 1,
  'dry-multiplier': 0.8,
  'dry-base': 1.75,
  'dry-allowed-length': 35,
  'dry-penalty-last-n': 128,
}
const WRITER_ARGS = { parallel: 1, 'sleep-idle-seconds': 600 }

/**
 * The router preset for a settings choice. Only models whose files are all present are included
 * (`has(name)`); the Rust side refuses a preset that names a missing file.
 */
export function buildPreset(
  choice: { ocrQuant: Quant | null; writerId: string | null },
  has: (fileName: string) => boolean,
): ModelSpec[] {
  const models: ModelSpec[] = []
  if (choice.ocrQuant) {
    const [model, mmproj] = OCR_MODELS[choice.ocrQuant].files
    if (has(model.name) && has(mmproj.name)) {
      models.push({ alias: 'ocr', model: model.name, mmproj: mmproj.name, ctx: OCR_NUM_CTX, args: { ...OCR_ARGS } })
    }
  }
  const w = choice.writerId ? writerById(choice.writerId) : undefined
  if (w && has(w.files[0].name)) {
    for (const { alias, ctx } of WRITER_ALIASES) {
      models.push({ alias, model: w.files[0].name, ctx, args: { ...WRITER_ARGS } })
    }
  }
  return models
}

/** How many models the router may keep loaded: 1 under 16 GB (or unknown), else 2. */
export function maxLoadedFor(ramGb: number): number {
  return ramGb >= 16 ? 2 : 1
}

// --- ensureEngine --------------------------------------------------------

interface Running {
  key: string
  endpoint: Endpoint
  aliases: Set<string>
}

let current: Running | null = null
let inflight: { key: string; promise: Promise<Running> } | null = null
let ramPromise: Promise<number> | null = null

const ramGb = (): Promise<number> =>
  (ramPromise ??= getHardwareInfo().then(h => h.ramGb).catch(() => 0))

function settingsKey(): { key: string; ocrQuant: Quant | null; writerId: string | null } {
  const s = readSettings()
  const writerId = s.writerSkipped ? null : s.writerId
  return { key: `${s.ocrQuant ?? '-'}|${writerId ?? '-'}`, ocrQuant: s.ocrQuant, writerId }
}

async function configure(key: string, ocrQuant: Quant | null, writerId: string | null): Promise<Running> {
  const files = filesFor({ ocrQuant, writerId })
  const status = await filesStatus(files)
  const present = new Set(status.filter(s => s.state === 'present').map(s => s.name))
  const models = buildPreset({ ocrQuant, writerId }, n => present.has(n))
  if (models.length === 0) {
    throw new Error(`missing:${files[0]?.name ?? 'models'}`)
  }
  const maxLoaded = maxLoadedFor(await ramGb())
  const endpoint = await call<Endpoint>('engine_configure', { req: { models, maxLoaded } })
  return { key, endpoint, aliases: new Set(models.map(m => m.alias)) }
}

/**
 * Starts (or reuses) the router for the current settings and returns its endpoint. Memoised; runs
 * again when the model choice changes or after `invalidateEngine()`.
 */
export function ensureEngine(): Promise<Endpoint> {
  const { key, ocrQuant, writerId } = settingsKey()
  if (current && current.key === key) return Promise.resolve(current.endpoint)
  if (inflight && inflight.key === key) return inflight.promise.then(r => r.endpoint)
  const promise = configure(key, ocrQuant, writerId).then(r => {
    current = r
    return r
  })
  const entry = { key, promise }
  inflight = entry
  const clear = () => {
    if (inflight === entry) inflight = null
  }
  promise.then(clear, clear)
  return promise.then(r => r.endpoint)
}

/** Forget the memoised endpoint (router restarted or crashed, or files changed on disk). */
export function invalidateEngine(): void {
  current = null
  lastWriterAlias = null
}

/** True when the configured preset (from the last `ensureEngine`) has this alias. */
export function hasAlias(alias: string): boolean {
  return current?.aliases.has(alias) ?? false
}

/** The endpoint if the router is already running, without starting it. */
export async function runningEndpoint(): Promise<Endpoint | null> {
  if (current) return current.endpoint
  try {
    return await engineEndpoint()
  } catch {
    return null
  }
}

// --- writer alias tracking ----------------------------------------------

let lastWriterAlias: string | null = null

/** Records `alias` as the writer alias in use; returns the previous one when it differs (to unload). */
export function noteWriterAlias(alias: string): string | null {
  const prev = lastWriterAlias
  lastWriterAlias = alias
  return prev && prev !== alias ? prev : null
}

export function forgetWriterAlias(alias: string): void {
  if (lastWriterAlias === alias) lastWriterAlias = null
}


/** "Built in · llama.cpp b13120 · Metal" (CPU on Intel). */
export function engineLabel(info: EngineInfo): string {
  return `Built in · llama.cpp ${info.version} · ${info.metal ? 'Metal' : 'CPU'}`
}

/** Home folder shown as ~ so paths stay short. */
export function shortPath(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, '~')
}
