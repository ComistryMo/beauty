# 无界妆伴

“无界妆伴”是一个面向广泛化妆用户、同时照顾低视力与手部操作不便需求的实时化妆指导网页原型。它的重点不是生成一张“妆后照片”，而是用分步说明、持续字幕、语音播报和相机引导层，告诉用户当前做什么、建议操作哪里，以及下一步是什么。

当前为比赛 P0 原型，不是医疗器械、皮肤诊断工具或专业化妆服务。教程内容仍处于专家复审阶段；界面中的建议不能替代专业意见，也不应被表述为“专家已审核”。设计依据见 [详细设计文档](./无界妆伴_详细设计文档.md)。

## 多 Agent 协同

开发迭代采用 1 个主 Agent + 3 个专职 Agent（UI、功能、Review）的轻量模型。角色边界、文件所有权、交接格式和验收门槛见 [AGENTS.md](./AGENTS.md) 与 [多 Agent 协同工作流](./docs/多Agent协同工作流.md)。

## 当前范围

- 主动同意后才请求摄像头，并提供不启用摄像头的静态教程路径。
- 设备、光线、人脸入框和姿态预检；提示是建议性的，用户可以继续。
- 六套精简六步教程：“自然气色妆、清透通勤妆、温柔约会妆、韩式水光妆、烟熏派对妆、角色灵感妆”；大字、字幕和免触控仍作为包容能力保留。
- Face Landmarker 单人脸 478 关键点；需要目标区域或免触控导航时，按需运行 Hand Landmarker 的 21 个手部关键点。
- 眉、腮红和唇部除 Canvas 引导区外，还提供落笔点、晕染箭头、最多三条短动作和“等待/手在区域/已观察”的文字清单；状态与等价提示同时用可访问 DOM 文本表达，不依赖颜色。
- 大按钮、键盘流程、持续字幕，以及浏览器本地中文语音可用时的陪伴式 TTS 文案。
- 通话中提供用户主动点击的浏览器语音指令（支持 `SpeechRecognition` 的 Chrome/Safari 版本）；不支持时自动保留文字指令，不会阻断教程。
- 首页“灵感导入”Demo：同源本机服务受控读取小红书公开分享页，提取公开正文，尝试对最多两张帖子图片或用户主动选择的最多三张截图运行本地 Tesseract.js OCR，再编译为现有六步指导契约。
- 可在指导中随时关闭的“画面角落伸直至少三根手指并保持约 1.2 秒”张掌代理手势；按钮和键盘始终保留。
- 退出、完成、路由离开或异常清理摄像头轨道和视觉 Worker。
- 手机镜面按视频真实元数据识别横竖屏，旋转后同步重绘 Canvas；GPU 分析切换到 CPU 时不会把已经开始教程的用户强制拉回预检。

首版明确不包含皮肤疾病或瑕疵诊断、年龄/性别/身份推断、肤色或粉底色号判断、美丑或妆效评分、登录、云端历史、连续后台录音、Three.js 虚拟试妆和硬件智能镜。语音指令只在用户主动点击后调用浏览器提供的单句识别，识别文字仅用于当前通话。灵感导入目前只支持公开小红书页面、规则化步骤识别和本地 OCR；可由用户主动选择一次受约束的 MiniMax 多模态编译，不绕过登录或访问限制。完整的知识库与审核方案见 [灵感妆容导入技术设计](./灵感妆容导入_技术设计.md)。

## 本地运行

### 环境

- Node.js 22.12 或更高版本
- npm 10 或兼容版本
- 首选当前 Chrome Stable 桌面版或平板模式
- 摄像头功能需要安全上下文；`http://localhost` 可用于本地开发，远程部署应使用 HTTPS

### 启动开发服务器

```powershell
npm ci
npm run dev
```

项目根目录的 `.npmrc` 会把 npm 缓存放在项目目录下可忽略的 `.npm-cache`（按实际目录自动解析），避免 Windows 系统盘空间不足时出现 `ENOSPC`。如果团队目录没有写入权限，可临时改用：`$env:npm_config_cache="D:\npm-cache"`。

打开终端显示的本地地址，默认为 `http://localhost:4173`。该命令同时启动 Vite 开发中间件和同源 `/api/inspiration/import`，因此灵感导入不需要再开第二个终端。项目固定使用 4173，是为了避开部分 Windows/Hyper-V 环境可能保留的 5173 端口；首次进入实时模式时，浏览器会请求摄像头权限，选择静态教程则不会请求权限。

