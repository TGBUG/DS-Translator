import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  DEFAULT_TRANSLATIONS,
  RICH_OCR_TEXT,
  delay,
  dragOnOverlay,
  launchApp,
  makeUserData,
  saveApiKeyViaUi,
  settingsFile,
  showHomeWindow,
  startMockServer,
  statsFile,
  waitForPage
} from './helpers.mjs'

async function disableFastOcr(home) {
  await home.getByRole('switch', { name: 'Flash 视觉识图' }).click()
  const deadline = Date.now() + 6000
  let fastOcr = true
  while (Date.now() < deadline) {
    fastOcr = (await home.evaluate(() => window.api.getSettings())).fastOcr
    if (fastOcr === false) break
    await delay(80)
  }
  assert.equal(fastOcr, false)
}

async function cleanup(app, server, userData) {
  try {
    await app.close()
  } catch {
    // the app may already be gone after a failed assertion
  }
  if (server) await server.close()
  fs.rmSync(userData, { recursive: true, force: true })
}

async function waitForClipboard(app, expected, timeout = 8000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const text = await app.evaluate(({ clipboard }) => clipboard.readText())
    if (text === expected) return text
    await delay(100)
  }
  return app.evaluate(({ clipboard }) => clipboard.readText())
}

async function waitForToast(app, fragment, timeout = 6000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      if (page.isClosed()) continue
      if (!page.url().includes('view=toast')) continue
      try {
        const text = await page.locator('.toast-message').innerText({ timeout: 300 })
        if (text.includes(fragment)) return { page, text }
      } catch {
        // a loading toast is being replaced by the final one
      }
    }
    await delay(100)
  }
  throw new Error('success toast was not found')
}

test('home saves API keys/hotkeys, and refuses to capture without a key', { timeout: 60000 }, async () => {
  const userData = makeUserData()
  const { app, home } = await launchApp({ userData })
  try {
    await home.waitForSelector('.banner.info')
    assert.match(await home.locator('.banner.info').innerText(), /还没有配置 DeepSeek API Key/)
    assert.equal(await home.locator('.home-logo').count(), 1)
    await home.waitForFunction(
      () => {
        const img = document.querySelector('.home-logo')
        return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0
      },
      undefined,
      { timeout: 5000 }
    )

    // Startup toggle exists but is disabled outside a packaged Windows build;
    // vision OCR is on by default and can be turned off through its switch.
    const autoStartToggle = home.getByRole('switch', { name: '开机自启' })
    assert.equal(await autoStartToggle.count(), 1)
    assert.equal(await autoStartToggle.isDisabled(), true)
    const visionToggle = home.getByRole('switch', { name: 'Flash 视觉识图' })
    assert.equal(await visionToggle.count(), 1)
    assert.equal(await visionToggle.getAttribute('aria-checked'), 'true')

    // Hotkey recorder: click, press a combo, and wait for it to be saved.
    await home.locator('.hotkey-recorder').first().click()
    await home.keyboard.press('Control+Alt+K')
    await home.waitForFunction(
      () => document.querySelector('.hotkey-recorder')?.textContent?.includes('Ctrl+Alt+K') === true,
      undefined,
      { timeout: 5000 }
    )
    const afterHotkey = await home.evaluate(() => window.api.getSettings())
    assert.equal(afterHotkey.translateHotkey, 'Control+Alt+K')

    // Recording the same combo for the other action must not prevent saving.
    // The duplicate copy shortcut is reported as unregistered instead.
    await home.locator('.hotkey-recorder').nth(1).click()
    await home.keyboard.press('Control+Alt+K')
    await home.waitForFunction(
      () => document.querySelectorAll('.hotkey-recorder')[1]?.textContent?.includes('Ctrl+Alt+K') === true,
      undefined,
      { timeout: 5000 }
    )
    const duplicateDeadline = Date.now() + 8000
    let duplicateSettings
    let info
    while (Date.now() < duplicateDeadline) {
      duplicateSettings = await home.evaluate(() => window.api.getSettings())
      info = await home.evaluate(() => window.api.getAppInfo())
      if (
        duplicateSettings.copyHotkey === duplicateSettings.translateHotkey &&
        info.hotkeyStatus.copy.registered === false &&
        /同一个快捷键/.test(info.hotkeyStatus.copy.error ?? '')
      ) {
        break
      }
      await delay(80)
    }
    assert.equal(duplicateSettings.copyHotkey, duplicateSettings.translateHotkey)
    assert.equal(info.hotkeyStatus.translate.registered, true)
    assert.equal(info.hotkeyStatus.copy.registered, false)
    assert.match(info.hotkeyStatus.copy.error ?? '', /同一个快捷键/)

    // API key saves on blur and is cleared from the input afterwards.
    await home.fill('#api-key', 'sk-ui-key')
    await home.press('#api-key', 'Tab')
    const deadline = Date.now() + 8000
    let saved
    while (Date.now() < deadline) {
      saved = await home.evaluate(() => window.api.getSettings())
      if (saved.hasApiKey) break
      await delay(80)
    }
    assert.equal(saved.hasApiKey, true)
    assert.ok(saved.apiKeyStorage === 'plain' || saved.apiKeyStorage === 'encrypted')
    assert.equal(saved.apiKeyHint, '-key')
    assert.equal(saved.fastOcr, true)
    assert.equal(saved.autoStart, false)
    // The main process persists before the renderer clears the field, so wait
    // for the saved response instead of sampling the input immediately.
    const keyClearDeadline = Date.now() + 5000
    let keyValue = 'sk-ui-key'
    while (Date.now() < keyClearDeadline) {
      keyValue = await home.inputValue('#api-key')
      if (keyValue === '') break
      await delay(50)
    }
    assert.equal(keyValue, '')
    await home.waitForFunction(
      () => document.querySelector('#api-key')?.getAttribute('placeholder')?.includes('已保存') === true,
      undefined,
      { timeout: 5000 }
    )
    assert.equal(await home.locator('.banner.info').count(), 0)

    const onDisk = JSON.parse(fs.readFileSync(settingsFile(userData), 'utf8'))
    if (onDisk.apiKeyEncoding === 'safeStorage') {
      assert.ok(onDisk.apiKey.length > 0)
    } else {
      assert.equal(onDisk.apiKey, 'sk-ui-key')
      assert.equal(onDisk.apiKeyEncoding, 'plain')
    }

    await home.selectOption('#target-lang', 'ja')
    const targetDeadline = Date.now() + 5000
    let targetSaved = ''
    while (Date.now() < targetDeadline) {
      targetSaved = (await home.evaluate(() => window.api.getSettings())).targetLang
      if (targetSaved === 'ja') break
      await delay(80)
    }
    assert.equal(targetSaved, 'ja')

    // Clearing the stored key brings the first-run banner back.
    await home.getByRole('button', { name: '清除', exact: true }).click()
    const clearDeadline = Date.now() + 8000
    let cleared
    while (Date.now() < clearDeadline) {
      cleared = await home.evaluate(() => window.api.getSettings())
      if (!cleared.hasApiKey) break
      await delay(80)
    }
    assert.equal(cleared.hasApiKey, false)
    await home.waitForSelector('.banner.info')

    // With no key the quick action must not open the capture overlay.
    await home.locator('.quick-button.primary').click()
    await home.waitForSelector('.banner.error', { timeout: 5000 })
    assert.match(await home.locator('.banner.error').innerText(), /API Key/)
    assert.equal(
      app.windows().filter((page) => page.url().includes('view=overlay')).length,
      0
    )
  } finally {
    await cleanup(app, null, userData)
  }
})

