import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  BlockTranslation,
  OcrBlock,
  OcrSource,
  SessionEvent,
  SessionStatus,
  TranslateSessionSnapshot
} from '@shared/types'

export interface TranslationSessionView {
  session: TranslateSessionSnapshot
  status: SessionStatus
  blocks: OcrBlock[]
  translations: Record<number, BlockTranslation>
  ocrMs: number | undefined
  ocrSource: OcrSource | undefined
  ocrFallbackReason: string | undefined
  firstTokenMs: number | undefined
  translateMs: number | undefined
  totalMs: number | undefined
  failed: number
  error: string | undefined
  actionError: string | undefined
  retrying: boolean
  allTranslation: string
  hasBlocks: boolean
  busy: boolean
  fatal: boolean
  truncatedCount: number
  retryable: boolean
  stageClass: string
  stageLabel: string
  setActionError: (value: string | undefined) => void
  retry: () => Promise<void>
}

function stageLabelFor(
  status: SessionStatus,
  failed: number,
  truncatedCount: number
): string {
  if (status === 'preparing') return '准备中'
  if (status === 'ocr') return '识别文字中'
  if (status === 'translating') return '翻译中'
  if (status === 'done') {
    if (failed > 0) return '部分失败'
    if (truncatedCount > 0) return '部分截断'
    return '完成'
  }
  return '失败'
}

/**
 * Live state of one inline translation session. The session has already been
 * created by the main process; events arrive as each OCR/translate step lands.
 */
