import { describe, expect, it } from 'vitest'
import {
  applySettingsUpdate,
  defaultStoredSettings,
  normalizeStoredSettings,
  toSettingsView,
  validateDeepSeekConfig,
  validateSettings
} from '../../src/shared/settings'

function withKey(extra: Record<string, unknown> = {}) {
  return {
    ...defaultStoredSettings(),
    apiKey: 'sk-abcdef',
    ...extra
  }
}

describe('normalizeStoredSettings', () => {
  it('fills defaults for empty input', () => {
    expect(normalizeStoredSettings({})).toEqual(defaultStoredSettings())
    expect(normalizeStoredSettings(null)).toEqual(defaultStoredSettings())
  })

  it('accepts the old Glance field names', () => {
    const settings = normalizeStoredSettings({
      fromLang: 'en',
      toLang: 'ja',
      hotkey: 'Alt+K',
      copyHotkey: 'Alt+J',
      hotkeyEnabled: false,
      deepseek: { apiKey: 'sk-old', model: 'deepseek-flash' }
    })
    expect(settings).toMatchObject({
      apiKey: 'sk-old',
      model: 'deepseek-flash',
      sourceLang: 'en',
      targetLang: 'ja',
      translateHotkey: 'Alt+K',
      copyHotkey: 'Alt+J',
      translateHotkeyEnabled: false
    })
  })

  it('migrates the old gpt-4o-mini default and ignores invalid languages', () => {
    const settings = normalizeStoredSettings({
      deepseek: { apiKey: 'sk', model: 'gpt-4o-mini' },
      fromLang: 'xx',
      toLang: 'xx'
    })
    expect(settings.model).toBe('deepseek-flash')
    expect(settings.sourceLang).toBe('auto')
    expect(settings.targetLang).toBe('zh-CHS')
  })

  it('defaults fast vision OCR on and startup on the stored false value', () => {
    const defaults = normalizeStoredSettings({})
    expect(defaults.fastOcr).toBe(true)
    expect(defaults.autoStart).toBe(false)
    const parsed = normalizeStoredSettings({ fastOcr: false, autoStart: true })
    expect(parsed.fastOcr).toBe(false)
    expect(parsed.autoStart).toBe(true)
  })
})

describe('applySettingsUpdate', () => {
  it('keeps the stored key when the field is blank', () => {
    const next = applySettingsUpdate(withKey(), {
      model: 'deepseek-flash',
      sourceLang: 'auto',
      targetLang: 'en',
      translateHotkey: 'Ctrl+Shift+X',
      translateHotkeyEnabled: true,
      copyHotkey: 'Ctrl+Shift+C',
      copyHotkeyEnabled: true
    })
    expect(next.apiKey).toBe('sk-abcdef')
  })

  it('preserves optional fields when an older payload omits them and honours new ones', () => {
    const base = withKey({ autoStart: true, fastOcr: false })
    const partial = applySettingsUpdate(base, {
      model: 'deepseek-flash',
      sourceLang: 'auto',
      targetLang: 'zh-CHS',
      translateHotkey: 'Ctrl+Shift+X',
      translateHotkeyEnabled: true,
      copyHotkey: 'Ctrl+Shift+C',
      copyHotkeyEnabled: true
    })
    expect(partial.autoStart).toBe(true)
    expect(partial.fastOcr).toBe(false)
    const changed = applySettingsUpdate(base, {
      model: 'deepseek-flash',
      sourceLang: 'auto',
      targetLang: 'zh-CHS',
      translateHotkey: 'Ctrl+Shift+X',
      translateHotkeyEnabled: true,
      copyHotkey: 'Ctrl+Shift+C',
      copyHotkeyEnabled: true,
      autoStart: false,
      fastOcr: true
    })
    expect(changed.autoStart).toBe(false)
    expect(changed.fastOcr).toBe(true)
  })

  it('replaces and clears the key', () => {
    const base = withKey()
    expect(
      applySettingsUpdate(base, {
        model: 'deepseek-flash',
        sourceLang: 'auto',
        targetLang: 'zh-CHS',
        translateHotkey: 'Ctrl+Shift+X',
        translateHotkeyEnabled: true,
        copyHotkey: 'Ctrl+Shift+C',
        copyHotkeyEnabled: true,
        apiKey: ' sk-new '
      }).apiKey
    ).toBe('sk-new')
    expect(
      applySettingsUpdate(base, {
        model: 'deepseek-flash',
        sourceLang: 'auto',
        targetLang: 'zh-CHS',
        translateHotkey: 'Ctrl+Shift+X',
        translateHotkeyEnabled: true,
        copyHotkey: 'Ctrl+Shift+C',
        copyHotkeyEnabled: true,
        clearApiKey: true
      }).apiKey
    ).toBe('')
  })
})

describe('validation', () => {
  it('only accepts DeepSeek models', () => {
    expect(validateSettings(withKey({ model: 'gpt-4o-mini' }))).toContain('仅支持 DeepSeek')
    expect(validateSettings(withKey())).toBeNull()
  })

  it('does not block saving because a shortcut is duplicated or occupied', () => {
    const duplicate = withKey({
      translateHotkey: 'Ctrl+Shift+X',
      copyHotkey: 'Ctrl+Shift+X',
      translateHotkeyEnabled: true,
      copyHotkeyEnabled: true
    })
    // Runtime registration reports this per shortcut; the API key and every
    // other setting must still be writable.
    expect(validateSettings(duplicate)).toBeNull()
    expect(validateSettings(withKey({ translateHotkey: '' }))).toBeNull()
  })

  it('requires a key and model before talking to DeepSeek', () => {
    expect(validateDeepSeekConfig({ apiKey: '', model: 'deepseek-flash' })).toContain('API Key')
    expect(validateDeepSeekConfig({ apiKey: 'sk', model: '' })).toContain('模型')
    expect(validateDeepSeekConfig({ apiKey: 'sk', model: 'gpt-4' })).toContain('仅支持 DeepSeek')
    expect(validateDeepSeekConfig({ apiKey: ' sk ', model: 'deepseek-flash' })).toBeNull()
  })
})

describe('toSettingsView', () => {
  it('never exposes the full key', () => {
    const view = toSettingsView(withKey())
    expect(view).not.toHaveProperty('apiKey')
    expect(JSON.stringify(view)).not.toContain('sk-abcdef')
    expect(view.hasApiKey).toBe(true)
    expect(view.apiKeyStorage).toBe('none')
    expect(view.apiKeyHint).toBe('cdef')
    expect(view.fastOcr).toBe(true)
    expect(view.autoStart).toBe(false)
  })
})
