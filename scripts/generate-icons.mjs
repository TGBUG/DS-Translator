import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.join(root, 'build', 'icon-source.png')
const source = await fs.promises.readFile(sourcePath)
const meta = await sharp(source).metadata()
if (!meta.width || !meta.height) throw new Error('icon-source.png has no dimensions')

// The supplied artwork is RGB on a near-white canvas. Remove only the white
// that is connected to the canvas edge so the whale's white belly and the
// letter A (both enclosed by blue) stay opaque. This gives a transparent outer
// silhouette without punching holes in the artwork.
const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
const width = info.width
const height = info.height
const threshold = 246
const visited = new Uint8Array(width * height)
const queue = new Int32Array(width * height)
let head = 0
let tail = 0
const enqueue = (x, y) => {
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const index = y * width + x
  if (visited[index]) return
  const offset = index * 4
  if (data[offset] < threshold || data[offset + 1] < threshold || data[offset + 2] < threshold) return
  visited[index] = 1
  queue[tail++] = index
}
for (let x = 0; x < width; x += 1) {
  enqueue(x, 0)
  enqueue(x, height - 1)
}
for (let y = 0; y < height; y += 1) {
  enqueue(0, y)
  enqueue(width - 1, y)
}
while (head < tail) {
  const index = queue[head++]
  data[index * 4 + 3] = 0
  const x = index % width
  const y = Math.floor(index / width)
  enqueue(x - 1, y)
  enqueue(x + 1, y)
  enqueue(x, y - 1)
  enqueue(x, y + 1)
}

let minX = width
let minY = height
let maxX = -1
let maxY = -1
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    if (data[(y * width + x) * 4 + 3] === 0) continue
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
}
if (maxX < minX || maxY < minY) throw new Error('icon-source.png has no visible artwork')

const artWidth = maxX - minX + 1
const artHeight = maxY - minY + 1
const side = Math.max(artWidth, artHeight)
const padding = Math.round(side * 0.06)
const canvasSize = side + padding * 2
const art = await sharp(data, { raw: { width, height, channels: 4 } })
  .extract({ left: minX, top: minY, width: artWidth, height: artHeight })
  .png()
  .toBuffer()
const master = await sharp({
  create: {
    width: canvasSize,
    height: canvasSize,
    channels: 4,
    background: { r: 0, g: 0, b: 0, alpha: 0 }
  }
})
  .composite([
    {
      input: art,
      left: Math.floor((canvasSize - artWidth) / 2),
      top: Math.floor((canvasSize - artHeight) / 2)
    }
  ])
  .resize(1024, 1024, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer()

await fs.promises.writeFile(path.join(root, 'build', 'icon.png'), master)
await fs.promises.writeFile(path.join(root, 'resources', 'icon.png'), master)

const icoSizes = [16, 24, 32, 48, 64, 128, 256]
const icoPngs = []
for (const size of icoSizes) {
  icoPngs.push(await sharp(master).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer())
}
const ico = await pngToIco(icoPngs)
await fs.promises.writeFile(path.join(root, 'build', 'icon.ico'), ico)

// The tray icon is the same supplied artwork at the size the app resizes to.
const tray = await sharp(master).resize(128, 128, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
await fs.promises.writeFile(path.join(root, 'resources', 'tray.png'), tray)

// The Home header uses the same artwork at its displayed size (crisp on HiDPI).
const header = await sharp(master).resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
const headerDir = path.join(root, 'src', 'renderer', 'src', 'assets')
await fs.promises.mkdir(headerDir, { recursive: true })
await fs.promises.writeFile(path.join(headerDir, 'icon.png'), header)

console.log('icons written from build/icon-source.png (app, tray and Home header)')
