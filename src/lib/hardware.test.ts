import { describe, expect, it } from 'vitest'
import { recommendWriter, sourceBudgetFor, writerFit, type HardwareInfo } from './hardware'
import { writerById } from './models'

const mac = (over: Partial<HardwareInfo>): HardwareInfo => ({
  chip: 'Test',
  appleSilicon: true,
  ramGb: 16,
  macosVersion: '14.0',
  cpuCores: 8,
  source: 'tauri',
  ...over,
})

const intel8 = mac({ appleSilicon: false, ramGb: 8, cpuCores: 2 })

describe('recommendWriter', () => {
  it('recommends Qwen3 1.7B Q4 on an 8 GB Intel Mac', () => {
    const rec = recommendWriter(intel8)
    expect(rec.id).toBe('qwen-1.7b-q4')
    expect(rec.reason).toContain('1.7B model writes about twice as fast')
  })

  it('keeps 4B Q4 on an 8 GB Apple Silicon Mac', () => {
    expect(recommendWriter(mac({ ramGb: 8 })).id).toBe('qwen-4b-q4')
  })

  it('keeps the existing Apple Silicon picks at 16 and 32 GB', () => {
    expect(recommendWriter(mac({ ramGb: 16 })).id).toBe('qwen-8b-q8')
    expect(recommendWriter(mac({ ramGb: 32 })).id).toBe('qwen-8b-q8')
  })

  it('falls back to 4B Q4 when the hardware could not be read', () => {
    expect(recommendWriter(mac({ ramGb: 0, source: 'browser', appleSilicon: false })).id).toBe('qwen-4b-q4')
  })
})

describe('writerFit on Intel', () => {
  const hw = mac({ appleSilicon: false, ramGb: 32 })
  const note = (id: string) => writerFit(writerById(id)!, hw).note

  it('gives speed-specific notes', () => {
    expect(note('qwen-1.7b-q4')).toBe('CPU only: about 8–10 words a second.')
    expect(note('qwen-4b-q4')).toBe('CPU only: about 4 words a second.')
    expect(note('qwen-8b-q4')).toBe('CPU only: very slow on this Mac.')
    expect(note('gemma-12b-q4')).toBe('CPU only: very slow on this Mac.')
  })

  it('keeps the memory logic', () => {
    expect(writerFit(writerById('qwen-1.7b-q4')!, intel8).fit).toBe('fits')
    expect(writerFit(writerById('qwen-8b-q8')!, intel8).fit).toBe('no')
  })

  it('has no speed note on Apple Silicon', () => {
    expect(writerFit(writerById('qwen-4b-q4')!, mac({ ramGb: 32 })).note).toBe('')
  })
})

describe('sourceBudgetFor', () => {
  it('is 5000 on Intel and 9000 otherwise', () => {
    expect(sourceBudgetFor(intel8)).toBe(5000)
    expect(sourceBudgetFor(mac({}))).toBe(9000)
    expect(sourceBudgetFor(null)).toBe(9000)
    expect(sourceBudgetFor(mac({ source: 'browser', appleSilicon: false, ramGb: 0 }))).toBe(9000)
  })
})
