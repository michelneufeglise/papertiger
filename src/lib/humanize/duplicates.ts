import type { Source } from '../sources'

/**
 * Ids of the sources that repeat the text of another finished source.
 * The name is ignored; whitespace differences do not count. In each group the
 * oldest source is kept and the ids of all the others are returned, in array order.
 */
export function duplicateIds(sources: Source[]): string[] {
  const groups = new Map<string, number[]>()
  sources.forEach((s, i) => {
    if (s.status !== 'done' || !s.text.trim()) return
    const key = s.text.trim().replace(/\s+/g, ' ')
    const g = groups.get(key)
    if (g) g.push(i)
    else groups.set(key, [i])
  })
  const drop = new Set<number>()
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue
    let keep = idxs[0]
    for (const i of idxs.slice(1)) {
      const a = new Date(sources[i].addedAt).getTime()
      const b = new Date(sources[keep].addedAt).getTime()
      // addSource prepends, so on a tie the later index was added earlier.
      if (a <= b) keep = i
    }
    for (const i of idxs) if (i !== keep) drop.add(i)
  }
  return sources.filter((_, i) => drop.has(i)).map(s => s.id)
}
