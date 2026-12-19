export interface HotkeyKeyEvent {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
}

export const MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn'
])

const CODE_KEYS: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right'
}

/**
 * Translate a Chromium keydown into an Electron accelerator.
 *
 * Meta is intentionally NOT folded into CommandOrControl: that was the bug
 * that turned Win+... into Ctrl+... on Windows. Windows/Linux Meta is the
 * Super (Windows) key; macOS Meta is Command.
 */
export function acceleratorFromHotkeyEvent(event: HotkeyKeyEvent, platform: string): string | null {
  if (event.repeat) return null
  if (MODIFIER_KEYS.has(event.key)) return null
  if (event.key === 'Escape') return null

  let key: string | null = null
  if (/^Key[A-Z]$/.test(event.code)) {
    key = event.code.slice(3)
  } else if (/^Digit[0-9]$/.test(event.code)) {
    key = event.code.slice(5)
  } else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.key)) {
    key = event.key
  } else if (/^Numpad[0-9]$/.test(event.code)) {
    key = 'num' + event.code.slice(6)
  } else if (CODE_KEYS[event.code]) {
    key = CODE_KEYS[event.code]
  } else if (event.key.length === 1) {
    key = event.key.toUpperCase()
  }
  if (!key) return null

  const parts: string[] = []
  if (event.ctrlKey) parts.push('Control')
  if (event.metaKey) parts.push(platform === 'darwin' ? 'Command' : 'Super')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')

  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key)
  if (parts.length === 0 && !isFunctionKey) return null
  parts.push(key)
  return parts.join('+')
}

/** Human-readable status for an enabled shortcut that failed to register. */
export function hotkeyRegistrationError(accelerator: string, platform: string): string {
  const usesSuper = accelerator
    .split('+')
    .some((part) => {
      const key = part.trim().toLowerCase()
      return key === 'super' || key === 'meta'
    })
  if (platform === 'win32' && usesSuper) {
    return '未注册：Windows 系统保留/占用了该 Win 组合'
  }
  return '未注册，可能已被其他程序占用'
}
