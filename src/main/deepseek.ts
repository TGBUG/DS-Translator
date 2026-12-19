import { app, net } from 'electron'
import { buildSystemPrompt } from '../shared/prompts'
import { parseBlocks, plainText } from '../shared/ocr-layout'
import { parseVisionBlocks } from '../shared/vision'
import type { OcrBlock, OcrSource } from '../shared/types'
import { validateDeepSeekConfig } from '../shared/settings'
import type { DeepSeekConfig } from '../shared/settings'
import {
  SseDecoder,
  apiErrorMessageFromBody,
  isRetryableStatus,
  ocrCompletionProblem,
  parseChatChunk,
  parseOcrBody
} from '../shared/deepseek-parse'

const DEFAULT_API_BASE = 'https://api.deepseek.com'
const OCR_TIMEOUT_MS = 200_000
// Applied both while waiting for response headers and between stream chunks.
const CHAT_IDLE_TIMEOUT_MS = (() => {
  const raw = process.env.DS_TRANSLATOR_STREAM_IDLE_MS?.trim()
  const parsed = raw ? Number(raw) : NaN
  return !app.isPackaged && Number.isFinite(parsed) && parsed >= 25 ? parsed : 120_000
})()

export type OcrPurpose = 'text_recognition' | 'rich_layout_recognition'

export interface OcrResult {
  id: string
  text: string
  finishReason: string
}

export interface TranslateResult {
  text: string
  ttftMs: number
  durationMs: number
  finishReason: string
  truncated: boolean
  inputTokens?: number
  outputTokens?: number
}

export interface TranslateStreamOptions {
  signal?: AbortSignal
  onDelta?: (delta: string) => void
}

export class DeepSeekError extends Error {
  readonly status?: number
  readonly retryable: boolean
  readonly aborted: boolean

  constructor(
    message: string,
    options: { status?: number; retryable?: boolean; aborted?: boolean } = {}
  ) {
    super(message)
    this.name = 'DeepSeekError'
    this.status = options.status
    this.retryable = options.retryable ?? false
    this.aborted = options.aborted ?? false
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

let cachedFetch: FetchLike | null = null

function getFetch(): FetchLike {
  if (!cachedFetch) {
    cachedFetch = ((input: string, init?: RequestInit) => net.fetch(input, init)) as FetchLike
  }
  return cachedFetch
}

/** Test hook: replace the network layer without changing endpoints. */
export function setFetchForTests(fetchImpl: FetchLike | null): void {
  cachedFetch = fetchImpl
}

/**
 * DeepSeek's OCR endpoint lives under /v1 while chat completions does not.
 * Tests may point this at a local mock server with DS_TRANSLATOR_API_BASE.
 */
export function apiBase(): string {
  // The override exists for the mock-backed E2E suite (unpackaged Electron).
  // A packaged build always talks to the official endpoint.
  const override = process.env.DS_TRANSLATOR_API_BASE?.trim()
  if (override && !app.isPackaged) return override.replace(/\/+$/, '')
  return DEFAULT_API_BASE
}

function combineSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; timeout: AbortSignal } {
  const timeout = AbortSignal.timeout(timeoutMs)
  return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, timeout }
}

