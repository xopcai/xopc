# xopc 移动端 SOTA 浏览器与人工接管｜产品与技术方案

2026-12-08 · 实施基线 · 关联文档：[服务器托管浏览器实时预览与人工接管](managed-browser-live-view-and-takeover.md) · [浏览器任务实时预览](browser-live-view-product-technical-design.md)

## 1. 核心产品与技术决策

参考 Meta Muse（Secure VM + Chrome 扩展双轨、`Open browser / Take control / Stop the task` 三原语、Sentinel 外置审批与凭据隔离）及 Manus / OpenAI Agent 的移动端实践，xopc 移动端浏览器能力锁定三项核心基线：

1. **直接从 H.264 / WebRTC + `RTCDataChannel` 起步**：托管浏览器（Playwright Chromium / Electron `WebContentsView`）直接向移动端发布 H.264 视频轨，并在同一 `RTCPeerConnection` 上复用 `RTCDataChannel("control")` 传输触摸/拖拽/键盘/视口与焦点事件；仅在无编码器或极端受限网络下自动降级到快照与 REST 通道。
2. **移动端默认优先使用响应式移动/竖屏视口**：手机端发起的浏览器任务默认以 `390×844, DPR 2, isMobile: true, hasTouch: true` 启动，大幅提升直点、登录、OTP 与滑块验证体验；接管工作台支持一键无刷新切换 `1280×720` 桌面视口，并始终支持本地 `1x–4x` GPU 双指缩放和平移。
3. **iOS / Android / HarmonyOS 三端同步推进**：统一后端鉴权与协议、统一共享轻量 WebView H.264 播放内核（`Android WebView` / `iOS WKWebView` / `HarmonyOS ArkWeb`），100% 交互手势、滑块拖拽模式、原生隐藏输入代理（支持中文 IME、OTP 与密码填充）及隐私防截屏由原生 SwiftUI / Jetpack Compose / ArkUI 承接。

## 2. 服务端 H.264/WebRTC 发布与视口控制

- **Playwright 托管驱动**：基于 CDP `Page.startScreencast` 实现 100% 单 Page 隔离采集，经 `ffmpeg` 低延迟 H.264 编码器（macOS 优先 `h264_videotoolbox`，Linux/Docker 使用 `libx264 -preset ultrafast -tune zerolatency -profile:v baseline -bf 0`）输出 Annex-B NALU，由纯 TypeScript `werift` 封装为 RFC 6184 H.264 RTP Track 与 `RTCDataChannel("control")`。
- **视口动态切换**：支持 `POST /api/browser/managed/:conversationId/viewport` 与 DataChannel `viewport` 命令在 `mobile (390×844)` / `desktop (1280×720)` 之间无重载切换，自动触发编码器平滑重配与新 IDR 关键帧，不丢失 Cookie 与表单状态。
- **焦点只读探针**：接管期间通过 CDP 仅上报 `{ editable, inputType, autocomplete, rect }`（严禁读取明文 `value`），客户端据此自动弹出对应原生软键盘并将视口避让聚焦到目标输入框。
- **一键终止任务与离线推送**：新增 `POST /api/browser/managed/:conversationId/stop` 与 DataChannel `stop_task` 对标 Muse `Stop the task`；触发 `requireBrowserAssistance` 时经 `PlatformPush` 下发 `browser_takeover` Deep Link 推送，并挂载 `browser.live.updated` Realtime 事件替代轮询。

## 3. 隐私与安全边界

- 接管期间保持单控制者 `controlEpoch` 锁与 10s 租约兜底，其他观看端立即收到 `privacy_pause` / `423` 清屏并停发视频帧。
- 保险箱开始填入后，暂停、切后台或租约到期只释放控制权。原配对设备可以重新接管，其他设备在明确交还前无法观看、接管或代为交还。未配对的网页端需使用原客户端恢复。中途退出可停止任务。
- 接管期间禁止 Agent 截屏或 DOM 观测，键盘输入明文严禁写入日志、聊天记录或 transcript。
- 三端接管工作台启用系统隐私防截屏与切后台自动释放控制权（Android `FLAG_SECURE` / HarmonyOS `setWindowPrivacyMode` / iOS 隐私遮罩）。