test('Win/Meta shortcuts are saved as Super instead of being collapsed to Ctrl', { timeout: 60000 }, async () => {
  const userData = makeUserData()
  const { app, home } = await launchApp({ userData })
  try {
    await home.locator('.hotkey-recorder').first().click()
    await home.keyboard.press('Meta+J')
    await home.waitForFunction(
      () => document.querySelector('.hotkey-recorder')?.textContent?.includes('Super+J') === true,
      undefined,
      { timeout: 5000 }
    )
    const saved = await home.evaluate(() => window.api.getSettings())
    assert.equal(saved.translateHotkey, 'Super+J')
  } finally {
    await cleanup(app, null, userData)
  }
})

test('screenshot translation streams blocks, keeps text readable, copies translations and records timings', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ chunkDelayMs: 90 })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })

    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)
    // Translation stays inside the capture window; there is no result window.
    const result = overlay

    await result.waitForSelector('.inline-toolbar')
    // Streaming: at least one card is already visible while translation continues.
    await result.waitForFunction(
      () => {
        const card = document.querySelector('.overlay-card:not(.overlay-measure)')
        const pill = document.querySelector('.stage-pill')
        return (
          !!card &&
          (card.textContent ?? '').length > 0 &&
          (pill?.textContent ?? '').includes('翻译中')
        )
      },
      undefined,
      { timeout: 10000 }
    )

    await result.waitForSelector('.stage-pill.done', { timeout: 20000 })
    await result.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 2,
      undefined,
      { timeout: 5000 }
    )

    const texts = await result.locator('.overlay-card:not(.overlay-measure)').allTextContents()
    assert.deepEqual(texts.slice().sort(), ['你好，世界', '翻译这一行'].sort())

    const visual = await result.evaluate(() => {
      const cards = [...document.querySelectorAll('.overlay-card:not(.overlay-measure)')]
      const rects = cards.map((card) => card.getBoundingClientRect())
      const fontSizes = cards.map((card) => parseFloat(getComputedStyle(card).fontSize))
      let overlaps = false
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i]
          const b = rects[j]
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
            overlaps = true
          }
        }
      }
      return { fontSizes, overlaps }
    })
    for (const size of visual.fontSizes) assert.ok(size >= 15, 'font size ' + size + ' is below the floor')
    assert.equal(visual.overlaps, false, 'translation cards must not overlap')

    const timingText = await result.locator('.inline-toolbar').innerText()
    assert.match(timingText, /识图\s*\d+/)
    assert.match(timingText, /首字\s*\d+/)
    assert.match(timingText, /翻译\s*\d+/)
    assert.match(timingText, /总耗时\s*\d+/)
    assert.match(timingText, /文本块\s*2/)
    const engineChip = result.locator('.inline-toolbar .engine-chip')
    assert.equal(await engineChip.innerText(), '视觉')
    assert.match((await engineChip.getAttribute('title')) ?? '', /Flash 视觉识图成功/)

    // In-place result: the same selection flips between original and translation.
    await result.getByRole('button', { name: '显示原文' }).click()
    await result.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 0,
      undefined,
      { timeout: 5000 }
    )
    await result.getByRole('button', { name: '显示译文' }).click()
    await result.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 2,
      undefined,
      { timeout: 5000 }
    )

    await app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await result.getByRole('button', { name: /复制译文/ }).click()
    await result.waitForFunction(
      () =>
        [...document.querySelectorAll('.inline-toolbar button')].some((button) =>
          (button.textContent ?? '').includes('已复制')
        ),
      undefined,
      { timeout: 5000 }
    )
    assert.equal(
      await app.evaluate(({ clipboard }) => clipboard.readText()),
      '你好，世界\n翻译这一行'
    )

    // Pressing Escape closes the window immediately, so Playwright may not
    // get a chance to deliver the matching keyup to a page that is already gone.
    await result.keyboard.press('Escape').catch(() => {})
    const closedDeadline = Date.now() + 5000
    while (!result.isClosed() && Date.now() < closedDeadline) await delay(100)
    assert.equal(result.isClosed(), true)

    // Opening the home window again shows the recorded timing row.
    await showHomeWindow(app)
    await home.waitForFunction(
      () => document.querySelectorAll('.stats-table .stats-row').length >= 2,
      undefined,
      { timeout: 8000 }
    )
    const statsText = await home.locator('.stats-table').innerText()
    assert.match(statsText, /截图翻译/)
    assert.match(statsText, /deepseek-flash/)
    assert.match(statsText, /识图/)
    assert.match(statsText, /字\/s/)
    assert.match(statsText, /视觉/)
    const statsRow = home.locator('.stats-table .stats-row:not(.stats-head)').first()
    const statsRowTitle = (await statsRow.getAttribute('title')) ?? ''
    assert.match(statsRowTitle, /原文 \d+ 字/)
    assert.match(statsRowTitle, /译文 \d+ 字/)
    assert.match(statsRowTitle, /翻译输出 \d+\.\d 字\/s/)
    assert.equal(await home.locator('.stats-fallback-note').count(), 0)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 1)
    const run = stats.runs[0]
    assert.equal(run.mode, 'translate')
    assert.equal(run.ok, true)
    assert.equal(run.blocks, 2)
    assert.ok(run.ocrMs >= 0)
    assert.ok(run.translateMs >= 0)
    assert.ok(run.totalMs >= run.translateMs)
    assert.ok(run.firstTokenMs >= 0)
    assert.ok(run.inputTokens > 0)
    assert.equal(run.ocrSource, 'vision')
    assert.equal(run.ocrFallbackReason, undefined)
    assert.ok(run.outputChars > 0)
    assert.ok(run.charsPerSecond > 0)

    // The default OCR path now asks Flash for layout-aware JSON directly; the
    // slow layout OCR endpoint must not be called unless vision fails.
    assert.equal(
      server.state.requests.filter((request) => request.url === '/v1/tools/ocr').length,
      0
    )
    const visionRequests = server.state.requests.filter((request) => request.vision === true)
    assert.equal(visionRequests.length, 1)
    assert.equal(visionRequests[0].chat.model, 'deepseek-flash')
    assert.equal(visionRequests[0].chat.stream, false)
    assert.deepEqual(visionRequests[0].chat.thinking, { type: 'disabled' })
    assert.match(visionRequests[0].chat.messages[0].content[0].text, /Return ONLY valid JSON/)
    assert.match(visionRequests[0].chat.messages[0].content[1].image_url.url, /^data:image\/png;base64,/)

    const chatRequests = server.state.requests.filter(
      (request) => request.url === '/chat/completions' && !request.vision
    )
    assert.equal(chatRequests.length, 2)
    for (const request of chatRequests) {
      assert.equal(request.chat.model, 'deepseek-flash')
      assert.equal(request.chat.stream, true)
      assert.deepEqual(request.chat.thinking, { type: 'disabled' })
      assert.deepEqual(request.chat.stream_options, { include_usage: true })
      assert.match(request.chat.messages[0].content, /Simplified Chinese/)
      assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_TRANSLATIONS, request.user))
    }
  } finally {
    await cleanup(app, server, userData)
  }
})

