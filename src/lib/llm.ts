// Talks to the built-in llama.cpp router (see engine.ts): writer chat over SSE and OCR.
import {
  ensureEngine,
  filesFor,
  forgetWriterAlias,
  hasAlias,
  invalidateEngine,
  missingFilesForSettings,
  noteWriterAlias,
  runningEndpoint,
  writerAliasFor,
  type Endpoint,
} from './engine'
import { blocksToText, parseOcrOutput, type OcrBlock } from './ocrParse'
import { readSettings } from './settings'

export type { OcrBlock } from './ocrParse'
export { parseOcrOutput, blocksToText } from './ocrParse'

export type LlmErrorKind = 'offline' | 'missing' | 'http' | 'parse'

const OFFLINE_MESSAGE = "The model engine didn't start. Try again."
const MISSING_MESSAGE = "Model files aren't downloaded yet. Open Setup to download them."

export class LlmError extends Error {
  kind: LlmErrorKind

  constructor(kind: LlmErrorKind, message?: string) {
    super(message ?? kind)
    this.name = 'LlmError'
    this.kind = kind
  }
}

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

/** Maps an error from `ensureEngine` (Rust or dev middleware) to an LlmError. */
function engineStartError(e: unknown): LlmError {
  if (e instanceof LlmError) return e
  const msg = e instanceof Error ? e.message : String(e)
  if (msg.startsWith('missing:')) return new LlmError('missing', MISSING_MESSAGE)
  return new LlmError('offline', OFFLINE_MESSAGE)
}

async function endpoint(): Promise<Endpoint> {
  try {
    return await ensureEngine()
  } catch (e) {
    throw engineStartError(e)
  }
}

/**
 * fetch against the router. A network failure means the router died or was restarted: forget the
 * endpoint and retry once against a fresh one.
 */
async function fetchEngine(path: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const ep = await endpoint()
    try {
      return await fetch(`${ep.baseUrl}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${ep.apiKey}` },
      })
    } catch (e) {
      if (isAbortError(e)) throw e
      invalidateEngine()
      if (attempt >= 1) throw new LlmError('offline', OFFLINE_MESSAGE)
    }
  }
}

// --- status --------------------------------------------------------------

export interface EngineStatus {
  /** A writer is chosen and its file is on disk. */
  writerReady: boolean
  /** An OCR model is chosen and its files are on disk. */
  ocrReady: boolean
}

/** Whether the configured models are usable. Does not start the engine. */
export async function getEngineStatus(): Promise<EngineStatus> {
  const s = readSettings()
  const writerId = s.writerSkipped ? null : s.writerId
  try {
    const missing = new Set((await missingFilesForSettings()).map(f => f.name))
    const ready = (files: { name: string }[]) => files.length > 0 && files.every(f => !missing.has(f.name))
    return {
      writerReady: ready(filesFor({ ocrQuant: null, writerId })),
      ocrReady: ready(filesFor({ ocrQuant: s.ocrQuant, writerId: null })),
    }
  } catch {
    return { writerReady: false, ocrReady: false }
  }
}

// --- OCR -----------------------------------------------------------------

export async function ocrImage(
  pngBase64: string,
  signal?: AbortSignal,
): Promise<{ raw: string; blocks: OcrBlock[]; text: string }> {
  await endpoint()
  if (!hasAlias('ocr')) throw new LlmError('missing', MISSING_MESSAGE)

  // The image marker is random per model load; asking for /props also loads the model.
  const props = await fetchEngine('/props?model=ocr', { signal })
  if (!props.ok) throw new LlmError('http', `GET /props failed: ${props.status}`)
  let marker = '<__media__>'
  try {
    const p = (await props.json()) as { media_marker?: unknown }
    if (typeof p.media_marker === 'string' && p.media_marker) marker = p.media_marker
  } catch {
    throw new LlmError('parse', 'Could not parse /props response.')
  }

  const res = await fetchEngine('/completion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'ocr',
      prompt: { prompt_string: `${marker}ocr`, multimodal_data: [pngBase64] },
      n_predict: 4096,
      temperature: 0,
      cache_prompt: false,
    }),
    signal,
  })
  if (!res.ok) throw new LlmError('http', `POST /completion failed: ${res.status}`)

  let data: { content?: unknown }
  try {
    data = await res.json()
  } catch {
    throw new LlmError('parse', 'Could not parse /completion response.')
  }
  const raw = typeof data.content === 'string' ? data.content : ''
  const blocks = parseOcrOutput(raw)
  return { raw, blocks, text: blocksToText(blocks) }
}

// --- Chat streaming ------------------------------------------------------

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatOptions {
  /** Hybrid-thinking models: false (the default) sends `enable_thinking:false`. */
  think?: boolean
  /** Picks the writer alias (8K / 16K / 32K context). */
  numCtx?: number
  temperature?: number
  /** Ignored: the router unloads idle models itself. */
  keepAlive?: string
  /** Sent as `max_tokens`. */
  numPredict?: number
  /** Called once when the stream finishes normally (not on abort). */
  onDone?: (info: { doneReason: string; evalCount?: number; evalDuration?: number }) => void
}

