'use strict'

const { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, screen, shell } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { performance } = require('node:perf_hooks')

const PROBE_NAME = 'DS-Translator Capture Probe'
const CAPTURE_SOURCE_TIMEOUT_MS = 10000
const PREVIEW_JPEG_QUALITY = 80
const REVEAL_FALLBACK_MS = 2500
const POST_SHOW_TIMEOUT_MS = 1500
const VISIBLE_HOLD_MS = 90
const ROUND_GAP_MS = 150
const CONTROL_CLEAR_MS = 200
const HOME_HIDE_WAIT_MS = 120
const MAX_ROUNDS = 20
const ABORT_ACCELERATOR = 'CommandOrControl+Alt+Shift+Q'

app.setName(PROBE_NAME)
// Mirror the current product startup flags (src/main/index.ts).
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess')

const state = {
  running: false,
  abortRequested: false,
  abortShortcutRegistered: false,
  control: null,
  activeRound: null,
  lastReport: null,
  lastReportPath: null
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()

let PATHS = null

function buildPaths() {
  const appPath = app.getAppPath()
  const generated = path.join(appPath, 'assets', 'generated')
  return {
    appPath,
    generated,
    productPreload: path.join(generated, 'preload', 'index.js'),
    productRenderer: path.join(generated, 'renderer', 'index.html'),
    productManifest: path.join(generated, 'manifest.json'),
    icon: process.platform === 'win32' ? path.join(generated, 'icon.ico') : path.join(generated, 'icon.png'),
    controlPreload: path.join(__dirname, 'probe-preload.cjs'),
    controlHtml: path.join(__dirname, 'control.html')
  }
}

function ensureAssets() {
  const required = [
    ['overlay 页面', PATHS.productRenderer],
    ['overlay preload', PATHS.productPreload],
    ['控制窗 preload', PATHS.controlPreload],
    ['控制窗页面', PATHS.controlHtml],
    ['图标', PATHS.icon]
  ]
  for (const [label, file] of required) {
    if (!fs.existsSync(file)) throw new Error('缺少 ' + label + '：' + file)
  }
}

function now() {
  return performance.now()
}

function round1(value) {
  return Math.round(value * 10) / 10
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

function safeError(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) }
    )
  })
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function offscreenWarmEnabled() {
  return process.platform === 'win32' || process.env.DS_TRANSLATOR_FORCE_OFFSCREEN_WARM === '1'
}

function physicalSize(display) {
  return {
    width: Math.max(1, Math.round(display.size.width * display.scaleFactor)),
    height: Math.max(1, Math.round(display.size.height * display.scaleFactor))
  }
}

function pickSourceForDisplay(sources, display, displays) {
  const byDisplayId = sources.find(
    (source) => source.display_id && String(source.display_id) === String(display.id)
  )
  if (byDisplayId) return byDisplayId
  const index = displays.findIndex((item) => item.id === display.id)
  if (index >= 0) {
    const byIndex = sources[index]
    if (byIndex && (!byIndex.display_id || byIndex.display_id === String(display.id))) return byIndex
  }
  if (sources.length === 1) return sources[0]
  if (sources.length === displays.length && index >= 0) return sources[index]
  return sources[0]
}

function offscreenBounds(displays, target, gap) {
  const margin = gap ?? 32
  if (displays.length === 0) {
    return { x: target.x - target.width - margin, y: target.y - target.height - margin, width: target.width, height: target.height }
  }
  const left = Math.min(...displays.map((display) => display.bounds.x))
  const top = Math.min(...displays.map((display) => display.bounds.y))
  return { x: left - target.width - margin, y: top - target.height - margin, width: target.width, height: target.height }
}

