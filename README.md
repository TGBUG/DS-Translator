# DS-Translator

**截图翻译 · 截图复制，只做这两件事。**

Glance 的 Electron + TypeScript 重写版（由 GlanceNext 更名而来）。DeepSeek 视觉 / OCR 与流式 Chat；没有 Rust 构建链。
针对旧版的四个问题做了取舍：译文强制可读、功能只留两个、翻译逐块流式输出、全流程耗时可见。当前版本已支持结果直接叠加、Win 键录制、Flash 原生识图、开机自启和低空闲内存。

源码仓库：<https://github.com/TGBUG/DS-Translator>

![截图翻译结果直接叠加在原屏幕上](docs/preview-inplace.png)

## 功能

- **截图翻译**（默认 `Ctrl+Shift+X`）：框选后识图，再按文本块流式翻译。
  - 结果**不打开第二个窗口**：选区那张全屏冻结截图继续使用，译文卡片直接盖在原位置。
  - 译文按可读性排版：基础字号随原文字块高度自动取值，**A−/A+ 对全部译文做整体缩放**（默认 15，可调 8–24，15 为原始比例，最低 8px）；放不下就**向下撑开、推开后面的译文块**；卡片被推开时，原位置的原文由不透明遮罩盖住，不会从空隙里透出来。
  - **蓝色选区框随译文内容向下增长**；超出屏幕时可在叠加层内向下滚动。
  - 右键选区或工具栏按钮切换「显示原文 / 显示译文」；可复制全部译文、重试、Esc / 右键空白处关闭。
  - 原文 / 译文 / 字体大小控件都在同一张屏幕上；没有独立结果窗口。
- **截图复制**（默认 `Ctrl+Shift+C`）：识图后写入剪贴板，底部 toast 给出字数与识图耗时。
- **识图引擎**：默认用 `deepseek-flash` 直接读图（视觉），通常比 OCR 端点快；返回的 JSON 会校验，结构异常或接口失败时自动回退 DeepSeek OCR 端点。设置里可关闭视觉识图，强制走 OCR。
  - 视觉坐标不是 DeepSeek 的契约；当前通过校验 + 回退保证可用性，但对小字/密集表格仍建议按需关闭视觉识图。
  - 工具栏和 Home 记录会标明实际识图引擎：`视觉`、`OCR回退` 或 `OCR`；发生回退时工具栏会直接显示失败原因，Home 记录会保留该原因并显示提示，复制成功时 toast 也会标出 `OCR回退` 与失败原因。旧记录没有保存来源信息。
- **耗时与速度**：识图、首字、翻译、总耗时和 **字/s**（产出字数 ÷ 总耗时，翻译取译文、复制取识别文字）；Home 显示最近记录与平均值，持久化最近 100 次。悬停记录可看源文/译文字数、分阶段字/s 和回退原因。
- **设置**：DeepSeek API Key、模型、Flash 视觉识图、源 / 目标语言、两条全局快捷键（可分别停用并保留绑定）、开机自启。
- **热键**：支持录制 Windows 键（Win+…）和 macOS Command（⌘）；Windows 系统保留的组合无法被全局热键接管，保存后会明确显示原因。
- **托盘常驻、单实例**；关闭设置窗口会销毁其渲染进程，应用继续驻留托盘，再从托盘或启动图标打开即可。
- **开机自启**：Windows 打包版可用；登录后在后台启动并驻留托盘，不打开设置窗口。
- **更名迁移**：首次启动如果新用户目录没有 settings.json，会从旧的 GlanceNext 用户目录复制 settings.json 和 stats.json（旧 Glance Tauri 的配置不迁移，需要重新填写 Key）。

没有：文本框翻译、截图历史、更新检查、云同步。

## 快捷键

| 操作 | 默认快捷键 | 说明 |
| --- | --- | --- |
| 截图翻译 | `Ctrl+Shift+X` | 框选后翻译 |
| 截图复制 | `Ctrl+Shift+C` | 框选后识别并复制 |