test('the offscreen-warm reveal path still moves the overlay on screen', { timeout: 60000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ chunkDelayMs: 5 })
  const { app, home } = await launchApp({
    apiBase: server.url,
    userData,
    env: { DS_TRANSLATOR_FORCE_OFFSCREEN_WARM: '1' }
  })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)
    await overlay.waitForSelector('.inline-toolbar .stage-pill.done', { timeout: 20000 })
    const state = await app.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().includes('view=overlay')
      )
      if (!win) return null
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      return { visible: win.isVisible(), bounds: win.getBounds(), display: display.bounds }
    })
    assert.ok(state, 'the overlay window should exist')
    assert.equal(state.visible, true)
    assert.equal(state.bounds.x, state.display.x)
    assert.equal(state.bounds.y, state.display.y)
    assert.ok(Math.abs(state.bounds.width - state.display.width) <= 2)
    assert.ok(Math.abs(state.bounds.height - state.display.height) <= 2)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('translated cards mask source pixels and grow the selection frame', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const longTranslation = '这是一段用于验证译文卡片推挤后仍遮住原文、并让蓝色选区框随之增大的长译文。'.repeat(9)
  // Default mock vision returns both blocks; the long first translation pushes
  // the second card down and exercises the mask/frame growth path.
  const server = await startMockServer({
    translations: { 'Hello world': longTranslation },
    chunkDelayMs: 5
  })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)
    await overlay.waitForSelector('.inline-toolbar .stage-pill.done', { timeout: 20000 })
    await overlay.waitForFunction(
      () => {
        const frame = document.querySelector('.overlay-selection')?.getBoundingClientRect()
        const cards = [...document.querySelectorAll('.overlay-card:not(.overlay-measure)')].map(
          (card) => card.getBoundingClientRect()
        )
        return (
          !!frame &&
          cards.length === 2 &&
          frame.bottom >= Math.max(...cards.map((card) => card.bottom)) - 1
        )
      },
      undefined,
      { timeout: 8000 }
    )
    const layout = await overlay.evaluate(() => {
      const frame = document.querySelector('.overlay-selection')?.getBoundingClientRect()
      const cards = [...document.querySelectorAll('.overlay-card:not(.overlay-measure)')].map((card) =>
        card.getBoundingClientRect().toJSON()
      )
      const masks = [...document.querySelectorAll('.overlay-mask')].map((mask) =>
        mask.getBoundingClientRect().toJSON()
      )
      const root = document.querySelector('.overlay-root')
      return {
        frame: frame?.toJSON(),
        cards,
        masks,
        scrollHeight: root?.scrollHeight,
        clientHeight: root?.clientHeight
      }
    })
    assert.equal(layout.cards.length, 2)
    assert.equal(layout.masks.length, 2)
    assert.equal(
      await overlay.evaluate(
        () => getComputedStyle(document.querySelector('.overlay-card:not(.overlay-measure)')).pointerEvents
      ),
      'auto',
      'translated text must remain selectable with the mouse'
    )
    assert.ok(layout.frame, 'selection frame should exist')
    const maxCardBottom = Math.max(...layout.cards.map((card) => card.bottom))
    assert.ok(layout.frame.bottom >= maxCardBottom - 1, 'frame must contain the grown cards')
    assert.ok(layout.scrollHeight > layout.clientHeight, 'grown content should be scrollable')
    for (let index = 0; index < layout.cards.length; index += 1) {
      assert.ok(
        layout.masks[index].height >= layout.cards[index].height - 1,
        'each mask must cover its card'
      )
    }
    const firstCard = overlay.locator('.overlay-card:not(.overlay-measure)').first()
    const fontSizeAtDefault = await firstCard.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
    const increaseFont = overlay.getByRole('button', { name: '增大字号' })
    await increaseFont.click()
    await overlay.waitForFunction(
      () => document.querySelector('.font-label')?.textContent === '16',
      undefined,
      { timeout: 3000 }
    )
    await overlay.waitForFunction(
      (before) => {
        const card = document.querySelector('.overlay-card:not(.overlay-measure)')
        return !!card && parseFloat(getComputedStyle(card).fontSize) > before
      },
      fontSizeAtDefault,
      { timeout: 3000 }
    )
    const largerFontSize = await firstCard.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
    assert.ok(largerFontSize > fontSizeAtDefault, 'A+ must visibly enlarge translated text')

    const decreaseFont = overlay.getByRole('button', { name: '减小字号' })
    for (let index = 0; index < 8; index += 1) await decreaseFont.click()
    await overlay.waitForFunction(
      () => document.querySelector('.font-label')?.textContent === '8',
      undefined,
      { timeout: 3000 }
    )
    await overlay.waitForFunction(
      (before) => {
        const card = document.querySelector('.overlay-card:not(.overlay-measure)')
        return !!card && parseFloat(getComputedStyle(card).fontSize) < before
      },
      fontSizeAtDefault,
      { timeout: 3000 }
    )
    const smallerFontSize = await firstCard.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
    assert.ok(smallerFontSize < fontSizeAtDefault, 'A− must visibly shrink translated text')
    assert.equal(await decreaseFont.isDisabled(), true)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('a failed flash vision request falls back to the layout OCR endpoint', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ visionFailNext: 1, chunkDelayMs: 5 })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)
    await overlay.waitForSelector('.inline-toolbar .stage-pill.done', { timeout: 20000 })
    await overlay.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 2,
      undefined,
      { timeout: 5000 }
    )
    assert.equal(server.state.requests.filter((request) => request.vision === true).length, 1)
    const fallbackOcr = server.state.requests.filter((request) => request.url === '/v1/tools/ocr')
    assert.equal(fallbackOcr.length, 1)
    assert.equal(fallbackOcr[0].purpose, 'rich_layout_recognition')
    assert.equal(fallbackOcr[0].headers.authorization, 'Bearer sk-test-key')

    const fallbackEngine = overlay.locator('.inline-toolbar .engine-chip')
    assert.match(await fallbackEngine.innerText(), /^OCR回退/)
    assert.match(await fallbackEngine.locator('.engine-chip-reason').innerText(), /mock vision failure/)
    assert.match((await fallbackEngine.getAttribute('title')) ?? '', /mock vision failure/)

    await overlay.keyboard.press('Escape').catch(() => {})
    await showHomeWindow(app)
    await home.waitForFunction(
      () => document.querySelectorAll('.stats-table .stats-row').length >= 2,
      undefined,
      { timeout: 8000 }
    )
    assert.match(await home.locator('.stats-table').innerText(), /OCR回退/)
    assert.match(await home.locator('.stats-fallback-note').innerText(), /mock vision failure/)
    const fallbackRow = home.locator('.stats-table .stats-row:not(.stats-head)').first()
    assert.match((await fallbackRow.getAttribute('title')) ?? '', /mock vision failure/)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 1)
    assert.equal(stats.runs[0].ocrSource, 'ocr')
    assert.match(stats.runs[0].ocrFallbackReason, /mock vision failure/)
    assert.ok(stats.runs[0].outputChars > 0)
    assert.ok(stats.runs[0].charsPerSecond > 0)
    assert.equal(
      server.state.requests.filter(
        (request) => request.url === '/chat/completions' && !request.vision && request.chat?.stream === true
      ).length,
      2
    )
  } finally {
    await cleanup(app, server, userData)
  }
})

