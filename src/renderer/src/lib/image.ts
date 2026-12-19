import type { OcrBlock } from '@shared/types'
import { pickReadableTextColor } from '@shared/color'

export interface CardColor {
  background: string
  color: string
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function createCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
} | null {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, width)
  canvas.height = Math.max(1, height)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  return { canvas, context }
}

/**
 * Pick a card color from the screenshot itself. The median luminance is used
 * so dark glyph pixels do not drag the estimate toward black; only pixels
 * near that median contribute to the average color.
 */
export function sampleBlockColors(
  image: HTMLImageElement,
  width: number,
  height: number,
  blocks: OcrBlock[]
): Record<number, CardColor> {
  const result: Record<number, CardColor> = {}
  const surface = createCanvas(width, height)
  if (!surface) return result
  const { context } = surface
  try {
    context.drawImage(image, 0, 0, width, height)
  } catch {
    return result
  }

  for (const block of blocks) {
    const x1 = clamp(Math.floor((block.bbox.x1 / 1000) * width), 0, width - 1)
    const y1 = clamp(Math.floor((block.bbox.y1 / 1000) * height), 0, height - 1)
    const x2 = clamp(Math.ceil((block.bbox.x2 / 1000) * width), x1 + 1, width)
    const y2 = clamp(Math.ceil((block.bbox.y2 / 1000) * height), y1 + 1, height)
    const w = x2 - x1
    const h = y2 - y1
    let pixels: Uint8ClampedArray
    try {
      pixels = context.getImageData(x1, y1, w, h).data
    } catch {
      continue
    }
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 3000)))
    const samples: { r: number; g: number; b: number; luminance: number }[] = []
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const offset = (y * w + x) * 4
        const r = pixels[offset]
        const g = pixels[offset + 1]
        const b = pixels[offset + 2]
        samples.push({ r, g, b, luminance: 0.2126 * r + 0.7152 * g + 0.0722 * b })
      }
    }
    if (samples.length === 0) continue
    const sorted = samples.map((sample) => sample.luminance).sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    let sumR = 0
    let sumG = 0
    let sumB = 0
    let count = 0
    for (const sample of samples) {
      if (Math.abs(sample.luminance - median) <= 28) {
        sumR += sample.r
        sumG += sample.g
        sumB += sample.b
        count += 1
      }
    }
    if (count === 0) {
      for (const sample of samples) {
        sumR += sample.r
        sumG += sample.g
        sumB += sample.b
        count += 1
      }
    }
    const r = Math.round(sumR / count)
    const g = Math.round(sumG / count)
    const b = Math.round(sumB / count)
    result[block.id] = {
      background: 'rgb(' + r + ', ' + g + ', ' + b + ')',
      color: pickReadableTextColor({ r, g, b })
    }
  }
  return result
}

/** Average of the bottom rows, used to extend the image when cards overflow. */
export function sampleEdgeColor(
  image: HTMLImageElement,
  width: number,
  height: number
): string | undefined {
  const surface = createCanvas(width, height)
  if (!surface) return undefined
  const { context } = surface
  try {
    context.drawImage(image, 0, 0, width, height)
    const rows = Math.min(6, height)
    const pixels = context.getImageData(0, height - rows, width, rows).data
    const step = Math.max(1, Math.floor(pixels.length / 4 / 900))
    let r = 0
    let g = 0
    let b = 0
    let count = 0
    for (let index = 0; index < pixels.length / 4; index += step) {
      const offset = index * 4
      r += pixels[offset]
      g += pixels[offset + 1]
      b += pixels[offset + 2]
      count += 1
    }
    if (count === 0) return undefined
    return 'rgb(' + Math.round(r / count) + ', ' + Math.round(g / count) + ', ' + Math.round(b / count) + ')'
  } catch {
    return undefined
  }
}

