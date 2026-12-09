import { describe, expect, it } from 'vitest'
import { buildPreset, maxLoadedFor, writerAliasFor } from './engine'
import { OCR_MODELS, WRITER_MODELS, writerById } from './models'

describe('writerAliasFor', () => {
  it('picks the smallest alias that holds the context', () => {
    expect(writerAliasFor(undefined)).toBe('writer')
    expect(writerAliasFor(8192)).toBe('writer')
    expect(writerAliasFor(8193)).toBe('writer-16k')
    expect(writerAliasFor(16384)).toBe('writer-16k')
    expect(writerAliasFor(16385)).toBe('writer-32k')
    expect(writerAliasFor(32768)).toBe('writer-32k')
    expect(writerAliasFor(100000)).toBe('writer-32k')
  })
})

describe('maxLoadedFor', () => {
  it('keeps one model loaded under 16 GB or when unknown', () => {
    expect(maxLoadedFor(0)).toBe(1)
    expect(maxLoadedFor(8)).toBe(1)
    expect(maxLoadedFor(15.9)).toBe(1)
    expect(maxLoadedFor(16)).toBe(2)
    expect(maxLoadedFor(64)).toBe(2)
  })
})

describe('buildPreset', () => {
  const all = () => true

  it('builds the ocr alias and three writer aliases with parallel = 1', () => {
    const models = buildPreset({ ocrQuant: 'q4', writerId: 'qwen-4b-q4' }, all)
    expect(models.map(m => m.alias)).toEqual(['ocr', 'writer', 'writer-16k', 'writer-32k'])
    const ocr = models[0]
    expect(ocr.model).toBe(OCR_MODELS.q4.files[0].name)
    expect(ocr.mmproj).toBe(OCR_MODELS.q4.files[1].name)
    expect(ocr.ctx).toBe(8192)
    expect(ocr.args).toMatchObject({ parallel: 1, 'dry-multiplier': 0.8 })
    expect(models.slice(1).map(m => m.ctx)).toEqual([8192, 16384, 32768])
    for (const w of models.slice(1)) {
      expect(w.model).toBe(writerById('qwen-4b-q4')!.files[0].name)
      expect(w.mmproj).toBeUndefined()
      expect(w.args).toEqual({ parallel: 1, 'sleep-idle-seconds': 600 })
    }
  })

  it('leaves out models whose files are not all present', () => {
    const noProjector = (n: string) => n !== OCR_MODELS.q8.files[1].name
    expect(buildPreset({ ocrQuant: 'q8', writerId: 'qwen-4b-q4' }, noProjector).map(m => m.alias)).toEqual([
      'writer',
      'writer-16k',
      'writer-32k',
    ])
    expect(buildPreset({ ocrQuant: 'q4', writerId: 'qwen-4b-q4' }, () => false)).toEqual([])
  })

  it('handles nothing configured', () => {
    expect(buildPreset({ ocrQuant: null, writerId: null }, all)).toEqual([])
    expect(buildPreset({ ocrQuant: 'q4', writerId: null }, all).map(m => m.alias)).toEqual(['ocr'])
  })
})

describe('catalog', () => {
  it('has a downloadable file with a sha256 for every model', () => {
    for (const m of [...Object.values(OCR_MODELS), ...WRITER_MODELS]) {
      expect(m.files.length).toBeGreaterThan(0)
      for (const f of m.files) {
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(f.size).toBeGreaterThan(0)
      }
    }
    expect(OCR_MODELS.q4.downloadGb).toBe(2.4)
    expect(OCR_MODELS.q8.downloadGb).toBe(3.6)
    expect(writerById('qwen-4b-q4')!.downloadGb).toBe(2.5)
    expect(writerById('qwen-4b-q4')!.residentGb).toBe(3.7)
  })
})