function collectEnvironment() {
  const manifest = readJson(PATHS.productManifest)
  const displays = screen.getAllDisplays().map((display, index) => ({
    index,
    id: display.id,
    label: display.label,
    primary: display.id === screen.getPrimaryDisplay().id,
    bounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height },
    size: { width: display.size.width, height: display.size.height },
    scaleFactor: display.scaleFactor,
    rotation: display.rotation
  }))
  return {
    generatedAt: new Date().toISOString(),
    tool: {
      name: PROBE_NAME,
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch
    },
    os: {
      release: os.release(),
      version: os.version(),
      arch: os.arch(),
      cpu: os.cpus()[0] ? os.cpus()[0].model : null,
      totalMemoryMB: Math.round(os.totalmem() / 1048576)
    },
    displays,
    offscreenWarm: offscreenWarmEnabled(),
    flags: {
      hardwareAccelerationDisabled: true,
      spareRendererDisabled: true
    },
    sampling: {
      captureMode: 'translate',
      previewJpegQuality: PREVIEW_JPEG_QUALITY,
      sourceTypes: ['screen'],
      fetchWindowIcons: false,
      controlWindowDestroyedBeforeMeasurement: true,
      usesProductOverlayRenderer: true,
      usesProductPreload: true,
      abortShortcutAccelerator: ABORT_ACCELERATOR,
      abortShortcutRegistered: state.abortShortcutRegistered
    },
    testedProduct: manifest
  }
}

function mark(round, key) {
  if (!Object.prototype.hasOwnProperty.call(round.marks, key)) {
    round.marks[key] = round1(now() - round.anchorAt)
  }
  return round.marks[key]
}

function createRound(index) {
  let resolveData = () => undefined
  let resolveReveal = () => undefined
  const dataReady = new Promise((resolve) => { resolveData = resolve })
  const revealReady = new Promise((resolve) => { resolveReveal = resolve })
  return {
    index,
    id: randomUUID(),
    startedAt: null,
    preludeMs: 0,
    anchorAt: 0,
    marks: {},
    durations: {},
    errors: [],
    display: null,
    win: null,
    fullImage: null,
    payload: null,
    dataUrl: null,
    capture: {},
    revealFallback: false,
    revealStarted: false,
    allowClose: false,
    closing: false,
    displayPromise: null,
    fallbackTimer: null,
    dataReady,
    resolveData,
    revealReady,
    resolveReveal
  }
}

function createOverlayWindow(round) {
  mark(round, 'windowCreateStart')
  const win = new BrowserWindow({
    x: round.display.bounds.x,
    y: round.display.bounds.y,
    width: round.display.bounds.width,
    height: round.display.bounds.height,
    frame: false,
    show: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    backgroundColor: '#000000',
    title: 'DS-Translator 截图',
    webPreferences: {
      preload: PATHS.productPreload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  })
  mark(round, 'windowCreated')
  round.win = win
  win.setAlwaysOnTop(true, 'screen-saver')
  win.on('focus', () => {
    if (!win.isDestroyed()) win.setAlwaysOnTop(true, 'screen-saver')
  })
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.on('close', (event) => {
    if (!round.allowClose) event.preventDefault()
  })
  win.on('closed', () => {
    if (round.win === win) round.win = null
  })
  win.webContents.on('dom-ready', () => mark(round, 'domReady'))
  win.webContents.on('did-finish-load', () => mark(round, 'loadFinished'))
  win.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame) round.errors.push('did-fail-load ' + code + ': ' + description)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    round.errors.push('render-process-gone: ' + details.reason)
  })
  mark(round, 'loadStart')
  win.loadFile(PATHS.productRenderer, {
    query: { view: 'overlay', captureId: round.id, displayId: String(round.display.id) }
  }).catch((error) => {
    round.errors.push('loadFile: ' + safeError(error))
  })
  return win
}

function startRevealFallback(round) {
  if (round.revealStarted) return
  round.fallbackTimer = setTimeout(() => {
    if (state.activeRound !== round || round.revealStarted) return
    round.revealFallback = true
    mark(round, 'mainFallback')
    round.errors.push('overlay ready handshake timed out; main 2500ms fallback used')
    revealRound(round)
  }, REVEAL_FALLBACK_MS)
  round.fallbackTimer.unref?.()
}

function warmOverlay(round) {
  const win = round.win
  if (!win || win.isDestroyed() || win.isVisible()) return
  win.setBounds(offscreenBounds(screen.getAllDisplays(), round.display.bounds))
  win.setIgnoreMouseEvents(true)
  win.showInactive()
  mark(round, 'offscreenWarm')
}

