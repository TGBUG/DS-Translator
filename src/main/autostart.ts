import { app } from 'electron'
import { execFile } from 'node:child_process'
import {
  AUTOSTART_RUN_KEY,
  AUTOSTART_VALUE_NAME,
  autoStartEntryMatchesOutput,
  autoStartExecutable,
  isAutoStartValueMissingError,
  windowsAutoStartCommand
} from '../shared/autostart'

// Windows Run key. The command is written like a normal login item so Windows
// starts the app with --hidden; the app therefore shows no window at login and
// stays in the tray.
const RUN_KEY = AUTOSTART_RUN_KEY
const VALUE_NAME = AUTOSTART_VALUE_NAME

export interface AutoStartResult {
  ok: boolean
  error?: string
}

function runReg(args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? '')
      })
    })
  })
}

/** Only packaged Windows builds have a stable executable path to register. */
export function autoStartSupported(): boolean {
  return process.platform === 'win32' && app.isPackaged
}

function currentAutoStartExecutable(): string {
  return autoStartExecutable(process.execPath, process.env.PORTABLE_EXECUTABLE_FILE)
}

export async function setAutoStart(enabled: boolean): Promise<AutoStartResult> {
  if (!autoStartSupported()) {
    return { ok: false, error: '开机自启仅支持 Windows 打包版' }
  }
  if (enabled) {
    const command = windowsAutoStartCommand(currentAutoStartExecutable())
    const result = await runReg([
      'add',
      RUN_KEY,
      '/v',
      VALUE_NAME,
      '/t',
      'REG_SZ',
      '/d',
      command,
      '/f'
    ])
    return result.ok
      ? { ok: true }
      : { ok: false, error: (result.stderr || result.stdout || '写入注册表失败').trim() }
  }
  const result = await runReg(['delete', RUN_KEY, '/v', VALUE_NAME, '/f'])
  if (result.ok) return { ok: true }
  const detail = (result.stderr || result.stdout || '').trim()
  if (isAutoStartValueMissingError(detail)) return { ok: true }
  return { ok: false, error: detail || '删除开机自启注册表项失败' }
}

/** null means unsupported (false when a supported lookup failed). */
export async function isAutoStartEnabled(): Promise<boolean | null> {
  if (!autoStartSupported()) return null
  const result = await runReg(['query', RUN_KEY, '/v', VALUE_NAME])
  if (!result.ok) return false
  // A moved portable executable leaves an entry pointing at the old path; treat
  // that as not configured so the next launch/sync rewrites it.
  return autoStartEntryMatchesOutput(result.stdout, currentAutoStartExecutable())
}