- 快捷键冲突不会阻止其余设置保存；对应快捷键会标记为未注册并提示原因。
- 记录快捷键时暂时挂起全局监听，Esc 取消记录。
- 截图选区时 Esc / 右键取消；再按一次快捷键也会关闭当前选区或翻译结果。
- 旧配置里已经把 Win 组合存成 Ctrl 的键无法反推，需要重新录制。
- `Win+Shift+S` 等 Windows 系统保留组合无法被 `RegisterHotKey` 接管；录制时可能被系统拦截，即使写入也会显示未注册原因。

## 开发

需要 Node.js ≥ 22.12。

```bash
npm install        # 首次会下载 Electron
npm run dev        # electron-vite 开发模式
npm run build      # typecheck + electron-vite build（约 1–2 秒）
npm run typecheck
npm run test:unit  # 81 个单元测试（vitest）
npm run test:e2e  # 17 个端到端测试（Playwright + mock DeepSeek，需要图形环境）
```

- 端到端测试在 Windows / macOS 桌面直接运行；Linux 需要 X11 显示（`DISPLAY`），并且当前环境需允许 Electron 运行。测试使用本地 mock HTTP 服务，不需要真实 API Key。
- 端到端测试会真实使用 `desktopCapturer` 截取屏幕，因此需要可见桌面。
- `npm run build:win` 生成 NSIS 安装包与便携版；在 Linux 上交叉构建需要 Wine。`npm run build:win:dir` 只生成 `dist/win-unpacked`，不需要 Wine。
- `npm run build:linux` 生成 AppImage / deb；`npm run build:unpack` 只生成当前平台的 unpacked 目录。
- 截图选区窗口启动很慢时，可用独立探针 `tools/capture-probe/` 拆分窗口/页面、抓屏、编码、首帧与 show 的耗时；它复用当前 overlay 页面/preload，构建步骤见该目录 README。探针不包含在产品包中。
- 图标源文件是用户提供的 `build/icon-source.png`（蓝鲸图标）；`npm run icon:generate` 会去掉外部白底、按内容裁切居中并生成 `build/icon.png`、`build/icon.ico`、`resources/icon.png`、`resources/tray.png` 以及 Home 头部使用的 `src/renderer/src/assets/icon.png`。

### 测试相关环境变量

仅用于测试 / 排查，不在设置面板暴露：

- `DS_TRANSLATOR_API_BASE`：覆盖 DeepSeek 根地址（默认 `https://api.deepseek.com`）；e2e 指向本地 mock。打包版忽略此变量。
- `DS_TRANSLATOR_STREAM_IDLE_MS`：覆盖流式翻译的空闲超时（默认 120000ms），仅供测试；打包版忽略。
- `DS_TRANSLATOR_USER_DATA`：覆盖 Electron 用户数据目录。
- `DS_TRANSLATOR_FORCE_OFFSCREEN_WARM=1`：仅测试用；在非 Windows 上也强制执行选区窗“先移出屏幕预热、再移回”的 Windows 路径。
- `ELECTRON_ENABLE_LOGGING`：Electron 自带。

## 实现要点

- **只有两个入口**：主进程 `startCaptureFlow('translate' | 'copy')`；其余是支撑窗口与设置。
- **截图**：先向 `desktopCapturer` 请求光标所在显示器的物理分辨率缩略图，立即用 JPEG(q80) 生成选区预览；全分辨率 `NativeImage` 留在主进程。截图前隐藏自身窗口并等待 120ms，避免把自己截进去。截图抓取与选区窗创建/渲染**并行**进行。选区完成后渲染层只发送 `rect/viewport`，由主进程用同一套 floor/ceil/夹取比例把 CSS 选区映射回原图像素并裁出无损 PNG，供 OCR、复制和译文图使用。这样启动路径上不再编码全尺寸 PNG+base64——本环境 Xvfb 实测 4K 混合桌面 PNG 编码约 3.3 秒，JPEG(q80) 约 0.16 秒。
  - Windows 上即使 `backgroundThrottling:false`，隐藏窗口仍会阻止 `requestAnimationFrame`（electron/electron#31016）。因此截屏完成后会先把选区窗移到屏幕外短暂显示，让 rAF 和首帧真正跑起来；等 `overlayReady` 再移回目标显示器。渲染层另有 250ms 的 reveal 超时兜底，避免继续等 2.5 秒主进程 fallback。选区窗用完即销毁，不增加空闲内存。
