import { randomUUID } from 'node:crypto'
import type {
  BlockTranslation,
  OcrBlock,
  OcrSource,
  RunStats,
  SessionEvent,
  TranslateSessionSnapshot
} from '../shared/types'
import type { StoredSettings } from '../shared/settings'
import { computeCharsPerSecond } from '../shared/stats'
import { DeepSeekError, recognizeBlocksForTranslation, translateStream } from './deepseek'
import type { TranslateResult } from './deepseek'

const CONCURRENCY = 4
const MAX_RETAINED_SESSIONS = 3

interface InternalSession {
  id: string
  createdAt: number
  png: Buffer
  imageDataUrl: string
  width: number
  height: number
  settings: StoredSettings
  status: TranslateSessionSnapshot['status']
  error?: string
  ocrMs?: number
  ocrSource?: OcrSource
  ocrFallbackReason?: string
  firstTokenMs?: number
  translateMs?: number
  totalMs?: number
  blocks: OcrBlock[]
  translations: Map<number, BlockTranslation>
  failed: number
  running: boolean
  abort: AbortController | null
}

export interface SessionContext {
  settings: StoredSettings
  emit: (event: SessionEvent) => void
  onFinished: (run: RunStats) => void
}

export interface CreateSessionInput {
  png: Uint8Array
  imageDataUrl: string
  width: number
  height: number
  settings: StoredSettings
}

function createPendingTranslation(): BlockTranslation {
  return { text: '', status: 'pending' }
}

function snapshot(session: InternalSession): TranslateSessionSnapshot {
  const translations: Record<number, BlockTranslation> = {}
  for (const [id, state] of session.translations) translations[id] = { ...state }
  return {
    id: session.id,
    mode: 'translate',
    createdAt: session.createdAt,
    imageDataUrl: session.imageDataUrl,
    imageWidth: session.width,
    imageHeight: session.height,
    sourceLang: session.settings.sourceLang,
    targetLang: session.settings.targetLang,
    model: session.settings.model,
    status: session.status,
    error: session.error,
    ocrMs: session.ocrMs,
    ocrSource: session.ocrSource,
    ocrFallbackReason: session.ocrFallbackReason,
    firstTokenMs: session.firstTokenMs,
    translateMs: session.translateMs,
    totalMs: session.totalMs,
    blocks: session.blocks.map((block) => ({ ...block, bbox: { ...block.bbox } })),
    translations,
    failed: session.failed
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof DeepSeekError) return error.message
  if (error instanceof Error) return error.message
  return String(error)
}