function measureDisplay(round) {
  const win = round.win
  if (!win || win.isDestroyed()) return Promise.resolve()
  let timer = null
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('post-show rAF timeout')), POST_SHOW_TIMEOUT_MS)
  })
  const frames = win.webContents.executeJavaScript(
    'new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now()))) })',
    true
  )
  return Promise.race([frames, timeout])
    .then(() => {
      if (state.activeRound === round) mark(round, 'displayed')
    })
    .catch((error) => {
      round.errors.push('post-show first-frame probe: ' + safeError(error))
    })
    .finally(() => {
      if (timer !== null) clearTimeout(timer)
    })
}

function revealRound(round) {
  if (round.revealStarted) return
  round.revealStarted = true
  if (round.fallbackTimer) {
    clearTimeout(round.fallbackTimer)
    round.fallbackTimer = null
  }
  const win = round.win
  if (!win || win.isDestroyed()) {
    round.errors.push('reveal skipped: window was destroyed')
    round.resolveReveal()
    return
  }
  mark(round, 'showStart')
  try {
    win.setBounds(round.display.bounds)
    win.setAlwaysOnTop(true, 'screen-saver')
    if (!win.isVisible()) win.show()
    win.setIgnoreMouseEvents(false)
    win.focus()
    win.setAlwaysOnTop(true, 'screen-saver')
  } catch (error) {
    round.errors.push('show: ' + safeError(error))
  }
  mark(round, 'showReturned')
  round.resolveReveal()
  round.displayPromise = measureDisplay(round)
}

function startCapturePath(round) {
  mark(round, 'getSourcesStart')
  return (async () => {
    try {
      const size = physicalSize(round.display)
      const sources = await withTimeout(
        desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: size,
          fetchWindowIcons: false
        }),
        CAPTURE_SOURCE_TIMEOUT_MS,
        '获取屏幕画面超时'
      )
      mark(round, 'getSourcesEnd')
      round.capture.sourceCount = sources.length
      const source = pickSourceForDisplay(sources, round.display, screen.getAllDisplays())
      if (!source || source.thumbnail.isEmpty()) throw new Error('没有获取到屏幕画面')
      round.capture.sourceDisplayId = source.display_id || null
      round.capture.sourceName = source.name
      const imageSize = source.thumbnail.getSize()
      round.capture.imageWidth = imageSize.width
      round.capture.imageHeight = imageSize.height
      round.fullImage = source.thumbnail
      mark(round, 'jpegStart')
      const preview = source.thumbnail.toJPEG(PREVIEW_JPEG_QUALITY)
      mark(round, 'jpegEnd')
      if (preview.length === 0) throw new Error('生成截图预览失败')
      round.capture.jpegBytes = preview.length
      mark(round, 'base64Start')
      const dataUrl = 'data:image/jpeg;base64,' + preview.toString('base64')
      mark(round, 'base64End')
      round.capture.dataUrlChars = dataUrl.length
      round.dataUrl = dataUrl
      round.payload = {
        captureId: round.id,
        displayId: round.display.id,
        mode: 'translate',
        dataUrl,
        imageWidth: imageSize.width,
        imageHeight: imageSize.height,
        displayBounds: {
          x: round.display.bounds.x,
          y: round.display.bounds.y,
          width: round.display.bounds.width,
          height: round.display.bounds.height
        },
        scaleFactor: round.display.scaleFactor
      }
      mark(round, 'dataReady')
      round.resolveData()
      if (offscreenWarmEnabled()) warmOverlay(round)
      startRevealFallback(round)
    } catch (error) {
      round.errors.push('capture: ' + safeError(error))
      round.resolveData()
      throw error
    }
  })()
}

async function closeRoundWindow(round) {
  if (round.closing) return
  round.closing = true
  if (round.fallbackTimer) {
    clearTimeout(round.fallbackTimer)
    round.fallbackTimer = null
  }
  round.allowClose = true
  const win = round.win
  if (win && !win.isDestroyed()) {
    await new Promise((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const timer = setTimeout(() => {
        if (!win.isDestroyed()) win.destroy()
        finish()
      }, 900)
      win.once('closed', () => {
        clearTimeout(timer)
        finish()
      })
      try { win.close() } catch {
        clearTimeout(timer)
        finish()
      }
    })
  }
  round.resolveData()
  round.resolveReveal()
  round.payload = null
  round.dataUrl = null
  round.fullImage = null
}