function toDeepSeekError(
  error: unknown,
  label: string,
  outer?: AbortSignal,
  timedOut?: boolean | AbortSignal
): DeepSeekError {
  if (error instanceof DeepSeekError) return error
  if (outer?.aborted) {
    return new DeepSeekError(label + '已取消', { retryable: false, aborted: true })
  }
  const didTimeout = typeof timedOut === 'boolean' ? timedOut : timedOut?.aborted === true
  if (didTimeout) {
    return new DeepSeekError(label + '请求超时', { retryable: true })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new DeepSeekError(label + '请求失败: ' + message, { retryable: true })
}

function assertConfig(config: DeepSeekConfig): void {
  const error = validateDeepSeekConfig(config)
  if (error) throw new DeepSeekError(error)
}

export async function recognizeImage(
  png: Uint8Array,
  purpose: OcrPurpose,
  config: DeepSeekConfig,
  signal?: AbortSignal
): Promise<OcrResult> {
  assertConfig(config)
  const form = new FormData()
  // DeepSeek expects purpose before file in the multipart body.
  form.append('purpose', purpose)
  form.append('file', new Blob([png], { type: 'image/png' }), 'capture.png')

  const { signal: combined, timeout } = combineSignal(signal, OCR_TIMEOUT_MS)
  let response: Response
  try {
    response = await getFetch()(apiBase() + '/v1/tools/ocr', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.apiKey.trim() },
      body: form,
      signal: combined
    })
  } catch (error) {
    throw toDeepSeekError(error, 'DeepSeek OCR ', signal, timeout)
  }

  let body: string
  try {
    body = await response.text()
  } catch (error) {
    throw toDeepSeekError(error, '读取 DeepSeek OCR 响应失败: ', signal, timeout)
  }

  if (!response.ok) {
    throw new DeepSeekError(
      'DeepSeek OCR 请求失败 (HTTP ' + response.status + '): ' + apiErrorMessageFromBody(body),
      { status: response.status, retryable: isRetryableStatus(response.status) }
    )
  }

  let parsed: ReturnType<typeof parseOcrBody>
  try {
    parsed = parseOcrBody(body)
  } catch (error) {
    throw new DeepSeekError(error instanceof Error ? error.message : String(error))
  }
  const page = parsed.pages[0]
  return { id: parsed.id, text: page.text, finishReason: page.finishReason }
}


// ── Native image reading (deepseek-flash) ──────────────────────────────────
//
// Flash can read screenshots directly. It is noticeably faster than the OCR
// endpoint and returns usable layout boxes, but layout boxes are not part of
// its contract. Every response is therefore validated; any structural failure
// falls back to the layout OCR endpoint so accuracy never depends on a guess.

const VISION_MODEL = 'deepseek-flash'
const VISION_TIMEOUT_MS = 60_000
const VISION_BLOCKS_PROMPT = [
  'You are a precise OCR engine for screenshots.',
  'Return ONLY valid JSON in this exact shape:',
  '{"blocks":[{"kind":"title|label|text","text":"the exact text","box":[x1,y1,x2,y2]}]}',
  'box coordinates are normalized 0-1000 relative to the full image.',
  'Create one block per visually distinct heading, label, or paragraph. Keep separate labels and values separate.',
  'Preserve the original language, punctuation, and line breaks. Do not translate, explain, or use markdown.'
].join(' ')
const VISION_TEXT_PROMPT =
  'Read the text in this screenshot. Output only the recognized text, preserving line breaks. Do not translate, summarize, or describe the image.'

interface VisionResponse {
  content: string
  finishReason: string
}

function visionError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbortedError(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true ||
    (error instanceof DeepSeekError && error.aborted) ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

async function requestVisionImage(
  png: Uint8Array,
  prompt: string,
  maxTokens: number,
  config: DeepSeekConfig,
  signal?: AbortSignal
): Promise<VisionResponse> {
  assertConfig(config)
  const dataUrl = 'data:image/png;base64,' + Buffer.from(png).toString('base64')
  const { signal: combined, timeout } = combineSignal(signal, VISION_TIMEOUT_MS)
  let response: Response
  try {
    response = await getFetch()(apiBase() + '/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.apiKey.trim(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: VISION_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } }
            ]
          }
        ],
        temperature: 0.1,
        max_tokens: maxTokens,
        thinking: { type: 'disabled' },
        stream: false
      }),
      signal: combined
    })
  } catch (error) {
    throw toDeepSeekError(error, 'DeepSeek 视觉识别', signal, timeout)
  }

  let body: string
  try {
    body = await response.text()
  } catch (error) {
    throw toDeepSeekError(error, '读取 DeepSeek 视觉识别响应失败: ', signal, timeout)
  }
  if (!response.ok) {
    throw new DeepSeekError(
      'DeepSeek 视觉识别请求失败 (HTTP ' +
        response.status +
        '): ' +
        apiErrorMessageFromBody(body),
      { status: response.status, retryable: isRetryableStatus(response.status) }
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new DeepSeekError('DeepSeek 视觉识别返回了无效响应')
  }
  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  const choices = record && Array.isArray(record.choices) ? record.choices : []
  const choice =
    choices[0] && typeof choices[0] === 'object'
      ? (choices[0] as Record<string, unknown>)
      : null
  const message =
    choice && choice.message && typeof choice.message === 'object'
      ? (choice.message as Record<string, unknown>)
      : null
  const content = message && typeof message.content === 'string' ? message.content : ''
  const finishReason =
    choice && typeof choice.finish_reason === 'string' ? choice.finish_reason : ''
  if (!content.trim()) throw new DeepSeekError('DeepSeek 视觉识别没有返回文字')
  return { content, finishReason }
}

