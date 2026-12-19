# DS-Translator Capture Probe

一个独立的截图选区窗口启动耗时诊断程序。它不修改 DS-Translator，不联网，不调用 DeepSeek，不保存截图。

## 用途

把“从开始创建 overlay 窗口到选区窗口显示首帧”的总耗时拆成：

- 窗口创建 + 页面/React 加载（直到页面发起取图请求）；
- `desktopCapturer` 抓屏 + JPEG 编码 + base64 准备；
- IPC 回传 + 渲染器解码图像 + 双 rAF/页面内 250 ms 兜底；
- `show()` 调用耗时（setBounds/show/focus 等）；
- 显示后首帧（show 返回后两次 rAF 的近似值）。

报告会给出每轮数据、min/median/max，细分 BrowserWindow 创建 / 导航到 DOM ready / DOM ready 到取图请求 / getSources / JPEG 的中位数，并自动指出前段并行中较慢的一路。这里的起点**不是热键触发瞬间**。

## 与当前产品的一致之处

- 直接使用当前 DS-Translator 构建产物里的 overlay 页面和 preload（记录于报告 manifest 的 commit、版本和渲染资源）。
- 相同的全屏 BrowserWindow 参数、`backgroundThrottling: false`、Windows 离屏预热逻辑、`desktopCapturer` 参数、JPEG 质量和双 rAF 等待。
- 相同的产品启动开关：关闭硬件加速、禁用 Chromium spare renderer。

## 测量边界

- 测量前会销毁控制窗口，因此测量期间只有 overlay renderer 存活；这模拟产品里 Home 已销毁的场景。Home 可见时产品会保留 Home renderer 并执行 flush/hide，这些额外开销和合成压力都不在本测量内。
- 不包含热键、Home flush/hide 与真实触发开销。界面上的“附加 120 ms 等待”只是一个固定近似（产品隐藏 Home 后固定等 120 ms），不含 flush 和隐藏本身；勾选后报告会单独标出预等待。
- 不包含真实翻译/网络请求，不保存截图。
- 不支持测试 Home 窗口或热键本身的开销；`show()` 返回后的首帧用两次 rAF 近似，不等同于外部高速摄影测量。
- 当前沿用了产品的硬件加速关闭设置；不测开启 GPU 的收益。

## 使用（Windows 解压版）

1. 解压 Windows 包，运行 `DSCaptureProbe.exe`。
2. 在准备窗口选择轮数（建议 5 轮以上），可选“附加 120 ms 等待”。
3. 点击“开始测量”：准备窗口会消失，选区窗口会短暂打开/关闭若干次，请不要操作鼠标键盘。
4. 测量期间可按 `Ctrl+Alt+Shift+Q` 中止批次（当前选区窗有焦点时按 Esc 也会中止）；报告会标出“测量被用户中止”。若该全局快捷键注册失败，报告头部会给出提示，此时只能在选区窗有焦点时用 Esc。
5. 结束后报告窗口会自动出现，包含分析、逐轮明细和测试条件。
6. 点击“复制摘要”可直接把结果发给开发者；“打开报告目录”可找到完整 JSON。

报告 JSON 默认位于：

```text
%APPDATA%\DS-Translator Capture Probe\reports\
```

该工具的独立 userData 目录是 `DS-Translator Capture Probe`，不会读写产品的 `DS-Translator` 数据目录。

## 报告怎么看

- “页面/窗口 + React”与“抓屏 + 编码”是**并行**的；不能相加。
- 之后是 IPC 回传 + 解码 + 首帧、`show()` 调用耗时、显示后首帧；报告中的“总耗时”列不含预等待。“IPC + 解码 + 首帧”包含 Electron 传输 JPEG data URL 的时间，不只是解码。
- “IPC 回传 + 解码 + 首帧”偏高（例如 >200 ms）可能来自隐藏窗口 rAF 被挂起 / 页面内 250 ms 兜底，也可能来自 4K 图像解码或 IPC；这不是一个确定性判据，需对照 `offscreen warm` 开关以及机器/分辨率。
- 页面侧细分可判断慢在 BrowserWindow 创建、导航/页面加载到 DOM ready，还是 DOM ready 后到取图请求；抓屏侧细分可看 getSources 与 JPEG 各自耗时。DOM ready 到取图请求是黑盒代理值，不等于纯 React 挂载时间；真正的挂载耗时需要渲染器内埋点。
- 0.5 s 目标判断只针对上述测量边界（从开始创建 overlay 窗口，不含 Home flush/hide）。
- 第一轮可能包含冷启动/缓存填装，观察中位数和 min/max 更有意义。
- 当前报告只在 Linux 开发容器里验证过程序本身；Windows 上请以你机器生成的报告为准。

## 从源码运行

先在 DS-Translator 根目录构建当前产品，再准备探针资源：

```bash
cd DS-Translator
npm run build
cd tools/capture-probe
npm install
npm run prepare-assets
npm start
```

`prepare-assets` 会把产品的 `out/preload`、`out/renderer`、图标复制到 `assets/generated/`，并写入带 commit/哈希的 manifest。它还会检查：产品 `out/` 是否比 `src/` 新、两个包的 Electron 版本是否一致；不满足会直接报错。`assets/generated` 不提交到源码，构建前必须重新生成。

构建 Windows 解压目录（会自动先 prepare）：

```bash
npm run build:win
```

当前平台（Linux 验证用）构建：

```bash
npm run build:linux:dir
```

## 开发说明

- `src/main.cjs` 是独立的 Electron 主进程；它没有引入整个产品的 `AppController`，而是按 `src/main/capture.ts` 的启动顺序复刻，并复用产品 overlay 页面/preload。
- `src/control.html` / `control.css` / `control.js` 是准备窗和报告窗。
- 开发时可用 `DS_TRANSLATOR_FORCE_OFFSCREEN_WARM=1` 在非 Windows 平台强制走 Windows 离屏预热路径；正常 Windows 会自动走该路径。
- 只支持测量模式 `translate` 的窗口启动；复制模式启动逻辑相同，但提示/文案可能不同。

## 环境限制

当前开发环境是 Linux Xvfb，没有 Windows 真机；Windows 的 DWM、desktopCapturer 与 GPU/软件合成差异只能在 Windows 上由该工具直接测出。
