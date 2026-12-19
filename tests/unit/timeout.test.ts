import { describe, expect, it } from 'vitest'
import { withTimeout } from '../../src/shared/timeout'

describe('withTimeout', () => {
  it('resolves a promise that settles before the deadline', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000, 'late')).resolves.toBe('ok')
  })

  it('rejects with the supplied message when the deadline passes', async () => {
    const pending = new Promise<string>(() => undefined)
    await expect(withTimeout(pending, 10, 'capture timed out')).rejects.toThrow('capture timed out')
  })
})
