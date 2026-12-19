import type { OcrBlock } from './types'

/** One card as rendered in the overlay view, in CSS pixels of the result window. */
export interface CardBox {
  id: number
  x: number
  y: number
  width: number
  height: number
}

export interface CardInput {
  id: number
  x: number
  width: number
  height: number
  /** Original top edge, used as the anchor before collision resolution. */
  anchorY: number
}

export interface BlockMetrics {
  cardWidth: number
  fontSize: number
  minHeight: number
  originalX: number
  originalY: number
  /** The original OCR coverage rectangle, before any translated card growth. */
  originalWidth: number
  originalHeight: number
}

export interface LayoutRect {
  x: number
  y: number
  width: number
  height: number
}

/** The neutral value of the overlay font control. */
export const FONT_SCALE_BASE = 15
/** Never render translated text smaller than this, regardless of the control. */
export const FONT_SIZE_FLOOR = 8

/**
 * Decide a readable type size for a translated block. The old Glance shrank
 * text until it fit inside the original text box, which made long translations
 * unreadable. Here the original box height sets the preferred size, then the
 * user's font scale (1 = neutral) is applied to every block; the card is
 * allowed to grow and never drops below FONT_SIZE_FLOOR.
 */
export function computeBlockMetrics(
  block: OcrBlock,
  imageWidth: number,
  imageHeight: number,
  fontScale = 1,
  minCardWidth = 96
): BlockMetrics {
  const sx = imageWidth / 1000
  const sy = imageHeight / 1000
  const rawX = block.bbox.x1 * sx
  const originalY = block.bbox.y1 * sy
  const rawWidth = Math.max(0, (block.bbox.x2 - block.bbox.x1) * sx)
  const originalHeight = Math.max(0, (block.bbox.y2 - block.bbox.y1) * sy)

  // DeepSeek's layout boxes are tight and can clip the final glyph of a line
  // (the old Glance needed the same correction). Expand the covered area a
  // little, mostly to the right, without letting tiny boxes swallow a column.
  const expandLeft = Math.min(imageWidth * 0.004, rawWidth * 0.06)
  const expandRight = Math.min(imageWidth * 0.018, rawWidth * 0.16)
  const coverageX = Math.max(0, rawX - expandLeft)
  const coverageRight = Math.min(imageWidth, rawX + rawWidth + expandRight)
  const coverageWidth = Math.max(1, coverageRight - coverageX)

  const titleCap = 40
  const bodyCap = 30
  const cap = block.kind === 'title' || block.kind === 'heading' ? titleCap : bodyCap
  const baseFontSize = Math.max(FONT_SCALE_BASE, Math.min(originalHeight * 0.82, cap))
  const fontSize = Math.max(FONT_SIZE_FLOOR, baseFontSize * fontScale)

  // A narrow button label can hold a much longer translation. Expand the card
  // sideways to a readable minimum, then keep it inside the image bounds.
  let width = Math.max(coverageWidth, Math.min(minCardWidth, imageWidth))
  width = Math.min(width, imageWidth)
  let x = coverageX
  if (x + width > imageWidth) x = Math.max(0, imageWidth - width)

  return {
    cardWidth: width,
    fontSize,
    minHeight: Math.max(originalHeight, fontSize + 8),
    originalX: x,
    originalY,
    originalWidth: coverageWidth,
    originalHeight
  }
}

/**
 * Opaque mask that hides the original pixels a translated card replaces. It is
 * the union of the OCR coverage rectangle and the card after reflow, so it
 * also covers the gap exposed when a later card is pushed downwards.
 */
export function coverMask(original: LayoutRect, card: LayoutRect, bleed = 0): LayoutRect {
  const left = Math.min(original.x, card.x) - bleed
  const top = Math.min(original.y, card.y) - bleed
  const right = Math.max(original.x + original.width, card.x + card.width) + bleed
  const bottom = Math.max(original.y + original.height, card.y + card.height) + bleed
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Grow a selection frame downwards to contain translated content; never shrink it. */
export function growFrame(frame: LayoutRect, contentHeight: number): LayoutRect {
  return { ...frame, height: Math.max(frame.height, Math.ceil(contentHeight)) }
}

function overlaps(a: CardBox, b: CardBox): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  )
}

/**
 * Reflow cards in reading order. Each card starts at its original anchor; if
 * it collides with a previously placed card, it is pushed downwards until it
 * is clear. Cards that live in separate columns never touch each other.
 */
export function reflowCards(inputs: CardInput[], gap = 4): CardBox[] {
  const ordered = [...inputs].sort((a, b) => a.anchorY - b.anchorY || a.x - b.x)
  const placed: CardBox[] = []

  for (const input of ordered) {
    const card: CardBox = { ...input, y: input.anchorY }
    let guard = 0
    while (guard < ordered.length * 4 + 8) {
      guard += 1
      let collided: CardBox | null = null
      for (const prior of placed) {
        if (overlaps(card, prior)) {
          collided = prior
          break
        }
      }
      if (!collided) break
      card.y = Math.max(card.y, collided.y + collided.height + gap)
    }
    placed.push(card)
  }

  return placed
}

export function scaleBBoxToPixels(block: OcrBlock, imageWidth: number, imageHeight: number): {
  x: number
  y: number
  width: number
  height: number
} {
  return {
    x: (block.bbox.x1 / 1000) * imageWidth,
    y: (block.bbox.y1 / 1000) * imageHeight,
    width: ((block.bbox.x2 - block.bbox.x1) / 1000) * imageWidth,
    height: ((block.bbox.y2 - block.bbox.y1) / 1000) * imageHeight
  }
}