function assertOcrComplete(finishReason: string): void {
  const problem = ocrCompletionProblem(finishReason)
  if (!problem) return
  if (problem === 'truncated') {
    throw new DeepSeekError('DeepSeek OCR 输出被截断，请缩小截图选区后重试')
  }
  if (problem === 'missing') {
    throw new DeepSeekError('DeepSeek OCR 没有返回完成状态，请重试')
  }
  throw new DeepSeekError('DeepSeek OCR 未正常完成（' + finishReason + '）')
}

export interface BlocksRecognition {
  blocks: OcrBlock[]
  source: OcrSource
  fallbackReason?: string
}

export interface TextRecognition {
  text: string
  source: OcrSource
  fallbackReason?: string
}

/** Read a screenshot for in-place translation, preferring Flash vision. */
export async function recognizeBlocksForTranslation(
  png: Uint8Array,
  config: DeepSeekConfig,
  signal: AbortSignal | undefined,
  fastOcr: boolean,
  onFallback?: (reason: string) => void
): Promise<BlocksRecognition> {
  let fallbackReason: string | undefined
  if (fastOcr) {
    try {
      const vision = await requestVisionImage(
        png,
        VISION_BLOCKS_PROMPT,
        8192,
        config,
        signal
      )
      if (vision.finishReason === 'stop') {
        const blocks = parseVisionBlocks(vision.content)
        if (blocks) return { blocks, source: 'vision' }
      }
      throw new DeepSeekError('Flash 视觉识别结果不完整')
    } catch (error) {
      if (isAbortedError(error, signal)) throw error
      fallbackReason = visionError(error) || '未知原因'
      console.warn('[ds-translator] Flash vision OCR failed, falling back to OCR:', fallbackReason)
      onFallback?.(fallbackReason)
    }
  }

  const ocr = await recognizeImage(png, 'rich_layout_recognition', config, signal)
  assertOcrComplete(ocr.finishReason)
  const blocks = parseBlocks(ocr.text)
  if (blocks.length === 0) throw new DeepSeekError('DeepSeek OCR 未识别到文字')
  return { blocks, source: 'ocr', fallbackReason }
}

/** Read a screenshot for copy mode, preferring Flash vision. */
export async function recognizeTextForCopy(
  png: Uint8Array,
  config: DeepSeekConfig,
  signal: AbortSignal | undefined,
  fastOcr: boolean,
  onFallback?: (reason: string) => void
): Promise<TextRecognition> {
  let fallbackReason: string | undefined
  if (fastOcr) {
    try {
      const vision = await requestVisionImage(png, VISION_TEXT_PROMPT, 4096, config, signal)
      if (vision.finishReason === 'stop') {
        const text = vision.content.trim()
        if (text) return { text, source: 'vision' }
      }
      throw new DeepSeekError('Flash 视觉识别结果不完整')
    } catch (error) {
      if (isAbortedError(error, signal)) throw error
      fallbackReason = visionError(error) || '未知原因'
      console.warn('[ds-translator] Flash vision OCR failed, falling back to OCR:', fallbackReason)
      onFallback?.(fallbackReason)
    }
  }

  const ocr = await recognizeImage(png, 'text_recognition', config, signal)
  assertOcrComplete(ocr.finishReason)
  const text = plainText(ocr.text).trim()
  if (!text) throw new DeepSeekError('DeepSeek OCR 未识别到文字')
  return { text, source: 'ocr', fallbackReason }
}