test('a structurally invalid flash vision response falls back to layout OCR', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({
    visionBlocks: {
      blocks: [{ kind: 'text', text: 'Whole page', box: [0, 0, 1000, 1000] }]
    },
    chunkDelayMs: 5
  })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)
    await overlay.waitForSelector('.inline-toolbar .stage-pill.done', { timeout: 20000 })
    await overlay.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 2,
      undefined,
      { timeout: 5000 }
    )
    assert.equal(server.state.requests.filter((request) => request.vision === true).length, 1)
    const fallbackOcr = server.state.requests.filter((request) => request.url === '/v1/tools/ocr')
    assert.equal(fallbackOcr.length, 1)
    assert.equal(fallbackOcr[0].purpose, 'rich_layout_recognition')
    assert.equal(
      server.state.requests.filter(
        (request) => request.url === '/chat/completions' && !request.vision && request.chat?.stream === true
      ).length,
      2
    )
  } finally {
    await cleanup(app, server, userData)
  }
})

test('a layout OCR response without an explicit stop status is rejected', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({
    richOcr: {
      id: 'ocr-no-finish',
      page_count: 1,
      pages: [{ index: 0, text: RICH_OCR_TEXT, finish_reason: '' }]
    },
    chunkDelayMs: 5
  })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await disableFastOcr(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)
    const fatal = await overlay.waitForSelector('.inline-fatal', { timeout: 15000 })
    assert.match(await fatal.innerText(), /没有返回完成状态/)
    assert.equal(server.state.requests.filter((request) => request.vision === true).length, 0)
    assert.equal(
      server.state.requests.filter((request) => request.url === '/v1/tools/ocr').length,
      1
    )
    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 1)
    assert.equal(stats.runs[0].ok, false)
    assert.match(stats.runs[0].error, /没有返回完成状态/)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('screenshot copy writes recognized text to the clipboard and shows a toast', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ chunkDelayMs: 5 })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await home.locator('.quick-button').nth(1).click()

    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)

    const clipboardText = await waitForClipboard(app, 'Copied text line one\nCopied text line two')
    assert.equal(clipboardText, 'Copied text line one\nCopied text line two')

    const { text: toastText } = await waitForToast(app, '已复制')
    assert.match(toastText, /^已复制 41 字 · 视觉 \d+(ms|s)$/)

    await home.waitForFunction(
      () => document.querySelectorAll('.stats-table .stats-row').length >= 2,
      undefined,
      { timeout: 8000 }
    )
    const statsText = await home.locator('.stats-table').innerText()
    assert.match(statsText, /截图复制/)
    assert.match(statsText, /视觉/)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 1)
    assert.equal(stats.runs[0].mode, 'copy')
    assert.equal(stats.runs[0].ok, true)
    assert.equal(stats.runs[0].chars, 41)
    assert.equal(stats.runs[0].outputChars, 41)
    assert.equal(stats.runs[0].ocrSource, 'vision')
    assert.equal(stats.runs[0].ocrFallbackReason, undefined)
    assert.ok(stats.runs[0].ocrMs >= 0)
    assert.ok(stats.runs[0].charsPerSecond > 0)

    assert.equal(
      server.state.requests.filter((request) => request.url === '/v1/tools/ocr').length,
      0
    )
    const visionRequests = server.state.requests.filter((request) => request.vision === true)
    assert.equal(visionRequests.length, 1)
    assert.match(visionRequests[0].chat.messages[0].content[0].text, /Read the text in this screenshot/)
    assert.equal(
      server.state.requests.filter(
        (request) => request.url === '/chat/completions' && request.chat?.stream === true
      ).length,
      0
    )
  } finally {
    await cleanup(app, server, userData)
  }
})

