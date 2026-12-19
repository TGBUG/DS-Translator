import { app, dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { AppController } from './app-controller'
import { setQuitting } from './windows'

app.setName('DS-Translator')

// A small 2D tray app: software compositing is enough and avoids keeping a
// hardware GPU process alive while idle. Also drop Chromium's spare renderer.
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess')

const userDataOverride = process.env.DS_TRANSLATOR_USER_DATA?.trim()
if (userDataOverride) app.setPath('userData', userDataOverride)

/**
 * One-time carry-over for people updating from the GlanceNext builds: the new
 * product name changes Electron's userData directory. Never overwrite an
 * existing new settings file.
 */
function migrateLegacyUserData(): void {
  if (userDataOverride) return
  try {
    const newDir = app.getPath('userData')
    if (fs.existsSync(path.join(newDir, 'settings.json'))) return
    const oldDir = path.join(path.dirname(newDir), 'GlanceNext')
    if (!fs.existsSync(path.join(oldDir, 'settings.json'))) return
    fs.mkdirSync(newDir, { recursive: true })
    for (const name of ['settings.json', 'stats.json']) {
      const source = path.join(oldDir, name)
      const target = path.join(newDir, name)
      if (!fs.existsSync(source)) continue
      fs.copyFileSync(source, target)
      try {
        fs.chmodSync(target, 0o600)
      } catch {
        // best effort on platforms without POSIX modes
      }
    }
    console.warn('[ds-translator] migrated settings from legacy GlanceNext user data')
  } catch (error) {
    console.warn('[ds-translator] legacy settings migration failed:', error)
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  const controller = new AppController()
  let ready = false
  let quitPhase: 'idle' | 'flushing' | 'ready' = 'idle'

  app.on('second-instance', () => {
    if (ready) controller.focusExisting()
  })

  process.on('uncaughtException', (error) => {
    console.error('[ds-translator] uncaught exception:', error)
  })
  process.on('unhandledRejection', (reason) => {
    console.error('[ds-translator] unhandled rejection:', reason)
  })

  app.whenReady().then(() => {
    ready = true
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.tgbug.dstranslator')
    }
    migrateLegacyUserData()
    const startHidden = process.argv.includes('--hidden')
    try {
      controller.init({ startHidden })
    } catch (error) {
      console.error('[ds-translator] failed to initialise:', error)
      dialog.showErrorBox(
        'DS-Translator 启动失败',
        error instanceof Error ? error.message : String(error)
      )
      app.quit()
    }
  })

  app.on('activate', () => {
    if (ready) controller.showHome()
  })

  // Tray-resident app: closing every window must not quit the process.
  app.on('window-all-closed', () => {
    // Intentionally empty.
  })

  app.on('before-quit', (event) => {
    if (quitPhase === 'ready') {
      controller.shutdown()
      return
    }
    event.preventDefault()
    if (quitPhase === 'flushing') return
    quitPhase = 'flushing'
    setQuitting(true)
    // Stop capture / sessions / hotkeys immediately, but keep the home window
    // alive long enough to flush an in-progress API key or model edit.
    controller.shutdown()
    void controller
      .flushForQuit()
      .catch((error) => console.error('[ds-translator] final settings flush failed:', error))
      .finally(() => {
        quitPhase = 'ready'
        controller.shutdown()
        app.quit()
      })
  })

  app.on('will-quit', () => {
    controller.shutdown()
  })
}
