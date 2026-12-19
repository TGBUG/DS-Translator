'use strict'

const byId = (id) => document.getElementById(id)
const mode = new URLSearchParams(location.search).get('mode') === 'report' ? 'report' : 'setup'
const state = { environment: null, report: null, reportPath: null }

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function msText(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) : '—'
}

function hasStat(stat) {
  return Boolean(stat && stat.n > 0)
}

function statRange(stat) {
  if (!hasStat(stat)) return '无有效样本'
  return 'min ' + msText(stat.min) + ' / max ' + msText(stat.max) + ' ms · ' + stat.n + ' 轮'
}

function rowsHtml(rows) {
  return rows.map((row) => '<dt>' + row[0] + '</dt><dd>' + row[1] + '</dd>').join('')
}

function displayText(display) {
  const width = Math.round(display.size.width * display.scaleFactor)
  const height = Math.round(display.size.height * display.scaleFactor)
  return (display.primary ? '主屏 ' : '') + display.size.width + '×' + display.size.height + ' @ ' + Math.round(display.scaleFactor * 100) + '%' +
    '（物理 ' + width + '×' + height + '，id ' + display.id + '）'
}

function productHtml(environment) {
  const manifest = environment.testedProduct
  const product = manifest && manifest.product ? manifest.product : null
  if (!product) return '未知（缺少构建清单）'
  const commit = product.commit ? String(product.commit).slice(0, 12) : '未知'
  return 'v' + esc(product.version || '?') + ' · commit <code>' + esc(commit) + '</code>' + (product.sourceDirty ? ' · <span class="warn">含未提交源码</span>' : '')
}

function envRows(environment) {
  const displays = environment.displays && environment.displays.length
    ? environment.displays.map(displayText).join('；') : '未发现'
  const productElectron = environment.testedProduct && environment.testedProduct.product ? environment.testedProduct.product.electron : null
  const electronMismatch = productElectron && productElectron !== environment.tool.electron
  return rowsHtml([
    ['被测 overlay', productHtml(environment)],
    ['运行时', 'Electron ' + esc(environment.tool.electron) + (productElectron ? '（被测产品 ' + esc(productElectron) + '）' + (electronMismatch ? ' <span class="warn">不一致!</span>' : '') : '') + ' · Chrome ' + esc(environment.tool.chrome) + ' · Node ' + esc(environment.tool.node)],
    ['系统', esc(environment.os.version || environment.os.release) + ' · ' + esc(environment.os.arch) + ' · ' + esc(environment.os.cpu || '')],
    ['显示器', esc(displays)],
    ['抓屏方式', 'desktopCapturer screen → JPEG q' + esc(environment.sampling.previewJpegQuality) + ' → base64 → IPC → 渲染器解码'],
    ['offscreen warm', environment.offscreenWarm ? '开启（Windows 路径）' : '关闭（非 Windows，且未设置强制开关）'],
    ['硬件加速', environment.flags.hardwareAccelerationDisabled ? '关闭（与产品一致）' : '开启'],
    ['测量隔离', '仅模拟 Home 已销毁（控制窗提前销毁）；Home 可见时的额外 renderer/flush/hide 不在测量内']
  ])
}

function metricCard(label, stat, extraClass) {
  const value = hasStat(stat) ? msText(stat.median) + '<small>ms</small>' : '—'
  return '<div class="stat' + (extraClass ? ' ' + extraClass : '') + '" data-metric="' + esc(label) + '">' +
    '<span class="label">' + label + '</span>' +
    '<strong>' + value + '</strong>' +
    '<span class="range">' + esc(statRange(stat)) + '</span>' +
    '</div>'
}

function statCards(report) {
  const stats = report.summary && report.summary.stats ? report.summary.stats : {}
  const total = stats.totalToDisplayedMs
  return [
    metricCard('页面/窗口 + React<small>并行前段</small>', stats.pageReadyMs),
    metricCard('抓屏 + 编码<small>并行前段</small>', stats.captureReadyMs),
    metricCard('IPC 回传 + 解码 + 首帧', stats.decodeRevealMs),
    metricCard('show() 调用耗时', stats.showCallMs),
    metricCard('显示后首帧', stats.postShowMs),
    metricCard('总耗时（到首帧）', total, 'is-total')
  ].join('')
}