### 灵感导入 Demo

1. 在首页粘贴小红书公开分享链接；也可以补充帖子文字或选择最多三张截图。大尺寸手机照片会在浏览器中压到最长边 2400px、最多约 400 万像素后再上传，减少传输和 OCR 等待。
2. 点击“读取并生成教程”。服务器只允许小红书白名单域名，并限制跳转、超时、页面及图片大小。
3. 服务优先解析公开正文；帖子图片可访问时尝试前两张 OCR，下载失败则继续使用正文。用户截图只发送到当前无界妆伴服务，由本地 Tesseract.js 处理，不转发到第三方 OCR。
4. 编译器固定输出准备、底妆、眉眼、腮红、唇妆、复盘六步，并列出每一步调用的现有能力。点击“使用这个教程”后，可进入相机或无相机指导。

导入内容始终标记为机器生成草稿，不会自动变成“专家已审核”。服务启动时会在后台预热本地中文 OCR worker，通常能缩短第一次导入等待；如果设备内存紧张，可在启动前设置 `$env:WUJIE_PREWARM_OCR="0"` 关闭预热，首次使用仍会按需初始化。处理大图可能需要数秒；公开图片 CDN 不可达时会显示降级原因。手机端取消导入会中止后续请求，不会继续上传截图。

若要测试 MiniMax，请使用隐藏输入脚本，密钥只存在于该服务进程的环境变量中，不会写入文件：

```powershell
npm run dev:minimax
```

页面未勾选“使用 MiniMax 智能分析”时不会调用教程分析模型。相同输入的并发请求会合并，成功结果缓存 10 分钟；每个密钥默认每小时最多产生 6 次真实请求，超限后自动使用规则编译器。需要更低的测试预算时，可在启动前设置 `$env:MINIMAX_MAX_CALLS_PER_HOUR="2"`。不要把密钥写入源码、README、截图或提交记录。

### MiniMax 自然语音

语音采用双引擎：字幕与设备本地 `speechSynthesis` 默认开启，用户点“呼叫小愈”后才开始播报；MiniMax AI 语音只有在用户主动选择后才使用。温柔陪伴、元气朋友、简洁教练三种风格由服务端映射到受控音色、语速、音高和情绪参数，浏览器不能提交任意 voice ID。

当前采用版本为“温柔陪伴”女声：`speech-2.8-turbo` + `Chinese (Mandarin)_Gentle_Senior`，内置六步共 6 段音频已经过人工试听并通过哈希校验。运行时直接读取仓库中的 MP3，不调用 MiniMax；后续只有固定文案、音色或模型发生变化时才重新生成并复核。

内置六步教程是固定内容，运行时严禁调用 MiniMax。其文字唯一来源是 `src/domain/fixed-speech.json`，需要在文字和风格确定后一次性生成 MP3：

```powershell
npm run speech:generate
npm run verify:speech
```

