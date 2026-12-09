import { describe, expect, it } from 'vitest'
import { consumeChatStream, LlmError, stripThinking } from './llm'

function streamOf(parts: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(enc.encode(p))
      controller.close()
    },
  })
}

const chunk = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`

describe('consumeChatStream', () => {
  it('collects tokens, skips the null first chunk and reports the finish chunk', async () => {
    const body = streamOf([
      chunk({ choices: [{ delta: { role: 'assistant', content: null }, finish_reason: null }] }),
      chunk({ choices: [{ delta: { content: 'Hello' }, finish_reason: null }] }),
      chunk({ choices: [{ delta: { content: ' world' }, finish_reason: null }] }),
      chunk({
        choices: [{ delta: {}, finish_reason: 'length' }],
        timings: { predicted_n: 12, predicted_ms: 134.5, predicted_per_second: 89, prompt_n: 3, prompt_ms: 10 },
      }),
      'data: [DONE]\n\n',
    ])
    const tokens: [string, string][] = []
    const done: unknown[] = []
    const text = await consumeChatStream(body, (t, full) => tokens.push([t, full]), { onDone: i => done.push(i) })
    expect(text).toBe('Hello world')
    expect(tokens).toEqual([
      ['Hello', 'Hello'],
      [' world', 'Hello world'],
    ])
    expect(done).toEqual([{ doneReason: 'length', evalCount: 12, evalDuration: 134500000 }])
  })

  it('handles lines split across network chunks and CRLF', async () => {
    const full = chunk({ choices: [{ delta: { content: 'Héllo' }, finish_reason: null }] })
    const fin = chunk({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: { predicted_n: 1, predicted_ms: 2 } })
    const bytes = new TextEncoder().encode(full + fin.replace(/\n/g, '\r\n') + 'data: [DONE]\n\n')
    // Cut the byte stream in the middle of a line and of a multi-byte character.
    const cuts = [7, 40, 47, bytes.length]
    const parts: Uint8Array[] = []
    let from = 0
    for (const c of cuts) {
      parts.push(bytes.slice(from, c))
      from = c
    }
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(p)
        c.close()
      },
    })
    const done: unknown[] = []
    const text = await consumeChatStream(body, () => {}, { onDone: i => done.push(i) })
    expect(text).toBe('Héllo')
    expect(done).toEqual([{ doneReason: 'stop', evalCount: 1, evalDuration: 2000000 }])
  })

  it('does not call onDone without a finish chunk (aborted stream)', async () => {
    const err = new DOMException('aborted', 'AbortError')
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (!sent) {
          sent = true
          c.enqueue(new TextEncoder().encode(chunk({ choices: [{ delta: { content: 'part' } }] })))
        } else {
          c.error(err)
        }
      },
    })
    let called = false
    const text = await consumeChatStream(body, () => {}, { onDone: () => (called = true) })
    expect(text).toBe('part')
    expect(called).toBe(false)
  })

  it('throws a parse error on broken JSON and an http error on an error chunk', async () => {
    await expect(consumeChatStream(streamOf(['data: {oops\n\n']), () => {})).rejects.toMatchObject({ kind: 'parse' })
    await expect(
      consumeChatStream(streamOf([chunk({ error: { message: 'context too small' } })]), () => {}),
    ).rejects.toBeInstanceOf(LlmError)
  })
})

describe('stripThinking', () => {
  it('removes closed and unterminated think blocks', () => {
    expect(stripThinking('<think>a</think>Hi')).toBe('Hi')
    expect(stripThinking('Hi<think>still going')).toBe('Hi')
  })
})
