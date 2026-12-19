import { describe, expect, it } from 'vitest'
import { isFullPageBlock, parseBlocks, plainText } from '../../src/shared/ocr-layout'

describe('parseBlocks', () => {
  it('parses DeepSeek layout markers', () => {
    const raw =
      '<｜ref｜>title<｜/ref｜><｜box｜>[[400,90,635,137]]<｜/box｜> Welcome to Wikipedia,\n<｜ref｜>text<｜/ref｜><｜box｜>[[391,148,647,174]]<｜/box｜> the free encyclopedia'
    const blocks = parseBlocks(raw)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({
      id: 0,
      kind: 'title',
      text: 'Welcome to Wikipedia,',
      bbox: { x1: 400, y1: 90, x2: 635, y2: 137 }
    })
    expect(blocks[1].text).toBe('the free encyclopedia')
  })

  it('unions multiple boxes and accepts ASCII markers', () => {
    const raw = '<|ref|>text<|/ref|><|box|>[[10,20,100,50],[200,300,400,500]]<|/box|> hello'
    const blocks = parseBlocks(raw)
    expect(blocks[0].bbox).toEqual({ x1: 10, y1: 20, x2: 400, y2: 500 })
  })

  it('normalizes reversed coordinates and clamps to the page', () => {
    const raw = '<｜ref｜>text<｜/ref｜><｜box｜>[[900,1200,100,-20]]<｜/box｜> flipped'
    const block = parseBlocks(raw)[0]
    expect(block.bbox).toEqual({ x1: 100, y1: 0, x2: 900, y2: 1000 })
  })

  it('skips image blocks', () => {
    const raw =
      '<｜ref｜>image<｜/ref｜><｜box｜>[[42,298,147,542]]<｜/box｜>\n<｜ref｜>text<｜/ref｜><｜box｜>[[154,308,549,593]]<｜/box｜> words'
    const blocks = parseBlocks(raw)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].text).toBe('words')
  })

  it('falls back to one full-page block without markers', () => {
    const blocks = parseBlocks('  just text  ')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'text', text: 'just text' })
    expect(isFullPageBlock(blocks[0])).toBe(true)
  })

  it('strips partial markers from a fallback block', () => {
    const blocks = parseBlocks('<｜ref｜>broken text')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].text).toBe('broken text')
  })

  it('joins blocks in order for clipboard text', () => {
    const raw =
      '<｜ref｜>title<｜/ref｜><｜box｜>[[0,0,10,10]]<｜/box｜> One\n<｜ref｜>text<｜/ref｜><｜box｜>[[0,20,10,30]]<｜/box｜> Two'
    expect(plainText(raw)).toBe('One\nTwo')
  })

  it('returns no blocks for blank input', () => {
    expect(parseBlocks('   \n ')).toEqual([])
    expect(plainText('')).toBe('')
  })
})
