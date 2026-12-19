import { describe, expect, it } from 'vitest'
import {
  SseDecoder,
  apiErrorMessageFromBody,
  isRetryableStatus,
  ocrCompletionProblem,
  parseChatChunk,
  parseOcrBody
} from '../../src/shared/deepseek-parse'

describe('ocrCompletionProblem', () => {
  it('accepts only an explicit stop', () => {
    expect(ocrCompletionProblem('stop')).toBeNull()
    expect(ocrCompletionProblem('length')).toBe('truncated')
    expect(ocrCompletionProblem('')).toBe('missing')
    expect(ocrCompletionProblem('  ')).toBe('missing')
    expect(ocrCompletionProblem('content_filter')).toBe('incomplete')
  })
})

describe('parseOcrBody', () => {
  it('accepts leading keep-alive newlines', () => {
    const body =
      '\n\n{"id":"ocr-1","page_count":1,"pages":[{"index":0,"text":"hello","finish_reason":"stop"}]}'
    const parsed = parseOcrBody(body)
    expect(parsed.id).toBe('ocr-1')
    expect(parsed.pages[0]).toMatchObject({ text: 'hello', finishReason: 'stop' })
  })

  it('reports an error object inside HTTP 200', () => {
    const body =
      '{"error":{"message":"OCR did not finish in time","type":"gateway_timeout_error","code":"gateway_timeout_error"}}'
    expect(() => parseOcrBody(body)).toThrow(/OCR did not finish in time/)
    expect(() => parseOcrBody(body)).toThrow(/gateway_timeout_error/)
  })

  it('rejects responses without pages', () => {
    expect(() => parseOcrBody('{"id":"x","pages":[]}')).toThrow(/没有识别结果/)
    expect(() => parseOcrBody('not json')).toThrow(/解析失败/)
  })
})

describe('SseDecoder', () => {
  it('handles events split across chunks and CRLF line endings', () => {
    const decoder = new SseDecoder()
    expect(decoder.push('data: {"a"')).toEqual([])
    expect(decoder.push(':1}\r\n\r\ndata: [DONE]\n')).toEqual(['{"a":1}', '[DONE]'])
    expect(decoder.finish()).toEqual([])
  })

  it('flushes a final data line without a trailing newline', () => {
    const decoder = new SseDecoder()
    expect(decoder.push('data: {"late":true}')).toEqual([])
    expect(decoder.finish()).toEqual(['{"late":true}'])
  })

  it('ignores comments and other SSE fields', () => {
    const decoder = new SseDecoder()
    expect(decoder.push(': keep-alive\nevent: message\nid: 3\ndata: {"x":1}\n')).toEqual(['{"x":1}'])
  })
})

describe('parseChatChunk', () => {
  it('extracts content, finish reason, usage and done markers', () => {
    expect(
      parseChatChunk(
        JSON.stringify({ choices: [{ index: 0, delta: { content: '你' }, finish_reason: null }] })
      )
    ).toEqual({ done: false, content: '你', finishReason: undefined, usage: undefined })
    expect(
      parseChatChunk(
        JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 }
        })
      )
    ).toEqual({
      done: false,
      content: undefined,
      finishReason: 'stop',
      usage: { promptTokens: 20, completionTokens: 4, totalTokens: 24 }
    })
    expect(parseChatChunk('[DONE]')).toEqual({ done: true })
    expect(parseChatChunk('not json')).toBeNull()
    expect(parseChatChunk(JSON.stringify({ error: { message: 'bad key', code: 'invalid_api_key' } }))?.error).toContain(
      'bad key'
    )
  })
})

describe('API error helpers', () => {
  it('extracts the error message and falls back to clipped text', () => {
    expect(apiErrorMessageFromBody('{"error":{"message":"bad key"}}')).toBe('bad key')
    expect(apiErrorMessageFromBody(' plain failure ')).toBe('plain failure')
    expect(apiErrorMessageFromBody('')).toBe('响应为空')
  })

  it('knows which statuses are worth retrying', () => {
    expect(isRetryableStatus(429)).toBe(true)
    expect(isRetryableStatus(500)).toBe(true)
    expect(isRetryableStatus(503)).toBe(true)
    expect(isRetryableStatus(400)).toBe(false)
    expect(isRetryableStatus(401)).toBe(false)
    expect(isRetryableStatus(402)).toBe(false)
  })
})
