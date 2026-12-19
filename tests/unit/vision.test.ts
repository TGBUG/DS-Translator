import { describe, expect, it } from 'vitest'
import { parseVisionBlocks } from '../../src/shared/vision'

describe('parseVisionBlocks', () => {
  it('parses fenced JSON and prose around the object', () => {
    const content = 'Here is the result:\n\u0060\u0060\u0060json\n' +
      '{"blocks":[{"kind":"title","text":"Hello","box":[10,20,300,80]},' +
      '{"text":"World","bbox":[20,100,400,160]}]}\n\u0060\u0060\u0060'
    const blocks = parseVisionBlocks(content)
    expect(blocks).toHaveLength(2)
    expect(blocks?.[0]).toMatchObject({ id: 0, kind: 'title', text: 'Hello' })
    expect(blocks?.[1]).toMatchObject({ id: 1, kind: 'text', text: 'World' })
    expect(blocks?.[1].bbox).toEqual({ x1: 20, y1: 100, x2: 400, y2: 160 })
  })

  it('clamps tiny rounding drift and skips empty text', () => {
    const blocks = parseVisionBlocks(
      JSON.stringify({
        blocks: [
          { text: '  ', box: [0, 0, 100, 100] },
          { text: 'Line', box: [-2, 4, 1001, 500] }
        ]
      })
    )
    expect(blocks).toHaveLength(1)
    expect(blocks?.[0].bbox).toEqual({ x1: 0, y1: 4, x2: 1000, y2: 500 })
  })

  it('rejects malformed shapes instead of guessing', () => {
    expect(parseVisionBlocks('not json')).toBeNull()
    expect(parseVisionBlocks('{"blocks":[]}')).toBeNull()
    expect(parseVisionBlocks('{"blocks":[{"text":"x","box":[1,2,3]}]}')).toBeNull()
    expect(parseVisionBlocks('{"blocks":[{"text":"x","box":[100,100,50,200]}]}')).toBeNull()
    expect(parseVisionBlocks('{"blocks":[{"text":"x","box":[100,100,1200,200]}]}')).toBeNull()
    expect(parseVisionBlocks('{"blocks":[{"text":"x","box":[0,0,1000,1000]}]}')).toBeNull()
  })

  it('accepts multiple blocks even when one fills most of the image', () => {
    const blocks = parseVisionBlocks(
      JSON.stringify({
        blocks: [
          { text: 'Background panel', box: [0, 0, 1000, 1000] },
          { text: 'Title', box: [100, 100, 500, 200] }
        ]
      })
    )
    expect(blocks).toHaveLength(2)
  })
})