export function useTranslationSession(
  sessionId: string,
  initial: TranslateSessionSnapshot
): TranslationSessionView {
  const [session, setSession] = useState(initial)
  const [status, setStatus] = useState<SessionStatus>(initial.status)
  const [blocks, setBlocks] = useState<OcrBlock[]>(initial.blocks)
  const [translations, setTranslations] = useState<Record<number, BlockTranslation>>(
    initial.translations
  )
  const [ocrMs, setOcrMs] = useState<number | undefined>(initial.ocrMs)
  const [ocrSource, setOcrSource] = useState<OcrSource | undefined>(initial.ocrSource)
  const [ocrFallbackReason, setOcrFallbackReason] = useState<string | undefined>(
    initial.ocrFallbackReason
  )
  const [firstTokenMs, setFirstTokenMs] = useState<number | undefined>(initial.firstTokenMs)
  const [translateMs, setTranslateMs] = useState<number | undefined>(initial.translateMs)
  const [totalMs, setTotalMs] = useState<number | undefined>(initial.totalMs)
  const [failed, setFailed] = useState(initial.failed)
  const [error, setError] = useState<string | undefined>(initial.error)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [retrying, setRetrying] = useState(false)

  const handleEvent = useCallback(
    (event: SessionEvent): void => {
      if (event.sessionId !== sessionId) return
      switch (event.type) {
        case 'reset': {
          setSession((previous) => ({
            ...previous,
            sourceLang: event.sourceLang ?? previous.sourceLang,
            targetLang: event.targetLang ?? previous.targetLang,
            model: event.model ?? previous.model
          }))
          setStatus('preparing')
          setBlocks([])
          setTranslations({})
          setOcrMs(undefined)
          setOcrSource(undefined)
          setOcrFallbackReason(undefined)
          setFirstTokenMs(undefined)
          setTranslateMs(undefined)
          setTotalMs(undefined)
          setFailed(0)
          setError(undefined)
          setActionError(undefined)
          break
        }
        case 'status': {
          setStatus(event.status)
          if (event.error) setError(event.error)
          break
        }
        case 'ocr-fallback': {
          // Vision failed; the OCR endpoint is now being tried. Surface this while
          // the fallback request is still in flight.
          setOcrFallbackReason(event.reason)
          break
        }
        case 'ocr-done': {
          setBlocks(event.blocks)
          const pending: Record<number, BlockTranslation> = {}
          for (const block of event.blocks) pending[block.id] = { text: '', status: 'pending' }
          setTranslations(pending)
          setOcrMs(event.ocrMs)
          setOcrSource(event.source)
          setOcrFallbackReason(event.fallbackReason)
          setFailed(0)
          break
        }
        case 'first-token': {
          setFirstTokenMs(event.firstTokenMs)
          break
        }
        case 'block-delta': {
          setTranslations((previous) => {
            const current = previous[event.id] ?? { text: '', status: 'pending' as const }
            return {
              ...previous,
              [event.id]: {
                ...current,
                status: current.status === 'error' ? 'error' : 'streaming',
                text: current.text + event.delta
              }
            }
          })
          break
        }
        case 'block-done': {
          setTranslations((previous) => {
            const current = previous[event.id] ?? { text: '', status: 'streaming' as const }
            return {
              ...previous,
              [event.id]: {
                ...current,
                text: event.text,
                status: 'done',
                error: undefined,
                ttftMs: event.ttftMs,
                durationMs: event.durationMs,
                truncated: event.truncated,
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens
              }
            }
          })
          break
        }
        case 'block-error': {
          setTranslations((previous) => {
            const current = previous[event.id] ?? { text: '', status: 'pending' as const }
            return {
              ...previous,
              [event.id]: { ...current, status: 'error', error: event.error }
            }
          })
          break
        }
        case 'done': {
          setStatus(event.status)
          if (event.translateMs !== undefined) setTranslateMs(event.translateMs)
          setTotalMs(event.totalMs)
          if (event.firstTokenMs !== undefined) setFirstTokenMs(event.firstTokenMs)
          if (event.ocrMs !== undefined) setOcrMs(event.ocrMs)
          setFailed(event.failed)
          if (event.error) setError(event.error)
          else if (event.status === 'error') setError('翻译失败')
          break
        }
        default:
          break
      }
    },
    [sessionId]
  )

  useEffect(() => {
    const subscription = window.api.onSessionEvent(handleEvent)
    // Subscribe first, then ask main to start. This is exactly the old result
    // window handshake and avoids losing the first OCR event on a fast network.
    if (initial.status === 'preparing') window.api.resultReady(sessionId)
    return () => {
      window.api.offSessionEvent(subscription)
    }
  }, [sessionId, handleEvent, initial.status])

  const allTranslation = useMemo(
    () =>
      blocks
        .map((block) => translations[block.id]?.text ?? '')
        .filter((text) => text.trim().length > 0)
        .join('\n'),
    [blocks, translations]
  )

  const retry = useCallback(async (): Promise<void> => {
    if (retrying) return
    setRetrying(true)
    setActionError(undefined)
    try {
      const result = await window.api.retrySession(sessionId)
      if (!result.ok) setActionError(result.error ?? '重试失败')
    } catch (reason) {
      setActionError('重试失败：' + (reason instanceof Error ? reason.message : String(reason)))
    } finally {
      setRetrying(false)
    }
  }, [retrying, sessionId])

  const hasBlocks = blocks.length > 0
  const busy = status === 'preparing' || status === 'ocr' || status === 'translating'
  const fatal = status === 'error' && !hasBlocks
  const truncatedCount =
    status === 'done' ? Object.values(translations).filter((item) => item.truncated).length : 0
  const retryable = status === 'error' || failed > 0 || truncatedCount > 0
  const stageClass = status === 'done' && (failed > 0 || truncatedCount > 0) ? 'partial' : status

  return {
    session,
    status,
    blocks,
    translations,
    ocrMs,
    ocrSource,
    ocrFallbackReason,
    firstTokenMs,
    translateMs,
    totalMs,
    failed,
    error,
    actionError,
    retrying,
    allTranslation,
    hasBlocks,
    busy,
    fatal,
    truncatedCount,
    retryable,
    stageClass,
    stageLabel: stageLabelFor(status, failed, truncatedCount),
    setActionError,
    retry
  }
}