- **同一窗口显示结果**：翻译完成后不关闭选区、不新建结果窗口。同一张截图继续保留，DOM 卡片用 OCR/视觉返回的归一化坐标放到选区内。每张卡片下方有一块不透明遮罩，范围是原 OCR 覆盖矩形与卡片重排后位置的并集，既遮住卡片原位置的原文，也遮住被挤开后的空隙。蓝色选区框按同一份内容高度增长，外层可滚动场景保证超出视口的译文也能看到。
- **识图**：默认把裁剪图发送给 `deepseek-flash` 的视觉入参，要求 JSON 文本块；校验文本、坐标范围、退化框等，失败则回退到 `/v1/tools/ocr` 的布局识别。视觉请求固定使用 flash（只有它支持图片，翻译仍使用设置里的模型）。本环境对同一张 1280×860 截图实测：OCR 端点约 2.6s，Flash 视觉约 1.3s；视觉文本和框位置可用，但不保证每次都准确，所以保留开关和回退。
- **翻译**：每个文本块一个 `/chat/completions` 流式请求，最多 4 并发；失败只重试一次（仅无输出且可重试的错误）。首字延迟取所有块中最早出现的那个。每个块可以单独失败，其余照常显示。流式读取使用 120 秒**空闲**超时（每收到一块数据重置），不会因为总耗时长而掐断正常输出的长译文。
- **排版**：`src/shared/layout.ts` 是纯函数：根据原文字块高度给出基础字号（有标题/正文上限），再乘用户字号缩放（15 为 1.0，硬下限 8px），横向只做必要扩张与 OCR 紧框补偿（主要向右），然后按阅读顺序向下避让。`coverMask` 计算原文/译文并集遮罩，`growFrame` 让蓝框跟随内容增高。用隐藏节点测量真实文本高度；因为允许撑开，后续卡片可能被推开，必要时滚动。
- **流**：主进程解析 SSE，逐 delta 通过 IPC 推给叠加窗口；`data: [DONE]` 与 `stream_options.include_usage` 的尾部 usage 都兼容。若连接在既没有 `[DONE]` 也没有 `finish_reason` 的情况下提前结束，会按错误处理并保留已收到的部分文本；`finish_reason: length` 会在叠加卡片和阶段标签上标出可能截断。
- **DeepSeek 接口固定**：
  - 视觉识图：`POST https://api.deepseek.com/chat/completions`，`model: deepseek-flash`，`image_url` base64，`detail: high`，`stream: false`，`thinking: { type: 'disabled' }`。
  - OCR 回退：`POST https://api.deepseek.com/v1/tools/ocr`，multipart 字段 `purpose`（`text_recognition` / `rich_layout_recognition`）与 `file`；保留 200 响应内的 `error` 检查、前导空行容错。
  - 翻译 Chat：`POST https://api.deepseek.com/chat/completions`，`stream: true`、`thinking: { type: 'disabled' }`。
  - 网络走 Electron `net.fetch`，遵循系统代理。
- **内存**：按 TeyvatSleepReminder 的做法，设置窗口关闭即销毁而不是隐藏；翻译结果不保留独立窗口/渲染器；关闭硬件加速（纯 2D 界面）并禁用 Chromium 的 spare renderer；叠加窗口按需创建、用完销毁。端到端测试断言关闭设置窗口后 `app.getAppMetrics()` 中的 Tab 渲染器数为 0。也评估过常驻选区窗：Linux 实测复用暖窗只省约 60–130ms，却要多保留一个 renderer（空闲内存明显上升），所以没有采用；仍保持按需创建、用完销毁。
- **开机自启**：Windows 打包版在 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 写入 `DS-Translator`，命令带 `--hidden`；启动时与注册表同步，移动过的绿色版路径会被重写。electron-builder 的 portable 目标使用 `PORTABLE_EXECUTABLE_FILE` 指向其稳定启动器，而不是每次解压出来的临时 exe。开发版和非 Windows 平台在 UI 中禁用该开关。自动启动时 `--hidden` 不创建窗口；手动启动始终打开设置窗口。卸载 NSIS 版本时 `build/installer.nsh` 的 `customUnInstall` 会删除这个 Run 值。
- **安全**：渲染层无 Node；preload 只暴露白名单 IPC。API Key 不返回给页面（只返回是否已保存、存储方式与尾号）；优先用 `safeStorage` 加密存储，系统密钥链不可用时退化为明文并保持 `0600` 权限，设置页会明确提示当前为明文。
- **设置保存**：失焦 / 切换时保存，写入队列串行化，避免竞态；主窗口关闭、退出以及从热键 / 托盘启动截图前都会向主界面要一次 flush（关闭 450ms、截图 450ms、退出 700ms 超时兜底），避免未失焦的 API Key / 模型草稿丢失。
- **稳定性**：单实例锁；叠加窗口关闭即中止对应请求；主进程捕获未处理异常并写日志；窗口销毁后不再派发事件。托盘创建失败时会自动显示主窗口（此时关闭主窗口会退出）；接口 / 截图失败都有兜底清理与可见错误。

