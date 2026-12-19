export function formatMs(ms: number | undefined | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return Math.max(0, Math.round(ms)) + 'ms'
  return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + 's'
}

export function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const clock = pad(date.getHours()) + ':' + pad(date.getMinutes())
  if (sameDay) return clock
  return pad(date.getMonth() + 1) + '/' + pad(date.getDate()) + ' ' + clock
}

export function formatAccelerator(accelerator: string, platform: string): string {
  return accelerator
    .split('+')
    .map((part) => {
      const key = part.trim()
      if (key === 'CommandOrControl') return platform === 'darwin' ? '⌘' : 'Ctrl'
      if (key === 'Command' || key === 'Cmd') return '⌘'
      if (key === 'Control' || key === 'Ctrl') return 'Ctrl'
      if (key === 'Super' || key === 'Meta') {
        return platform === 'darwin' ? '⌘' : platform === 'win32' ? 'Win' : 'Super'
      }
      if (key === 'Alt' || key === 'Option') return platform === 'darwin' ? '⌥' : 'Alt'
      if (key === 'Shift') return platform === 'darwin' ? '⇧' : 'Shift'
      return key
    })
    .join('+')
}

export function modeLabel(mode: 'translate' | 'copy'): string {
  return mode === 'translate' ? '截图翻译' : '截图复制'
}

/** One-decimal character rate; the unit (字/s) is supplied by the surrounding UI. */
export function formatRate(value: number | undefined | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  return value.toFixed(1)
}

/** Human label for which recognition engine produced the text. */
export function ocrSourceLabel(
  source: 'vision' | 'ocr' | undefined,
  fallbackReason?: string
): string | undefined {
  if (source === 'vision') return '视觉'
  if (source === 'ocr') return fallbackReason ? 'OCR回退' : 'OCR'
  return fallbackReason ? 'OCR回退' : undefined
}

/** Consistent truncation of user-facing API error bodies. */
export function clipText(text: string, max = 500): string {
  const trimmed = text.trim()
  return trimmed.length > max ? trimmed.slice(0, max) + '…' : trimmed
}
