import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BlockTranslation, OcrBlock } from '@shared/types'
import { computeBlockMetrics, coverMask, reflowCards } from '@shared/layout'
import { sampleBlockColors, sampleEdgeColor } from '../lib/image'
import type { CardColor } from '../lib/image'

interface Props {
  imageDataUrl: string
  imageWidth: number
  imageHeight: number
  blocks: OcrBlock[]
  translations: Record<number, BlockTranslation>
  fontScale: number
}

interface Model {
  id: number
  x: number
  anchorY: number
  width: number
  minHeight: number
  fontSize: number
  coverX: number
  coverY: number
  coverWidth: number
  coverHeight: number
  text: string
  status: BlockTranslation['status']
  truncated: boolean
  source: string
}

export function OverlayTranslation({
  imageDataUrl,
  imageWidth,
  imageHeight,
  blocks,
  translations,
  fontScale
}: Props) {
  const outerRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const measureRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const [containerWidth, setContainerWidth] = useState(0)
  const [imageReady, setImageReady] = useState(false)
  const [heights, setHeights] = useState<Record<number, number>>({})
  const [colors, setColors] = useState<Record<number, CardColor>>({})
  const [edgeColor, setEdgeColor] = useState<string | undefined>(undefined)

  useLayoutEffect(() => {
    const element = outerRef.current
    if (!element) return
    const measure = (): void => setContainerWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setImageReady(false)
    setHeights({})
    setColors({})
    setEdgeColor(undefined)
  }, [imageDataUrl])

  useEffect(() => {
    if (!imageReady) return
    const image = imgRef.current
    if (!image) return
    setColors(sampleBlockColors(image, imageWidth, imageHeight, blocks))
    setEdgeColor(sampleEdgeColor(image, imageWidth, imageHeight))
  }, [imageReady, imageWidth, imageHeight, blocks])

  const displayWidth = containerWidth > 0 ? Math.min(containerWidth, imageWidth) : 0
  const displayHeight =
    displayWidth > 0 && imageWidth > 0 ? (imageHeight * displayWidth) / imageWidth : 0

  const models: Model[] = []
  if (displayWidth > 0 && displayHeight > 0) {
    for (const block of blocks) {
      const translation = translations[block.id]
      if (!translation || !translation.text) continue
      const metrics = computeBlockMetrics(block, displayWidth, displayHeight, fontScale)
      models.push({
        id: block.id,
        x: metrics.originalX,
        anchorY: metrics.originalY,
        width: metrics.cardWidth,
        minHeight: metrics.minHeight,
        fontSize: metrics.fontSize,
        coverX: metrics.originalX,
        coverY: metrics.originalY,
        coverWidth: metrics.originalWidth,
        coverHeight: metrics.originalHeight,
        text: translation.text,
        status: translation.status,
        truncated: translation.truncated === true,
        source: block.text
      })
    }
  }

  // Read heights from the hidden cards after each render. Updating only when a
  // height really changed keeps this from looping.
  useLayoutEffect(() => {
    const measured: Record<number, number> = {}
    let changed = Object.keys(heights).length !== models.length
    for (const model of models) {
      const element = measureRefs.current.get(model.id)
      if (!element) continue
      const height = Math.ceil(element.getBoundingClientRect().height)
      measured[model.id] = height
      if (heights[model.id] !== height) changed = true
    }
    if (changed) setHeights(measured)
  })

  const measuredModels = models.map((model) => ({
    ...model,
    height: heights[model.id] ?? model.minHeight
  }))
  const placed = reflowCards(
    measuredModels.map((model) => ({
      id: model.id,
      x: model.x,
      anchorY: model.anchorY,
      width: model.width,
      height: model.height
    }))
  )
  const placedById = new Map(placed.map((card) => [card.id, card]))
  const rendered = measuredModels.map((model) => {
    const card = placedById.get(model.id)
    return { ...model, x: card?.x ?? model.x, y: card?.y ?? model.anchorY }
  })
  const maxBottom = rendered.reduce((largest, model) => Math.max(largest, model.y + model.height), 0)
  const canvasHeight = displayHeight > 0 ? Math.max(displayHeight, maxBottom + 10) : 0

  return (
    <div className="overlay-stage" ref={outerRef}>
      {displayWidth > 0 ? (
        <div
          className="overlay-canvas"
          style={{
            width: displayWidth,
            height: canvasHeight,
            backgroundColor: edgeColor ?? 'transparent'
          }}
        >
          <img
            ref={imgRef}
            className="overlay-image"
            src={imageDataUrl}
            width={displayWidth}
            height={displayHeight}
            alt=""
            draggable={false}
            onLoad={() => setImageReady(true)}
          />

          <div className="overlay-measure-host" aria-hidden="true">
            {models.map((model) => (
              <div
                key={model.id}
                ref={(element) => {
                  if (element) measureRefs.current.set(model.id, element)
                  else measureRefs.current.delete(model.id)
                }}
                className="overlay-card overlay-measure"
                style={{
                  width: model.width,
                  fontSize: model.fontSize,
                  minHeight: model.minHeight
                }}
              >
                {model.text}
                {model.truncated ? (
                  <span className="overlay-truncated">译文可能不完整</span>
                ) : null}
              </div>
            ))}
          </div>

          {rendered.map((model) => {
            const color = colors[model.id]
            const mask = coverMask(
              {
                x: model.coverX,
                y: model.coverY,
                width: model.coverWidth,
                height: model.coverHeight
              },
              { x: model.x, y: model.y, width: model.width, height: model.height },
              1
            )
            return (
              <div
                key={'mask-' + model.id}
                className="overlay-mask"
                style={{
                  left: mask.x,
                  top: mask.y,
                  width: mask.width,
                  height: mask.height,
                  backgroundColor: color?.background ?? '#ffffff'
                }}
              />
            )
          })}

          {rendered.map((model) => {
            const color = colors[model.id]
            return (
              <div
                key={model.id}
                className={
                  'overlay-card' +
                  (model.status === 'streaming' ? ' is-streaming' : '') +
                  (model.status === 'error' ? ' is-error' : '')
                }
                title={model.source}
                style={{
                  left: model.x,
                  top: model.y,
                  width: model.width,
                  height: model.height,
                  fontSize: model.fontSize,
                  backgroundColor: color?.background ?? '#ffffff',
                  color: color?.color ?? '#000000'
                }}
              >
                {model.text}
                {model.truncated ? (
                  <span className="overlay-truncated">译文可能不完整</span>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