function finalizeRound(round) {
  const marks = round.marks
  const durations = {}
  const has = (key) => Object.prototype.hasOwnProperty.call(marks, key)
  const diff = (a, b) => has(a) && has(b) ? round1(marks[b] - marks[a]) : undefined
  durations.windowCreateMs = diff('windowCreateStart', 'windowCreated')
  durations.pageDomReadyMs = diff('loadStart', 'domReady')
  durations.pageLoadMs = diff('loadStart', 'loadFinished')
  if (has('domReady') && has('payloadRequested') && marks.payloadRequested >= marks.domReady) {
    durations.domReadyToPayloadMs = round1(marks.payloadRequested - marks.domReady)
  }
  durations.getSourcesMs = diff('getSourcesStart', 'getSourcesEnd')
  durations.jpegEncodeMs = diff('jpegStart', 'jpegEnd')
  durations.base64Ms = diff('base64Start', 'base64End')
  if (has('payloadRequested')) durations.pageReadyMs = marks.payloadRequested
  if (has('dataReady')) durations.captureReadyMs = marks.dataReady
  if (has('payloadResolved')) durations.payloadResolvedMs = marks.payloadResolved
  if (has('overlayReady')) durations.overlayReadyMs = marks.overlayReady
  if (has('overlayReady') && has('payloadResolved')) durations.decodeRevealMs = round1(marks.overlayReady - marks.payloadResolved)
  if (has('overlayReady') && has('showStart')) durations.readyToShowMs = round1(marks.showStart - marks.overlayReady)
  durations.showCallMs = diff('showStart', 'showReturned')
  if (has('showReturned')) durations.totalToShowMs = marks.showReturned
  if (has('showReturned') && has('displayed')) durations.postShowMs = round1(marks.displayed - marks.showReturned)
  if (has('displayed')) durations.totalToDisplayedMs = marks.displayed
  if (has('showReturned')) durations.totalToShowWithPreludeMs = round1(round.preludeMs + marks.showReturned)
  if (has('displayed')) durations.totalToDisplayedWithPreludeMs = round1(round.preludeMs + marks.displayed)
  round.durations = durations
}

function serializeRound(round) {
  const ok = round.errors.length === 0 && typeof round.durations.totalToShowMs === 'number'
  return {
    index: round.index,
    startedAt: round.startedAt,
    preludeMs: round.preludeMs,
    ok,
    revealFallback: round.revealFallback,
    display: round.display ? {
      id: round.display.id,
      bounds: { x: round.display.bounds.x, y: round.display.bounds.y, width: round.display.bounds.width, height: round.display.bounds.height },
      size: { width: round.display.size.width, height: round.display.size.height },
      scaleFactor: round.display.scaleFactor
    } : null,
    marks: round.marks,
    durations: round.durations,
    capture: round.capture,
    errors: round.errors
  }
}

function collectStat(values) {
  const clean = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b)
  if (clean.length === 0) return { n: 0, min: null, median: null, max: null }
  const middle = Math.floor(clean.length / 2)
  const median = clean.length % 2 === 0 ? (clean[middle - 1] + clean[middle]) / 2 : clean[middle]
  return { n: clean.length, min: round1(clean[0]), median: round1(median), max: round1(clean[clean.length - 1]) }
}

function ms(value) {
  return typeof value === 'number' ? round1(value).toFixed(1) + ' ms' : '—'
}