function roundsTable(report) {
  const rounds = Array.isArray(report.rounds) ? report.rounds : []
  const body = rounds.length ? rounds.map((round) => {
    const durations = round.durations || {}
    const notes = []
    if (round.revealFallback) notes.push('主进程兜底')
    if (round.errors && round.errors.length) notes.push(round.errors.join('; '))
    return '<tr>' +
      '<td>#' + (round.index + 1) + '</td>' +
      '<td>' + msText(durations.pageReadyMs) + '</td>' +
      '<td>' + msText(durations.captureReadyMs) + '</td>' +
      '<td>' + msText(durations.decodeRevealMs) + '</td>' +
      '<td>' + msText(durations.showCallMs) + '</td>' +
      '<td>' + msText(durations.totalToShowMs) + '</td>' +
      '<td>' + msText(durations.totalToDisplayedMs) + '</td>' +
      '<td>' + msText(round.preludeMs) + '</td>' +
      '<td class="notes">' + esc(notes.length ? notes.join(' · ') : '—') + '</td>' +
      '</tr>'
  }).join('') : '<tr><td colspan="9" class="notes">没有样本</td></tr>'
  return '<div class="table-wrap"><table>' +
    '<thead><tr><th>轮</th><th>页面/React</th><th>抓屏+编码</th><th>IPC+解码+首帧</th><th>show 调用</th><th>总(到 show 返回)</th><th>总(到首帧)</th><th>预等待</th><th>备注</th></tr></thead>' +
    '<tbody>' + body + '</tbody></table></div>'
}

function reportHeader(report) {
  const env = report.environment
  const abortNote = env.sampling && env.sampling.abortShortcutRegistered === false ? '（Ctrl+Alt+Shift+Q 注册失败，只能在选区窗有焦点时按 Esc 中止）' : ''
  const completedRounds = Array.isArray(report.rounds) ? report.rounds.length : 0
  const abortedRounds = report.aborted ? '（已中止，实际 ' + completedRounds + ' 轮）' : ''
  return '<div class="card">' +
    '<h2>测量结果</h2>' +
    '<div class="build-line"><span>' + productHtml(env) + '</span><span>Electron ' + esc(env.tool.electron) + '</span><span>' + esc(env.os.version || env.os.release) + '</span></div>' +
    '<p class="caption">' + (report.options.addHomeWaitMs > 0 ? '每轮含 ' + report.options.addHomeWaitMs + ' ms 预等待。' : '未附加 Home 预等待。') + ' 轮数 ' + report.options.rounds + abortedRounds + '；只模拟 Home 已销毁：控制窗在测量前销毁，Home 可见时的额外 renderer/flush/hide 与真实翻译请求均未包含。显示后首帧是 show() 返回后两次 rAF 的近似值。' + abortNote + '</p>' +
    '</div>'
}

function analysisCard(report) {
  const summary = report.summary || {}
  const extra = []
  if (report.fatalError) extra.push('致命错误：' + report.fatalError)
  if (report.saveError) extra.push('报告写入失败：' + report.saveError)
  if (summary.revealFallbackCount) extra.push('主进程 2.5 s 兜底轮数：' + summary.revealFallbackCount)
  if (summary.errorCount) extra.push('错误总数：' + summary.errorCount)
  return '<div class="card analysis">' +
    '<h2>程序分析</h2>' +
    '<p>' + esc(summary.analysis || '没有分析结果') + '</p>' +
    (extra.length ? '<p class="caption">' + esc(extra.join(' · ')) + '</p>' : '') +
    '</div>'
}

function environmentCard(report) {
  return '<div class="card"><h2>测试条件</h2><div class="env-grid">' + envRows(report.environment) + '</div>' +
    '<p class="caption">页面与抓屏是并行的；页面请求取图与抓屏完成共同决定进入 IPC 回传/解码的时间。总耗时列不含预等待。本工具模拟 Home 已销毁；Home 可见时的额外 renderer/flush/hide 不在测量内。120 ms 预等待选项只是近似。</p></div>'
}

function roundsCard(report) {
  return '<div class="card"><div class="round-head"><h2>逐轮明细</h2><span class="caption">单位 ms。页面/抓屏两列与后续阶段不是简单相加关系；总耗时列不含预等待。</span></div>' + roundsTable(report) + '</div>'
}

function reportFileCard(report, reportPath) {
  const file = report.savedPath || reportPath
  if (!file) return '<div class="card"><h2>报告文件</h2><p class="muted">报告未写入磁盘。</p></div>'
  return '<div class="card"><h2>报告文件</h2><div class="path">' + esc(file) + '</div></div>'
}

