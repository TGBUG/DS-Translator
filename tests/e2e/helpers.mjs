import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const RICH_OCR_TEXT =
  '<｜ref｜>title<｜/ref｜><｜box｜>[[80,80,920,240]]<｜/box｜> Hello world\n' +
  '<｜ref｜>text<｜/ref｜><｜box｜>[[80,300,920,500]]<｜/box｜> Translate this line'

export const RICH_OCR = {
  id: 'ocr-rich',
  page_count: 1,
  pages: [{ index: 0, text: RICH_OCR_TEXT, finish_reason: 'stop' }]
}

export const PLAIN_OCR = {
  id: 'ocr-copy',
  pages: [
    {
      index: 0,
      text: 'Copied text line one\nCopied text line two',
      finish_reason: 'stop'
    }
  ]
}

export const DEFAULT_TRANSLATIONS = {
  'Hello world': '你好，世界',
  'Translate this line': '翻译这一行',
  'Break me': '这一段会失败'
}

export const VISION_BLOCKS = {
  blocks: [
    { kind: 'title', text: 'Hello world', box: [80, 80, 920, 240] },
    { kind: 'text', text: 'Translate this line', box: [80, 300, 920, 500] }
  ]
}

export const VISION_TEXT = 'Copied text line one\nCopied text line two'

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function parseMultipartPurpose(raw) {
  const purpose = /name="purpose"\r\n\r\n([^\r]+)/.exec(raw)?.[1]
  return purpose
}

/**
 * A tiny DeepSeek-compatible mock: OCR JSON plus real incremental SSE chat.
 * It records requests so tests can assert path, auth, field order and payload.
 */
export async function startMockServer(options = {}) {
  const state = {
    richOcr: options.richOcr ?? RICH_OCR,
    plainOcr: options.plainOcr ?? PLAIN_OCR,
    translations: options.translations ?? DEFAULT_TRANSLATIONS,
    visionBlocks: options.visionBlocks ?? VISION_BLOCKS,
    visionText: options.visionText ?? VISION_TEXT,
    visionFailNext: options.visionFailNext ?? 0,
    chunkDelayMs: options.chunkDelayMs ?? 40,
    ocrFailNext: options.ocrFailNext ?? 0,
    failingUsers: new Set(options.failingUsers ?? []),
    prematureUsers: new Set(options.prematureUsers ?? []),
    stallUsers: new Set(options.stallUsers ?? []),
    stallMs: options.stallMs ?? 1500,
    requests: []
  }

  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const record = {
      url: req.url,
      method: req.method,
      headers: req.headers,
      body,
      at: Date.now()
    }
    state.requests.push(record)

    if (req.url === '/v1/tools/ocr') {
      const raw = body.toString('latin1')
      const purpose = parseMultipartPurpose(raw)
      record.purpose = purpose
      record.purposeIndex = raw.indexOf('name="purpose"')
      record.fileIndex = raw.indexOf('name="file"')
      if (state.ocrFailNext > 0) {
        state.ocrFailNext -= 1
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            error: {
              message: 'The OCR service is temporarily unavailable. Please try again later.',
              type: 'service_unavailable_error',
              code: 'service_unavailable'
            }
          })
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(purpose === 'text_recognition' ? state.plainOcr : state.richOcr))
      return
    }

    if (req.url === '/chat/completions') {
      let payload
      try {
        payload = JSON.parse(body.toString('utf8'))
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad json' } }))
        return
      }
      record.chat = payload
      const rawUser = payload.messages?.find((message) => message.role === 'user')?.content
      // Flash vision OCR uses an OpenAI-style content array and a non-streaming
      // completion. Translation still uses a plain string and SSE.
      if (Array.isArray(rawUser)) {
        record.vision = true
        record.user = ''
        if (state.visionFailNext > 0) {
          state.visionFailNext -= 1
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'mock vision failure', type: 'server_error' } }))
          return
        }
        const textPart = rawUser.find((part) => part && part.type === 'text')?.text ?? ''
        const wantsBlocks = /Return ONLY valid JSON/.test(textPart)
        const content = wantsBlocks
          ? JSON.stringify(state.visionBlocks)
          : state.visionText
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'chatcmpl-vision',
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: payload.model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content },
                finish_reason: 'stop'
              }
            ],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
          })
        )
        return
      }
      const user = typeof rawUser === 'string' ? rawUser : ''
      record.user = user
      if (state.failingUsers.has(user)) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'mock block failure', type: 'server_error' } }))
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.flushHeaders()
      const target = state.translations[user] ?? '译文：' + user
      for (const [index, character] of [...target].entries()) {
        // Simulate a proxy that drops the stream before [DONE]/finish_reason.
        if (state.prematureUsers.has(user) && index >= 2) {
          res.end()
          return
        }
        // Simulate an upstream stall after a first token, without closing.
        if (state.stallUsers.has(user) && index === 1) {
          await delay(state.stallMs)
        }
        if (res.destroyed) return
        res.write(
          'data: ' +
            JSON.stringify({ choices: [{ index: 0, delta: { content: character }, finish_reason: null }] }) +
            '\n\n'
        )
        await delay(state.chunkDelayMs)
      }
      if (res.destroyed) return
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 20, completion_tokens: target.length, total_tokens: 20 + target.length }
          }) +
          '\n\n'
      )
      res.end('data: [DONE]\n\n')
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('not found')
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: 'http://127.0.0.1:' + address.port,
    state,
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