生成脚本使用隐藏输入读取临时 API Key。脚本可以生成三种风格中的任意一种或全部，但当前仓库只提交并验收了“温柔陪伴”六段固定音频；其他风格没有完整 MP3 前，界面会禁用对应选项或回退设备语音。每次付费结果都会立即写入 manifest；再次执行时会先校验请求哈希、文件哈希和文字哈希，已经存在的音频直接显示 `[SKIP]`，不会重复调用。只生成一种风格时可以运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\generate-fixed-tts.ps1 -Persona gentle
```

生成后应将 `public/assets/audio/minimax/` 中的 MP3 和 manifest 一并纳入团队版本管理，并重新构建。修改固定朗读文字、模型或音色会产生新的请求哈希，需要重新生成对应文件；旧文件不会再被 manifest 引用，可以在确认新文件正常并留有版本备份后人工清理。提交前运行 `npm run verify:speech`，确认每个已提交风格都是完整六段；不要为了填满风格选项而临时重复调用接口。

小红书导入教程属于动态内容。只有在服务进程配置 `MINIMAX_API_KEY` 且用户主动选择 AI 语音时，当前步骤的 `ttsText` 和风格枚举才会发送到 MiniMax；不会发送帖子链接、图片、OCR 原文、人脸画面或 landmark。动态音频具有同请求并发去重、30 分钟内存缓存、20 秒服务端超时和双预算，默认每个密钥每小时最多 30 次、最多 6000 个计费字符：

```powershell
$env:MINIMAX_TTS_MAX_CALLS_PER_HOUR="10"
$env:MINIMAX_TTS_MAX_CHARS_PER_HOUR="3000"
npm run dev:minimax
```

默认使用 `speech-2.8-turbo`。如需对比 HD，可临时设置 `$env:MINIMAX_TTS_MODEL="speech-2.8-hd"`；只接受这两个受控模型。服务端支持通过 `MINIMAX_TTS_VOICE_GENTLE`、`MINIMAX_TTS_VOICE_CHEERFUL`、`MINIMAX_TTS_VOICE_CONCISE` 覆盖三种音色，但改动后固定音频必须重新生成和复核。

## 在手机上使用

移动端界面支持竖屏和横屏：竖屏指导时镜面会停留在页面顶部，横屏且空间足够时使用“镜面 + 步骤”双栏。视频使用前置摄像头、内嵌播放，并在旋转屏幕后重新计算叠加层。建议使用手机支架，并优先横屏完成实时指导。

### 跨网络的 iPhone 与 Android 队内测试（推荐）

当手机不在电脑所在局域网，或队友在异地时，推荐使用 Tailscale Serve 提供仅队内可访问的 HTTPS 地址：

团队首次加入、安装、连接和手机权限排错请直接阅读 [《队友 Tailscale 使用指南》](./队友_Tailscale使用指南.md)。每位队员必须使用自己的 Tailscale 账号，不得共享管理员账号或 MiniMax API Key。

1. 在电脑、iPhone 和队友的 Android 上安装 Tailscale；Windows 可以在 PowerShell 运行：

```powershell
winget install --id Tailscale.Tailscale --exact --accept-source-agreements --accept-package-agreements
```

   安装后建议重新打开 PowerShell。若不想重开，可在当前窗口执行 `$env:Path += ";C:\Program Files\Tailscale"`。共享脚本也会自动检查 `C:\Program Files\Tailscale\tailscale.exe`，因此即使当前终端尚未刷新 `PATH` 也能继续。每个人使用自己的账号，由 tailnet 管理员邀请队友加入。
2. 确认三台设备都已连接到同一个 tailnet。在 Tailscale 管理后台进入 `DNS`：确认 MagicDNS 已开启，并在 `HTTPS Certificates` 下选择 `Enable HTTPS`。启用证书会将设备完整域名写入公开的证书透明度日志；若设备名包含敏感信息，应先修改设备名。
3. 在项目目录运行：

```powershell
npm run share:team
```

该命令会先生成最新 `dist`，并自动移除仅供本地调试的 source map，避免向测试手机发送或暴露约 1 MB 的 TypeScript 源码映射；构建时还会预压缩 WASM 和视觉模型，将首次人脸分析的网络传输从约 15.5 MB 降到约 6.8 MB。随后脚本从电脑回环端口 `4175–4185` 自动选择空闲端口启动生产预览，再让 Tailscale Serve 代理该端口。启动前会通过 `/api/health` 检查 7 个视觉运行资源和 6 段固定语音是否齐全，避免把缺资源的构建分享给队友。它不直接让 Tailscale 读取文件夹，因此 Windows 普通用户终端即可运行，不需要管理员权限。第一次使用时，Tailscale 可能打开网页要求为 tailnet 启用 HTTPS；按其提示完成后，终端会显示类似下面的队内地址：

```text
https://你的电脑名.你的-tailnet.ts.net
```

4. 你的 iPhone 使用 Safari、队友的 Android 使用 Chrome 打开该 HTTPS 地址。两台手机可以位于不同 Wi-Fi 或移动网络。
5. 测试结束后回到电脑终端按 `Ctrl+C`。脚本会清理本项目的 Serve 映射；若终端曾被强制关闭，下一次启动会识别并替换仅指向 `4175–4185` 的本项目残留映射，但不会覆盖其他 Tailscale 服务。不要把 `tailscale serve` 改成公开互联网使用的 `tailscale funnel`。

无法连接或下载很慢时，管理员可以运行以下只读诊断；参数使用 `tailscale status` 中显示的设备名：

```powershell
npm run diagnose:team -- iphone-13
```

输出中的 `OFFLINE` 表示该手机根本无法访问共享站点；`via DERP(...)` 表示经中继传输，通常比显示局域网/IP 的点对点 `direct` 慢。诊断不会修改 Tailscale 配置。

Tailscale 会传输网页、模型、WASM，以及用户主动提交的灵感导入 URL、补充文字和截图；摄像头帧和人脸/手部关键点仍只在各自手机浏览器内存中处理。灵感素材仅在电脑上的 Demo 服务内存中解析/OCR，不持久化。若团队不希望安装组网应用，则需要另行部署一个同时支持静态资源和 `/api/inspiration/import` 的受控 HTTPS 服务，不能只托管 `dist`。

共享脚本会列出当前在线/离线的 tailnet 设备。队友手机如果在管理后台显示 `offline`，网页和视觉资源都无法下载；必须先打开手机 Tailscale、切到 `Connected`，必要时关闭低电量模式并允许 Tailscale 使用移动数据。页面能打开但模型下载中断时，会显示具体资源、百分比和自动重试次数，也可点击“重新连接并下载”。

### 只检查手机界面或使用无相机教程

1. 让电脑和手机连接同一 Wi-Fi，在电脑运行 `npm run dev`。
2. 在 PowerShell 运行 `ipconfig`，找到当前网卡的 IPv4 地址，例如 `192.168.1.20`。
3. 在手机系统 Chrome 或 Safari 打开 `http://192.168.1.20:4173`；如果 Windows 防火墙询问，只按实际需要允许“专用网络”。

