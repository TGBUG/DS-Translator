import { useEffect, useRef, useState } from 'react'
import type { TranslateSessionSnapshot } from '@shared/types'
import { clipText, formatMs, ocrSourceLabel } from '@shared/format'
import { FONT_SCALE_BASE, FONT_SIZE_FLOOR } from '@shared/layout'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CloseIcon,
  CopyIcon,
  RefreshIcon,
  SpinnerIcon
} from '../components/icons'
import { OverlayTranslation } from './OverlayTranslation'
import { useTranslationSession } from '../hooks/useTranslationSession'

const FONT_MIN = FONT_SIZE_FLOOR
const FONT_MAX = 24
const FONT_DEFAULT = FONT_SCALE_BASE
const FONT_STORAGE_KEY = 'ds-translator.overlayFont'

function readStoredFont(): number {
  try {
    const value = Number(window.localStorage.getItem(FONT_STORAGE_KEY))
    if (Number.isFinite(value) && value >= FONT_MIN && value <= FONT_MAX) return value
  } catch {
    // localStorage can be unavailable in unusual environments
  }
  return FONT_DEFAULT
}

interface Props {
  sessionId: string
  initial: TranslateSessionSnapshot
  showOriginal: boolean
  scrollable: boolean
  onToggleOriginal: () => void
  onClose: () => void
}

/**
 * Translation result rendered inside the same full-screen capture window.
 * The selected crop and its streaming cards sit directly over the frozen
 * desktop; no second BrowserWindow is created.
 */