export function makeUserData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ds-translator-e2e-'))
}

export async function launchApp({
  apiBase,
  userData = makeUserData(),
  env = {},
  extraArgs = [],
  waitForHome = true
} = {}) {
  const args = ['.', ...extraArgs]
  if (process.platform === 'linux') {
    // CI containers often run as root and mount a tiny /dev/shm; these flags
    // keep Chromium out of trouble and do not affect application behaviour.
    args.unshift('--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu')
  }
  const app = await electron.launch({
    executablePath: electronPath,
    args,
    cwd: projectRoot,
    env: {
      ...process.env,
      ...env,
      DS_TRANSLATOR_USER_DATA: userData,
      ...(apiBase ? { DS_TRANSLATOR_API_BASE: apiBase } : {})
    },
    timeout: 30000
  })
  if (!waitForHome) return { app, home: null, userData }
  const home = await app.firstWindow({ timeout: 25000 })
  await home.waitForSelector('.home-root')
  await home.waitForSelector('.quick-button')
  return { app, home, userData }
}

export async function waitForPage(app, predicate, timeout = 15000) {
  const deadline = Date.now() + timeout
  let lastError = ''
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        if (page.isClosed()) continue
        if (predicate(page)) return page
      } catch (error) {
        lastError = String(error)
      }
    }
    await delay(100)
  }
  throw new Error(
    'Timed out waiting for a window. Open windows: ' +
      app
        .windows()
        .map((page) => {
          try {
            return page.url()
          } catch {
            return '<closed>'
          }
        })
        .join(', ') +
      (lastError ? ' (' + lastError + ')' : '')
  )
}

export async function saveApiKeyViaUi(home, key = 'sk-test-key') {
  await home.fill('#api-key', key)
  await home.press('#api-key', 'Tab')
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const settings = await home.evaluate(() => window.api.getSettings())
    if (settings.hasApiKey) return settings
    await delay(80)
  }
  throw new Error('API key was not saved through the home UI')
}

export async function dragOnOverlay(overlay) {
  await overlay.waitForSelector('.overlay-bg', { timeout: 15000 })
  await delay(350)
  await overlay.mouse.move(260, 260)
  await overlay.mouse.down()
  await overlay.mouse.move(1000, 600, { steps: 6 })
  await overlay.mouse.up()
}

export async function showHomeWindow(app) {
  // The home window is destroyed on close (to release its renderer). Reopening
  // goes through the same second-instance path the OS uses for a second launch.
  await app.evaluate(({ app }) => {
    app.emit('second-instance')
  })
  return waitForPage(app, (page) => page.url().includes('view=home'))
}

export function settingsFile(userData) {
  return path.join(userData, 'settings.json')
}

export function statsFile(userData) {
  return path.join(userData, 'stats.json')
}
