# xopc 近期变化

更新于 2026 年 12 月 11 日。本文按里程碑梳理 11 月 21 日以来的主要产品变化，发布基准为[核心 v0.0.561 发布](https://github.com/xopcai/xopc/releases/tag/v0.0.561)以及 [Android / iOS v0.0.197 移动端标签](https://github.com/xopcai/xopc/releases/tag/mobile-android-v0.0.197)。HarmonyOS 仍处于内测阶段，请以实际安装版本和发布说明为准。[移动端下载](./mobile-app.md) · [更新 xopc](./update.md) · [查看 v0.0.487…v0.0.561 变更](https://github.com/xopcai/xopc/compare/v0.0.487...v0.0.561)

## 内置浏览器、电脑控制与实时接管（2026 年 11 月下旬 – 12 月）

- **原生内置浏览器与跨端实时接管。** 桌面端默认启用 Electron 原生内置浏览器（`WebContentsView`），并继续支持 Chrome 扩展实时预览。可在聊天中实时查看浏览器进展、处理敏感输入提示，并在桌面、网页以及 iOS / Android / HarmonyOS（通过 H.264 WebRTC）上一键「我来操作」与交还给 Agent。[浏览器扩展](./browser-extension.md)
- **新一代浏览器引擎。** 新增页面增量观测、视觉定位（`visual_read` / 缩放）、拖拽与下载追踪、Site Playbook、具名浏览器 Profile、沙箱化有状态 `run_script` / `query_dom`，并支持通过 MCP 向外部 Agent 暴露 `browser_use` 能力。
- **自研电脑控制运行时（`xopc-HCU`）。** 使用自研 Rust 桌面驱动与 `xopc-HCU` 运行时替代旧版 Cua 栈，支持配置视觉定位模型、更安全的 macOS 紧急停止快捷键，并在移动端支持电脑控制实时画面与远程接管；桌面端同时新增跨平台微信风格截图套件。[电脑控制](./computer-use.md)

## 内置 P2P 通道（`xopc Link`）与移动端体验

- **内嵌 Iroh P2P 传输（`xopc Link`）。** Gateway、桌面端、网页端以及 iOS / Android / HarmonyOS 均已接入内置 P2P 直连，支持 Happy Eyeballs 路由竞速与自动恢复看门狗，可与 Tailscale 和局域网直连无缝切换。[远程访问](./remote-access.md)
- **移动端全面升级。** 新增 iOS 与 Android 统一推送通知、基于 HTTP Range 与 `xopc Link` 的聊天媒体流式播放、底部标签栏与重设计的侧边栏会话层级、全局笔记与草稿恢复、会话置顶、滑动切换、OAuth 回调中继以及移动端输入面板（Composer Palette）。[手机端](./mobile-app.md)

## 富交互界面（A2UI v1.0）、MCP Apps 与跨端审批

- **A2UI v1.0 交互卡片。** Agent 可在对话中生成并实时更新结构化交互卡片（含 `XopcChart` 图表、表单与操作卡片），提供幂等动作回执与多端实时同步。
- **沙箱化 MCP Apps 与 Gateway MCP 增强。** 支持 SEP-1865 `SandboxedFrameHost` / `AppBridge` 以渲染 `_meta.ui` MCP Apps；改进大规模 MCP 工具发现、自定义认证头、OAuth 2.1，并新增独立的 MCP Server 设置页。[MCP 配置与 Gateway 访问](./mcp.md)
- **跨端高风险动作审批。** 桌面、网页与移动端均支持统一的高风险操作审批卡片，自动化安全模式直接映射到会话交互策略。

## Agent 运行时、工作空间与消息通道

- **外部 Agent 运行时扩展。** 通过可扩展适配器接入 **Codex**、**Claude Code** 与 **Antigravity** 等外部运行时，支持引导配置与 MCP 桥接。[Agent 与路由](./routing-system.md)
- **侧边对话、异步子代理与更快中断。** 支持在不打断主线的情况下开启并行侧边对话（Side Chat），通过异步句柄注册表（`wait_async`）并行调度后台子代理，并大幅缩短原生与外部 Agent 的运行取消耗时。[聊天与会话](./session.md)
- **日历、Agent 商店、本地应用与企业微信。** 新增支持重复日程与 Agent 读写的统一日历工作区、Agent 商店、本地应用目录与记录存储、讨论录音与语音笔记、Google AI Ultra OAuth（`pi` 1.9.0），以及**企业微信**通道支持与 Slack / Telegram / 微信体验增强。[消息通道](./channels/index.md) · [企业微信](./channels/wecom.md)

## 移除项与升级说明

- **移除 Phone Use。** 实验性 Phone Use 功能已从运行时、Gateway、网页端、移动端及文档中全面移除。
- **替换旧版 Cua 驱动。** 桌面电脑控制已切换至内置 Rust `xopc-HCU` 运行时，不再需要外部 Cua 驱动。
- **从 11 月版本（`v0.0.487` 及更早版本）升级。** 请同步更新 Gateway / 桌面应用以及已配对的手机客户端，以保持 `xopc Link`、A2UI 卡片与接管协议一致；升级后验证一次模型调用与关键通道连接。[GitHub Releases](https://github.com/xopcai/xopc/releases) · [升级与恢复](./update.md)

---

## 早期里程碑：2026 年 10 月 – 11 月 20 日（`v0.0.419` – `v0.0.487`）

- **Ada 与任务交付。** 从重复请求自动建议任务草稿、统一任务卡与自动/人工验收检查、运行中纠偏以及下一轮回复建议。[向 Ada 交办](./task-delegation.md) · [任务验收](./task-review.md)
- **项目、资料库与工作簿。** 项目预览与项目内定时自动化、资料库文件版本保存、可编辑工作簿的选区问答与 Excel 导出，以及网页笔记标题大纲与冲突草稿恢复。[处理文件与项目](./workspace-guide.md)
- **生成媒体与通道。** 对话内音乐与视频草稿生成及网页跨页持续播放，Slack 与 Discord 机器人接入，以及设备连接状态视图。[图像与生成媒体](./image-multimodal.md) · [Slack](./channels/slack.md) · [Discord](./channels/discord.md)
