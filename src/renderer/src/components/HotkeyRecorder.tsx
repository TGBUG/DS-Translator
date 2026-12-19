import { useCallback, useEffect, useRef, useState } from 'react'
import { formatAccelerator } from '@shared/format'
import { MODIFIER_KEYS, acceleratorFromHotkeyEvent } from '@shared/hotkeys'

interface Props {
  value: string
  platform: string
  disabled?: boolean
  onChange: (accelerator: string) => void
}

export function HotkeyRecorder({ value, platform, disabled = false, onChange }: Props) {
  const [recording, setRecording] = useState(false)
  const [hint, setHint] = useState('')
  const recordingRef = useRef(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  const stop = useCallback((): void => {
    if (!recordingRef.current) return
    recordingRef.current = false
    setRecording(false)
    setHint('')
    void window.api.setHotkeysSuspended(false)
  }, [])

  const start = useCallback((): void => {
    if (recordingRef.current) return
    recordingRef.current = true
    setRecording(true)
    setHint('')
    void window.api.setHotkeysSuspended(true)
  }, [])

  useEffect(() => {
    if (!recording) return
    const onPointerDown = (event: MouseEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) stop()
    }
    const onBlurWindow = (): void => stop()
    const onVisibility = (): void => {
      if (document.hidden) stop()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('blur', onBlurWindow)
    document.addEventListener('visibilitychange', onVisibility)
    const handler = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        stop()
        return
      }
      if (MODIFIER_KEYS.has(event.key) || event.repeat) return
      const accelerator = acceleratorFromHotkeyEvent(event, platform)
      if (!accelerator) {
        setHint('需要 Ctrl / Alt / Shift / Win（macOS 为 ⌘）之一；F1–F24 可单独使用')
        return
      }
      stop()
      onChange(accelerator)
    }
    window.addEventListener('keydown', handler, true)
    return () => {
      window.removeEventListener('keydown', handler, true)
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('blur', onBlurWindow)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [recording, onChange, stop, platform])

  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        recordingRef.current = false
        void window.api.setHotkeysSuspended(false)
      }
    }
  }, [])

  return (
    <div className="hotkey-recorder-wrap" ref={wrapRef}>
      <button
        type="button"
        className={'hotkey-recorder' + (recording ? ' recording' : '') + (disabled ? ' is-disabled' : '')}
        onClick={() => {
          if (recording) stop()
          else start()
        }}
        title="点击后按下新的快捷键；Esc 取消"
      >
        {recording ? '请按下快捷键…' : formatAccelerator(value, platform)}
      </button>
      {hint ? <span className="hotkey-hint-text">{hint}</span> : null}
    </div>
  )
}
