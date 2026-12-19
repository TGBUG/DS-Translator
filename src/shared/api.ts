import type {
  AppInfo,
  CaptureMode,
  HomeNotice,
  InlineTranslationResult,
  OverlayPayload,
  SaveSettingsResult,
  SelectionPayload,
  SessionEvent,
  SettingsUpdate,
  SettingsView,
  StartCaptureResult,
  StatsPayload,
  TranslateSessionSnapshot
} from './types'

export interface DsTranslatorApi {
  getSettings(): Promise<SettingsView>
  saveSettings(update: SettingsUpdate): Promise<SaveSettingsResult>
  getAppInfo(): Promise<AppInfo>
  getStats(): Promise<StatsPayload>
  clearStats(): Promise<void>
  takeHomeNotice(): Promise<HomeNotice | null>
  onHomeNotice(callback: () => void): number
  offHomeNotice(subscriptionId: number): void
  onHomeFlush(callback: () => void): number
  offHomeFlush(subscriptionId: number): void
  homeFlushDone(): void
  setHotkeysSuspended(suspended: boolean): Promise<void>

  startCapture(mode: CaptureMode): Promise<StartCaptureResult>
  quit(): Promise<void>
  copyText(text: string): Promise<void>

  getOverlayPayload(captureId: string, displayId: number): Promise<OverlayPayload | null>
  overlayReady(captureId: string, displayId: number): void
  selectCapture(payload: SelectionPayload): void
  startInlineTranslation(payload: SelectionPayload): Promise<InlineTranslationResult>
  cancelCapture(captureId: string): void

  getSession(sessionId: string): Promise<TranslateSessionSnapshot | null>
  resultReady(sessionId: string): void
  retrySession(sessionId: string): Promise<StartCaptureResult>
  onSessionEvent(callback: (event: SessionEvent) => void): number
  offSessionEvent(subscriptionId: number): void
}
