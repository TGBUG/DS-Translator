import { describe, expect, it } from 'vitest'
import { acceleratorFromHotkeyEvent, hotkeyRegistrationError } from '../../src/shared/hotkeys'
import { formatAccelerator } from '../../src/shared/format'

function event(overrides: Partial<Parameters<typeof acceleratorFromHotkeyEvent>[0]> = {}) {
  return {
    key: 'k',
    code: 'KeyK',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...overrides
  }
}

describe('acceleratorFromHotkeyEvent', () => {
  it('maps the Windows/super key to Super instead of Ctrl', () => {
    expect(acceleratorFromHotkeyEvent(event({ metaKey: true }), 'win32')).toBe('Super+K')
    expect(acceleratorFromHotkeyEvent(event({ metaKey: true }), 'linux')).toBe('Super+K')
  })

  it('maps Meta to Command on macOS and keeps Control separate', () => {
    expect(acceleratorFromHotkeyEvent(event({ metaKey: true }), 'darwin')).toBe('Command+K')
    expect(acceleratorFromHotkeyEvent(event({ ctrlKey: true }), 'darwin')).toBe('Control+K')
    expect(
      acceleratorFromHotkeyEvent(event({ metaKey: true, ctrlKey: true }), 'win32')
    ).toBe('Control+Super+K')
  })

  it('supports Win+Shift and keyboard layout keys', () => {
    expect(
      acceleratorFromHotkeyEvent(event({ metaKey: true, shiftKey: true, key: 'X', code: 'KeyX' }), 'win32')
    ).toBe('Super+Shift+X')
    expect(
      acceleratorFromHotkeyEvent(event({ shiftKey: true, key: '!', code: 'Digit1' }), 'win32')
    ).toBe('Shift+1')
    expect(acceleratorFromHotkeyEvent(event({ key: 'F5', code: 'F5' }), 'win32')).toBe('F5')
  })

  it('rejects bare letters but accepts function keys alone', () => {
    expect(acceleratorFromHotkeyEvent(event(), 'win32')).toBeNull()
    expect(acceleratorFromHotkeyEvent(event({ metaKey: true, key: 'Meta', code: 'MetaLeft' }), 'win32')).toBeNull()
  })
})

describe('hotkeyRegistrationError', () => {
  it('explains Windows-reserved Win combinations', () => {
    expect(hotkeyRegistrationError('Super+Shift+S', 'win32')).toContain('Windows 系统保留')
    expect(hotkeyRegistrationError('Control+Shift+X', 'win32')).toContain('可能已被其他程序占用')
    expect(hotkeyRegistrationError('Super+K', 'linux')).toContain('可能已被其他程序占用')
  })
})

describe('formatAccelerator with Super', () => {
  it('renders Win / Super / Command per platform', () => {
    expect(formatAccelerator('Super+X', 'win32')).toBe('Win+X')
    expect(formatAccelerator('Super+X', 'linux')).toBe('Super+X')
    expect(formatAccelerator('Super+X', 'darwin')).toBe('⌘+X')
    expect(formatAccelerator('Control+Super+X', 'win32')).toBe('Ctrl+Win+X')
  })
})