function buildSummary(rounds, options, environment) {
  const paths = {
    totalToShowMs: (round) => round.durations.totalToShowMs,
    totalToDisplayedMs: (round) => round.durations.totalToDisplayedMs,
    totalToShowWithPreludeMs: (round) => round.durations.totalToShowWithPreludeMs,
    totalToDisplayedWithPreludeMs: (round) => round.durations.totalToDisplayedWithPreludeMs,
    windowCreateMs: (round) => round.durations.windowCreateMs,
    pageDomReadyMs: (round) => round.durations.pageDomReadyMs,
    pageLoadMs: (round) => round.durations.pageLoadMs,
    domReadyToPayloadMs: (round) => round.durations.domReadyToPayloadMs,
    pageReadyMs: (round) => round.durations.pageReadyMs,
    captureReadyMs: (round) => round.durations.captureReadyMs,
    payloadResolvedMs: (round) => round.durations.payloadResolvedMs,
    overlayReadyMs: (round) => round.durations.overlayReadyMs,
    getSourcesMs: (round) => round.durations.getSourcesMs,
    jpegEncodeMs: (round) => round.durations.jpegEncodeMs,
    base64Ms: (round) => round.durations.base64Ms,
    decodeRevealMs: (round) => round.durations.decodeRevealMs,
    readyToShowMs: (round) => round.durations.readyToShowMs,
    showCallMs: (round) => round.durations.showCallMs,
    postShowMs: (round) => round.durations.postShowMs
  }
  const stats = {}
  for (const [key, pick] of Object.entries(paths)) {
    stats[key] = collectStat(rounds.map(pick))
  }
  const fallbackCount = rounds.filter((round) => round.revealFallback).length
  const errorCount = rounds.reduce((total, round) => total + round.errors.length, 0)
  const page = stats.pageReadyMs
  const capture = stats.captureReadyMs
  const decode = stats.decodeRevealMs
  const show = stats.showCallMs
  const post = stats.postShowMs
  const totalShow = stats.totalToShowMs
  const totalDisplay = stats.totalToDisplayedMs
  const parts = []
  if (page.n && capture.n) {
    const delta = round1(page.median - capture.median)
    if (Math.abs(delta) < 15) {
      parts.push('前段并行：窗口/页面 React 启动 [' + ms(page.median) + '] 与抓屏+编码 [' + ms(capture.median) + '] 基本同时完成。')
    } else if (delta > 0) {
      parts.push('前段卡点：窗口/页面 React 启动 [' + ms(page.median) + '] 比抓屏+编码 [' + ms(capture.median) + '] 慢 ' + ms(delta) + '。')
    } else {
      parts.push('前段卡点：抓屏+编码 [' + ms(capture.median) + '] 比窗口/页面 React 启动 [' + ms(page.median) + '] 慢 ' + ms(Math.abs(delta)) + '。')
    }
  } else {
    parts.push('未拿到完整的前段并行数据（页面就绪或抓屏就绪缺失）。')
  }
  if (stats.pageReadyMs.n) {
    const detail = []
    if (stats.windowCreateMs.n) detail.push('BrowserWindow 创建 ' + ms(stats.windowCreateMs.median))
    if (stats.pageDomReadyMs.n) detail.push('导航→DOM ready ' + ms(stats.pageDomReadyMs.median))
    if (stats.domReadyToPayloadMs.n) detail.push('DOM ready→取图请求 ' + ms(stats.domReadyToPayloadMs.median))
    if (detail.length) parts.push('页面侧细分（中位数）：' + detail.join('，') + '。')
  }
  const captureDetail = []
  if (stats.getSourcesMs.n) captureDetail.push('getSources ' + ms(stats.getSourcesMs.median))
  if (stats.jpegEncodeMs.n) captureDetail.push('JPEG ' + ms(stats.jpegEncodeMs.median))
  if (captureDetail.length) parts.push('抓屏侧细分（中位数）：' + captureDetail.join('，') + '。')
  if (decode.n) {
    parts.push('IPC 回传+解码+首帧等待中位数 ' + ms(decode.median) + (decode.median >= 200 ? '；偏高，可能是隐藏窗口 rAF 的 250 ms 兜底，也可能是图像解码/IPC 较慢，需结合 offscreen warm 开关对照。' : '。'))
  }
  if (show.n) parts.push('show() 调用耗时中位数 ' + ms(show.median) + '。')
  if (post.n) parts.push('显示后首帧中位数 ' + ms(post.median) + '。')
  if (totalDisplay.n) {
    parts.push('从开始创建 overlay 窗口算起，到显示后首帧中位数 ' + ms(totalDisplay.median) + '。')
    const delta = round1(totalDisplay.median - 500)
    parts.push(delta <= 0 ? '在本测量边界内已达到 0.5 s 目标。' : '在本测量边界内距 0.5 s 目标还差约 ' + ms(delta) + '。')
  } else if (totalShow.n) {
    parts.push('从开始创建 overlay 窗口算起，到 show() 返回中位数 ' + ms(totalShow.median) + '。')
  }
  parts.push('本程序只模拟 Home 已销毁的场景；Home 可见时产品保留的 Home renderer 以及 flush/hide 均不在上述数字内。')
  if (fallbackCount > 0) parts.push('有 ' + fallbackCount + ' 轮触发主进程 2.5 s 兜底。')
  if (!environment.offscreenWarm) parts.push('本机没有走 Windows 离屏预热路径；解码/首帧可能包含隐藏窗口 rAF 的等待，不能直接代表 Windows。')
  if (options.addHomeWaitMs > 0) parts.push('每轮开始前另加了 ' + options.addHomeWaitMs + ' ms 固定等待（模仿 Home 隐藏等待），上面的核心阶段不含这段时间。')
  if (environment.testedProduct && environment.testedProduct.product && environment.testedProduct.product.sourceDirty) {
    parts.push('注意：被测 overlay 资源来自含未提交修改的产品源码。')
  }
  if (errorCount > 0) parts.push('有 ' + errorCount + ' 个错误，详见每轮的 errors。')
  return { stats, revealFallbackCount: fallbackCount, errorCount, analysis: parts.join(' ') }
}