test('a failed flash vision copy falls back to text OCR and records the reason', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ visionFailNext: 1, chunkDelayMs: 5 })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await home.locator('.quick-button').nth(1).click()

    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)

    const clipboardText = await waitForClipboard(app, 'Copied text line one\nCopied text line two')
    assert.equal(clipboardText, 'Copied text line one\nCopied text line two')

    const { text: toastText } = await waitForToast(app, '已复制')
    assert.match(toastText, /^已复制 41 字 · OCR回退 \d+(ms|s) · 视觉失败：/)
    assert.match(toastText, /mock vision failure/)

    await home.waitForFunction(
      () => document.querySelectorAll('.stats-table .stats-row').length >= 2,
      undefined,
      { timeout: 8000 }
    )
    assert.match(await home.locator('.stats-table').innerText(), /OCR回退/)
    assert.match(await home.locator('.stats-fallback-note').innerText(), /mock vision failure/)
    const fallbackRow = home.locator('.stats-table .stats-row:not(.stats-head)').first()
    assert.match((await fallbackRow.getAttribute('title')) ?? '', /mock vision failure/)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 1)
    assert.equal(stats.runs[0].mode, 'copy')
    assert.equal(stats.runs[0].ok, true)
    assert.equal(stats.runs[0].ocrSource, 'ocr')
    assert.match(stats.runs[0].ocrFallbackReason, /mock vision failure/)
    assert.equal(stats.runs[0].outputChars, 41)
    assert.ok(stats.runs[0].charsPerSecond > 0)

    assert.equal(server.state.requests.filter((request) => request.vision === true).length, 1)
    const ocr = server.state.requests.filter((request) => request.url === '/v1/tools/ocr')
    assert.equal(ocr.length, 1)
    assert.equal(ocr[0].purpose, 'text_recognition')

    // Both recognizers can fail; the record must keep the vision failure reason
    // and the toast must not claim that a successful OCR happened.
    await showHomeWindow(app)
    server.state.visionFailNext = 1
    server.state.ocrFailNext = 1
    await app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await home.locator('.quick-button').nth(1).click()
    const failedOverlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(failedOverlay)
    const { text: failedToast } = await waitForToast(app, '截图复制失败')
    assert.match(failedToast, /视觉识图失败后回退 OCR 也失败/)

    const failedStats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(failedStats.runs.length, 2)
    assert.equal(failedStats.runs[0].ok, false)
    assert.equal(failedStats.runs[0].ocrSource, undefined)
    assert.match(failedStats.runs[0].ocrFallbackReason, /mock vision failure/)
    assert.match(failedStats.runs[0].error, /OCR service is temporarily unavailable/)
    assert.equal(failedStats.runs[0].outputChars, undefined)
    assert.equal(failedStats.runs[0].charsPerSecond, undefined)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('a failed OCR can be retried in the same overlay', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ ocrFailNext: 1, chunkDelayMs: 10 })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    // Exercise the layout OCR endpoint explicitly: disable the default Flash
    // vision path through its real settings toggle.
    await disableFastOcr(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)

    const result = overlay
    await result.waitForSelector('.inline-fatal', { timeout: 10000 })
    const failureText = await result.locator('.inline-fatal').innerText()
    assert.match(failureText, /识别或翻译失败/)
    assert.match(failureText, /OCR service is temporarily unavailable/)

    await result.locator('.inline-fatal .inline-button').first().click()
    await result.waitForSelector('.stage-pill.done', { timeout: 20000 })
    await result.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 2,
      undefined,
      { timeout: 5000 }
    )
    assert.equal(
      server.state.requests.filter((request) => request.url === '/v1/tools/ocr').length,
      2
    )
    const engineChip = result.locator('.inline-toolbar .engine-chip')
    assert.equal(await engineChip.innerText(), 'OCR')
    assert.match((await engineChip.getAttribute('title')) ?? '', /当前使用 OCR 识图/)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 2)
    assert.equal(stats.runs[0].ok, true)
    assert.equal(stats.runs[0].ocrSource, 'ocr')
    assert.equal(stats.runs[0].ocrFallbackReason, undefined)
    assert.equal(stats.runs[1].ok, false)
    assert.equal(stats.runs[1].ocrSource, undefined)
    assert.equal(stats.runs[1].ocrFallbackReason, undefined)
    assert.match(stats.runs[1].error, /OCR service is temporarily unavailable/)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('one failing block does not discard the others', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({
    chunkDelayMs: 10,
    failingUsers: ['Translate this line']
  })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)

    const result = overlay
    await result.waitForSelector('.stage-pill.partial', { timeout: 20000 })
    await result.waitForFunction(
      () => document.querySelectorAll('.overlay-card:not(.overlay-measure)').length === 1,
      undefined,
      { timeout: 5000 }
    )
    assert.match(await result.locator('.inline-toolbar .timing-chip.is-danger').innerText(), /失败\s*1/)
    assert.deepEqual(await result.locator('.overlay-card:not(.overlay-measure)').allTextContents(), ['你好，世界'])

    const chatRequests = server.state.requests.filter((request) => request.url === '/chat/completions')
    assert.equal(
      chatRequests.filter((request) => request.user === 'Translate this line').length,
      2,
      'the failed block is retried once'
    )

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs.length, 1)
    assert.equal(stats.runs[0].ok, false)
    assert.equal(stats.runs[0].failed, 1)
    assert.match(stats.runs[0].error, /部分翻译失败/)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('closing the home window destroys it, flushes the edit, and reopens cleanly; quitting also flushes', { timeout: 60000 }, async () => {
  const userData = makeUserData()
  const { app, home } = await launchApp({ userData })
  try {
    await home.fill('#model', 'deepseek-v4-pro')
    // The model input still has focus. Closing the window must ask the renderer
    // to flush its draft instead of losing the edit.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().includes('view=home')
      )
      if (win) win.close()
    })
    const deadline = Date.now() + 4000
    let savedModel = ''
    while (Date.now() < deadline) {
      try {
        savedModel = JSON.parse(fs.readFileSync(settingsFile(userData), 'utf8')).model ?? ''
      } catch {
        savedModel = ''
      }
      if (savedModel === 'deepseek-v4-pro') break
      await delay(80)
    }
    assert.equal(savedModel, 'deepseek-v4-pro')

    // Closing must destroy the hidden renderer rather than leaving it warm; the
    // renderer is the main avoidable idle-memory cost.
    const destroyedDeadline = Date.now() + 5000
    let homeCount = -1
    while (Date.now() < destroyedDeadline) {
      homeCount = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((candidate) =>
          candidate.webContents.getURL().includes('view=home')
        ).length
      )
      if (homeCount === 0) break
      await delay(80)
    }
    assert.equal(homeCount, 0)
    assert.equal(home.isClosed(), true)

    // No BrowserWindow means no tab renderer should remain alive either. This
    // is the same idle-renderer budget the TeyvatSleepReminder optimization hit.
    const rendererDeadline = Date.now() + 5000
    let renderers = -1
    while (Date.now() < rendererDeadline) {
      renderers = await app.evaluate(({ app }) =>
        app.getAppMetrics().filter((metric) => metric.type === 'Tab').length
      )
      if (renderers === 0) break
      await delay(80)
    }
    assert.equal(renderers, 0)

    const newHome = await showHomeWindow(app)
    await newHome.waitForFunction(
      () => (document.querySelector('#model')?.value ?? '') === 'deepseek-v4-pro',
      undefined,
      { timeout: 5000 }
    )

    // Quitting while an input is focused must also flush before the process exits.
    await newHome.fill('#model', 'deepseek-flash')
    await app.evaluate(({ app }) => app.quit()).catch(() => {})
    const quitDeadline = Date.now() + 5000
    let quitModel = ''
    while (Date.now() < quitDeadline) {
      try {
        quitModel = JSON.parse(fs.readFileSync(settingsFile(userData), 'utf8')).model ?? ''
      } catch {
        quitModel = ''
      }
      if (quitModel === 'deepseek-flash') break
      await delay(80)
    }
    assert.equal(quitModel, 'deepseek-flash')
  } finally {
    await cleanup(app, null, userData)
  }
})


