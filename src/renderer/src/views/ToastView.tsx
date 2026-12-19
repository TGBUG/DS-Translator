import type { CSSProperties } from 'react'
import { AlertCircleIcon, CheckCircleIcon, InfoIcon, SpinnerIcon } from '../components/icons'

const KIND_CLASS: Record<string, string> = {
  success: 'success',
  error: 'error',
  info: 'info',
  loading: 'loading'
}

export function ToastView() {
  const params = new URLSearchParams(window.location.search)
  const kind = KIND_CLASS[params.get('kind') ?? 'info'] ?? 'info'
  const message = params.get('message') ?? ''
  const duration = Math.max(0, Number(params.get('duration') ?? '0'))

  const style: CSSProperties = {}
  if (duration > 0) {
    style.animation =
      'toastIn 160ms ease-out both, toastOut 260ms ease-in ' + Math.max(0, duration - 260) + 'ms forwards'
  } else {
    style.animation = 'toastIn 160ms ease-out both'
  }

  return (
    <div className="toast-root">
      <div className={'toast-card ' + kind} style={style}>
        <span className="toast-icon">
          {kind === 'error' ? (
            <AlertCircleIcon size={20} />
          ) : kind === 'success' ? (
            <CheckCircleIcon size={20} />
          ) : kind === 'loading' ? (
            <SpinnerIcon size={20} />
          ) : (
            <InfoIcon size={20} />
          )}
        </span>
        <span className="toast-message">{message}</span>
      </div>
    </div>
  )
}
