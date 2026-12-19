export interface LanguageOption {
  code: string
  label: string
  /** Name used inside the English translation prompt. */
  promptName: string
}

export const LANGUAGES: LanguageOption[] = [
  { code: 'auto', label: '自动检测', promptName: 'auto-detect' },
  { code: 'zh-CHS', label: '简体中文', promptName: 'Simplified Chinese' },
  { code: 'zh-CHT', label: '繁体中文', promptName: 'Traditional Chinese' },
  { code: 'en', label: 'English', promptName: 'English' },
  { code: 'ja', label: '日本語', promptName: 'Japanese' },
  { code: 'ko', label: '한국어', promptName: 'Korean' },
  { code: 'fr', label: 'Français', promptName: 'French' },
  { code: 'de', label: 'Deutsch', promptName: 'German' },
  { code: 'ru', label: 'Русский', promptName: 'Russian' },
  { code: 'es', label: 'Español', promptName: 'Spanish' },
  { code: 'pt', label: 'Português', promptName: 'Portuguese' },
  { code: 'it', label: 'Italiano', promptName: 'Italian' },
  { code: 'vi', label: 'Tiếng Việt', promptName: 'Vietnamese' },
  { code: 'th', label: 'ไทย', promptName: 'Thai' },
  { code: 'ar', label: 'العربية', promptName: 'Arabic' }
]

export const SOURCE_LANGUAGES = LANGUAGES
export const TARGET_LANGUAGES = LANGUAGES.filter((language) => language.code !== 'auto')

export function languageLabel(code: string): string {
  return LANGUAGES.find((language) => language.code === code)?.label ?? code
}

export function languagePromptName(code: string): string {
  return LANGUAGES.find((language) => language.code === code)?.promptName ?? code
}

export function isKnownLanguage(code: string, allowAuto: boolean): boolean {
  if (allowAuto && code === 'auto') return true
  return TARGET_LANGUAGES.some((language) => language.code === code)
}