test('an autostart-style --hidden launch creates no window; a normal relaunch still opens home', { timeout: 60000 }, async () => {
  const userData = makeUserData()
  let app
  let firstHome
  let hidden
  let relaunched
  let relaunchedHome
  try {
    ;({ app, home: firstHome } = await launchApp({ userData }))
    await saveApiKeyViaUi(firstHome)
    await app.close()

    ;({ app: hidden } = await launchApp({ userData, extraArgs: ['--hidden'], waitForHome: false }))
    await delay(1500)
    const hiddenWindows = await hidden.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((win) => win.webContents.getURL())
    )
    assert.equal(hiddenWindows.length, 0)
    await hidden.close()

    ;({ app: relaunched, home: relaunchedHome } = await launchApp({ userData }))
    await relaunchedHome.waitForSelector('.home-root')
  } finally {
    try {
      if (relaunched) await relaunched.close()
    } catch {}
    try {
      if (hidden) await hidden.close()
    } catch {}
    try {
      if (app) await app.close()
    } catch {}
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('an unsaved API key is flushed before a hotkey-style capture, and duplicate starts open one overlay', { timeout: 60000 }, async () => {
  const userData = makeUserData()
  const { app, home } = await launchApp({ userData })
  try {
    await home.fill('#api-key', 'sk-flushed-before-capture')
    // Do not blur. Fire two captures back-to-back, as a double-pressed global
    // hotkey would. Neither request may use the stale "no API key" settings,
    // and the second one must not start a second overlay.
    await home.evaluate(() => {
      void window.api.startCapture('translate')
      void window.api.startCapture('translate')
    })

    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    const settings = await home.evaluate(() => window.api.getSettings())
    assert.equal(settings.hasApiKey, true)
    await delay(250)
    assert.equal(
      app.windows().filter((page) => !page.isClosed() && page.url().includes('view=overlay')).length,
      1
    )
    const homeVisible = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().includes('view=home')
      )
      return win ? win.isVisible() : false
    })
    assert.equal(homeVisible, false)

    await overlay.keyboard.press('Escape').catch(() => {})
    const restoreDeadline = Date.now() + 5000
    let restored = false
    while (Date.now() < restoreDeadline) {
      restored = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((candidate) =>
          candidate.webContents.getURL().includes('view=home')
        )
        return win ? win.isVisible() : false
      })
      if (restored) break
      await delay(80)
    }
    assert.equal(restored, true)
  } finally {
    await cleanup(app, null, userData)
  }
})

