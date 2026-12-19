'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const toolRoot = path.resolve(__dirname, '..')
const productRoot = path.resolve(toolRoot, '..', '..')
const outDir = path.join(productRoot, 'out')
const productPreload = path.join(outDir, 'preload', 'index.js')
const productRenderer = path.join(outDir, 'renderer', 'index.html')
const target = path.join(toolRoot, 'assets', 'generated')

function mustExist(file, hint) {
  if (!fs.existsSync(file)) {
    throw new Error(
      '找不到 ' + file + '。' + hint
    )
  }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function runGit(args) {
  try {
    return execFileSync('git', ['-C', productRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

function newestMtime(dir) {
  let newest = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(file))
    else newest = Math.max(newest, fs.statSync(file).mtimeMs)
  }
  return newest
}

mustExist(productPreload, '请先在 DS-Translator 根目录执行 npm run build。')
mustExist(productRenderer, '请先在 DS-Translator 根目录执行 npm run build。')

const productSourceTime = newestMtime(path.join(productRoot, 'src'))
const outputsTime = Math.min(fs.statSync(productPreload).mtimeMs, fs.statSync(productRenderer).mtimeMs)
if (outputsTime < productSourceTime) {
  throw new Error('产品 out/ 比 src/ 旧，可能不是当前源码的构建产物。请先在 DS-Translator 根目录执行 npm run build。')
}

const iconIco = [path.join(productRoot, 'build', 'icon.ico')].find((file) => fs.existsSync(file))
const iconPng = [path.join(productRoot, 'build', 'icon.png'), path.join(productRoot, 'resources', 'icon.png')].find((file) => fs.existsSync(file))
if (!iconIco || !iconPng) throw new Error('找不到产品图标 build/icon.ico / icon.png')

fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(path.join(target, 'preload'), { recursive: true })
fs.copyFileSync(productPreload, path.join(target, 'preload', 'index.js'))
fs.cpSync(path.join(outDir, 'renderer'), path.join(target, 'renderer'), { recursive: true })
fs.copyFileSync(iconIco, path.join(target, 'icon.ico'))
fs.copyFileSync(iconPng, path.join(target, 'icon.png'))

const rendererAssetDir = path.join(outDir, 'renderer', 'assets')
const rendererAssets = fs.existsSync(rendererAssetDir)
  ? fs.readdirSync(rendererAssetDir).sort().map((name) => {
      const file = path.join(rendererAssetDir, name)
      return { name, bytes: fs.statSync(file).size, sha256: sha256(file) }
    })
  : []

const productPackage = JSON.parse(fs.readFileSync(path.join(productRoot, 'package.json'), 'utf8'))
const toolPackage = JSON.parse(fs.readFileSync(path.join(toolRoot, 'package.json'), 'utf8'))
const probeElectron = toolPackage.devDependencies && toolPackage.devDependencies.electron
const electronVersion = JSON.parse(fs.readFileSync(path.join(productRoot, 'node_modules', 'electron', 'package.json'), 'utf8')).version
let probeInstalledElectron = null
try {
  probeInstalledElectron = JSON.parse(fs.readFileSync(path.join(toolRoot, 'node_modules', 'electron', 'package.json'), 'utf8')).version
} catch {}
if (probeElectron && electronVersion !== probeElectron) {
  throw new Error('Electron 版本不一致：产品 node_modules 是 ' + electronVersion + '，探针 package.json 是 ' + probeElectron + '。请让探针使用与产品构建相同的 Electron 版本。')
}
if (probeInstalledElectron && probeInstalledElectron !== electronVersion) {
  throw new Error('Electron 版本不一致：产品 node_modules 是 ' + electronVersion + '，探针已安装的 electron 是 ' + probeInstalledElectron + '。请重新安装探针依赖。')
}

const manifest = {
  generatedAt: new Date().toISOString(),
  product: {
    name: productPackage.name,
    version: productPackage.version,
    commit: runGit(['rev-parse', 'HEAD']),
    sourceDirty: Boolean(runGit(['status', '--porcelain', '--', 'src'])),
    electron: electronVersion,
    probeElectron,
    builtAt: new Date(fs.statSync(productRenderer).mtimeMs).toISOString()
  },
  build: {
    newestSourceMtime: new Date(productSourceTime).toISOString(),
    outputsMtime: new Date(outputsTime).toISOString(),
    outputsNewerThanSource: true
  },
  assets: {
    overlayHtml: { file: 'renderer/index.html', sha256: sha256(productRenderer) },
    preload: { file: 'preload/index.js', sha256: sha256(productPreload) },
    rendererAssets
  }
}
fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2))

console.log('Prepared probe assets for', manifest.product.name, manifest.product.version, manifest.product.commit ?? 'unknown commit')
console.log('  ->', target)
