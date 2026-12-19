import { describe, expect, it } from 'vitest'
import { contrastRatio, pickReadableTextColor, relativeLuminance } from '../../src/shared/color'

function rgb(r: number, g: number, b: number) {
  return { r, g, b }
}

function hexToRgb(hex: string) {
  const value = parseInt(hex.slice(1), 16)
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 }
}

describe('pickReadableTextColor', () => {
  it('chooses dark text on light and light text on dark backgrounds', () => {
    expect(pickReadableTextColor(rgb(255, 255, 255))).toBe('#000000')
    expect(pickReadableTextColor(rgb(0, 0, 0))).toBe('#ffffff')
    expect(pickReadableTextColor(rgb(139, 139, 139))).toBe('#000000')
    expect(pickReadableTextColor(rgb(60, 60, 60))).toBe('#ffffff')
  })

  it('keeps at least 4.5:1 contrast for every grayscale background', () => {
    for (let value = 0; value <= 255; value += 3) {
      const background = rgb(value, value, value)
      const chosen = hexToRgb(pickReadableTextColor(background))
      expect(contrastRatio(background, chosen)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps at least 4.5:1 contrast for a spread of colored backgrounds', () => {
    for (const [r, g, b] of [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [245, 185, 66],
      [30, 90, 140],
      [210, 180, 200]
    ]) {
      const background = rgb(r, g, b)
      const chosen = hexToRgb(pickReadableTextColor(background))
      expect(contrastRatio(background, chosen)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('uses WCAG relative luminance', () => {
    expect(relativeLuminance(rgb(255, 255, 255))).toBeCloseTo(1, 5)
    expect(relativeLuminance(rgb(0, 0, 0))).toBeCloseTo(0, 5)
    expect(relativeLuminance(rgb(139, 139, 139))).toBeLessThan(0.3)
  })
})