function saveReport(report) {
  const dir = path.join(app.getPath('userData'), 'reports')
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = path.join(dir, 'capture-probe-' + stamp + '.json')
  const serialized = { ...report, savedPath: file }
  fs.writeFileSync(file, JSON.stringify(serialized, null, 2), 'utf8')
  report.savedPath = file
  return file
}

function buildReport(environment, serializedRounds, options) {
  const summary = buildSummary(serializedRounds, options, environment)
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    environment,
    options,
    rounds: serializedRounds,
    summary
  }
}

function normalizeOptions(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const requested = Number(source.rounds)
  const rounds = Number.isFinite(requested) ? clamp(Math.round(requested), 1, MAX_ROUNDS) : 5
  return {
    rounds,
    addHomeWaitMs: source.addHomeWait ? HOME_HIDE_WAIT_MS : 0
  }
}

async function runProbe(options) {
  const environment = collectEnvironment()
  const rounds = []
  await sleep(CONTROL_CLEAR_MS)
  for (let index = 0; index < options.rounds; index += 1) {
    if (state.abortRequested) break
    const preludeMs = options.addHomeWaitMs || 0
    if (preludeMs > 0) {
      await sleep(preludeMs)
      if (state.abortRequested) break
    }
    const round = createRound(index)
    round.preludeMs = preludeMs
    state.activeRound = round
    try {
      round.startedAt = new Date().toISOString()
      round.anchorAt = now()
      round.display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      round.win = createOverlayWindow(round)
      await startCapturePath(round)
      await round.revealReady
      if (round.displayPromise) await round.displayPromise
      await sleep(VISIBLE_HOLD_MS)
      await closeRoundWindow(round)
    } catch (error) {
      round.errors.push('round: ' + safeError(error))
      await closeRoundWindow(round)
    } finally {
      finalizeRound(round)
      rounds.push(serializeRound(round))
      state.activeRound = null
      await sleep(ROUND_GAP_MS)
    }
  }
  const report = buildReport(environment, rounds, options)
  if (state.abortRequested) {
    report.aborted = true
    report.summary.analysis += ' 测量被用户中止。'
  }
  let savedPath = null
  try {
    savedPath = saveReport(report)
    report.savedPath = savedPath
  } catch (error) {
    report.saveError = safeError(error)
  }
  state.lastReport = report
  state.lastReportPath = savedPath
  return report
}

function abortBatch() {
  if (!state.running) return
  state.abortRequested = true
  const round = state.activeRound
  if (!round || round.closing) return
  if (!round.errors.includes('aborted by user')) round.errors.push('aborted by user')
  void closeRoundWindow(round)
}

function registerAbortShortcut() {
  try {
    const registered = globalShortcut.register(ABORT_ACCELERATOR, abortBatch)
    state.abortShortcutRegistered = Boolean(registered)
    if (!registered) console.warn('[capture-probe] abort shortcut was not registered')
  } catch (error) {
    state.abortShortcutRegistered = false
    console.warn('[capture-probe] abort shortcut unavailable:', safeError(error))
  }
}

function unregisterAbortShortcut() {
  try { globalShortcut.unregister(ABORT_ACCELERATOR) } catch {}
  state.abortShortcutRegistered = false
}

