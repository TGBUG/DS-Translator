import type { ApiKeyStorage, SettingsUpdate, SettingsView } from './types'
import { TARGET_LANGUAGES, isKnownLanguage } from './languages'

export interface DeepSeekConfig {
  apiKey: string
  model: string
}

export const DEFAULT_MODEL = 'deepseek-flash'
export const DEFAULT_TRANSLATE_HOTKEY = 'CommandOrControl+Shift+X'
export const DEFAULT_COPY_HOTKEY = 'CommandOrControl+Shift+C'
export const DEFAULT_SOURCE_LANG = 'auto'
export const DEFAULT_TARGET_LANG = 'zh-CHS'
export const DEFAULT_AUTO_START = false
export const DEFAULT_FAST_OCR = true

export interface StoredSettings {
  apiKey: string
  model: string
  sourceLang: string
  targetLang: string
  translateHotkey: string
  translateHotkeyEnabled: boolean
  copyHotkey: string
  copyHotkeyEnabled: boolean
  autoStart: boolean
  fastOcr: boolean
}

export function defaultStoredSettings(): StoredSettings {
  return {
    apiKey: '',
    model: DEFAULT_MODEL,
    sourceLang: DEFAULT_SOURCE_LANG,
    targetLang: DEFAULT_TARGET_LANG,
    translateHotkey: DEFAULT_TRANSLATE_HOTKEY,
    translateHotkeyEnabled: true,
    copyHotkey: DEFAULT_COPY_HOTKEY,
    copyHotkeyEnabled: true,
    autoStart: DEFAULT_AUTO_START,
    fastOcr: DEFAULT_FAST_OCR
  }
}

/** Missing fields fall back to defaults; invalid values are replaced, not trusted. */
export function normalizeStoredSettings(raw: unknown): StoredSettings {
  const defaults = defaultStoredSettings()
  if (!raw || typeof raw !== 'object') return defaults
  const input = raw as Record<string, unknown>

  // Accept a few aliases from the old Glance settings shape so a hand-written
  // import works without a dedicated migration screen.
  const deepseek =
    input.deepseek && typeof input.deepseek === 'object'
      ? (input.deepseek as Record<string, unknown>)
      : input

  const model =
    typeof deepseek.model === 'string' && deepseek.model.trim() ? deepseek.model.trim() : defaults.model
  const apiKey =
    typeof deepseek.apiKey === 'string'
      ? deepseek.apiKey
      : typeof input.apiKey === 'string'
        ? input.apiKey
        : ''
  const sourceLang =
    typeof input.sourceLang === 'string' && isKnownLanguage(input.sourceLang, true)
      ? input.sourceLang
      : typeof input.fromLang === 'string' && isKnownLanguage(input.fromLang, true)
        ? input.fromLang
        : defaults.sourceLang
  const targetLang =
    typeof input.targetLang === 'string' && isKnownLanguage(input.targetLang, false)
      ? input.targetLang
      : typeof input.toLang === 'string' && isKnownLanguage(input.toLang, false)
        ? input.toLang
        : defaults.targetLang
  const translateHotkey =
    typeof (input.translateHotkey ?? input.hotkey) === 'string' && String(input.translateHotkey ?? input.hotkey).trim()
      ? String(input.translateHotkey ?? input.hotkey).trim()
      : defaults.translateHotkey
  const copyHotkey =
    typeof input.copyHotkey === 'string' && input.copyHotkey.trim()
      ? input.copyHotkey.trim()
      : defaults.copyHotkey

  return {
    apiKey,
    model: model === 'gpt-4o-mini' ? DEFAULT_MODEL : model,
    sourceLang,
    targetLang,
    translateHotkey,
    translateHotkeyEnabled:
      typeof input.translateHotkeyEnabled === 'boolean'
        ? input.translateHotkeyEnabled
        : typeof input.hotkeyEnabled === 'boolean'
          ? input.hotkeyEnabled
          : defaults.translateHotkeyEnabled,
    copyHotkey,
    copyHotkeyEnabled:
      typeof input.copyHotkeyEnabled === 'boolean' ? input.copyHotkeyEnabled : defaults.copyHotkeyEnabled,
    autoStart: typeof input.autoStart === 'boolean' ? input.autoStart : defaults.autoStart,
    fastOcr: typeof input.fastOcr === 'boolean' ? input.fastOcr : defaults.fastOcr
  }
}

