import { describe, expect, it } from 'vitest'
import { clipText, formatAccelerator, formatMs, formatRate, ocrSourceLabel } from '../../src/shared/format'

describe('formatMs', () => {
  it('uses milliseconds below one second and seconds above', () => {
    expect(formatMs(undefined)).toBe('—')
    expect(formatMs(0)).toBe('0ms')
    expect(formatMs(999)).toBe('999ms')
    expect(formatMs(1000)).toBe('1.00s')
    expect(formatMs(1234)).toBe('1.23s')
    expect(formatMs(12345)).toBe('12.3s')
  })
})

describe('formatAccelerator', () => {
  it('renders platform-specific labels', () => {
    expect(formatAccelerator('CommandOrControl+Shift+X', 'win32')).toBe('Ctrl+Shift+X')
    expect(formatAccelerator('CommandOrControl+Shift+X', 'darwin')).toBe('⌘+⇧+X')
    expect(formatAccelerator('Alt+F4', 'linux')).toBe('Alt+F4')
  })
})

describe('formatRate', () => {
  it('renders one decimal and a dash when absent', () => {
    expect(formatRate(undefined)).toBe('—')
    expect(formatRate(123.44)).toBe('123.4')
    expect(formatRate(0)).toBe('0.0')
  })
})

describe('ocrSourceLabel', () => {
  it('distinguishes vision, deliberate OCR, and fallback OCR', () => {
    expect(ocrSourceLabel('vision')).toBe('视觉')
    expect(ocrSourceLabel('ocr')).toBe('OCR')
    expect(ocrSourceLabel('ocr', 'timeout')).toBe('OCR回退')
    expect(ocrSourceLabel(undefined, 'timeout')).toBe('OCR回退')
    expect(ocrSourceLabel(undefined)).toBeUndefined()
  })
})

describe('clipText', () => {
  it('trims and caps long text', () => {
    expect(clipText('  hello  ')).toBe('hello')
    expect(clipText('abcdefghij', 5)).toBe('abcde…')
  })
})
