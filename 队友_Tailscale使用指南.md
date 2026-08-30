# 队友 Tailscale 使用指南

本文用于“无界妆伴”的跨网络手机测试。电脑、iPhone 和 Android 不需要连接同一个 Wi-Fi；访问范围仅限被邀请的 Tailscale 用户，不要改用会公开暴露服务的 Tailscale Funnel。

## 一、管理员：邀请队友加入 tailnet

1. 打开 [Tailscale 管理后台](https://login.tailscale.com/admin/users)。
2. 进入 `Users`，选择 `Invite external users`。
3. 推荐填写队友自己的邮箱并分配普通 `Member` 角色；也可以在 `Copy invite link` 中生成一次性邀请链接。
4. 将邀请邮件或一次性链接单独发给对应队友。不要把自己的 Tailscale 登录账号、密码或 MiniMax API Key 发给队友。
5. 一次性邀请链接未使用时通常会在 30 天后过期；发错人时应立即在 `Users` 中删除邀请。
6. 如果 tailnet 开启了用户或设备审批，队友接受后，管理员还需要在 `Users` 或 `Machines` 页面批准对应条目。

邀请用户通常能访问 tailnet 中由访问规则允许的设备。团队只需要访问演示电脑时，可在 Tailscale 管理后台进一步限制访问规则，或改为在 `Machines` 页面只共享该电脑。不要为了省事给所有队友管理员角色。

官方说明：[邀请外部用户](https://tailscale.com/docs/features/sharing/how-to/invite-any-user)、[邀请用户与共享设备的区别](https://tailscale.com/docs/reference/inviting-vs-sharing)。

## 二、队友：接受邀请并安装

### Android

1. 用浏览器打开管理员发来的邀请链接，使用自己的 Google、Microsoft、Apple、GitHub 账号或 passkey 登录并接受邀请。
2. 从 [Tailscale Android 官方下载页](https://tailscale.com/download/android) 进入 Google Play 安装；无法使用 Google Play 时，只从 Tailscale 官方页面选择其提供的安装方式。
3. 打开 Tailscale，使用接受邀请时的同一个账号登录。
4. 同意系统创建 VPN 连接，将主开关切换为 `Connected`。

### iPhone / iPad

1. 用 Safari 打开邀请链接，用自己的账号接受邀请。
2. 从 [Tailscale iOS 官方下载页](https://tailscale.com/download/ios) 进入 App Store 安装。官方当前要求 iOS 15 或更高版本。
3. 打开 Tailscale，用接受邀请时的同一账号登录。
4. 同意添加 VPN 配置，将状态切换为 `Connected`。

### Windows 队友

可从 [Tailscale Windows 官方下载页](https://tailscale.com/download/windows) 安装，或在 PowerShell 中运行：

```powershell
winget install --id Tailscale.Tailscale --exact --accept-source-agreements --accept-package-agreements
```

安装后重新打开 PowerShell，再使用自己的账号登录。每个人应使用独立账号；Tailscale 官方不允许多人共用一个用户账号。

## 三、管理员：启动无界妆伴共享

1. 确认管理后台 `DNS` 中已开启 MagicDNS 和 HTTPS Certificates。首次启用 HTTPS 时，Tailscale 会提示网页确认。
2. 在 `E:\beauty` 打开 PowerShell：

```powershell
npm ci
npm run verify:assets
npm run verify:speech
npm run share:team
```

3. 构建完成后，终端会显示一个仅 tailnet 可访问的地址：

```text
https://电脑名.tailnet名称.ts.net
```

4. 将这个完整 HTTPS 地址发给队友。保持 PowerShell 窗口开启；按 `Ctrl+C` 会停止共享。
5. 固定的“温柔陪伴”语音已经保存在项目里，普通 `share:team` 即可播放，不需要 API Key，也不会产生 MiniMax 调用费用。

启动时终端会列出 tailnet 中在线和离线设备。如果对应队友手机显示 `Offline`，不要让对方反复刷新网页：先要求对方打开 Tailscale 并确认 `Connected`，然后管理员再次运行 `tailscale status`，直到设备变为在线。

管理员可进一步运行只读诊断（设备名替换为实际名称）：

```powershell
npm run diagnose:team -- iphone-13
```

若输出 `direct connection not established` 或持续显示 `via DERP(...)`，说明双方无法建立点对点链路，数据要绕 Tailscale 中继；可让任一方切换 Wi-Fi/移动网络、关闭限制 UDP 的公司/校园网络后再测。仍不稳定时应部署普通 HTTPS 演示站，不应反复延长应用超时。

只有测试动态导入教程的实时 MiniMax 分析或动态语音时，才由演示电脑负责人运行：

```powershell
npm run share:team:minimax
```

该命令会在演示电脑上隐藏读取临时 Key。队友不需要、也不应接触 API Key。

## 四、队友：打开和使用

1. 确认 Tailscale App 显示 `Connected`。状态偶尔显示 `idle` 只代表暂时没有流量，打开网页后会自动传输。
2. Android 使用系统 Chrome；iPhone 使用系统 Safari。不要使用微信、QQ、小红书等内置浏览器。
3. 打开管理员发送的 `https://...ts.net` 完整地址，确认地址栏是 HTTPS。
4. 点击“同意并开启镜子”后，在浏览器系统弹窗中允许摄像头。
5. 授权后网页会立即显示镜面，同时在后台下载约 6.8 MB 的压缩资源并初始化本地人脸模型。第一次可能需要数十秒甚至数分钟，请保持 Safari/Chrome 在前台，不要锁屏或切换 App；页面会显示资源、百分比、重试次数和已等待时间。只有连续 75 秒没有进展才会停止分析并保留镜面，第二次访问通常会更快。
6. 进入妆容说明页，打开“语音朗读”，选择“MiniMax 自然语音”与“温柔陪伴”。内置教程播放的是预生成 MP3，不会再次调用 MiniMax。
7. 测试结束后点击页面“退出”，确认手机状态栏中的摄像头指示熄灭。

## 五、摄像头排错

### iPhone Safari

1. 必须直接在 Safari 标签页测试，暂时不要从“添加到主屏幕”的网页 App 启动。
2. 在该网页点击地址栏左侧的页面菜单，进入“网站设置”，将“摄像头”设为“允许”或“询问”。不同 iOS 版本也可在“设置 → App → Safari”中检查相机的网站权限。
3. 关闭正在使用摄像头的 FaceTime、微信视频、系统相机或其他 Safari 摄像头标签页，再回到网页重试。
4. 确认不是无痕浏览器插件、内容拦截器或企业设备策略阻止摄像头；必要时暂时关闭当前站点的内容拦截器。
5. 如果授权弹窗长时间不返回，网页会在 30 秒后提示超时并回到首页，可修改权限后再次点击开启。

### Android Chrome

1. 点击地址栏网站信息图标，进入“权限 → 摄像头 → 允许”。
2. 在系统“设置 → 应用 → Chrome → 权限”中确认 Chrome 有摄像头权限。
3. 关闭其他视频或相机应用后刷新页面。

### 通用检查

- 页面提示“需要 HTTPS”：确认打开的是 `https://...ts.net`，不是电脑的 `http://192.168...` 地址。
- 页面打不开：双方先确认 Tailscale 为 Connected；管理员在 `Machines` 中确认演示电脑和队友手机在线，并检查访问控制规则。
- 一直无法下载：手机 Tailscale 必须显示 `Connected`，不能是 `Stopped`/`Offline`；关闭低电量模式，允许 Tailscale 与 Safari/Chrome 使用 WLAN 和蜂窝网络。管理员运行 `tailscale status`，确认该手机不是 `offline`。页面内会显示当前下载资源、百分比和自动重试次数；截图这些信息再反馈。
- 固定温柔语音不可选：管理员重新运行 `npm run verify:speech` 和 `npm run share:team`；手机关闭旧标签页后重新打开共享地址。
- 4175 端口被占用：新版脚本会在 `4175–4185` 中自动选择空闲端口，并先检查 7 个视觉资源和 6 段固定语音。只有全部端口都占用时，管理员才需要确认并停止属于 `E:\beauty` 的旧 Node 预览进程；不要结束来源不明的进程。
- 模型加载失败：先保持浏览器前台重试一次；若第二次仍失败，应用会保留实时镜面并使用按钮教程。记录等待秒数、页面提示、手机型号、系统版本、浏览器版本、网络类型和发生时间，反馈给开发负责人。

## 六、测试反馈模板

```text
手机型号：
系统版本：
浏览器及版本：
Tailscale 状态：Connected / idle / disconnected
访问地址是否为 HTTPS：是 / 否
首页显示的摄像头能力提示：
点击开启后是否出现系统授权弹窗：
是否看到实时镜面：
是否进入人脸预检：
页面最终错误或降级提示：
发生时间：
```

不要在反馈截图中包含 Tailscale 邀请链接、MiniMax API Key、私人妆容截图或不必要的人脸画面。