## 数据位置

Electron `userData` 目录下：

- Windows：`%APPDATA%\DS-Translator\`
- macOS：`~/Library/Application Support/DS-Translator/`
- Linux：`~/.config/DS-Translator/`

其中 `settings.json` 保存设置（Key 可能被加密），`stats.json` 保存最近 100 次耗时记录。首次从 GlanceNext 更名升级时会复制旧的 `settings.json` 和 `stats.json`（新目录已有设置则不会覆盖）。

## 目录

```
src/main/       主进程：入口、窗口、截图、流水线、DeepSeek、开机自启、配置、IPC 协调
src/preload/    白名单 IPC 桥
src/shared/     无 DOM/Electron 依赖的纯逻辑：类型、OCR/视觉解析、排版、解析 SSE、设置、统计、热键、文案
src/renderer/   React 视图：Home / Overlay / InlineTranslation / Toast
tests/unit/     单元测试
tests/e2e/      Playwright Electron 端到端测试与本地 mock DeepSeek
scripts/        图标生成
tools/capture-probe/ 独立的截图窗口启动耗时探针（不进入产品包）
```

## 已知限制

- **Windows 优先**：当前验证环境为 Linux X11（Xvfb）；Windows 的选区覆盖任务栏 / 多 DPI 行为、开机自启注册表写入、系统保留 Win 组合的实际注册结果仍需 Windows 真机回归。Linux Wayland 下 `getCursorScreenPoint` 与全局快捷键不可用，请使用 X11 会话。
- 本次 Windows 交付是解压版 zip；NSIS / portable 安装包需要 Wine（当前构建容器没有 `wine`），未生成。zip 版同样提供开机自启开关（写入当前 exe 路径），请先解压到固定目录，避免之后移动或删除目录导致自启失效。
- 只截取快捷键按下时光标所在的显示器，不支持跨显示器拖选。
- 叠加结果在翻译开始后选区固定；要重新选区需按 Esc/关闭后重新按快捷键（旧 Glance 支持在同一窗口继续拖选，这里暂未保留）。
- Flash 视觉的布局框是推测值，不保证精确；需要严格坐标时可关闭「Flash 视觉识图」，改用 DeepSeek OCR，但会更慢。视觉识图只由 `deepseek-flash` 提供，翻译模型选 `deepseek-v4-pro` 时识图阶段仍用 flash。
- 长译文会向下撑开卡片，蓝色选区框也随之增长；极长内容需要滚动叠加层。被替换的原位置由遮罩覆盖，未翻译的块仍显示原图（除非被其他卡片遮挡）。
- 开机自启仅支持 Windows 打包版；macOS / Linux 暂不支持。
- 旧 Glance 的文本框翻译、历史、更新检查没有迁移；旧 Glance Tauri 的配置需要重新填写，GlanceNext 的配置/统计会自动迁移。
- Electron 体积与常驻内存高于 Tauri；作为交换，构建约 1–2 秒、截图 / 热键 / 托盘 / 流式渲染全部用成熟 Web API。已按 TeyvatSleep 方案降低空闲内存，但绝对内存仍需在 Windows 上实测；安装包未签名（Windows 可能触发 SmartScreen），未实现自动更新。
- 逐块翻译会为每块单独发一次 Chat 请求，换取更早出现的流式译文；单块提示词开销略高于批量模式。