test('a stream that ends before [DONE] or finish_reason is reported as an error', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({ chunkDelayMs: 10, prematureUsers: ['Translate this line'] })
  const { app, home } = await launchApp({ apiBase: server.url, userData })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)

    const result = overlay
    await result.waitForSelector('.stage-pill.partial', { timeout: 20000 })
    assert.match(await result.locator('.inline-toolbar .timing-chip.is-danger').innerText(), /失败\s*1/)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs[0].ok, false)
    assert.equal(stats.runs[0].failed, 1)
    assert.match(stats.runs[0].error, /流式响应提前结束/)
  } finally {
    await cleanup(app, server, userData)
  }
})

test('a stalled stream times out on idle time instead of waiting for a total request deadline', { timeout: 90000 }, async () => {
  const userData = makeUserData()
  const server = await startMockServer({
    chunkDelayMs: 10,
    stallUsers: ['Translate this line'],
    stallMs: 1200
  })
  const { app, home } = await launchApp({
    apiBase: server.url,
    userData,
    env: { DS_TRANSLATOR_STREAM_IDLE_MS: '300' }
  })
  try {
    await saveApiKeyViaUi(home)
    await home.evaluate(() => {
      void window.api.startCapture('translate')
    })
    const overlay = await waitForPage(app, (page) => page.url().includes('view=overlay'))
    await dragOnOverlay(overlay)

    const result = overlay
    await result.waitForSelector('.stage-pill.partial', { timeout: 20000 })
    assert.match(await result.locator('.inline-toolbar .timing-chip.is-danger').innerText(), /失败\s*1/)

    const stats = JSON.parse(fs.readFileSync(statsFile(userData), 'utf8'))
    assert.equal(stats.runs[0].ok, false)
    assert.equal(stats.runs[0].failed, 1)
    assert.match(stats.runs[0].error, /请求超时/)
  } finally {
    await cleanup(app, server, userData)
  }
})

