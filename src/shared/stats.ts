import type { RunStats, StatsSummary } from './types'

export const MAX_STORED_RUNS = 100

function average(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

/** Characters per second, rounded to one decimal for display/storage. */
export function computeCharsPerSecond(
  chars: number | undefined,
  ms: number | undefined
): number | undefined {
  if (
    chars === undefined ||
    ms === undefined ||
    !Number.isFinite(chars) ||
    !Number.isFinite(ms) ||
    chars < 0 ||
    ms <= 0
  ) {
    return undefined
  }
  return Math.round((chars / ms) * 1000 * 10) / 10
}

/** New records store this directly; legacy copy records can still be derived. */
export function runCharsPerSecond(run: RunStats): number | undefined {
  if (typeof run.charsPerSecond === 'number') return run.charsPerSecond
  if (run.mode === 'copy') return computeCharsPerSecond(run.chars, run.totalMs)
  return undefined
}

export function summarizeRuns(runs: RunStats[]): StatsSummary {
  const translateRuns = runs.filter((run) => run.mode === 'translate')
  const copyRuns = runs.filter((run) => run.mode === 'copy')
  const okRuns = runs.filter((run) => run.ok)
  return {
    count: runs.length,
    okCount: okRuns.length,
    failCount: runs.length - okRuns.length,
    translateCount: translateRuns.length,
    copyCount: copyRuns.length,
    avgOcrMs: average(runs.flatMap((run) => (typeof run.ocrMs === 'number' ? [run.ocrMs] : []))),
    avgFirstTokenMs: average(
      translateRuns.flatMap((run) => (typeof run.firstTokenMs === 'number' ? [run.firstTokenMs] : []))
    ),
    avgTranslateMs: average(
      translateRuns.flatMap((run) => (typeof run.translateMs === 'number' ? [run.translateMs] : []))
    ),
    avgTotalMs: average(runs.flatMap((run) => (typeof run.totalMs === 'number' ? [run.totalMs] : [])))
  }
}

export function normalizeStatsRuns(raw: unknown): RunStats[] {
  if (!Array.isArray(raw)) return []
  const runs: RunStats[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const run = item as Record<string, unknown>
    if (typeof run.id !== 'string' || typeof run.at !== 'number') continue
    if (run.mode !== 'translate' && run.mode !== 'copy') continue
    if (typeof run.ok !== 'boolean') continue
    const normalized: RunStats = {
      id: run.id,
      at: run.at,
      mode: run.mode,
      ok: run.ok
    }
    const numericKeys: (keyof RunStats)[] = [
      'ocrMs',
      'firstTokenMs',
      'translateMs',
      'totalMs',
      'blocks',
      'failed',
      'chars',
      'outputChars',
      'charsPerSecond',
      'imageWidth',
      'imageHeight',
      'inputTokens',
      'outputTokens'
    ]
    for (const key of numericKeys) {
      const value = run[key]
      if (typeof value === 'number' && Number.isFinite(value)) {
        ;(normalized as unknown as Record<string, unknown>)[key] = value
      }
    }
    if (typeof run.model === 'string') normalized.model = run.model
    if (typeof run.error === 'string') normalized.error = run.error
    if (run.ocrSource === 'vision' || run.ocrSource === 'ocr') normalized.ocrSource = run.ocrSource
    if (typeof run.ocrFallbackReason === 'string') normalized.ocrFallbackReason = run.ocrFallbackReason
    runs.push(normalized)
  }
  return runs.slice(0, MAX_STORED_RUNS)
}
