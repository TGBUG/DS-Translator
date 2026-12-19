import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeStoredSettings } from '../shared/settings'
import type { StoredSettings } from '../shared/settings'
import { MAX_STORED_RUNS, normalizeStatsRuns } from '../shared/stats'
import type { ApiKeyStorage, RunStats } from '../shared/types'

let warnings: string[] = []
let lastKeyStorage: ApiKeyStorage = 'none'

export function getKeyStorage(): ApiKeyStorage {
  return lastKeyStorage
}

function dataDir(): string {
  const dir = app.getPath('userData')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function settingsFilePath(): string {
  return path.join(dataDir(), 'settings.json')
}

export function statsFilePath(): string {
  return path.join(dataDir(), 'stats.json')
}

function canEncrypt(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
      // Electron falls back to "basic_text" when no keyring is available. That
      // is not meaningful encryption; keep the file honest and readable.
      if (safeStorage.getSelectedStorageBackend() === 'basic_text') return false
    }
    return true
  } catch {
    return false
  }
}

function atomicWrite(file: string, contents: string, mode = 0o600): void {
  const temp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(temp, contents, { encoding: 'utf8', mode })
  fs.renameSync(temp, file)
}

function backupCorrupt(file: string): string | null {
  try {
    const backup = file + '.corrupt-' + Date.now()
    fs.copyFileSync(file, backup)
    try {
      fs.chmodSync(backup, 0o600)
    } catch {
      // best effort; copyFileSync uses the default umask on some platforms
    }
    return backup
  } catch {
    return null
  }
}

export function consumeConfigWarnings(): string[] {
  const copy = warnings
  warnings = []
  return copy
}

export function loadSettings(): StoredSettings {
  const file = settingsFilePath()
  lastKeyStorage = 'none'
  if (!fs.existsSync(file)) return normalizeStoredSettings({})
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    const backup = backupCorrupt(file)
    warnings.push(
      '设置文件读取失败' +
        (backup ? '，已备份为 ' + path.basename(backup) : '') +
        '，已使用默认设置。' +
        (error instanceof Error ? '（' + error.message + '）' : '')
    )
    return normalizeStoredSettings({})
  }
  if (!raw || typeof raw !== 'object') return normalizeStoredSettings({})
  const record = { ...(raw as Record<string, unknown>) }
  let storage: ApiKeyStorage = 'none'

  if (record.apiKeyEncoding === 'safeStorage' && typeof record.apiKey === 'string' && record.apiKey) {
    try {
      const decrypted = safeStorage.decryptString(Buffer.from(record.apiKey, 'base64'))
      record.apiKey = decrypted
      storage = 'encrypted'
    } catch {
      warnings.push('无法解密已保存的 API Key（系统密钥环可能已变化），请重新填写。')
      record.apiKey = ''
    }
  } else if (typeof record.apiKey === 'string' && record.apiKey) {
    storage = 'plain'
  }
  delete record.apiKeyEncoding
  const settings = normalizeStoredSettings(record)
  if (!settings.apiKey) storage = 'none'
  else if (storage === 'none') storage = 'plain' // migrated from the old Glance shape
  lastKeyStorage = storage
  return settings
}

export function saveSettings(settings: StoredSettings): void {
  const payload: Record<string, unknown> = {
    version: 1,
    model: settings.model,
    sourceLang: settings.sourceLang,
    targetLang: settings.targetLang,
    translateHotkey: settings.translateHotkey,
    translateHotkeyEnabled: settings.translateHotkeyEnabled,
    copyHotkey: settings.copyHotkey,
    copyHotkeyEnabled: settings.copyHotkeyEnabled,
    autoStart: settings.autoStart,
    fastOcr: settings.fastOcr
  }
  let storage: ApiKeyStorage = 'none'
  if (settings.apiKey) {
    if (canEncrypt()) {
      payload.apiKey = safeStorage.encryptString(settings.apiKey).toString('base64')
      payload.apiKeyEncoding = 'safeStorage'
      storage = 'encrypted'
    } else {
      payload.apiKey = settings.apiKey
      payload.apiKeyEncoding = 'plain'
      storage = 'plain'
    }
  } else {
    payload.apiKey = ''
    payload.apiKeyEncoding = 'plain'
  }
  atomicWrite(settingsFilePath(), JSON.stringify(payload, null, 2))
  lastKeyStorage = storage
}

export function loadStats(): RunStats[] {
  const file = statsFilePath()
  if (!fs.existsSync(file)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (Array.isArray(raw)) return normalizeStatsRuns(raw)
    if (raw && typeof raw === 'object') {
      return normalizeStatsRuns((raw as Record<string, unknown>).runs)
    }
  } catch {
    // corrupted stats are not worth blocking the app over
  }
  return []
}

export function recordRun(run: RunStats): RunStats[] {
  const runs = [run, ...loadStats()].slice(0, MAX_STORED_RUNS)
  try {
    atomicWrite(statsFilePath(), JSON.stringify({ version: 1, runs }, null, 2))
  } catch (error) {
    console.error('[ds-translator] failed to write stats:', error)
  }
  return runs
}

export function clearRuns(): void {
  try {
    atomicWrite(statsFilePath(), JSON.stringify({ version: 1, runs: [] }, null, 2))
  } catch (error) {
    console.error('[ds-translator] failed to clear stats:', error)
  }
}

