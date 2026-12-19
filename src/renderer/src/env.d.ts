import type { DsTranslatorApi } from '@shared/api'

declare global {
  interface Window {
    api: DsTranslatorApi
  }
}

export {}
