import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppInfo,
  HomeNotice,
  RunStats,
  SettingsUpdate,
  SettingsView,
  StatsPayload
} from '@shared/types'
import { SOURCE_LANGUAGES, TARGET_LANGUAGES } from '@shared/languages'
import {
  clipText,
  formatAccelerator,
  formatMs,
  formatRate,
  formatTime,
  modeLabel,
  ocrSourceLabel
} from '@shared/format'
import { computeCharsPerSecond, runCharsPerSecond } from '@shared/stats'
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CloseIcon,
  CopyIcon,
  InfoIcon,
  LanguagesIcon,
  SpinnerIcon
} from '../components/icons'
import appIcon from '../assets/icon.png'
import { HotkeyRecorder } from '../components/HotkeyRecorder'

interface Draft {
  model: string
  sourceLang: string
  targetLang: string
  translateHotkey: string
  translateHotkeyEnabled: boolean
  copyHotkey: string
  copyHotkeyEnabled: boolean
  autoStart: boolean
  fastOcr: boolean
  apiKey: string
}

function toDraft(settings: SettingsView): Draft {
  return {
    model: settings.model,
    sourceLang: settings.sourceLang,
    targetLang: settings.targetLang,
    translateHotkey: settings.translateHotkey,
    translateHotkeyEnabled: settings.translateHotkeyEnabled,
    copyHotkey: settings.copyHotkey,
    copyHotkeyEnabled: settings.copyHotkeyEnabled,
    autoStart: settings.autoStart,
    fastOcr: settings.fastOcr,
    apiKey: ''
  }
}

function isDirty(draft: Draft, settings: SettingsView): boolean {
  return (
    draft.model !== settings.model ||
    draft.sourceLang !== settings.sourceLang ||
    draft.targetLang !== settings.targetLang ||
    draft.translateHotkey !== settings.translateHotkey ||
    draft.translateHotkeyEnabled !== settings.translateHotkeyEnabled ||
    draft.copyHotkey !== settings.copyHotkey ||
    draft.copyHotkeyEnabled !== settings.copyHotkeyEnabled ||
    draft.autoStart !== settings.autoStart ||
    draft.fastOcr !== settings.fastOcr ||
    draft.apiKey.trim().length > 0
  )
}

function statsRowTitle(run: RunStats): string {
  const parts: string[] = []
  if (run.error) parts.push(run.error)
  if (run.model) parts.push('模型: ' + run.model)
  if (run.ocrFallbackReason) parts.push('视觉识图回退原因: ' + run.ocrFallbackReason)
  if (run.chars !== undefined) {
    parts.push((run.mode === 'translate' ? '原文 ' : '识别 ') + run.chars + ' 字')
  }
  if (run.mode === 'translate' && run.outputChars !== undefined) {
    parts.push('译文 ' + run.outputChars + ' 字')
  }
  if (run.chars !== undefined && run.ocrMs !== undefined) {
    const ocrRate = computeCharsPerSecond(run.chars, run.ocrMs)
    if (ocrRate !== undefined) parts.push('识图 ' + formatRate(ocrRate) + ' 字/s')
  }
  if (run.mode === 'translate' && run.outputChars !== undefined && run.translateMs !== undefined) {
    const translateRate = computeCharsPerSecond(run.outputChars, run.translateMs)
    if (translateRate !== undefined) parts.push('翻译输出 ' + formatRate(translateRate) + ' 字/s')
  }
  if (run.inputTokens !== undefined) parts.push('输入 ' + run.inputTokens + ' tokens')
  if (run.outputTokens !== undefined) parts.push('输出 ' + run.outputTokens + ' tokens')
  return parts.join(' · ')
}

function Toggle({
  checked,
  onChange,
  label,
  disabled = false
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={'toggle' + (checked ? ' on' : '') + (disabled ? ' is-disabled' : '')}
      onClick={() => {
        if (!disabled) onChange(!checked)
      }}
    >
      <span className="toggle-thumb" />
    </button>
  )
}

