import { describe, expect, it } from 'vitest'
import {
  computeBlockMetrics,
  coverMask,
  growFrame,
  reflowCards,
  scaleBBoxToPixels
} from '../../src/shared/layout'
import type { CardBox, CardInput } from '../../src/shared/layout'
import type { OcrBlock } from '../../src/shared/types'

function block(overrides: Partial<OcrBlock> = {}): OcrBlock {
  return {
    id: 0,
    kind: 'text',
    text: 'hello',
    bbox: { x1: 100, y1: 100, x2: 500, y2: 200 },
    ...overrides
  }
}

function intersects(a: CardBox, b: CardBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

describe('computeBlockMetrics', () => {
  it('keeps tiny text at 15px at the neutral scale and 8px at the lowest control value', () => {
    const tiny = block({ bbox: { x1: 100, y1: 100, x2: 500, y2: 110 } })
    expect(computeBlockMetrics(tiny, 800, 600, 1).fontSize).toBe(15)
    expect(computeBlockMetrics(tiny, 800, 600, 8 / 15).fontSize).toBe(8)
  })

  it('expands the covered area slightly to hide a tight OCR box', () => {
    const metrics = computeBlockMetrics(block(), 800, 600, 1)
    // Raw box: x=80, width=320. Coverage starts a little earlier and ends later.
    expect(metrics.originalX).toBeLessThan(80)
    expect(metrics.cardWidth).toBeGreaterThan(320)
  })

  it('prefers the box height for the font size when it is already readable', () => {
    const metrics = computeBlockMetrics(
      block({ bbox: { x1: 100, y1: 100, x2: 500, y2: 300 } }),
      800,
      600,
      1
    )
    // Displayed box height is 120px -> 98.4px preferred, capped at 30 for body text.
    expect(metrics.fontSize).toBe(30)
  })

  it('caps titles higher than body text', () => {
    const title = computeBlockMetrics(
      block({ kind: 'title', bbox: { x1: 0, y1: 0, x2: 1000, y2: 500 } }),
      1000,
      1000,
      1
    )
    expect(title.fontSize).toBe(40)
  })

  it('scales every card font with the control instead of only raising a floor', () => {
    const normal = block()
    expect(computeBlockMetrics(normal, 800, 600, 1).fontSize).toBe(30)
    expect(computeBlockMetrics(normal, 800, 600, 8 / 15).fontSize).toBeCloseTo(16)
    expect(computeBlockMetrics(normal, 800, 600, 24 / 15).fontSize).toBeCloseTo(48)
  })

  it('exposes the original coverage rectangle for masking', () => {
    const metrics = computeBlockMetrics(block(), 800, 600, 1)
    expect(metrics.originalWidth).toBeGreaterThan(0)
    expect(metrics.originalHeight).toBeGreaterThan(0)
    expect(metrics.originalWidth).toBe(metrics.cardWidth)
  })

  it('expands narrow cards but keeps them inside the image', () => {
    const metrics = computeBlockMetrics(
      block({ bbox: { x1: 950, y1: 100, x2: 990, y2: 200 } }),
      1000,
      1000,
      1,
      96
    )
    expect(metrics.cardWidth).toBeGreaterThanOrEqual(96)
    expect(metrics.originalX + metrics.cardWidth).toBeLessThanOrEqual(1000)
    expect(metrics.originalX).toBeLessThan(950)
  })
})

describe('coverMask', () => {
  it('covers the old anchor, the pushed card and the gap between them', () => {
    expect(
      coverMask(
        { x: 10, y: 20, width: 200, height: 40 },
        { x: 10, y: 100, width: 220, height: 60 },
        1
      )
    ).toEqual({ x: 9, y: 19, width: 222, height: 142 })
  })

  it('is just the card when the card covers the original box', () => {
    expect(
      coverMask(
        { x: 10, y: 20, width: 200, height: 60 },
        { x: 10, y: 20, width: 200, height: 60 }
      )
    ).toEqual({ x: 10, y: 20, width: 200, height: 60 })
  })
})

describe('growFrame', () => {
  it('grows the frame downwards when translated content is taller', () => {
    expect(growFrame({ x: 30, y: 50, width: 600, height: 120 }, 300)).toEqual({
      x: 30,
      y: 50,
      width: 600,
      height: 300
    })
  })

  it('never shrinks a frame when content fits', () => {
    expect(growFrame({ x: 30, y: 50, width: 600, height: 200 }, 180)).toEqual({
      x: 30,
      y: 50,
      width: 600,
      height: 200
    })
  })
})

describe('reflowCards', () => {
  it('pushes an overlapping card downwards without creating overlaps', () => {
    const inputs: CardInput[] = [
      { id: 1, x: 10, anchorY: 20, width: 200, height: 80 },
      { id: 2, x: 20, anchorY: 30, width: 200, height: 60 },
      { id: 3, x: 15, anchorY: 150, width: 200, height: 40 }
    ]
    const placed = reflowCards(inputs, 4)
    expect(placed).toHaveLength(3)
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(intersects(placed[i], placed[j])).toBe(false)
      }
    }
    const byId = Object.fromEntries(placed.map((card) => [card.id, card]))
    expect(byId[1].y).toBe(20)
    expect(byId[2].y).toBe(104)
    expect(byId[3].y).toBe(168)
  })

  it('leaves separate columns untouched', () => {
    const inputs: CardInput[] = [
      { id: 1, x: 0, anchorY: 10, width: 100, height: 50 },
      { id: 2, x: 300, anchorY: 10, width: 100, height: 50 }
    ]
    const placed = reflowCards(inputs)
    expect(placed.map((card) => card.y)).toEqual([10, 10])
  })

  it('resolves a card that collides with several previous cards', () => {
    const inputs: CardInput[] = [
      { id: 1, x: 0, anchorY: 0, width: 200, height: 40 },
      { id: 2, x: 0, anchorY: 60, width: 200, height: 40 },
      { id: 3, x: 0, anchorY: 10, width: 200, height: 40 }
    ]
    const placed = reflowCards(inputs, 5)
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(intersects(placed[i], placed[j])).toBe(false)
      }
    }
  })

  it('keeps cards in reading order for equal tops', () => {
    const inputs: CardInput[] = [
      { id: 2, x: 400, anchorY: 0, width: 100, height: 30 },
      { id: 1, x: 10, anchorY: 0, width: 100, height: 30 }
    ]
    const placed = reflowCards(inputs)
    expect(placed.find((card) => card.id === 1)?.y).toBe(0)
    expect(placed.find((card) => card.id === 2)?.y).toBe(0)
  })
})

describe('scaleBBoxToPixels', () => {
  it('maps normalized coordinates to the crop size', () => {
    expect(
      scaleBBoxToPixels(
        block({ bbox: { x1: 250, y1: 500, x2: 750, y2: 1000 } }),
        800,
        400
      )
    ).toEqual({ x: 200, y: 200, width: 400, height: 200 })
  })
})