export async function translateStream(
  text: string,
  config: DeepSeekConfig,
  sourceLang: string,
  targetLang: string,
  options: TranslateStreamOptions = {}
): Promise<TranslateResult> {
  assertConfig(config)
  const outerSignal = options.signal
  const startedAt = Date.now()
  const requestController = new AbortController()
  let timedOut = false
  let idleTimer: NodeJS.Timeout | null = null
  const armIdleTimer = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      timedOut = true
      requestController.abort()
    }, CHAT_IDLE_TIMEOUT_MS)
    idleTimer.unref?.()
  }
  const onOuterAbort = (): void => requestController.abort()
  if (outerSignal) {
    if (outerSignal.aborted) requestController.abort()
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true })
  }
  armIdleTimer()
  const requestBody = {
    model: config.model.trim(),
    messages: [
      { role: 'system', content: buildSystemPrompt(sourceLang, targetLang) },
      { role: 'user', content: text }
    ],
    temperature: 0.2,
    max_tokens: 8192,
    thinking: { type: 'disabled' },
    stream: true,
    stream_options: { include_usage: true }
  }

  let response: Response
  try {
    response = await getFetch()(apiBase() + '/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.apiKey.trim(),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify(requestBody),
      signal: requestController.signal
    })
  } catch (error) {
    throw toDeepSeekError(error, 'DeepSeek 翻译', outerSignal, timedOut)
  }

  if (!response.ok) {
    let body = ''
    try {
      body = await response.text()
    } catch {
      // keep the status-only message
    }
    throw new DeepSeekError(
      'DeepSeek 请求失败 (HTTP ' + response.status + '): ' + apiErrorMessageFromBody(body),
      { status: response.status, retryable: isRetryableStatus(response.status) }
    )
  }
  if (!response.body) {
    throw new DeepSeekError('DeepSeek 响应没有内容', { retryable: true })
  }
  armIdleTimer()

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const sse = new SseDecoder()
  let content = ''
  let firstTokenAt = 0
  let finishReason = ''
  let usage: { promptTokens?: number; completionTokens?: number } | undefined
  let doneSeen = false
  let streamError: DeepSeekError | null = null

  const handleData = (data: string): void => {
    if (!data.trim()) return
    const chunk = parseChatChunk(data)
    if (!chunk) {
      throw new DeepSeekError('DeepSeek 流式响应格式错误')
    }
    if (chunk.error) throw new DeepSeekError('DeepSeek 流式响应错误: ' + chunk.error)
    if (chunk.content) {
      if (firstTokenAt === 0) firstTokenAt = Date.now()
      content += chunk.content
      options.onDelta?.(chunk.content)
    }
    if (chunk.finishReason) finishReason = chunk.finishReason
    if (chunk.usage) {
      usage = {
        promptTokens: chunk.usage.promptTokens,
        completionTokens: chunk.usage.completionTokens
      }
    }
    if (chunk.done) doneSeen = true
  }

  try {
    while (!doneSeen) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      armIdleTimer()
      for (const data of sse.push(decoder.decode(value, { stream: true }))) {
        handleData(data)
        if (doneSeen) break
      }
    }
    if (!doneSeen) {
      for (const data of sse.finish()) handleData(data)
    }
  } catch (error) {
    if (error instanceof DeepSeekError) streamError = error
    else streamError = toDeepSeekError(error, 'DeepSeek 翻译', outerSignal, timedOut)
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
    try {
      await reader.cancel()
    } catch {
      // the stream may already be closed
    }
  }

  if (streamError) throw streamError
  if (outerSignal?.aborted) throw new DeepSeekError('DeepSeek 翻译已取消', { aborted: true })
  if (timedOut) {
    throw new DeepSeekError('DeepSeek 翻译请求超时（长时间没有收到数据）', { retryable: true })
  }
  const durationMs = Date.now() - startedAt
  if (finishReason && finishReason !== 'stop' && finishReason !== 'length') {
    throw new DeepSeekError('DeepSeek 翻译未正常完成（' + finishReason + '）')
  }
  if (!content) throw new DeepSeekError('DeepSeek 返回了空翻译')
  if (!doneSeen && !finishReason) {
    throw new DeepSeekError('DeepSeek 流式响应提前结束', { retryable: true })
  }
  return {
    text: content,
    ttftMs: firstTokenAt ? firstTokenAt - startedAt : durationMs,
    durationMs,
    finishReason,
    truncated: finishReason === 'length',
    inputTokens: usage?.promptTokens,
    outputTokens: usage?.completionTokens
  }
}