# 美愈第五轮多 Agent 迭代

日期：2026-10-03。延续 ZIP 前端迁移与第四轮修复，使用 1 个主 Agent 和 3 个 `max` 推理子 Agent：UI、Feature、独立 Review。先并行只读审查，再按文件所有权实现，最后复审与统一验收。保留原有工作树，没有提交或推送。

## 本轮确认与修复

| 问题 | 复现证据 | 修复后的行为 |
| --- | --- | --- |
| P2：中文输入法确认候选时误发命令 | Chrome 原生组合输入“下一步”，未收到 compositionend 时按 Enter，发生 submit、草稿清空并跳步 | 组合输入及确认 Enter 不提交；保护 isComposing、229、compositionend 与 keyup 顺序和长按；完成组合后的新 Enter、按钮发送仍有效 |
| P2：过期画面仍显示预检通过和稳定 100% | 阻断视觉响应后，两条回归均得到 100%，而不是预期的 0%；视频停止出帧也不会主动触发 Worker 请求超时 | 按最后有效 Face 的采集时间判断新鲜度；沿用 250ms 边界，每 80ms 检查，过期后五项检查回到等待、稳定进度归零；新帧恢复后重新累计 800ms，100% 后也继续检查 |
| P2：未使用的上游响应体未释放 | 重定向、类型拒绝和声明超限返回后，body.cancel 次数为 0；原生本地 HTTP 持续 302 响应在旧版导入结束后仍未关闭 | 每一跳及异常出口发起响应体取消，释放流读取器；清理失败不覆盖原业务错误，也不等待异常缓慢的清理 |

预检始终是建议性提示，手动继续入口保持可用；本轮没有新增必须等待 800ms 的门禁。正常成功的 HTML/图片读取仍完整完成，URL 白名单、超时、智能分析预算与 OCR 策略保持原有行为。

## 文件边界

- UI：`src/components/CallCommandInput.tsx`、新增同目录组件测试、`e2e/ui-accessibility.spec.ts`。
- Feature：`server/inspiration-core.mjs` 及同目录测试。
- 主 Agent：`src/App.tsx`、`e2e/call-vision.spec.ts`、README 和本报告。
- Review：只读检查源码与测试，独立重跑目标测试及本地 HTTP 对照；仅写入临时验证日志。

没有新增依赖、付费 API 调用、用户图片或持久化数据。手势经验阈值、OCR 驻留内存与未证实的设计候选没有据此改动。

## 复现与验收

- 输入组件新增 8 条测试：修复前 6 失败、2 条正常点击基线通过；修复后连同既有 Shell 测试 38/38 通过。Chrome CDP 原生组合输入回归先失败后通过。
- 资源释放新增 21 条测试，修复前全部失败；修复后导入核心及 API 共 57/57 通过。原生 Node fetch 的本地 HTTP 对照在导入结束后最多 250ms 的观察窗口内确认：旧版重定向连接未关闭，修复版已关闭；Review 独立复跑一致。
- 预检新增 2 条浏览器回归，修复前均失败；修复后相关文件 5/5 通过。最终用例分别覆盖待决 Worker 响应与合成视频停止出帧，保持手动入口，并检查恢复后重新累计。
- Review 独立定向单测 4 个文件、95/95 通过。首次统一类型检查发现新测试误用了 Playwright 风格的 `exact` 参数，已从 Testing Library 查询中移除，应用源码不受影响。

| 最终检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test -- --no-file-parallelism` | 32 个文件、412/412 通过，108.47 秒 |
| `npm run build` | 通过 |
| `npm run build:share` | 通过 |
| 全量 Playwright（`WUJIE_E2E_PORT=43174`） | 76/76 通过，3.2 分钟，无重试 |
| `node scripts/perf-smoke.mjs`（分享构建） | gzip、CSP、ETag/304、缓存、source map 排除及健康启动通过 |
| `git diff --check`（按仓库 CRLF 配置检查） | 通过 |

全量浏览器包含 71 项桌面 Chrome 与 5 项移动 Chrome 测试，覆盖本轮新增 3 项回归及既有真实 Face/Hand 模型、原生 Audio、移动触控和权限降级流程。本轮单测增加 29 项。没有增加重试、放宽视觉阈值或修改性能保护来掩盖失败。

最终独立 Review 核对合并源码、范围、README、报告和原始验收日志，确认本轮采纳的三项问题没有剩余阻断。应用源码在统一验收期间保持不变，其 SHA-256 记录在 `final-source-hashes.json`。

## 限制与回滚

- Chrome CDP 的原生组合输入不等于所有操作系统输入法与移动 Safari 真机验收；没有声明跨设备完整无障碍认证。
- 预检的 250ms 采集新鲜度在 80ms 检查间隔内更新；浏览器主线程阻塞或后台节流会延迟界面刷新。只调整预检状态，未修改视觉识别算法或手势阈值。
- 响应体取消是立即发起的异步清理，不承诺所有网络栈立即完成物理连接关闭；原有请求超时继续生效，原业务错误保持优先。
- 本轮未重新测量 OCR 常驻内存或首屏性能，既有报告中的限制仍适用。
- 本轮前 107 个文件副本保存在 `.tmp-doc/meiyu-iteration-5/baseline/`，初始工作树见同级 `initial-status.txt`。按文件对照回退本轮增量，保留此前迁移与修复；新增组件测试随对应实现评估。

原始日志位于 `.tmp-doc/meiyu-iteration-5/`：`ui-ime-*`、`feature-*`、`root-preflight-*`、`review-*` 和 `final-*`。本地 HTTP 对照可运行 `node .tmp-doc/meiyu-iteration-5/feature-http-repro.mjs`，只访问回环服务器，并在结束时清理连接。