export function InlineTranslation({
  sessionId,
  initial,
  showOriginal,
  scrollable,
  onToggleOriginal,
  onClose
}: Props) {
  const view = useTranslationSession(sessionId, initial)
  const [fontSetting, setFontSetting] = useState(readStoredFont)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | null>(null)

  useEffect(() => {
    try {
      window.localStorage.setItem(FONT_STORAGE_KEY, String(fontSetting))
    } catch {
      // persistence is a convenience, not a requirement
    }
  }, [fontSetting])

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    }
  }, [])

  const copyAll = async (): Promise<void> => {
    if (!view.allTranslation) return
    try {
      await window.api.copyText(view.allTranslation)
      setCopied(true)
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600)
    } catch (reason) {
      view.setActionError('复制失败：' + (reason instanceof Error ? reason.message : String(reason)))
    }
  }

  const stop = (event: React.SyntheticEvent): void => {
    event.stopPropagation()
  }

  const engineLabel = ocrSourceLabel(view.ocrSource, view.ocrFallbackReason)
  const fallbackFailed = Boolean(view.ocrFallbackReason) && view.status === 'error' && !view.ocrSource
  const engineTitle = view.ocrFallbackReason
    ? (fallbackFailed
        ? 'Flash 视觉识图失败，回退 OCR 也失败：'
        : 'Flash 视觉识图失败，已回退到 OCR：') + view.ocrFallbackReason
    : view.ocrSource === 'vision'
      ? 'Flash 视觉识图成功'
      : view.ocrSource === 'ocr'
        ? '当前使用 OCR 识图'
        : undefined

  const stageIcon = view.busy ? (
    <SpinnerIcon size={13} />
  ) : view.status === 'done' && view.failed === 0 && view.truncatedCount === 0 ? (
    <CheckCircleIcon size={13} />
  ) : (
    <AlertCircleIcon size={13} />
  )

  return (
    <>
      <div
        className="inline-toolbar"
        onPointerDown={stop}
        onMouseDown={stop}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <span className={'stage-pill ' + view.stageClass}>
          {stageIcon}
          {view.stageLabel}
          {view.status === 'translating' && view.blocks.length > 0 ? (
            <span className="stage-count">
              {view.blocks.filter(
                (block) =>
                  view.translations[block.id]?.status === 'done' ||
                  view.translations[block.id]?.status === 'error'
              ).length}
              /{view.blocks.length}
            </span>
          ) : null}
        </span>
        <span className="timing-chip">
          识图 <b>{formatMs(view.ocrMs)}</b>
        </span>
        {view.ocrFallbackReason ? (
          <span className="engine-chip is-warn engine-chip-detail" title={engineTitle}>
            <AlertCircleIcon size={10} />
            <span>{fallbackFailed ? 'OCR回退失败' : 'OCR回退'}</span>
            <span className="engine-chip-reason">{clipText(view.ocrFallbackReason, 80)}</span>
          </span>
        ) : engineLabel ? (
          <span className="engine-chip" title={engineTitle}>
            {engineLabel}
          </span>
        ) : null}
        <span className="timing-chip">
          首字 <b>{formatMs(view.firstTokenMs)}</b>
        </span>
        <span className="timing-chip">
          翻译 <b>{formatMs(view.translateMs)}</b>
        </span>
        <span className="timing-chip">
          总耗时 <b>{formatMs(view.totalMs)}</b>
        </span>
        {view.hasBlocks ? (
          <span className="timing-chip">
            文本块 <b>{view.blocks.length}</b>
          </span>
        ) : null}
        {view.failed > 0 ? (
          <span className="timing-chip is-danger">
            失败 <b>{view.failed}</b>
          </span>
        ) : null}
        <div className="inline-actions">
          <button
            type="button"
            className="inline-button"
            onClick={onToggleOriginal}
            title={showOriginal ? '显示译文叠加' : '显示原始截图'}
          >
            {showOriginal ? '显示译文' : '显示原文'}
          </button>
          {!showOriginal && view.hasBlocks ? (
            <div className="font-controls inline-font-controls" title="叠加译文整体字号（15 为默认，范围 8–24）">
              <button
                type="button"
                className="inline-button"
                aria-label="减小字号"
                disabled={fontSetting <= FONT_MIN}
                onClick={() => setFontSetting(Math.max(FONT_MIN, fontSetting - 1))}
              >
                A−
              </button>
              <span className="font-label">{fontSetting}</span>
              <button
                type="button"
                className="inline-button"
                aria-label="增大字号"
                disabled={fontSetting >= FONT_MAX}
                onClick={() => setFontSetting(Math.min(FONT_MAX, fontSetting + 1))}
              >
                A+
              </button>
            </div>
          ) : null}
          {view.retryable ? (
            <button
              type="button"
              className="inline-button"
              onClick={() => void view.retry()}
              disabled={view.retrying}
              title="重新识别并翻译整张截图"
            >
              <RefreshIcon size={13} />
              {view.retrying ? '重试中…' : '重试'}
            </button>
          ) : null}
          <button
            type="button"
            className="inline-button"
            onClick={() => void copyAll()}
            disabled={!view.allTranslation}
            title="复制全部译文"
          >
            {copied ? <CheckCircleIcon size={13} /> : <CopyIcon size={13} />}
            {copied ? '已复制' : '复制译文'}
          </button>
          <button
            type="button"
            className="inline-button inline-button-icon danger"
            onClick={onClose}
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            <CloseIcon size={15} />
          </button>
        </div>
      </div>

      {view.actionError ? (
        <div className="inline-banner error" role="alert">
          <AlertCircleIcon size={14} />
          <span>{view.actionError}</span>
        </div>
      ) : null}

      {!showOriginal ? (
        view.session ? (
          <OverlayTranslation
            imageDataUrl={view.session.imageDataUrl}
            imageWidth={view.session.imageWidth}
            imageHeight={view.session.imageHeight}
            blocks={view.blocks}
            translations={view.translations}
            fontScale={fontSetting / FONT_SCALE_BASE}
          />
        ) : null
      ) : null}

      {scrollable && !showOriginal ? (
        <div className="inline-scroll-hint" aria-hidden="true">
          ↓ 向下滚动查看全部译文
        </div>
      ) : null}

      {view.fatal ? (
        <div className="inline-fatal" role="alert">
          <div className="inline-fatal-icon">
            <AlertCircleIcon size={22} />
          </div>
          <strong>识别或翻译失败</strong>
          <span>{view.error ?? '未知错误'}</span>
          <div className="inline-fatal-actions">
            <button
              type="button"
              className="inline-button"
              onClick={() => void view.retry()}
              disabled={view.retrying}
            >
              <RefreshIcon size={13} />
              {view.retrying ? '重试中…' : '重试'}
            </button>
            <button type="button" className="inline-button" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}
