export interface Rgb {
  r: number
  g: number
  b: number
}

function channelToLinear(channel: number): number {
  const value = Math.min(255, Math.max(0, channel)) / 255
  return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
}

export function relativeLuminance(color: Rgb): number {
  return (
    0.2126 * channelToLinear(color.r) +
    0.7152 * channelToLinear(color.g) +
    0.0722 * channelToLinear(color.b)
  )
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const first = relativeLuminance(a)
  const second = relativeLuminance(b)
  const lighter = Math.max(first, second)
  const darker = Math.min(first, second)
  return (lighter + 0.05) / (darker + 0.05)
}

/**
 * Pick whichever of pure white / pure black has the higher WCAG contrast with
 * the card background. One of them always reaches at least 4.58:1, which keeps
 * even small translated body text readable on mid-gray surfaces.
 */
export function pickReadableTextColor(background: Rgb): '#ffffff' | '#000000' {
  const luminance = relativeLuminance(background)
  const onWhite = (1 + 0.05) / (luminance + 0.05)
  const onBlack = (luminance + 0.05) / 0.05
  return onWhite >= onBlack ? '#ffffff' : '#000000'
}
