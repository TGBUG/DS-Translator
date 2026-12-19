import type { SelectionRect } from './types'

export interface ScreenBounds {
  x: number
  y: number
  width: number
  height: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** Maps a selection in overlay CSS pixels onto the physical screenshot pixels. */
export function selectionToImageRect(
  selection: SelectionRect,
  viewport: { width: number; height: number },
  imageWidth: number,
  imageHeight: number
): ScreenBounds {
  if (viewport.width <= 0 || viewport.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }
  const sx = clamp(Math.floor((selection.x / viewport.width) * imageWidth), 0, imageWidth - 1)
  const sy = clamp(Math.floor((selection.y / viewport.height) * imageHeight), 0, imageHeight - 1)
  const ex = clamp(Math.ceil(((selection.x + selection.width) / viewport.width) * imageWidth), sx + 1, imageWidth)
  const ey = clamp(Math.ceil(((selection.y + selection.height) / viewport.height) * imageHeight), sy + 1, imageHeight)
  return { x: sx, y: sy, width: ex - sx, height: ey - sy }
}

/**
 * Bounds fully outside every display. A window shown here keeps Chromium's
 * rendering pipeline alive while nobody can see it; this works around Windows
 * blocking requestAnimationFrame for hidden (show:false/hide()) windows.
 */
export function offscreenBounds(
  displays: Array<{ bounds: ScreenBounds }>,
  target: ScreenBounds,
  gap = 32
): ScreenBounds {
  if (displays.length === 0) {
    return { x: target.x - target.width - gap, y: target.y - target.height - gap, width: target.width, height: target.height }
  }
  const left = Math.min(...displays.map((display) => display.bounds.x))
  const top = Math.min(...displays.map((display) => display.bounds.y))
  return { x: left - target.width - gap, y: top - target.height - gap, width: target.width, height: target.height }
}