普通局域网 HTTP 地址不是手机浏览器认可的安全上下文，因此这条路径只能可靠使用无相机教程。应用会在首页直接说明原因并禁用实时镜面按钮，不会反复弹出无效权限请求。

### 使用手机前摄完成实时指导（推荐）

如果只需要内置教程，可以执行 `npm run build` 并将 `dist` 部署到 HTTPS 静态站点。若要使用灵感导入，部署环境还必须运行 `server/app-server.mjs` 或实现同契约的 `/api/inspiration/import`；只上传 `dist` 时该功能不可用。部署时应确认 `.wasm`、`.task`、Worker 和 JavaScript 文件均能同源返回；不建议通过微信、QQ 等内置浏览器运行比赛演示。

打开后按以下顺序操作：

1. 确认首页显示“当前连接可以申请前置摄像头”。
2. 点击“同意并开启镜子”，在系统弹窗中允许摄像头。
3. 首次使用会下载约 6.8 MB 的压缩 WASM/人脸模型并在手机本地初始化；弱网可能需要数十秒甚至数分钟。镜面会立即显示，加载页显示具体资源、百分比和已等待时间。请保持浏览器在前台；只有连续 75 秒没有任何下载或初始化进展才会停止分析，并保留镜面和按钮教程。第二次访问通常能从浏览器缓存读取。
4. 将整张脸保持在画面内；光线、距离或姿态建议不会阻止手动继续。
5. 需要时旋转为横屏；不要在指导过程中锁屏或切换到其他应用。
6. 完成或退出后确认系统摄像头指示熄灭。

如果 Safari 不支持视频帧的直接缩放参数，应用会先用一个复用的 Canvas 将帧限制在当前质量档（最高约 640×360）后再交给 Worker，避免把手机的整张 1080p/4K 帧送入本地分析；只有该路径也不可用时才使用最终兼容兜底。

相机帧和人脸/手部关键点仍只在手机浏览器内存中处理；HTTPS 托管站点只负责发送应用、模型和 WASM 静态文件。

## 小红书灵感导入 Demo

首页可把小红书公开分享链接、补充文字和用户选择的截图编译为现有六步指导能力；链接、文字或截图至少提供一种即可。公开页面无法读取时，系统会明确显示来源不可用，并在用户提供文字或截图证据时继续；生成结果必须逐步预览、人工确认后才能使用。服务端未配置 MiniMax 时入口会自动禁用，规则编译器仍可完成导入。完整操作、故障兜底、MiniMax 低成本验证和验收标准见 [小红书灵感导入_验收指南.md](./小红书灵感导入_验收指南.md)。

服务端对导入使用 JSON 类型检查、请求体/域名/跳转/像素限制、最多 2 个并发任务与 10 分钟 20 次的进程内速率限制。纯正文已经覆盖足够步骤时会跳过远程图片 OCR；取消操作会传递到下载和 MiniMax 请求，减少等待与无效费用。这些限制适合私有团队 Demo，不等同于面向公网的身份认证、分布式限流或恶意流量防护。

快速执行不产生 MiniMax 费用的导入回归：

```powershell
npm run verify:inspiration
```

