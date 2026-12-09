import { describe, expect, it } from 'vitest'
import { duplicateIds } from './duplicates'
import type { Source } from '../sources'

function src(id: string, text: string, over: Partial<Source> = {}): Source {
  return {
    id,
    name: `${id}.txt`,
    kind: 'document',
    sizeBytes: 1,
    addedAt: new Date(2026, 0, 1),
    status: 'done',
    progress: { page: 0, pages: 0 },
    pages: 1,
    text,
    ...over,
  }
}

describe('duplicateIds', () => {
  it('returns [] when there are no duplicates', () => {
    expect(duplicateIds([src('a', 'one'), src('b', 'two')])).toEqual([])
  })

  it('keeps the oldest of three copies', () => {
    const list = [
      src('new', 'same', { addedAt: new Date(2026, 0, 3) }),
      src('old', 'same', { addedAt: new Date(2026, 0, 1) }),
      src('mid', 'same', { addedAt: new Date(2026, 0, 2) }),
    ]
    expect(duplicateIds(list)).toEqual(['new', 'mid'])
  })

  it('treats whitespace-only differences as duplicates', () => {
    const list = [
      src('a', 'hello   world\n', { addedAt: new Date(2026, 0, 2) }),
      src('b', ' hello world', { addedAt: new Date(2026, 0, 1) }),
    ]
    expect(duplicateIds(list)).toEqual(['a'])
  })

  it('ignores the name: same name with different text is not a duplicate', () => {
    expect(duplicateIds([src('a', 'one', { name: 'x.txt' }), src('b', 'two', { name: 'x.txt' })])).toEqual([])
  })

  it('ignores pending and empty-text sources', () => {
    const list = [
      src('a', 'same'),
      src('p', 'same', { status: 'queued' }),
      src('e1', '   '),
      src('e2', ''),
    ]
    expect(duplicateIds(list)).toEqual([])
  })

  it('on a tie keeps the one with the higher index', () => {
    expect(duplicateIds([src('first', 'same'), src('second', 'same')])).toEqual(['first'])
  })

  it('handles addedAt strings after hydrate', () => {
    const list = [
      src('a', 'same', { addedAt: '2026-01-02T00:00:00Z' as unknown as Date }),
      src('b', 'same', { addedAt: '2026-01-01T00:00:00Z' as unknown as Date }),
    ]
    expect(duplicateIds(list)).toEqual(['a'])
  })
})
