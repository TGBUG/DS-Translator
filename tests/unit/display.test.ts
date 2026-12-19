import { describe, expect, it } from 'vitest'
import { offscreenBounds, selectionToImageRect } from '../../src/shared/display'

describe('offscreenBounds', () => {
  it('places a window completely left of and above a single display', () => {
    const bounds = offscreenBounds([{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }], {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080
    })
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(0)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(0)
    expect(bounds.width).toBe(1920)
    expect(bounds.height).toBe(1080)
  })

  it('uses the extreme edges of a multi-monitor desktop', () => {
    const bounds = offscreenBounds(
      [
        { bounds: { x: -2560, y: -300, width: 2560, height: 1440 } },
        { bounds: { x: 0, y: 0, width: 3840, height: 2160 } }
      ],
      { x: 0, y: 0, width: 3840, height: 2160 },
      16
    )
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(-2560)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(-300)
    expect(bounds.x).toBe(-2560 - 3840 - 16)
  })
})

describe('selectionToImageRect', () => {
  it('maps a CSS selection onto physical image pixels', () => {
    expect(
      selectionToImageRect(
        { x: 100, y: 50, width: 200, height: 100 },
        { width: 1000, height: 500 },
        2000,
        1000
      )
    ).toEqual({ x: 200, y: 100, width: 400, height: 200 })
  })

  it('clamps selections at the image edge and never returns an empty crop', () => {
    expect(
      selectionToImageRect(
        { x: 950, y: 450, width: 200, height: 200 },
        { width: 1000, height: 500 },
        1000,
        500
      )
    ).toEqual({ x: 950, y: 450, width: 50, height: 50 })
  })
})