灵感导入依赖同源服务端，`npm run dev`、`npm run share:team` 和对应 MiniMax 启动方式可用；把 `dist` 单独上传到纯静态空间时，导入接口不可用。MiniMax 必须由用户在页面主动勾选，密钥只放服务端环境变量，绝不能写入浏览器代码或提交到 Git。

### Android 本机调试备选

已安装 Android Platform Tools 且开启 USB 调试时，可以连接手机后执行：

```powershell
adb devices
adb reverse tcp:4173 tcp:4173
```

保持电脑上的 `npm run dev` 运行，然后在 Android Chrome 打开 `http://localhost:4173`。这里的 `localhost` 指手机自身并通过 USB 转发到电脑，适合本地调试实时摄像头；iPhone/iPad 不支持这条 ADB 路径，应使用 HTTPS 部署。

### 构建、预览和测试

```powershell
npm run typecheck
npm test
npm run build
npm run preview
npm run perf:smoke
```

`perf:smoke` 会生成与 `share:team` 一致的无源码映射发布包，临时启动本地生产服务，并实际请求首页、Worker、WASM、Face/Hand 模型；它会检查预生成 gzip、缓存、CSP、ETag/304 和传输体积。发布构建会同时预压缩模型、WASM、JS、CSS 与 HTML，避免队友请求时由电脑临时压缩大脚本。该命令用于发现部署退化，不替代 iPhone/Android 真机帧率与温度测试。

端到端测试按产品基线配置为本机 Chrome Stable；先确认 Chrome 已安装，再运行：

```powershell
npm run test:e2e
```

如需在 CI 中使用 Playwright 自带 Chromium，请同时调整 `playwright.config.ts` 的浏览器通道并执行 `npx playwright install chromium`，避免以为安装了 Chromium 就会替代当前的 Chrome Stable 配置。

这些命令通过不等于已经完成目标设备、真实银龄用户、屏幕阅读器或 WCAG 的全部人工验收。

## 离线视觉资源

运行时所需的 MediaPipe JavaScript、WASM 和两个模型都放在 `public/assets`，页面无需从 CDN 拉取它们。当前共 7 个文件，约 35.1 MB：

- `public/assets/mediapipe/vision_bundle.js`
- `public/assets/mediapipe/vision_wasm_internal.{js,wasm}`
- `public/assets/mediapipe/vision_wasm_nosimd_internal.{js,wasm}`
- `public/assets/models/face_landmarker.task`
- `public/assets/models/hand_landmarker.task`

浏览器不会在首次实时指导中下载全部 35.1 MB：只加载适合当前设备的一个 WASM 变体和 Face 模型；启用免触控手势时，Hand 模型会在妆容说明页提前加载，避免进入第一步后突然停顿，没有进入实时教程则不会加载。准备期间镜面底部会明确提示“位置提示稍候、按钮可用”，不会把暂时停顿伪装成检测结果。`build:share` 会为视觉资源及前端文本资源生成预压缩副本，生产服务器按浏览器能力发送 gzip，原始文件与清单哈希不变。

版本、官方来源、字节数和完整 SHA-256 记录在 `public/assets-manifest.json`。每次替换依赖、模型、发布包或从其他机器复制项目后，都应运行：

```powershell
npm run verify:assets
```

校验失败时不要发布，也不要只修改清单来“适配”未知文件；应从清单记录的来源重新取得资源、审查版本差异，再有意识地更新清单。第三方归属和许可说明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 隐私边界

当前架构将摄像头帧和 landmark 放在浏览器页面与视觉 Worker 的内存中处理；灵感导入是独立、用户主动触发的同源接口，只接收公开 URL、补充文字与用户选择的截图，不接收摄像头流或人脸关键点。导入素材在内存中处理，不写入 LocalStorage、IndexedDB 或服务器文件。模型和 WASM 请求来自部署站点的同源静态资源。视觉 Worker 仍保留同源 `fetch` 白名单；灵感导入服务则仅允许小红书页面与图片 CDN 白名单。

这是一项设计约束，不是独立隐私或合规认证。正式演示和每次发布前仍需：

