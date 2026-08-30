# 2026-08-30 迭代审查记录

## 已处理

1. UI Agent 复现并报告了 `568×320` 横屏通话层裁切问题。通过横屏紧凑布局、主体滚动和底部安全区修复；新增 Playwright 验收覆盖输入框、语音入口和挂断按钮。
2. 主 Agent 复核发现灵感导入取消分支存在乱码提示，已统一为“已取消本次导入；没有保存已上传的截图。”。
3. 主 Agent 复核相机采集路径发现部分 Safari 可能拒绝两个 `createImageBitmap(video, options)` 重载。新增复用 Canvas 的限尺寸路径，避免将整张高分辨率帧送入视觉 Worker；仅在该路径不可用时保留全帧兼容兜底。
4. 眉、腮红、唇妆指导卡新增不依赖颜色的目标区域文字状态清单，并覆盖组件单测。
5. 复核相机帧泵的暂停/重启竞态：Safari 的 `createImageBitmap` 若在暂停时迟迟不返回，旧的背压标记会阻塞后续重试。现在停止时释放标记、重置采集节奏与失败计数，并让旧 Promise 只能清理自己的 generation；新增重启竞态单测。
6. 收紧动态 MiniMax 语音接口的请求契约：只接受对象、`inspiration-*` 教程编号、安全的版本/步骤编号和字符串文案；非法请求在 422 返回，不读取密钥也不触发付费调用。新增服务层与同源 API 回归测试。

## 验证

- `npm run typecheck`：通过。
- `npm test -- --no-file-parallelism`：27 个测试文件、197 个测试通过。
- `npm run build`：通过，视觉资源预压缩通过。
- `npm run verify:assets`：7 个离线视觉资源通过。
- `npm run verify:speech`：6 段固定 MiniMax 音频哈希和原文校验通过。
- `npm run test:e2e`：19 个桌面/手机场景通过。
- 本轮增量回归：`FramePump`、`minimax-speech`、`speech-api` 共 27 个定向测试通过；完整套件共 197 个测试通过。

## 待后续真人设备验证

- 仍需在实际 iPhone Safari 和 Android Chrome 上确认横屏通话层滚动手感、Canvas 兜底是否被触发，以及真实摄像头权限中断后的恢复体验。
- 本轮 Feature/Review/UI 专职 Agent 尝试启动但受到协同服务 429 限流，未产生代码改动；主 Agent 按同一清单完成等价的只读审查，并保留完整自动化验收，不把限流视为审查通过。