function isAbort(error: unknown): boolean {
  if (error instanceof DeepSeekError && error.aborted) return true
  return error instanceof Error && error.name === 'AbortError'
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

export class SessionManager {
  private sessions = new Map<string, InternalSession>()

  create(input: CreateSessionInput): TranslateSessionSnapshot {
    const session: InternalSession = {
      id: randomUUID(),
      createdAt: Date.now(),
      png: Buffer.from(input.png),
      imageDataUrl: input.imageDataUrl,
      width: input.width,
      height: input.height,
      settings: { ...input.settings },
      status: 'preparing',
      blocks: [],
      translations: new Map(),
      failed: 0,
      running: false,
      abort: null
    }
    this.sessions.set(session.id, session)
    this.prune()
    return snapshot(session)
  }

  getSnapshot(id: string): TranslateSessionSnapshot | null {
    const session = this.sessions.get(id)
    return session ? snapshot(session) : null
  }

  /** Idempotent: the result renderer may announce itself more than once. */
  start(id: string, context: SessionContext): boolean {
    const session = this.sessions.get(id)
    if (!session || session.running || session.status !== 'preparing') return false
    this.run(session, context)
    return true
  }

  retry(id: string, context: SessionContext): boolean {
    const session = this.sessions.get(id)
    if (!session || session.running) return false
    session.settings = { ...context.settings }
    session.createdAt = Date.now()
    session.status = 'preparing'
    session.error = undefined
    session.ocrMs = undefined
    session.ocrSource = undefined
    session.ocrFallbackReason = undefined
    session.firstTokenMs = undefined
    session.translateMs = undefined
    session.totalMs = undefined
    session.blocks = []
    session.translations = new Map()
    session.failed = 0
    this.emitTo(context, {
      sessionId: session.id,
      type: 'reset',
      sourceLang: session.settings.sourceLang,
      targetLang: session.settings.targetLang,
      model: session.settings.model
    })
    this.run(session, context)
    return true
  }

  cancel(id: string): void {
    const session = this.sessions.get(id)
    session?.abort?.abort()
  }

  cancelAll(): void {
    for (const session of this.sessions.values()) session.abort?.abort()
  }

  /** Abort and drop a session immediately (used when its result window closes). */
  discard(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    session.abort?.abort()
    this.sessions.delete(id)
  }

  private prune(): void {
    if (this.sessions.size <= MAX_RETAINED_SESSIONS) return
    for (const [id, session] of this.sessions) {
      if (this.sessions.size <= MAX_RETAINED_SESSIONS) break
      if (!session.running) this.sessions.delete(id)
    }
  }

  private run(session: InternalSession, context: SessionContext): void {
    session.running = true
    const controller = new AbortController()
    session.abort = controller
    void this.execute(session, controller.signal, context).finally(() => {
      if (session.abort === controller) session.abort = null
      session.running = false
    })
  }

  private emitTo(context: SessionContext, event: SessionEvent): void {
    try {
      context.emit(event)
    } catch {
      // The result window may have been closed between checks.
    }
  }

  private record(context: SessionContext, run: RunStats): void {
    try {
      context.onFinished(run)
    } catch (error) {
      console.error('[ds-translator] failed to record stats:', error)
    }
  }

  private async execute(
    session: InternalSession,
    signal: AbortSignal,
    context: SessionContext
  ): Promise<void> {
    const settings = { ...session.settings }
    const config = { apiKey: settings.apiKey, model: settings.model }
    const emit = (event: SessionEvent): void => {
      if (!signal.aborted) this.emitTo(context, event)
    }

    try {
      session.status = 'ocr'
      emit({ sessionId: session.id, type: 'status', status: 'ocr' })

      const ocrStartedAt = Date.now()
      const recognition = await recognizeBlocksForTranslation(
        session.png,
        config,
        signal,
        settings.fastOcr,
        (reason) => {
          session.ocrFallbackReason = reason
          emit({ sessionId: session.id, type: 'ocr-fallback', reason })
        }
      )
      if (signal.aborted) return
      session.ocrMs = Date.now() - ocrStartedAt
      session.ocrSource = recognition.source
      if (recognition.fallbackReason) session.ocrFallbackReason = recognition.fallbackReason
      const blocks = recognition.blocks

      session.blocks = blocks
      session.translations = new Map(blocks.map((block) => [block.id, createPendingTranslation()]))
      emit({
        sessionId: session.id,
        type: 'ocr-done',
        blocks,
        ocrMs: session.ocrMs,
        source: recognition.source,
        fallbackReason: session.ocrFallbackReason,
        imageWidth: session.width,
        imageHeight: session.height
      })

      session.status = 'translating'
      emit({ sessionId: session.id, type: 'status', status: 'translating' })
      const translateStartedAt = Date.now()
      let nextIndex = 0
      const worker = async (): Promise<void> => {
        while (!signal.aborted) {
          const index = nextIndex
          nextIndex += 1
          if (index >= blocks.length) return
          await this.translateBlock(session, blocks[index], translateStartedAt, config, settings, signal, emit)
        }
      }
      const workers = Array.from({ length: Math.min(CONCURRENCY, blocks.length) }, () => worker())
      await Promise.all(workers)
      if (signal.aborted) return

      session.translateMs = Date.now() - translateStartedAt
      session.totalMs = Date.now() - session.createdAt
      const states = [...session.translations.values()]
      session.failed = states.filter((state) => state.status === 'error').length
      const allFailed = session.failed === blocks.length
      session.status = allFailed ? 'error' : 'done'
      if (allFailed) session.error = states.find((state) => state.error)?.error ?? '翻译失败'

      emit({
        sessionId: session.id,
        type: 'done',
        status: session.status,
        translateMs: session.translateMs,
        totalMs: session.totalMs,
        firstTokenMs: session.firstTokenMs,
        failed: session.failed,
        error: session.error,
        ocrMs: session.ocrMs
      })
      this.record(
        context,
        this.buildRun(
          session,
          session.status === 'done' && session.failed === 0,
          session.status === 'error' ? session.error : undefined
        )
      )
    } catch (error) {
      if (signal.aborted || isAbort(error)) return
      const message = errorMessage(error)
      session.status = 'error'
      session.error = message
      session.totalMs = Date.now() - session.createdAt
      emit({
        sessionId: session.id,
        type: 'done',
        status: 'error',
        translateMs: session.translateMs,
        totalMs: session.totalMs,
        firstTokenMs: session.firstTokenMs,
        failed: session.failed,
        error: message,
        ocrMs: session.ocrMs
      })
      this.record(context, this.buildRun(session, false, message))
    }
  }

  private async translateBlock(
    session: InternalSession,
    block: OcrBlock,
    translateStartedAt: number,
    config: { apiKey: string; model: string },
    settings: StoredSettings,
    signal: AbortSignal,
    emit: (event: SessionEvent) => void
  ): Promise<void> {
    const state = session.translations.get(block.id)!
    let receivedAny = false
    let result: TranslateResult | null = null
    let lastError: unknown = null

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await translateStream(
          block.text,
          config,
          settings.sourceLang,
          settings.targetLang,
          {
            signal,
            onDelta: (delta) => {
              if (signal.aborted) return
              if (!receivedAny) {
                receivedAny = true
                const now = Date.now()
                state.status = 'streaming'
                state.ttftMs = now - translateStartedAt
                if (session.firstTokenMs === undefined) {
                  session.firstTokenMs = state.ttftMs
                  emit({ sessionId: session.id, type: 'first-token', firstTokenMs: state.ttftMs })
                }
              }
              state.text += delta
              emit({ sessionId: session.id, type: 'block-delta', id: block.id, delta })
            }
          }
        )
        lastError = null
        break
      } catch (error) {
        lastError = error
        if (signal.aborted || isAbort(error)) return
        const retryable =
          attempt === 0 && !receivedAny && error instanceof DeepSeekError && error.retryable
        if (!retryable) break
        await sleep(500 + Math.floor(Math.random() * 250), signal)
        if (signal.aborted) return
      }
    }

    if (signal.aborted) return
    if (!result) {
      const message = errorMessage(lastError)
      state.status = 'error'
      state.error = message
      emit({ sessionId: session.id, type: 'block-error', id: block.id, error: message })
      return
    }

    const finalText = result.text.trim()
    if (!finalText) {
      state.status = 'error'
      state.error = 'DeepSeek 返回了空翻译'
      emit({ sessionId: session.id, type: 'block-error', id: block.id, error: state.error })
      return
    }
    state.text = finalText
    state.status = 'done'
    state.error = undefined
    state.durationMs = result.durationMs
    state.truncated = result.truncated
    state.inputTokens = result.inputTokens
    state.outputTokens = result.outputTokens
    if (state.ttftMs === undefined) state.ttftMs = result.ttftMs
    emit({
      sessionId: session.id,
      type: 'block-done',
      id: block.id,
      text: finalText,
      ttftMs: state.ttftMs,
      durationMs: result.durationMs,
      truncated: result.truncated,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens
    })
  }

  private buildRun(session: InternalSession, ok: boolean, fatalError?: string): RunStats {
    const states = [...session.translations.values()]
    let inputTokens: number | undefined
    let outputTokens: number | undefined
    let outputChars = 0
    for (const state of states) {
      if (state.inputTokens !== undefined) inputTokens = (inputTokens ?? 0) + state.inputTokens
      if (state.outputTokens !== undefined) outputTokens = (outputTokens ?? 0) + state.outputTokens
      outputChars += state.text.length
    }
    let error = fatalError
    if (!error && session.failed > 0) {
      const firstFailure = states.find((state) => state.status === 'error')?.error
      error =
        '部分翻译失败（' +
        session.failed +
        '/' +
        session.blocks.length +
        '）' +
        (firstFailure ? '：' + firstFailure : '')
    }
    return {
      // Each attempt gets its own row: a retried session must not collide with
      // the failed attempt still present in the stats table.
      id: randomUUID(),
      at: Date.now(),
      mode: 'translate',
      ok,
      ocrMs: session.ocrMs,
      ocrSource: session.ocrSource,
      ocrFallbackReason: session.ocrFallbackReason,
      firstTokenMs: session.firstTokenMs,
      translateMs: session.translateMs,
      totalMs: session.totalMs,
      blocks: session.blocks.length,
      failed: session.failed,
      chars: session.blocks.reduce((sum, block) => sum + block.text.length, 0),
      outputChars,
      charsPerSecond: outputChars > 0 ? computeCharsPerSecond(outputChars, session.totalMs) : undefined,
      imageWidth: session.width,
      imageHeight: session.height,
      model: session.settings.model,
      inputTokens,
      outputTokens,
      error
    }
  }
}

