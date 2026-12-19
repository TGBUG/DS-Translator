import { describe, expect, it } from 'vitest'
import {
  MAX_STORED_RUNS,
  computeCharsPerSecond,
  normalizeStatsRuns,
  runCharsPerSecond,
  summarizeRuns
} from '../../src/shared/stats'
import type { RunStats } from '../../src/shared/types'

function run(overrides: Partial<RunStats> = {}): RunStats {
  return {
    id: 'run-1',
    at: 1_700_000_000_000,
    mode: 'translate',
    ok: true,
    ...overrides
  }
}

describe('summarizeRuns', () => {
  it('averages only the runs that have the relevant timing', () => {
    const summary = summarizeRuns([
      run({ id: 't1', ocrMs: 1000, firstTokenMs: 400, translateMs: 2000, totalMs: 3000 }),
      run({ id: 't2', ocrMs: 2000, firstTokenMs: 600, translateMs: 4000, totalMs: 6000, ok: false }),
      run({ id: 'c1', mode: 'copy', ocrMs: 500, totalMs: 700, chars: 42 })
    ])
    expect(summary.count).toBe(3)
    expect(summary.okCount).toBe(2)
    expect(summary.failCount).toBe(1)
    expect(summary.translateCount).toBe(2)
    expect(summary.copyCount).toBe(1)
    expect(summary.avgOcrMs).toBe(1167)
    expect(summary.avgFirstTokenMs).toBe(500)
    expect(summary.avgTranslateMs).toBe(3000)
    expect(summary.avgTotalMs).toBe(3233)
  })

  it('computes produced characters per second and prefers stored rates', () => {
    expect(computeCharsPerSecond(100, 2000)).toBe(50)
    expect(computeCharsPerSecond(0, 1000)).toBe(0)
    expect(computeCharsPerSecond(100, 0)).toBeUndefined()
    expect(computeCharsPerSecond(undefined, 1000)).toBeUndefined()
    expect(runCharsPerSecond(run({ charsPerSecond: 12.3 }))).toBe(12.3)
    expect(runCharsPerSecond(run({ mode: 'copy', chars: 42, totalMs: 700 }))).toBe(60)
    expect(runCharsPerSecond(run({ mode: 'translate', chars: 42, totalMs: 700 }))).toBeUndefined()
  })

  it('returns undefined averages for an empty history', () => {
    const summary = summarizeRuns([])
    expect(summary).toMatchObject({ count: 0, okCount: 0, failCount: 0 })
    expect(summary.avgOcrMs).toBeUndefined()
  })
})

describe('normalizeStatsRuns', () => {
  it('drops invalid rows and caps the stored history', () => {
    const raw = [
      { id: 'ok', at: 10, mode: 'copy', ok: true, ocrMs: 12, bad: 'x' },
      { id: 'bad-mode', at: 10, mode: 'other', ok: true },
      { id: 'bad-ok', at: 10, mode: 'copy' },
      null,
      'text'
    ]
    const result = normalizeStatsRuns(raw)
    expect(result).toEqual([{ id: 'ok', at: 10, mode: 'copy', ok: true, ocrMs: 12 }])
    const many = Array.from({ length: MAX_STORED_RUNS + 20 }, (_, index) => ({
      id: 'id-' + index,
      at: index,
      mode: 'copy',
      ok: true
    }))
    expect(normalizeStatsRuns(many)).toHaveLength(MAX_STORED_RUNS)
  })

  it('keeps recognition source, fallback reason, and produced-character fields', () => {
    const result = normalizeStatsRuns([
      {
        id: 'ok',
        at: 10,
        mode: 'translate',
        ok: true,
        ocrSource: 'ocr',
        ocrFallbackReason: 'mock vision failure',
        outputChars: 123,
        charsPerSecond: 45.6
      },
      {
        id: 'bad-source',
        at: 11,
        mode: 'translate',
        ok: true,
        ocrSource: 'other',
        ocrFallbackReason: 42,
        outputChars: '123'
      }
    ])
    expect(result[0]).toMatchObject({
      ocrSource: 'ocr',
      ocrFallbackReason: 'mock vision failure',
      outputChars: 123,
      charsPerSecond: 45.6
    })
    expect(result[1].ocrSource).toBeUndefined()
    expect(result[1].ocrFallbackReason).toBeUndefined()
    expect(result[1].outputChars).toBeUndefined()
  })

  it('returns an empty array for non-array input', () => {
    expect(normalizeStatsRuns(null)).toEqual([])
    expect(normalizeStatsRuns({})).toEqual([])
  })
})
