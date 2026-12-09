export interface OcrBlock {
  label: string
  bbox: [number, number, number, number] | null
  text: string
}

const BLOCK_LINE_RE = /^([a-z_]+) \[(\d+), (\d+), (\d+), (\d+)\](.*)$/

function stripLatex(text: string): string {
  return text.replace(/\\\(/g, '').replace(/\\\)/g, '').replace(/\\%/g, '%')
}

export function parseOcrOutput(raw: string): OcrBlock[] {
  const lines = raw.split(/\r?\n/)
  const blocks: OcrBlock[] = []

  for (const line of lines) {
    const match = line.match(BLOCK_LINE_RE)
    if (match) {
      const [, label, x1, y1, x2, y2, text] = match
      blocks.push({
        label,
        bbox: [Number(x1), Number(y1), Number(x2), Number(y2)],
        text: stripLatex(text),
      })
      continue
    }

    if (blocks.length === 0) continue // junk preamble before the first block

    const trimmed = line.trim()
    if (!trimmed) continue

    const last = blocks[blocks.length - 1]
    last.text = `${last.text} ${stripLatex(trimmed)}`.trim()
  }

  return blocks
}

function parseTableRows(html: string): string[][] | null {
  const rowMatches = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
  if (rowMatches.length === 0) return null

  const rows = rowMatches.map((rowMatch) => {
    const cellMatches = [...rowMatch[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
    return cellMatches.map((c) => c[1].replace(/<[^>]+>/g, '').trim())
  })

  return rows
}

export function blocksToText(blocks: OcrBlock[]): string {
  const paragraphs: string[] = []

  for (const block of blocks) {
    if (block.label === 'table') {
      const rows = parseTableRows(block.text)
      paragraphs.push(rows && rows.length > 0 ? rows.map((row) => row.join(' | ')).join('\n') : block.text)
    } else {
      paragraphs.push(block.text)
    }
  }

  return paragraphs.join('\n\n')
}