function createProbeWindow(mode) {
  const workArea = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(mode === 'report' ? 1080 : 920, Math.max(760, workArea.width - 60))
  const height = Math.min(mode === 'report' ? 900 : 800, Math.max(560, workArea.height - 80))
  const win = new BrowserWindow({
    width,
    height,
    minWidth: 760,
    minHeight: 560,
    show: false,
    title: 'DS-Translator 截图窗口探针',
    autoHideMenuBar: true,
    backgroundColor: '#111418',
    icon: PATHS.icon,
    webPreferences: {
      preload: PATHS.controlPreload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  state.control = win
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  })
  win.on('closed', () => {
    if (state.control === win) state.control = null
  })
  win.loadFile(PATHS.controlHtml, { query: { mode } }).catch((error) => {
    console.error('[capture-probe] control window load failed:', error)
  })
  return win
}

function registerIpc() {
  ipcMain.handle('overlay:get-payload', async (_event, captureId, displayId) => {
    const round = state.activeRound
    if (!round || captureId !== round.id || Number(displayId) !== round.display.id) return null
    mark(round, 'payloadRequested')
    await round.dataReady
    if (state.activeRound !== round || !round.payload) return null
    mark(round, 'payloadResolved')
    return round.payload
  })
  ipcMain.on('overlay:ready', (_event, captureId, displayId) => {
    const round = state.activeRound
    if (!round || captureId !== round.id || Number(displayId) !== round.display.id) return
    mark(round, 'overlayReady')
    revealRound(round)
  })
  // The diagnostic never asks the overlay to start a translation or copy.
  // Stubs keep an accidental click from throwing inside the real page.
  ipcMain.on('capture:select', () => undefined)
  ipcMain.on('capture:cancel', (_event, captureId) => {
    if (!state.activeRound || captureId !== state.activeRound.id) return
    abortBatch()
  })
  ipcMain.handle('capture:translate', () => ({ ok: false, error: 'Capture Probe 只测窗口启动，不启动翻译。' }))

  ipcMain.handle('probe:environment', () => collectEnvironment())
  ipcMain.handle('probe:report', () => ({
    report: state.lastReport,
    reportPath: state.lastReportPath
  }))
  ipcMain.handle('probe:open-report-folder', async () => {
    if (state.lastReportPath) shell.showItemInFolder(state.lastReportPath)
    else await shell.openPath(path.join(app.getPath('userData'), 'reports'))
    return true
  })
  ipcMain.handle('probe:copy-text', (_event, text) => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  ipcMain.on('probe:start', (event, rawOptions) => {
    if (state.running) return
    const options = normalizeOptions(rawOptions)
    const sender = BrowserWindow.fromWebContents(event.sender)
    state.running = true
    state.abortRequested = false
    registerAbortShortcut()
    setTimeout(async () => {
      if (sender && !sender.isDestroyed()) sender.destroy()
      try {
        await runProbe(options)
      } catch (error) {
        const environment = collectEnvironment()
        const report = buildReport(environment, [], options)
        report.fatalError = safeError(error)
        try { report.savedPath = saveReport(report) } catch (saveError) { report.saveError = safeError(saveError) }
        state.lastReport = report
        state.lastReportPath = report.savedPath || null
      } finally {
        unregisterAbortShortcut()
        state.running = false
        try { createProbeWindow('report') } catch (error) {
          dialog.showErrorBox('Capture Probe 报告创建失败', safeError(error))
          app.quit()
        }
      }
    }, 20)
  })
}

app.on('second-instance', () => {
  if (state.running) return
  if (state.control && !state.control.isDestroyed()) {
    if (state.control.isMinimized()) state.control.restore()
    state.control.show()
    state.control.focus()
  }
})

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return
  try {
    PATHS = buildPaths()
    ensureAssets()
    registerIpc()
    createProbeWindow('setup')
  } catch (error) {
    dialog.showErrorBox('Capture Probe 无法启动', safeError(error))
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (!state.running) app.quit()
})

app.on('activate', () => {
  if (!state.running && !state.control) {
    try { createProbeWindow('setup') } catch {}
  }
})

process.on('uncaughtException', (error) => {
  console.error('[capture-probe] uncaught exception:', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[capture-probe] unhandled rejection:', reason)
})