1. 从打开页面、授权、完整教程到退出，全程检查浏览器 Network、Application 和存储面板。
2. 确认请求中没有图片、视频、Blob、Base64 或 landmark 序列，退出后没有相关持久化数据。
3. 检查部署平台的访问日志、错误采集、反向代理和任何后来加入的第三方脚本。
4. 复核届时的 [MediaPipe 隐私说明](https://github.com/google-ai-edge/mediapipe#privacy-notice)；上游说明可能涉及性能与使用指标。保留 Worker 出站拦截和真实推理网络测试，并在目标部署复核，不能只凭源码静态检查承诺“零遥测”。
5. 依据实际部署地区、比赛要求和使用对象取得必要的知情同意。

用户拒绝权限、没有摄像头、设备被占用或模型初始化失败时，应能进入无相机教程。退出实时模式后，可通过浏览器地址栏的站点设置撤回摄像头权限。

## 浏览器与性能降级

Chrome Stable 是首要支持环境，Safari 为次级目标；其他浏览器仅作尽力兼容。浏览器需要支持 `getUserMedia`、Web Worker、WebAssembly、Canvas、`createImageBitmap` 和必要的视频帧能力。硬件、驱动、浏览器节流、光线与设备温度都会影响结果，因此不承诺毫米级精度或固定帧率。

点击开启镜头后，相机授权与本地 Face 模型加载会并行进行；只有两者都就绪才进入画面预检。竖屏摄像头会旋转 640×360 的推理像素预算，在不提高最大像素数的前提下保留更多眉眼和唇部横向细节。冷启动后的首个推理帧允许 6 秒完成内核预热，后续帧仍以 2 秒超时识别真正卡死的 Worker。

运行压力过高时，预期按能力逐级降级：

1. 关闭 Hand Landmarker，保留人脸引导和按钮导航。
2. 降低推理频率与输入尺寸。
3. 停止视觉推理，进入按钮/键盘控制的静态教程。

“手势开关关闭”只关闭张掌导航；眉、腮红或唇妆步骤仍可能为区域提示按需使用手部检测。性能降级关闭 Hand 时，所有步骤仍可由用户主动确认并继续。

## 常见问题

### 摄像头没有弹出或无法开启

- 确认使用 `localhost` 或 HTTPS，而不是普通远程 HTTP。
- 在地址栏的站点权限中允许摄像头，并确认没有会议软件独占设备。
- Windows 中检查“隐私和安全性 → 摄像头”的浏览器访问权限。
- 仍然失败时使用无相机教程；不要为了绕过权限而降低浏览器安全设置。

### 模型或 WASM 初始化失败

- 先运行 `scripts/verify-assets.ps1`。
- 首次远程访问请保持浏览器在前台并观察加载页；页面会显示资源、百分比、重试次数与已等待时间。当前阈值是“连续 75 秒没有进展”，不是总加载时长。第二次访问仍失败时再按下面步骤排查。
- 在 Network 面板确认 `/assets/mediapipe/*`、`/assets/models/*` 返回 200，而不是 HTML 错误页。
- 部署服务器应为 `.wasm` 返回 `application/wasm`，并允许同源 Worker 和模型请求。
- 使用严格 CSP 时，至少需要按实际构建允许同源脚本/Worker；WASM 相关策略应在目标服务器验证后配置，不能直接照抄开发环境。

### 有字幕但没有语音

设备语音依赖系统提供的本地中文 `speechSynthesis` voice。通话中的“开始说话”按钮依赖浏览器 `SpeechRecognition`（部分 iOS Safari 版本可能不支持），失败时可继续输入文字；浏览器自身可能按其隐私政策处理麦克风音频，应用不会把识别文字再发送到自己的服务端。MiniMax 语音还要求同源服务端配置密钥；内置教程要求已生成所选风格的完整六段 MP3。任何音色缺失、请求超时、预算超限、音频格式异常或浏览器自动播放限制都会给出提示，并降级到设备语音；设备语音也不可用时仍保留完整字幕。应用不会把文字静默发送到云端，必须由用户明确选择“MiniMax AI 自然语音”。

## 发布前最低检查

- `npm ci`、类型检查、单元测试、生产构建、`verify:assets` 和 `verify:speech` 全部通过。
- 在目标 Chrome 设备完成至少 10 分钟连续运行，并记录 Face/Hand 频率、延迟和降级行为。
- 覆盖权限拒绝、无设备、设备占用、暗光、背光、遮挡、眼镜、Worker 失败和无相机全流程。
- 完成键盘、200%/400% 缩放、减少动效、NVDA/VoiceOver 与动态背景对比人工测试。
- 专业人士对安全提示和教程措辞签字；未审核内容继续显示“待审核”，不得用于正式宣称。
- 对所有示范图片、字体、音视频和新依赖更新许可证清单。
