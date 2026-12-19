import { clipText } from './format'

export interface OcrPage {
  index?: number
  text: string
  finishReason: string
}

export interface OcrBody {
  id: string
  pages: OcrPage[]
}

export type OcrCompletionProblem = 'missing' | 'truncated' | 'incomplete'

/** The OCR endpoint's output is only complete when it explicitly ended with stop. */
export function ocrCompletionProblem(finishReason: string): OcrCompletionProblem | null {
  const reason = finishReason.trim()
  if (reason === 'stop') return null
  if (reason === 'length') return 'truncated'
  if (!reason) return 'missing'
  return 'incomplete'
}

export function describeApiError(error: unknown): string {
  if (typeof error === 'string') return clipText(error)
  if (!error || typeof error !== 'object') return '未知错误'
  const record = error as Record<string, unknown>
  const parts: string[] = []
  if (typeof record.message === 'string' && record.message.trim()) parts.push(record.message.trim())
  if (typeof record.code === 'string' && record.code.trim()) parts.push('code=' + record.code.trim())
  if (typeof record.type === 'string' && record.type.trim()) parts.push('type=' + record.type.trim())
  return parts.length > 0 ? parts.join('; ') : '未知错误'
}

/** Extract a readable message from an error response body. */
export function apiErrorMessageFromBody(body: string): string {
  const trimmed = body.trim()
  if (!trimmed) return '响应为空'
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      if (record.error) return describeApiError(record.error)
      if (typeof record.message === 'string') return record.message
    }
  } catch {
    // not JSON — fall through
  }
  return clipText(trimmed)
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500
}

export function parseOcrBody(body: string): OcrBody {
  let parsed: unknown
  try {
    parsed = JSON.parse(body.trim())
  } catch (error) {
    throw new Error('DeepSeek OCR 响应解析失败: ' + (error instanceof Error ? error.message : String(error)))
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('DeepSeek OCR 响应解析失败: 返回内容不是对象')
  }
  const record = parsed as Record<string, unknown>
  if (record.error) {
    throw new Error('DeepSeek OCR 识别失败: ' + describeApiError(record.error))
  }
  const rawPages = record.pages
  if (!Array.isArray(rawPages) || rawPages.length === 0) {
    throw new Error('DeepSeek OCR 响应中没有识别结果')
  }
  const pages: OcrPage[] = rawPages.map((item) => {
    const page = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    return {
      index: typeof page.index === 'number' ? page.index : undefined,
      text: typeof page.text === 'string' ? page.text : '',
      finishReason: typeof page.finish_reason === 'string' ? page.finish_reason : ''
    }
  })
  return {
    id: typeof record.id === 'string' ? record.id : '',
    pages
  }
}

export interface ChatUsage {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
}

export interface ChatChunk {
  done: boolean
  content?: string
  finishReason?: string
  usage?: ChatUsage
  error?: string
}

export function parseChatChunk(data: string): ChatChunk | null {
  if (data === '[DONE]') return { done: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  if (record.error) return { done: false, error: describeApiError(record.error) }
  const choices = Array.isArray(record.choices) ? record.choices : []
  const choice =
    choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : undefined
  const delta =
    choice?.delta && typeof choice.delta === 'object'
      ? (choice.delta as Record<string, unknown>)
      : undefined
  const content = typeof delta?.content === 'string' ? delta.content : undefined
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined
  const usageRaw =
    record.usage && typeof record.usage === 'object'
      ? (record.usage as Record<string, unknown>)
      : undefined
  const usage = usageRaw
    ? {
        promptTokens: typeof usageRaw.prompt_tokens === 'number' ? usageRaw.prompt_tokens : undefined,
        completionTokens:
          typeof usageRaw.completion_tokens === 'number' ? usageRaw.completion_tokens : undefined,
        totalTokens: typeof usageRaw.total_tokens === 'number' ? usageRaw.total_tokens : undefined
      }
    : undefined
  return { done: false, content, finishReason, usage }
}

/** Incremental parser for Server-Sent Events (only data lines are relevant). */
export class SseDecoder {
  private buffer = ''

  push(chunk: string): string[] {
    this.buffer += chunk
    return this.drain(false)
  }

  finish(): string[] {
    return this.drain(true)
  }

  private drain(flush: boolean): string[] {
    const events: string[] = []
    while (true) {
      const newline = this.buffer.indexOf('\n')
      if (newline < 0) break
      let line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.startsWith('data:')) events.push(line.slice(5).trimStart())
    }
    if (flush && this.buffer.trim()) {
      let line = this.buffer
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.startsWith('data:')) events.push(line.slice(5).trimStart())
      this.buffer = ''
    }
    return events
  }
}