interface SseChunk {
  choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[]
  timings?: { predicted_n?: unknown; predicted_ms?: unknown }
  error?: { message?: unknown } | string
}

/**
 * Reads an OpenAI-style SSE body, calling `onToken(token, full)` per content delta and
 * `opts.onDone` once at the end. Returns the full text. An aborted read resolves with the
 * text so far and does not call `onDone`.
 */
export async function consumeChatStream(
  body: ReadableStream<Uint8Array>,
  onToken: (token: string, full: string) => void,
  opts?: Pick<ChatOptions, 'onDone'>,
): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  let finish: string | null = null
  let evalCount: number | undefined
  let evalDuration: number | undefined
  let sawDone = false

  const processLine = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return
    const payload = trimmed.slice(5).trim()
    if (!payload) return
    if (payload === '[DONE]') {
      sawDone = true
      return
    }
    let chunk: SseChunk
    try {
      chunk = JSON.parse(payload)
    } catch {
      throw new LlmError('parse', `Could not parse chat stream line: ${payload}`)
    }
    if (chunk.error) {
      const m = typeof chunk.error === 'string' ? chunk.error : chunk.error.message
      throw new LlmError('http', typeof m === 'string' ? m : 'The model reported an error.')
    }
    const choice = chunk.choices?.[0]
    const content = choice?.delta?.content
    if (typeof content === 'string' && content) {
      full += content
      onToken(content, full)
    }
    if (typeof choice?.finish_reason === 'string') finish = choice.finish_reason
    if (chunk.timings) {
      if (typeof chunk.timings.predicted_n === 'number') evalCount = chunk.timings.predicted_n
      if (typeof chunk.timings.predicted_ms === 'number') evalDuration = Math.round(chunk.timings.predicted_ms * 1e6)
    }
  }

  try {
    while (!sawDone) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        processLine(buffer.slice(0, nl))
        buffer = buffer.slice(nl + 1)
        nl = buffer.indexOf('\n')
      }
    }
    if (!sawDone) processLine(buffer)
  } catch (e) {
    if (isAbortError(e)) return full
    throw e
  }
  if (finish !== null) opts?.onDone?.({ doneReason: finish || 'stop', evalCount, evalDuration })
  return full
}

/**
 * Streams a writer completion, calling `onToken(token, full)` per chunk. Returns the full text.
 * `model` is the writer's catalog id and is informational only: routing is by the writer alias
 * that `opts.numCtx` selects (writer / writer-16k / writer-32k, all on the configured file).
 * Aborting `signal` resolves with the text so far instead of throwing.
 */
export async function chatStream(
  _model: string,
  messages: ChatMessage[],
  onToken: (token: string, full: string) => void,
  opts?: ChatOptions,
  signal?: AbortSignal,
): Promise<string> {
  try {
    await endpoint()
    const alias = writerAliasFor(opts?.numCtx)
    if (!hasAlias(alias)) throw new LlmError('missing', MISSING_MESSAGE)
    // A different context size is a different router model: free the previous one first.
    const previous = noteWriterAlias(alias)
    if (previous) await unloadModel(previous)

    const body: Record<string, unknown> = {
      model: alias,
      messages,
      stream: true,
      chat_template_kwargs: { enable_thinking: opts?.think ?? false },
    }
    if (opts?.temperature !== undefined) body.temperature = opts.temperature
    if (opts?.numPredict !== undefined) body.max_tokens = opts.numPredict

    const res = await fetchEngine('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      if (res.status === 401) invalidateEngine()
      throw new LlmError('http', `POST /v1/chat/completions failed: ${res.status}${text ? ` ${text.slice(0, 200)}` : ''}`)
    }
    if (!res.body) throw new LlmError('http', 'POST /v1/chat/completions returned no body.')
    return await consumeChatStream(res.body, onToken, opts)
  } catch (e) {
    if (isAbortError(e)) return ''
    throw e
  }
}

/** Removes <think>…</think> blocks, including an unterminated leading <think> (still streaming). */
export function stripThinking(text: string): string {
  let result = text.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const idx = result.search(/<think>/i)
  if (idx !== -1) {
    result = result.slice(0, idx)
  }
  return result.trim()
}

/** Best-effort: asks the router to unload a model alias ('ocr', 'writer', …). Errors are ignored. */
export async function unloadModel(alias: string): Promise<void> {
  forgetWriterAlias(alias)
  try {
    const ep = await runningEndpoint()
    if (!ep) return
    await fetch(`${ep.baseUrl}/models/unload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ep.apiKey}` },
      body: JSON.stringify({ model: alias }),
    })
  } catch {
    // Best-effort only.
  }
}