export function HomeView() {
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [stats, setStats] = useState<StatsPayload | null>(null)
  const [notice, setNotice] = useState<HomeNotice | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [startingMode, setStartingMode] = useState<'translate' | 'copy' | null>(null)
  const [showKey, setShowKey] = useState(false)

  const draftRef = useRef<Draft | null>(null)
  const settingsRef = useRef<SettingsView | null>(null)
  const saveChain = useRef<Promise<boolean>>(Promise.resolve(true))
  const savePending = useRef(0)
  draftRef.current = draft
  settingsRef.current = settings

  const applyDraft = useCallback((next: Draft | null): void => {
    draftRef.current = next
    setDraft(next)
  }, [])

  const updateDraft = useCallback(
    (patch: Partial<Draft>): void => {
      const current = draftRef.current
      if (!current) return
      const next = { ...current, ...patch }
      draftRef.current = next
      setDraft(next)
    },
    []
  )

  const refreshStats = useCallback(async (): Promise<void> => {
    try {
      setStats(await window.api.getStats())
    } catch {
      // stats are informational; keep the last table on error
    }
  }, [])

  const consumeNotices = useCallback(async (): Promise<void> => {
    const items: HomeNotice[] = []
    for (let index = 0; index < 8; index += 1) {
      const item = await window.api.takeHomeNotice()
      if (!item) break
      items.push(item)
    }
    if (items.length === 0) return
    const errors = items.filter((item) => item.kind === 'error')
    setNotice(errors.length > 0 ? errors[errors.length - 1] : items[items.length - 1])
  }, [])

  useEffect(() => {
    let disposed = false
    void Promise.all([window.api.getSettings(), window.api.getAppInfo(), window.api.getStats()])
      .then(([loadedSettings, loadedInfo, loadedStats]) => {
        if (disposed) return
        settingsRef.current = loadedSettings
        setSettings(loadedSettings)
        setDraft(toDraft(loadedSettings))
        draftRef.current = toDraft(loadedSettings)
        setInfo(loadedInfo)
        setStats(loadedStats)
        void consumeNotices()
      })
      .catch((reason: unknown) => {
        if (disposed) return
        setSaveError('读取设置失败：' + (reason instanceof Error ? reason.message : String(reason)))
      })
    return () => {
      disposed = true
    }
  }, [consumeNotices])

  /**
   * Saves are serialized so a blur-triggered save and a hotkey-triggered save
   * cannot race each other. Each task reads the latest draft when it runs.
   */
  const runSave = useCallback(
    (options?: { force?: boolean; clearApiKey?: boolean }): Promise<boolean> => {
      const task = saveChain.current.then(async () => {
        const current = draftRef.current
        const currentSettings = settingsRef.current
        if (!current) return false
        if (
          !options?.force &&
          !options?.clearApiKey &&
          currentSettings &&
          !isDirty(current, currentSettings)
        ) {
          return true
        }
        savePending.current += 1
        setSaving(true)
        setSaveError(null)
        const sentKey = options?.clearApiKey ? '' : current.apiKey.trim()
        const update: SettingsUpdate = {
          model: current.model,
          sourceLang: current.sourceLang,
          targetLang: current.targetLang,
          translateHotkey: current.translateHotkey,
          translateHotkeyEnabled: current.translateHotkeyEnabled,
          copyHotkey: current.copyHotkey,
          copyHotkeyEnabled: current.copyHotkeyEnabled,
          autoStart: current.autoStart,
          fastOcr: current.fastOcr
        }
        if (options?.clearApiKey) update.clearApiKey = true
        else if (sentKey) update.apiKey = sentKey
        try {
          const result = await window.api.saveSettings(update)
          if (!result.ok || !result.settings) {
            setSaveError(result.error ?? '保存失败')
            if (result.hotkeyStatus) {
              setInfo((previous) =>
                previous ? { ...previous, hotkeyStatus: result.hotkeyStatus! } : previous
              )
            }
            return false
          }
          const saved = result.settings
          settingsRef.current = saved
          setSettings(saved)
          setInfo((previous) =>
            previous
              ? { ...previous, hotkeyStatus: result.hotkeyStatus ?? previous.hotkeyStatus }
              : previous
          )
          const latest = draftRef.current
          if (latest) {
            const next = { ...latest }
            if (options?.clearApiKey || next.apiKey.trim() === sentKey) next.apiKey = ''
            draftRef.current = next
            setDraft(next)
          }
          setSavedAt(Date.now())
          return true
        } catch (reason) {
          setSaveError('保存失败：' + (reason instanceof Error ? reason.message : String(reason)))
          return false
        } finally {
          savePending.current -= 1
          if (savePending.current === 0) setSaving(false)
        }
      })
      saveChain.current = task.catch(() => false)
      return task
    },
    []
  )

  const flush = useCallback(async (): Promise<void> => {
    try {
      await runSave()
    } finally {
      window.api.homeFlushDone()
    }
  }, [runSave])

  useEffect(() => {
    const noticeSub = window.api.onHomeNotice(() => {
      void consumeNotices()
      void refreshStats()
    })
    const flushSub = window.api.onHomeFlush(() => {
      void flush()
    })
    return () => {
      window.api.offHomeNotice(noticeSub)
      window.api.offHomeFlush(flushSub)
    }
  }, [consumeNotices, refreshStats, flush])

  useEffect(() => {
    const onFocus = (): void => {
      void consumeNotices()
      void refreshStats()
    }
    const onVisibility = (): void => {
      if (!document.hidden) onFocus()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [consumeNotices, refreshStats])

  const startCapture = async (mode: 'translate' | 'copy'): Promise<void> => {
    setStartError(null)
    setStartingMode(mode)
    try {
      const currentDraft = draftRef.current
      const currentSettings = settingsRef.current
      if (currentDraft && currentSettings && isDirty(currentDraft, currentSettings)) {
        const saved = await runSave()
        if (!saved) return
      }
      const result = await window.api.startCapture(mode)
      if (!result.ok) setStartError(result.error ?? '启动截图失败')
    } catch (reason) {
      setStartError('启动截图失败：' + (reason instanceof Error ? reason.message : String(reason)))
    } finally {
      setStartingMode(null)
    }
  }

  const clearApiKey = (): void => {
    updateDraft({ apiKey: '' })
    void runSave({ clearApiKey: true })
  }

  const clearStats = async (): Promise<void> => {
    await window.api.clearStats()
    await refreshStats()
  }

  const hotkeyStatus = info?.hotkeyStatus
  const platform = info?.platform ?? 'linux'
  const dirty = !!settings && !!draft && isDirty(draft, settings)

  const shortcutText = (accelerator: string, enabled: boolean): string =>
    enabled ? formatAccelerator(accelerator, platform) : '未启用'

  const hotkeyStateText = (state: 'translate' | 'copy', enabled: boolean): string => {
    if (!enabled) return '已停用'
    const current = hotkeyStatus?.[state]
    if (!current) return ''
    return current.registered ? '已注册' : current.error ?? '未注册，可能被其他程序占用'
  }

  if (!settings || !draft || !info) {
    return (
      <div className="home-root">
        <div className="home-loading">
          {saveError ? (
            <>
              <AlertCircleIcon size={22} />
              <span>{saveError}</span>
            </>
          ) : (
            <>
              <SpinnerIcon size={22} />
              <span>加载设置…</span>
            </>
          )}
        </div>
      </div>
    )
  }

  const summary = stats?.summary
  const runs = stats?.runs ?? []
  const latestFallback = runs.slice(0, 12).find((run) => run.ocrFallbackReason)

  return (
    <div className="home-root">
      <div className="home-scroll">
        <header className="home-header">
          <img className="home-logo" src={appIcon} alt="" width={46} height={46} draggable={false} />
          <div className="home-heading">
            <h1>DS-Translator</h1>
            <p>截图翻译 · 截图复制，只做这两件事。</p>
          </div>
          <span className="version">v{info.version}</span>
        </header>

        {notice ? (
          <div className={'banner ' + notice.kind} role={notice.kind === 'error' ? 'alert' : 'status'}>
            {notice.kind === 'error' ? <AlertCircleIcon size={16} /> : <InfoIcon size={16} />}
            <span>{notice.message}</span>
            <button
              type="button"
              className="banner-close"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        ) : null}

        {!settings.hasApiKey ? (
          <div className="banner info">
            <InfoIcon size={16} />
            <span>还没有配置 DeepSeek API Key，填入下方后即可使用截图翻译和截图复制。</span>
          </div>
        ) : null}

        <section className="card quick-card">
          <div className="quick-actions">
            <button
              type="button"
              className="quick-button primary"
              disabled={startingMode !== null}
              onClick={() => void startCapture('translate')}
            >
              <span className="quick-icon">
                <LanguagesIcon size={20} />
              </span>
              <span className="quick-text">
                <span className="quick-title">截图翻译</span>
                <span className="quick-sub">框选区域，识图后流式翻译</span>
              </span>
              <kbd className="quick-kbd">
                {shortcutText(settings.translateHotkey, settings.translateHotkeyEnabled)}
              </kbd>
            </button>
            <button
              type="button"
              className="quick-button"
              disabled={startingMode !== null}
              onClick={() => void startCapture('copy')}
            >
              <span className="quick-icon">
                <CopyIcon size={20} />
              </span>
              <span className="quick-text">
                <span className="quick-title">截图复制</span>
                <span className="quick-sub">框选区域，识别文字并复制</span>
              </span>
              <kbd className="quick-kbd">
                {shortcutText(settings.copyHotkey, settings.copyHotkeyEnabled)}
              </kbd>
            </button>
          </div>
          {startError ? (
            <div className="inline-error" role="alert">
              <AlertCircleIcon size={14} />
              <span>{startError}</span>
            </div>
          ) : null}
        </section>

        <section className="card">
          <h2 className="card-title">DeepSeek</h2>
          <div className="field">
            <label className="field-label" htmlFor="api-key">
              API Key
            </label>
            <div className="input-row">
              <input
                id="api-key"
                className="input grow"
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  settings.hasApiKey
                    ? '已保存' + (settings.apiKeyHint ? '（尾号 ' + settings.apiKeyHint + '）' : '') + '，输入新 Key 可替换'
                    : 'sk-...'
                }
                onChange={(event) => updateDraft({ apiKey: event.target.value })}
                onBlur={() => void runSave()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                }}
              />
              <button
                type="button"
                className="btn ghost"
                onClick={() => setShowKey((value) => !value)}
              >
                {showKey ? '隐藏' : '显示'}
              </button>
              {settings.hasApiKey ? (
                <button type="button" className="btn ghost danger" onClick={clearApiKey}>
                  清除
                </button>
              ) : null}
            </div>
            <span
              className={
                'field-help' + (settings.hasApiKey && settings.apiKeyStorage === 'plain' ? ' warn' : '')
              }
            >
              {settings.hasApiKey && settings.apiKeyStorage === 'plain'
                ? '当前为明文保存（系统密钥链不可用），仅靠本机文件权限保护。'
                : '只保存在本机，优先使用系统密钥链加密。'}
              {settings.hasApiKey && settings.apiKeyHint ? ' 当前尾号 ' + settings.apiKeyHint + '。' : ''}
            </span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="model">
              模型
            </label>
            <input
              id="model"
              className="input"
              list="model-suggestions"
              value={draft.model}
              spellCheck={false}
              onChange={(event) => updateDraft({ model: event.target.value })}
              onBlur={() => void runSave()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
            <datalist id="model-suggestions">
              <option value="deepseek-flash" />
              <option value="deepseek-v4-pro" />
            </datalist>
          </div>

          <div className="startup-row vision-row">
            <div className="startup-info">
              <span className="field-label">Flash 视觉识图</span>
              <span className="field-help">
                用 deepseek-flash 直接读图，通常更快；结构异常时自动回退 DeepSeek OCR。翻译仍使用上面的模型。
              </span>
            </div>
            <Toggle
              checked={draft.fastOcr}
              label="Flash 视觉识图"
              onChange={(value) => {
                updateDraft({ fastOcr: value })
                void runSave()
              }}
            />
          </div>

          <div className="field-row">
            <div className="field grow">
              <label className="field-label" htmlFor="source-lang">
                源语言
              </label>
              <select
                id="source-lang"
                className="input select"
                value={draft.sourceLang}
                onChange={(event) => {
                  updateDraft({ sourceLang: event.target.value })
                  void runSave()
                }}
              >
                {SOURCE_LANGUAGES.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field grow">
              <label className="field-label" htmlFor="target-lang">
                目标语言
              </label>
              <select
                id="target-lang"
                className="input select"
                value={draft.targetLang}
                onChange={(event) => {
                  updateDraft({ targetLang: event.target.value })
                  void runSave()
                }}
              >
                {TARGET_LANGUAGES.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <span className="field-help">请求固定发往 api.deepseek.com，并使用系统代理。</span>
        </section>

        <section className="card">
          <h2 className="card-title">全局快捷键</h2>
          <div className="hotkey-row">
            <div className="hotkey-info">
              <span className="hotkey-name">截图翻译</span>
              <span
                className={
                  'hotkey-status ' +
                  (!draft.translateHotkeyEnabled
                    ? 'off'
                    : hotkeyStatus?.translate.registered
                      ? 'ok'
                      : 'bad')
                }
                title={hotkeyStatus?.translate.error ?? ''}
              >
                {hotkeyStateText('translate', draft.translateHotkeyEnabled)}
              </span>
            </div>
            <HotkeyRecorder
              value={draft.translateHotkey}
              platform={platform}
              disabled={!draft.translateHotkeyEnabled}
              onChange={(accelerator) => {
                updateDraft({ translateHotkey: accelerator })
                void runSave()
              }}
            />
            <Toggle
              checked={draft.translateHotkeyEnabled}
              label="启用截图翻译快捷键"
              onChange={(value) => {
                updateDraft({ translateHotkeyEnabled: value })
                void runSave()
              }}
            />
          </div>
          <div className="hotkey-row">
            <div className="hotkey-info">
              <span className="hotkey-name">截图复制</span>
              <span
                className={
                  'hotkey-status ' +
                  (!draft.copyHotkeyEnabled
                    ? 'off'
                    : hotkeyStatus?.copy.registered
                      ? 'ok'
                      : 'bad')
                }
                title={hotkeyStatus?.copy.error ?? ''}
              >
                {hotkeyStateText('copy', draft.copyHotkeyEnabled)}
              </span>
            </div>
            <HotkeyRecorder
              value={draft.copyHotkey}
              platform={platform}
              disabled={!draft.copyHotkeyEnabled}
              onChange={(accelerator) => {
                updateDraft({ copyHotkey: accelerator })
                void runSave()
              }}
            />
            <Toggle
              checked={draft.copyHotkeyEnabled}
              label="启用截图复制快捷键"
              onChange={(value) => {
                updateDraft({ copyHotkeyEnabled: value })
                void runSave()
              }}
            />
          </div>
          <span className="field-help">
            点击快捷键后按下新组合（需含 Ctrl / Alt / Shift / Win 之一，macOS 可用 ⌘；F1–F24 可单独使用）。Win+Shift+S 等 Windows 系统组合无法被接管。关闭开关会保留绑定但不再注册。
          </span>
        </section>

        <section className="card">
          <div className="startup-row">
            <div className="startup-info">
              <span className="card-title startup-title">开机自启</span>
              <span className="field-help">
                {info.autoStartSupported
                  ? '登录 Windows 后在后台启动并驻留托盘，不打开设置窗口。'
                  : '仅 Windows 打包版支持开机自启；当前环境只保存开关状态。'}
              </span>
            </div>
            <Toggle
              checked={draft.autoStart}
              disabled={!info.autoStartSupported}
              label="开机自启"
              onChange={(value) => {
                updateDraft({ autoStart: value })
                void runSave()
              }}
            />
          </div>
        </section>

        <section className="card">
          <div className="card-head-row">
            <h2 className="card-title">耗时与速度</h2>
            <button
              type="button"
              className="btn ghost small"
              disabled={runs.length === 0}
              onClick={() => void clearStats()}
            >
              清空
            </button>
          </div>
          {runs.length > 0 ? (
            <>
              <div className="summary-grid">
                <div className="summary-chip">
                  <span className="summary-label">平均识图</span>
                  <span className="summary-value">{formatMs(summary?.avgOcrMs)}</span>
                </div>
                <div className="summary-chip">
                  <span className="summary-label">平均首字</span>
                  <span className="summary-value">{formatMs(summary?.avgFirstTokenMs)}</span>
                </div>
                <div className="summary-chip">
                  <span className="summary-label">平均翻译</span>
                  <span className="summary-value">{formatMs(summary?.avgTranslateMs)}</span>
                </div>
                <div className="summary-chip">
                  <span className="summary-label">平均总耗时</span>
                  <span className="summary-value">{formatMs(summary?.avgTotalMs)}</span>
                </div>
              </div>
              {latestFallback ? (
                <div className="stats-fallback-note" title={latestFallback.ocrFallbackReason}>
                  <AlertCircleIcon size={14} />
                  <span>
                    {!latestFallback.ok && !latestFallback.ocrSource
                      ? '最近有视觉识图回退失败：'
                      : '最近有视觉识图失败，已回退到 OCR：'}
                    {clipText(latestFallback.ocrFallbackReason ?? '', 100)}
                  </span>
                </div>
              ) : null}
              <div className="stats-table">
                <div className="stats-row stats-head">
                  <span>时间</span>
                  <span>模式</span>
                  <span title="视觉 / OCR回退 / OCR">识图</span>
                  <span>首字</span>
                  <span>翻译</span>
                  <span>总耗时</span>
                  <span title="产出字数 ÷ 总耗时">字/s</span>
                </div>
                {runs.slice(0, 12).map((run) => {
                  const engineLabel = ocrSourceLabel(run.ocrSource, run.ocrFallbackReason)
                  const rate = runCharsPerSecond(run)
                  const engineTitle = run.ocrFallbackReason
                    ? (!run.ok && !run.ocrSource
                        ? 'Flash 视觉识图失败，回退 OCR 也失败：'
                        : 'Flash 视觉识图失败，已回退 OCR：') + run.ocrFallbackReason
                    : run.ocrSource === 'vision'
                      ? 'Flash 视觉识图成功'
                      : run.ocrSource === 'ocr'
                        ? '当前使用 OCR 识图'
                        : undefined
                  return (
                    <div
                      key={run.id}
                      className={'stats-row' + (run.ok ? '' : ' has-error')}
                      title={statsRowTitle(run)}
                    >
                      <span className="stats-time">
                        <span className={'run-dot ' + (run.ok ? 'ok' : 'bad')} />
                        {formatTime(run.at)}
                      </span>
                      <span className="stats-mode">
                        <span>{modeLabel(run.mode)}</span>
                        {run.model ? <span className="stats-model">{run.model}</span> : null}
                      </span>
                      <span className="stats-ocr">
                        <span>{formatMs(run.ocrMs)}</span>
                        {engineLabel ? (
                          <span
                            className={'engine-chip' + (run.ocrFallbackReason ? ' is-warn' : '')}
                            title={engineTitle}
                          >
                            {run.ocrFallbackReason ? <AlertCircleIcon size={10} /> : null}
                            {engineLabel}
                          </span>
                        ) : null}
                      </span>
                      <span>{formatMs(run.firstTokenMs)}</span>
                      <span>{formatMs(run.translateMs)}</span>
                      <span>{formatMs(run.totalMs)}</span>
                      <span>{formatRate(rate)}</span>
                    </div>
                  )
                })}
              </div>
              <span className="field-help">
                首字 = 从开始翻译到第一段译文出现；总耗时从选完区域开始计算。字/s = 产出字数 ÷ 总耗时（翻译取译文，复制取识别文字）。
                <br />
                识图：视觉 = Flash 视觉识图成功；OCR回退 = 视觉失败后改用 OCR（悬停记录可看原因）；OCR = 未启用视觉。旧记录可能缺少来源或字/s。保留最近 100 次。
              </span>
            </>
          ) : (
            <div className="stats-empty">
              还没有记录。完成一次截图翻译或截图复制后，这里会出现各阶段耗时、识图来源和字/s。
            </div>
          )}
        </section>
      </div>

      <footer className="home-footer">
        <div className="save-state">
          {saveError ? (
            <span className="save-error" title={saveError}>
              <AlertCircleIcon size={14} />
              <span>{saveError}</span>
            </span>
          ) : saving ? (
            <span className="muted">
              <SpinnerIcon size={13} /> 保存中…
            </span>
          ) : dirty ? (
            <span className="dirty">有未保存的更改</span>
          ) : savedAt ? (
            <span className="saved">
              <CheckCircleIcon size={13} /> 已保存
            </span>
          ) : (
            <span className="muted">修改后会自动保存</span>
          )}
        </div>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            void window.api.quit()
          }}
        >
          退出
        </button>
        <button
          type="button"
          className="action-button primary"
          disabled={saving}
          onClick={() => void runSave({ force: true })}
        >
          {saving ? '保存中…' : '保存设置'}
        </button>
      </footer>
    </div>
  )
}