export function toSettingsView(
  settings: StoredSettings,
  apiKeyStorage: ApiKeyStorage = 'none'
): SettingsView {
  const key = settings.apiKey.trim()
  return {
    model: settings.model,
    sourceLang: settings.sourceLang,
    targetLang: settings.targetLang,
    translateHotkey: settings.translateHotkey,
    translateHotkeyEnabled: settings.translateHotkeyEnabled,
    copyHotkey: settings.copyHotkey,
    copyHotkeyEnabled: settings.copyHotkeyEnabled,
    autoStart: settings.autoStart,
    fastOcr: settings.fastOcr,
    hasApiKey: key.length > 0,
    apiKeyStorage,
    apiKeyHint: key.length >= 4 ? key.slice(-4) : key ? '••••' : ''
  }
}

export function applySettingsUpdate(current: StoredSettings, update: SettingsUpdate): StoredSettings {
  const next: StoredSettings = {
    ...current,
    model: update.model.trim(),
    sourceLang: update.sourceLang,
    targetLang: update.targetLang,
    translateHotkey: update.translateHotkey.trim(),
    translateHotkeyEnabled: update.translateHotkeyEnabled,
    copyHotkey: update.copyHotkey.trim(),
    copyHotkeyEnabled: update.copyHotkeyEnabled,
    autoStart: typeof update.autoStart === 'boolean' ? update.autoStart : current.autoStart,
    fastOcr: typeof update.fastOcr === 'boolean' ? update.fastOcr : current.fastOcr
  }
  if (update.clearApiKey) {
    next.apiKey = ''
  } else if (typeof update.apiKey === 'string' && update.apiKey.trim()) {
    next.apiKey = update.apiKey.trim()
  }
  return next
}

/**
 * Validates the fields that must be usable to persist settings. Shortcut
 * registration is validated separately, because occupancy can change at any
 * time and must not block saving everything else.
 */
export function validateSettings(settings: StoredSettings): string | null {
  if (!settings.model) return '请填写 DeepSeek 模型（如 deepseek-flash）'
  if (!settings.model.startsWith('deepseek')) {
    return '此版本仅支持 DeepSeek 官方模型，当前模型为「' + settings.model + '」；请改为 deepseek-flash 或 deepseek-v4-pro'
  }
  if (!isKnownLanguage(settings.sourceLang, true)) return '源语言无效'
  if (!isKnownLanguage(settings.targetLang, false)) {
    return '目标语言无效，可选：' + TARGET_LANGUAGES.map((language) => language.label).join('、')
  }
  // Hotkeys are not validated here on purpose. A shortcut can be occupied by
  // another program at any time, and failing that must never prevent the API
  // key, model or languages from being saved. Registration reports its own
  // per-shortcut status after saving.
  return null
}

/** Returns a user-facing error, or null when the config can be sent to DeepSeek. */
export function validateDeepSeekConfig(config: DeepSeekConfig): string | null {
  if (!config.apiKey.trim()) return '请先在设置中配置 DeepSeek API Key'
  const model = config.model.trim()
  if (!model) return '请先在设置中填写 DeepSeek 模型（如 deepseek-flash）'
  if (!model.startsWith('deepseek')) {
    return '此版本仅支持 DeepSeek 官方模型，当前模型为「' + model + '」；请改为 deepseek-flash 或 deepseek-v4-pro'
  }
  return null
}
