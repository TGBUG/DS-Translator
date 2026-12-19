export type CaptureMode = 'translate' | 'copy'
/** Which engine produced the recognized text. */
export type OcrSource = 'vision' | 'ocr'

export type SessionStatus = 'preparing' | 'ocr' | 'translating' | 'done' | 'error'

export interface OcrBBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface OcrBlock {
  id: number
  kind: string
  text: string
  /** Normalized 0..1000 coordinates relative to the submitted crop. */
  bbox: OcrBBox
}

export type BlockStatus = 'pending' | 'streaming' | 'done' | 'error'

export interface BlockTranslation {
  text: string
  status: BlockStatus
  error?: string
  ttftMs?: number
  durationMs?: number
  truncated?: boolean
  inputTokens?: number
  outputTokens?: number
}

export interface TranslateSessionSnapshot {
  id: string
  mode: 'translate'
  createdAt: number
  imageDataUrl: string
  imageWidth: number
  imageHeight: number
  sourceLang: string
  targetLang: string
  model: string
  status: SessionStatus
  error?: string
  ocrMs?: number
  /** Engine that produced the text; absent on older sessions/records. */
  ocrSource?: OcrSource
  /** Set when Flash vision failed and the OCR endpoint was used instead. */
  ocrFallbackReason?: string
  firstTokenMs?: number
  translateMs?: number
  totalMs?: number
  blocks: OcrBlock[]
  translations: Record<number, BlockTranslation>
  failed: number
}

export type SessionEvent =
  | {
      sessionId: string
      type: 'reset'
      sourceLang?: string
      targetLang?: string
      model?: string
    }
  | {
      sessionId: string
      type: 'status'
      status: SessionStatus
      error?: string
      totalMs?: number
    }
  | {
      sessionId: string
      type: 'ocr-fallback'
      reason: string
    }
  | {
      sessionId: string
      type: 'ocr-done'
      blocks: OcrBlock[]
      ocrMs: number
      source: OcrSource
      fallbackReason?: string
      imageWidth: number
      imageHeight: number
    }
  | {
      sessionId: string
      type: 'first-token'
      firstTokenMs: number
    }
  | {
      sessionId: string
      type: 'block-delta'
      id: number
      delta: string
    }
  | {
      sessionId: string
      type: 'block-done'
      id: number
      text: string
      ttftMs: number
      durationMs: number
      truncated: boolean
      inputTokens?: number
      outputTokens?: number
    }
  | {
      sessionId: string
      type: 'block-error'
      id: number
      error: string
    }
  | {
      sessionId: string
      type: 'done'
      status: 'done' | 'error'
      translateMs?: number
      totalMs: number
      firstTokenMs?: number
      failed: number
      error?: string
      ocrMs?: number
    }

export interface RunStats {
  id: string
  at: number
  mode: CaptureMode
  ok: boolean
  ocrMs?: number
  ocrSource?: OcrSource
  ocrFallbackReason?: string
  firstTokenMs?: number
  translateMs?: number
  totalMs?: number
  blocks?: number
  failed?: number
  /** Characters read from the screenshot (source text). */
  chars?: number
  /** Characters emitted to the user: translated text for translate, recognized text for copy. */
  outputChars?: number
  /** outputChars per second over the whole run (after selection). */
  charsPerSecond?: number
  imageWidth?: number
  imageHeight?: number
  model?: string
  inputTokens?: number
  outputTokens?: number
  error?: string
}

export interface StatsSummary {
  count: number
  okCount: number
  failCount: number
  translateCount: number
  copyCount: number
  avgOcrMs?: number
  avgFirstTokenMs?: number
  avgTranslateMs?: number
  avgTotalMs?: number
}

export interface StatsPayload {
  runs: RunStats[]
  summary: StatsSummary
}

export type ApiKeyStorage = 'encrypted' | 'plain' | 'none'

export interface SettingsView {
  model: string
  sourceLang: string
  targetLang: string
  translateHotkey: string
  translateHotkeyEnabled: boolean
  copyHotkey: string
  copyHotkeyEnabled: boolean
  autoStart: boolean
  fastOcr: boolean
  hasApiKey: boolean
  /** Whether the persisted key is encrypted by the OS keychain, plaintext, or absent. */
  apiKeyStorage: ApiKeyStorage
  /** Last four characters of the stored API key, when available. */
  apiKeyHint: string
}

export interface SettingsUpdate {
  model: string
  sourceLang: string
  targetLang: string
  translateHotkey: string
  translateHotkeyEnabled: boolean
  copyHotkey: string
  copyHotkeyEnabled: boolean
  /** Optional so old/partial settings payloads keep their current value. */
  autoStart?: boolean
  fastOcr?: boolean
  /** Empty or omitted means "keep the stored key". */
  apiKey?: string
  clearApiKey?: boolean
}

export interface HotkeyState {
  accelerator: string
  enabled: boolean
  registered: boolean
  error?: string
}

export interface HotkeyRuntimeStatus {
  translate: HotkeyState
  copy: HotkeyState
}

export interface AppInfo {
  version: string
  platform: string
  arch: string
  hotkeyStatus: HotkeyRuntimeStatus
  autoStartSupported: boolean
  userDataPath: string
  defaults: {
    model: string
    translateHotkey: string
    copyHotkey: string
    targetLang: string
  }
}

export interface HomeNotice {
  kind: 'info' | 'error'
  message: string
}

export interface OverlayPayload {
  captureId: string
  displayId: number
  mode: CaptureMode
  /** Fast JPEG preview of the full screenshot; the crop for OCR is made in main. */
  dataUrl: string
  /** Physical pixel size of the original screenshot. */
  imageWidth: number
  imageHeight: number
  displayBounds: { x: number; y: number; width: number; height: number }
  scaleFactor: number
}

export interface SelectionRect {
  x: number
  y: number
  width: number
  height: number
}

export interface SelectionPayload {
  captureId: string
  displayId: number
  /** Selection in CSS pixels of the overlay window. */
  rect: SelectionRect
  viewport: { width: number; height: number }
}

export interface SaveSettingsResult {
  ok: boolean
  settings?: SettingsView
  error?: string
  hotkeyStatus?: HotkeyRuntimeStatus
}

export interface StartCaptureResult {
  ok: boolean
  error?: string
}

export interface InlineTranslationResult {
  ok: boolean
  error?: string
  session?: TranslateSessionSnapshot
}
