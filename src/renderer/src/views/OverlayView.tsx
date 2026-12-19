import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  OverlayPayload,
  SelectionPayload,
  SelectionRect,
  TranslateSessionSnapshot
} from '@shared/types'
import { growFrame } from '@shared/layout'
import { SpinnerIcon } from '../components/icons'
import { InlineTranslation } from './InlineTranslation'

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function normalize(startX: number, startY: number, currentX: number, currentY: number, width: number, height: number): SelectionRect {
  const x1 = clamp(Math.min(startX, currentX), 0, width)
  const x2 = clamp(Math.max(startX, currentX), 0, width)
  const y1 = clamp(Math.min(startY, currentY), 0, height)
  const y2 = clamp(Math.max(startY, currentY), 0, height)
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

export function OverlayView() {
  const params = new URLSearchParams(window.location.search)
  const captureId = params.get('captureId') ?? ''
  const displayId = Number(params.get('displayId') ?? '0')

  const [payload, setPayload] = useState<OverlayPayload | null>(null)
  const [rect, setRect] = useState<SelectionRect | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [fatal, setFatal] = useState(false)
  const [inline, setInline] = useState<{
    sessionId: string
    snapshot: TranslateSessionSnapshot
  } | null>(null)
  const [showOriginal, setShowOriginal] = useState(false)
  const [inlineHeight, setInlineHeight] = useState(0)
  const imgRef = useRef<HTMLImageElement>(null)
  const inlineLayerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ x: number; y: number; pointerId: number } | null>(null)
  const readySent = useRef(false)
  const cancelled = useRef(false)

  const announceReady = useCallback(() => {
    if (readySent.current) return
    readySent.current = true
    window.api.overlayReady(captureId, displayId)
  }, [captureId, displayId])

  const cancel = useCallback(() => {
    if (cancelled.current) return
    cancelled.current = true
    window.api.cancelCapture(captureId)
  }, [captureId])

  useEffect(() => {
    let disposed = false
    window.api
      .getOverlayPayload(captureId, displayId)
      .then((value) => {
        if (disposed) return
        if (!value) {
          setFatal(true)
          setFailure('截图数据已失效，请重新按快捷键。')
          announceReady()
          return
        }
        setPayload(value)
      })
      .catch((error: unknown) => {
        if (disposed) return
        setFatal(true)
        setFailure('读取截图失败：' + (error instanceof Error ? error.message : String(error)))
        announceReady()
      })
    return () => {
      disposed = true
    }
  }, [captureId, displayId, announceReady])

  useEffect(() => {
    const element = inlineLayerRef.current
    if (!inline || !element) {
      setInlineHeight(0)
      return
    }
    const measure = (): void => setInlineHeight(element.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [inline])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [cancel])

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || busy || !loaded || !payload || inline) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
    setRect({ x: event.clientX, y: event.clientY, width: 0, height: 0 })
    setFailure(null)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    setRect(normalize(drag.x, drag.y, event.clientX, event.clientY, window.innerWidth, window.innerHeight))
  }

  const finishSelection = (selection: SelectionRect): void => {
    const payloadMode = payload?.mode === 'translate'
    const img = imgRef.current
    if (!img || selection.width < 4 || selection.height < 4) {
      setRect(null)
      return
    }
    const naturalWidth = img.naturalWidth
    const naturalHeight = img.naturalHeight
    if (!naturalWidth || !naturalHeight) {
      setRect(null)
      setFailure('截图尚未加载完成，请重试。')
      return
    }
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const sx = clamp(Math.floor((selection.x / viewport.width) * naturalWidth), 0, naturalWidth - 1)
    const sy = clamp(Math.floor((selection.y / viewport.height) * naturalHeight), 0, naturalHeight - 1)
    const ex = clamp(Math.ceil(((selection.x + selection.width) / viewport.width) * naturalWidth), sx + 1, naturalWidth)
    const ey = clamp(Math.ceil(((selection.y + selection.height) / viewport.height) * naturalHeight), sy + 1, naturalHeight)
    const sw = ex - sx
    const sh = ey - sy

    setBusy(true)
    const canvas = document.createElement('canvas')
    canvas.width = sw
    canvas.height = sh
    const context = canvas.getContext('2d')
    if (!context) {
      setBusy(false)
      setFailure('截图失败：无法创建画布。')
      return
    }
    context.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
    canvas.toBlob((blob) => {
      if (!blob) {
        setBusy(false)
        setFailure('截图失败：无法生成图片。')
        return
      }
      void blob
        .arrayBuffer()
        .then(async (buffer) => {
          const payload: SelectionPayload = {
            captureId,
            displayId,
            rect: selection,
            viewport,
            png: new Uint8Array(buffer),
            pngWidth: sw,
            pngHeight: sh
          }
          if (!payloadMode) {
            // Copy mode: main settles the capture and the window goes away.
            window.api.selectCapture(payload)
            return
          }
          const result = await window.api.startInlineTranslation(payload)
          if (!result.ok || !result.session) {
            setBusy(false)
            setFailure(result.error ?? '无法开始截图翻译')
            return
          }
          setBusy(false)
          setShowOriginal(false)
          setInline({ sessionId: result.session.id, snapshot: result.session })
        })
        .catch((error: unknown) => {
          setBusy(false)
          setFailure('截图失败：' + (error instanceof Error ? error.message : String(error)))
        })
    }, 'image/png')
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // pointer capture may already be gone
    }
    const selection = normalize(drag.x, drag.y, event.clientX, event.clientY, window.innerWidth, window.innerHeight)
    setRect(selection)
    finishSelection(selection)
  }

  const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setRect(null)
  }

  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  // The preview + cards can grow below the original selection. Grow the blue
  // frame with them so translated cards never hang outside the selection.
  const frame = rect ? (inline ? growFrame(rect, inlineHeight) : rect) : null
  const sceneHeight =
    inline && frame
      ? Math.max(viewportHeight, Math.ceil(frame.y + frame.height + 16))
      : viewportHeight
  const scrollable = sceneHeight > viewportHeight + 1
  const showSelection = frame !== null && frame.width > 0 && frame.height > 0
  const img = imgRef.current
  let sizeLabel = ''
  if (frame && frame.width > 0 && frame.height > 0 && img && img.naturalWidth > 0) {
    const pxW = Math.round((frame.width / viewportWidth) * img.naturalWidth)
    const pxH = Math.round((frame.height / viewportHeight) * img.naturalHeight)
    sizeLabel = pxW + ' × ' + pxH
  }

  return (
    <div
      className={'overlay-root' + (inline ? ' is-result' : '')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(event) => {
        event.preventDefault()
        if (inline && frame) {
          const contentY = event.clientY + event.currentTarget.scrollTop
          const inside =
            event.clientX >= frame.x &&
            event.clientX <= frame.x + frame.width &&
            contentY >= frame.y &&
            contentY <= frame.y + frame.height
          if (inside) {
            setShowOriginal((value) => !value)
            return
          }
        }
        cancel()
      }}
    >
      {inline ? (
        <div className="overlay-scene-spacer" style={{ height: sceneHeight }} aria-hidden="true" />
      ) : null}

      {payload ? (
        <img
          ref={imgRef}
          className="overlay-bg"
          src={payload.dataUrl}
          alt=""
          draggable={false}
          onLoad={(event) => {
            setLoaded(true)
            const image = event.currentTarget
            const reveal = (): void => {
              // Wait for the committed image to be painted so the window is not
              // shown with a black/unpainted frame.
              requestAnimationFrame(() => requestAnimationFrame(() => announceReady()))
            }
            if (typeof image.decode === 'function') {
              void image.decode().then(reveal).catch(reveal)
            } else {
              reveal()
            }
          }}
          onError={() => {
            setFatal(true)
            setFailure('截图加载失败，请重新按快捷键。')
            announceReady()
          }}
        />
      ) : null}

      {payload && !fatal ? (
        showSelection && frame ? (
          <>
            <div className="overlay-shade" style={{ left: 0, top: 0, width: '100%', height: frame.y }} />
            <div
              className="overlay-shade"
              style={{ left: 0, top: frame.y + frame.height, width: '100%', bottom: 0 }}
            />
            <div className="overlay-shade" style={{ left: 0, top: frame.y, width: frame.x, height: frame.height }} />
            <div
              className="overlay-shade"
              style={{ left: frame.x + frame.width, top: frame.y, right: 0, height: frame.height }}
            />
            {inline ? (
              <div
                ref={inlineLayerRef}
                className="inline-layer"
                style={{ left: frame.x, top: frame.y, width: frame.width }}
              >
                <InlineTranslation
                  sessionId={inline.sessionId}
                  initial={inline.snapshot}
                  showOriginal={showOriginal}
                  scrollable={scrollable}
                  onToggleOriginal={() => setShowOriginal((value) => !value)}
                  onClose={cancel}
                />
              </div>
            ) : null}
            <div
              className="overlay-selection"
              style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
            />
            {sizeLabel && !inline ? (
              <div
                className="overlay-size"
                style={{
                  left: clamp(frame.x, 8, Math.max(8, viewportWidth - 130)),
                  top: Math.min(viewportHeight - 34, frame.y + frame.height + 8)
                }}
              >
                {sizeLabel}
              </div>
            ) : null}
          </>
        ) : (
          <div className="overlay-shade" style={{ inset: 0 }} />
        )
      ) : null}

      {!payload && !failure ? <div className="overlay-hint">正在准备截图…</div> : null}
      {payload && loaded && !busy && !failure && !fatal && !inline ? (
        <div className="overlay-hint">
          {payload.mode === 'translate' ? '拖拽选择要翻译的区域' : '拖拽选择要复制的文字区域'}
          <span className="hint-divider">·</span>
          <span className="kbd">Esc</span>/<span className="kbd">右键</span> 取消
        </div>
      ) : null}
      {busy ? (
        <div className="overlay-busy">
          <SpinnerIcon size={18} />
          正在处理…
        </div>
      ) : null}
      {failure ? (
        <div className="overlay-fatal">
          <strong>截图未完成</strong>
          <span>{failure}</span>
          {!fatal ? <span>请重新拖拽选择区域</span> : <span>按 Esc 或右键关闭</span>}
        </div>
      ) : null}
    </div>
  )
}