function summaryText(report) {
  const env = report.environment
  const stats = report.summary && report.summary.stats ? report.summary.stats : {}
  const product = env.testedProduct && env.testedProduct.product ? env.testedProduct.product : null
  const lines = [
    'DS-Translator Capture Probe ' + env.tool.version,
    '被测 overlay: ' + (product ? (product.version + ' / ' + (product.commit || 'unknown').slice(0, 12)) : 'unknown'),
    '环境: Electron ' + env.tool.electron + ' / ' + (env.os.version || env.os.release),
    '显示器: ' + (env.displays || []).map(displayText).join('; '),
    'offscreen warm: ' + (env.offscreenWarm ? 'on' : 'off') + '; 硬件加速: ' + (env.flags.hardwareAccelerationDisabled ? 'off' : 'on'),
    '条件: 控制窗已销毁；' + report.options.rounds + ' 轮；预等待 ' + report.options.addHomeWaitMs + ' ms；' + (product && product.sourceDirty ? '产品源码有未提交修改；' : ''),
    '分析: ' + (report.summary.analysis || ''),
    '中位数:',
    '  页面/React: ' + msText(stats.pageReadyMs && stats.pageReadyMs.median) + ' ms',
    '  抓屏+编码: ' + msText(stats.captureReadyMs && stats.captureReadyMs.median) + ' ms',
    '  IPC+解码+首帧: ' + msText(stats.decodeRevealMs && stats.decodeRevealMs.median) + ' ms',
    '  show() 调用: ' + msText(stats.showCallMs && stats.showCallMs.median) + ' ms',
    '  显示后首帧: ' + msText(stats.postShowMs && stats.postShowMs.median) + ' ms',
    '  总耗时(到 show 返回): ' + msText(stats.totalToShowMs && stats.totalToShowMs.median) + ' ms',
    '  总耗时(到首帧): ' + msText(stats.totalToDisplayedMs && stats.totalToDisplayedMs.median) + ' ms',
    '逐轮:'
  ]
  for (const round of report.rounds || []) {
    const d = round.durations || {}
    lines.push('  #' + (round.index + 1) + ' page=' + msText(d.pageReadyMs) + ' capture=' + msText(d.captureReadyMs) + ' decode=' + msText(d.decodeRevealMs) + ' show=' + msText(d.totalToShowMs) + ' display=' + msText(d.totalToDisplayedMs) + (round.errors && round.errors.length ? ' errors=' + round.errors.join('; ') : ''))
  }
  if (report.savedPath) lines.push('报告: ' + report.savedPath)
  return lines.join('\n')
}

function renderReport(report, reportPath) {
  if (!report) {
    byId('report-body').innerHTML = '<div class="card"><p class="bad">没有可显示的报告。</p></div>'
    return
  }
  const withPrelude = report.options && report.options.addHomeWaitMs > 0
  const preludeNote = withPrelude && report.summary && report.summary.stats ?
    '<p class="caption">含预等待的总计（到首帧）中位数 ' + msText(report.summary.stats.totalToDisplayedWithPreludeMs && report.summary.stats.totalToDisplayedWithPreludeMs.median) + ' ms。</p>' : ''
  byId('report-body').innerHTML =
    reportHeader(report) +
    '<div class="stat-grid">' + statCards(report) + '</div>' +
    preludeNote +
    analysisCard(report) +
    environmentCard(report) +
    roundsCard(report) +
    reportFileCard(report, reportPath)
  byId('report-rounds').value = String(report.options.rounds)
  byId('report-home-wait').checked = withPrelude
}

function setModeBadge(text) {
  byId('mode-badge').textContent = text
}

function startMeasurement(roundsId, waitId, buttonId) {
  const roundsInput = byId(roundsId)
  const rounds = Math.max(1, Math.min(20, Math.round(Number(roundsInput.value) || 5)))
  const addHomeWait = byId(waitId).checked
  const button = byId(buttonId)
  button.disabled = true
  button.textContent = '测量中…'
  window.probe.start({ rounds, addHomeWait })
}

async function boot() {
  const environment = await window.probe.environment()
  state.environment = environment
  byId('setup-env').innerHTML = envRows(environment)
  if (mode === 'report') {
    setModeBadge('测量报告')
    const payload = await window.probe.report()
    state.report = payload && payload.report ? payload.report : null
    state.reportPath = payload && payload.reportPath ? payload.reportPath : null
    renderReport(state.report, state.reportPath)
    byId('loading').classList.add('hidden')
    byId('report').classList.remove('hidden')
    return
  }
  setModeBadge('测量准备')
  byId('loading').classList.add('hidden')
  byId('setup').classList.remove('hidden')
}

byId('start').addEventListener('click', () => startMeasurement('rounds', 'home-wait', 'start'))
byId('rerun').addEventListener('click', () => startMeasurement('report-rounds', 'report-home-wait', 'rerun'))
byId('open-folder').addEventListener('click', () => {
  window.probe.openReportFolder().catch(() => undefined)
})
byId('copy-summary').addEventListener('click', async () => {
  const button = byId('copy-summary')
  if (!state.report) return
  try {
    await window.probe.copyText(summaryText(state.report))
    button.textContent = '已复制'
    setTimeout(() => { button.textContent = '复制摘要' }, 1400)
  } catch (error) {
    button.textContent = '复制失败'
    setTimeout(() => { button.textContent = '复制摘要' }, 1400)
  }
})

boot().catch((error) => {
  byId('loading').innerHTML = '<p class="bad">无法读取测试环境：' + esc(error && error.message ? error.message : error) + '</p>'
})
