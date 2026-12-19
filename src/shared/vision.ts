import type { OcrBlock } from './types'

function parseJsonContent(content: string): unknown {
  let text = content.trim()
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) text = text.slice(start, end + 1)
  return JSON.parse(text)
}

/**
 * Validate the JSON produced by Flash's native image reading. Flash does not
 * contractually return layout boxes, so every coordinate and block shape is
 * checked before the result may replace the layout OCR endpoint.
 */
export function parseVisionBlocks(content: string): OcrBlock[] | null {
  let parsed: unknown
  try {
    parsed = parseJsonContent(content)
  } catch {
    return null
  }
  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  const rawBlocks = record && Array.isArray(record.blocks) ? record.blocks : null
  if (!rawBlocks) return null

  const blocks: OcrBlock[] = []
  for (const raw of rawBlocks) {
    if (!raw || typeof raw !== 'object') return null
    const block = raw as Record<string, unknown>
    const text = typeof block.text === 'string' ? block.text.trim() : ''
    if (!text) continue
    const kind =
      typeof block.kind === 'string' && block.kind.trim() ? block.kind.trim() : 'text'
    const rawBox = Array.isArray(block.box)
      ? block.box
      : Array.isArray(block.bbox)
        ? block.bbox
        : null
    if (!rawBox || rawBox.length !== 4) return null
    const coordinates = rawBox.map((value) => (typeof value === 'number' ? value : Number(value)))
    if (coordinates.some((value) => !Number.isFinite(value))) return null
    if (coordinates.some((value) => value < -5 || value > 1005)) return null
    const x1 = Math.min(Math.max(coordinates[0], 0), 1000)
    const y1 = Math.min(Math.max(coordinates[1], 0), 1000)
    const x2 = Math.min(Math.max(coordinates[2], 0), 1000)
    const y2 = Math.min(Math.max(coordinates[3], 0), 1000)
    if (x2 - x1 < 1 || y2 - y1 < 1) return null
    if (rawBlocks.length === 1 && x1 <= 50 && y1 <= 50 && x2 >= 950 && y2 >= 950) {
      // A single full-page box would hide the whole selection; the layout OCR
      // endpoint returns a more useful line structure in that case.
      return null
    }
    blocks.push({ id: blocks.length, kind, text, bbox: { x1, y1, x2, y2 } })
  }
  return blocks.length > 0 ? blocks : null
}
