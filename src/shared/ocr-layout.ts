import type { OcrBBox, OcrBlock } from './types'

const REF_OPEN = '<｜ref｜>'
const REF_CLOSE = '<｜/ref｜>'
const BOX_OPEN = '<｜box｜>'
const BOX_CLOSE = '<｜/box｜>'

const FULL_BBOX: OcrBBox = { x1: 0, y1: 0, x2: 1000, y2: 1000 }

function normalizeMarkers(raw: string): string {
  return raw
    .replaceAll('<|ref|>', REF_OPEN)
    .replaceAll('<|/ref|>', REF_CLOSE)
    .replaceAll('<|box|>', BOX_OPEN)
    .replaceAll('<|/box|>', BOX_CLOSE)
}

function parseBBoxes(coords: string): OcrBBox | null {
  const numbers = coords.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  const boxes: OcrBBox[] = []
  for (let index = 0; index + 3 < numbers.length; index += 4) {
    const x1 = Math.min(numbers[index], numbers[index + 2])
    const x2 = Math.max(numbers[index], numbers[index + 2])
    const y1 = Math.min(numbers[index + 1], numbers[index + 3])
    const y2 = Math.max(numbers[index + 1], numbers[index + 3])
    boxes.push({
      x1: clamp(x1, 0, 1000),
      y1: clamp(y1, 0, 1000),
      x2: clamp(x2, 0, 1000),
      y2: clamp(y2, 0, 1000)
    })
  }
  if (boxes.length === 0) return null
  return boxes.reduce((acc, box) => ({
    x1: Math.min(acc.x1, box.x1),
    y1: Math.min(acc.y1, box.y1),
    x2: Math.max(acc.x2, box.x2),
    y2: Math.max(acc.y2, box.y2)
  }))
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function stripMarkers(raw: string): string {
  return normalizeMarkers(raw)
    .replaceAll(REF_OPEN, '')
    .replaceAll(REF_CLOSE, '')
    .replaceAll(BOX_OPEN, '')
    .replaceAll(BOX_CLOSE, '')
}

/**
 * Parse DeepSeek's rich_layout_recognition markers:
 * <｜ref｜>title<｜/ref｜><｜box｜>[[52,40,948,96]]<｜/box｜> text...
 */
export function parseBlocks(raw: string): OcrBlock[] {
  const normalized = normalizeMarkers(raw)
  const blocks: OcrBlock[] = []
  let cursor = 0

  while (cursor < normalized.length) {
    const start = normalized.indexOf(REF_OPEN, cursor)
    if (start < 0) break
    const kindStart = start + REF_OPEN.length
    const kindClose = normalized.indexOf(REF_CLOSE, kindStart)
    if (kindClose < 0) break
    const kind = normalized.slice(kindStart, kindClose).trim()

    const boxOpen = normalized.indexOf(BOX_OPEN, kindClose + REF_CLOSE.length)
    if (boxOpen < 0) break
    const boxClose = normalized.indexOf(BOX_CLOSE, boxOpen + BOX_OPEN.length)
    if (boxClose < 0) break
    const coords = normalized.slice(boxOpen + BOX_OPEN.length, boxClose)
    const bbox = parseBBoxes(coords) ?? FULL_BBOX

    const textStart = boxClose + BOX_CLOSE.length
    const nextRef = normalized.indexOf(REF_OPEN, textStart)
    const textEnd = nextRef < 0 ? normalized.length : nextRef
    const text = normalized.slice(textStart, textEnd).trim()

    if (text && kind !== 'image') {
      blocks.push({ id: blocks.length, kind, text, bbox })
    }
    if (nextRef < 0) break
    cursor = nextRef
  }

  if (blocks.length === 0) {
    const fallback = stripMarkers(normalized).trim()
    if (fallback) {
      blocks.push({ id: 0, kind: 'text', text: fallback, bbox: { ...FULL_BBOX } })
    }
  }
  return blocks
}

export function plainText(raw: string): string {
  return parseBlocks(raw)
    .map((block) => block.text)
    .join('\n')
}

/** A fallback block covers the whole crop because the OCR response had no layout boxes. */
export function isFullPageBlock(block: OcrBlock): boolean {
  return (
    block.bbox.x1 <= 1 &&
    block.bbox.y1 <= 1 &&
    block.bbox.x2 >= 999 &&
    block.bbox.y2 >= 999
  )
}
