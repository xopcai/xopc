# xopc 近期变化

更新于 2026 年 12 月 31 日。本文按里程碑梳理 11 月 21 日以来的主要产品变化，发布基准为[核心 v0.0.617 发布](https://github.com/xopcai/xopc/releases/tag/v0.0.617)以及 [Android / iOS v0.0.252 移动端标签](https://github.com/xopcai/xopc/releases/tag/mobile-android-v0.0.252)。HarmonyOS 仍处于测试阶段，请以实际安装版本和发布说明为准。[移动端下载](./mobile-app.md) · [更新 xopc](./update.md) · [查看 v0.0.590…v0.0.617 变更](https://github.com/xopcai/xopc/compare/v0.0.590...v0.0.617)

## Rust P2P 优先网络、Voice SOTA v4、浏览器 Vault 协议与托管工作树（2026 年 12 月下旬，`v0.0.591` – `v0.0.617`）

- **P2P 优先 `xopc Link` 与 Rust `xopc-net-core`。** 移动端网络升级为自研 Rust `xopc-net-core`（弱网 QoS 与低 RTT 实时协议），并在 Rust、Gateway、iOS、Android 与鸿蒙（测试版）上实现 `xopc Link` P2P 优先路由、静默引导与局域网直连发现。[手机端](./mobile-app.md) · [远程访问](./remote-access.md)
- **Voice SOTA v4 与 4 小时流式语音笔记。** 在原生 Rust 媒体引擎（`xopc-voice-media`）、Gateway、Web 与三端移动客户端推出 Voice SOTA v4，新增快捷查询/捕获工具、口语与对话卡片双通道输出、新版移动端实时通话界面，以及最长 4 小时流式 AAC 语音/会议笔记录制。[语音配置](./voice.md)
- **浏览器双工具安全协议（`browser_request_input` / `browser_takeover`）与加密 Vault。** 在 Web、Electron、iOS、Android 与鸿蒙（测试版）全面替换旧版辅助卡片，引入由加密凭据库保护的结构化输入（`browser_request_input`）与一键人工接管（`browser_takeover`），同时新增托管 Chrome 运行时、Site Playbooks、熔断器、受控关键页截图与新版浏览器设置页。[浏览器扩展](./browser-extension.md)
- **托管 Git Worktree、Signal Feeds 与外部编程 Agent 能力对齐。** 为隔离编码任务新增零拷贝水合、保守 GC 与交付审阅界面；外部编程 Agent 支持渐进式 MCP 能力披露（`xopc_discover` / `xopc_call`）、完整媒体与富交互交付对齐，并支持将完整摘要与变更文件交回 Ada；新增推拉式 **Signal Feeds**（`SignalFold` 聚合与只读 `FactScout`）与统一 Ada 工作编排。[外部编程智能体](./external-agents.md) · [MCP 配置](./mcp.md)
- **Living Spaces `*.xopc.space` 分享与一键 Remix *(预览)*、统一 xopc Store 与默认启用 A2UI。** 跨 Web 与移动端新增 `*.xopc.space` 托管分享、轻量协同与一键 Remix *(预览)*；桌面、网页与三端移动端统一在 **xopc Store** 发现并管理技能与连接器（保留 BYOK/自定义回退）；默认启用 A2UI 交互卡片；重构模型/能力/权限/系统设置页及移动端底部搜索创建栏与自动化标签页。[技能](./skills.md) · [连接器](./connectors/index.md)
- **混合云 + 本机伴侣 *(预览)*、记忆护栏与 Homebrew Cask。** 完成端到端混合云 + 本机伴侣桥接 *(预览)* 与 Telegram / Slack / 飞书 / 钉钉一键云端自动唤醒 Webhook *(预览)*；新增按需启用的合规配置层（本地默认关闭）；加固记忆抽取来源溯源与周期整理；推出自动化 Homebrew Cask 安装（`brew install --cask xopcai/tap/xopc`）与 CLI Node 版本守卫。[XOPC Platform](./platform.md) · [桌面应用](./desktop-app.md)

---

## 早期里程碑：2026 年 12 月中旬（`v0.0.562` – `v0.0.590`）

- **Living Spaces 与助手总览（Assistant Overview）。** 在 Gateway、Extension UI SDK、网页控制台、Chrome 扩展、Electron 与 iOS 端推出 Living Spaces 平台，并在桌面与移动端新增助手总览视图，统一查看进行中的事项与交付结果。[认识 Ada](./personal-ai.md) · [向 Ada 交办](./task-delegation.md)
- **过夜委托、事项中心与事件中心。** 新增过夜委托预算策略、任务发件箱审批、首页过夜简报与交付包，桌面端新增跨平台合盖保活与电源状态感知；在统一的事项（Work）中心恢复项目（Project）模块与任务外部动作；新增事件中心的关联复盘与会话订阅能力。[Project、Task 与笔记](./projects-tasks-notes.md) · [检查与验收任务](./task-review.md)
- **浏览器加密凭据库与统一实时预览。** 优化跨端浏览器实时预览可见性与接管体验，新增主动接管保活与加密登录凭据库，并通过共享 CDP 引擎能力统一页面内浏览器覆盖层。[浏览器扩展](./browser-extension.md)
- **对话、笔记与媒体体验增强。** 新增追问纠偏/排队与双击 `Esc` 中断、消息编辑、带固定列与预览弹窗的 Markdown 表格、中断会话恢复横幅与持久化重启哨兵、对话定时任务的繁忙策略、桌面端上下文感知 `Cmd+W` 快捷键、新版双栏笔记工作台及实时语音笔记录制与转写，以及音乐生成指定时长支持。[聊天与会话](./session.md) · [图像与生成媒体](./image-multimodal.md)
- **更广的 MCP 能力暴露与移动端弱网恢复。** 向外部 Agent 暴露日历工具、知识写入工具以及 A2UI / 对话预览 / MCP Apps 能力；移动端新增本地图片扫码配对、存储设置与缓存管理、网络切换恢复、离线消息队列与断点续传、底部标签栏长按上滑清除未读，以及 Android 应用内更新提醒。[MCP 配置与 Gateway 访问](./mcp.md) · [手机端](./mobile-app.md)
- **移除项：Computer Use。** 实验性 Computer Use 功能已于 `v0.0.580` 从运行时、桌面端、网页端与移动端移除。

---

## 早期里程碑：2026 年 11 月下旬 – 12 月 11 日（`v0.0.487` – `v0.0.561`）

### 内置浏览器与实时接管

- **原生内置浏览器与跨端实时接管。** 桌面端默认启用 Electron 原生内置浏览器（`WebContentsView`），并继续支持 Chrome 扩展实时预览。可在聊天中实时查看浏览器进展、处理敏感输入提示，并在桌面、网页以及 iOS / Android / HarmonyOS（通过 H.264 WebRTC）上一键「我来操作」与交还给 Agent。[浏览器扩展](./browser-extension.md)
- **新一代浏览器引擎。** 新增页面增量观测、视觉定位（`visual_read` / 缩放）、拖拽与下载追踪、Site Playbook、具名浏览器 Profile、沙箱化有状态 `run_script` / `query_dom`，并支持通过 MCP 向外部 Agent 暴露 `browser_use` 能力。
- **跨平台截图套件。** 桌面端新增跨平台微信风格截图套件，支持快速截图提问。

### 内置 P2P 通道（`xopc Link`）与移动端体验

- **内嵌 Iroh P2P 传输（`xopc Link`）。** Gateway、桌面端、网页端以及 iOS / Android / HarmonyOS 均已接入内置 P2P 直连，支持 Happy Eyeballs 路由竞速与自动恢复看门狗，可与 Tailscale 和局域网直连无缝切换。[远程访问](./remote-access.md)
- **移动端全面升级。** 新增 iOS 与 Android 统一推送通知、基于 HTTP Range 与 `xopc Link` 的聊天媒体流式播放、底部标签栏与重设计的侧边栏会话层级、全局笔记与草稿恢复、会话置顶、滑动切换、OAuth 回调中继以及移动端输入面板（Composer Palette）。[手机端](./mobile-app.md)

### 富交互界面（A2UI v1.0）、MCP Apps 与跨端审批

- **A2UI v1.0 交互卡片。** Agent 可在对话中生成并实时更新结构化交互卡片（含 `XopcChart` 图表、表单与操作卡片），提供幂等动作回执与多端实时同步。
- **沙箱化 MCP Apps 与 Gateway MCP 增强。** 支持 SEP-1865 `SandboxedFrameHost` / `AppBridge` 以渲染 `_meta.ui` MCP Apps；改进大规模 MCP 工具发现、自定义认证头、OAuth 2.1，并新增独立的 MCP Server 设置页。[MCP 配置与 Gateway 访问](./mcp.md)
- **跨端高风险动作审批。** 桌面、网页与移动端均支持统一的高风险操作审批卡片，自动化安全模式直接映射到会话交互策略。

### Agent 运行时、工作空间与消息通道

- **外部 Agent 运行时扩展。** 通过可扩展适配器接入 **Codex**、**Claude Code** 与 **Antigravity** 等外部运行时，支持引导配置与 MCP 桥接。[Agent 与路由](./routing-system.md)
- **侧边对话、异步子代理与更快中断。** 支持在不打断主线的情况下开启并行侧边对话（Side Chat），通过异步句柄注册表（`wait_async`）并行调度后台子代理，并大幅缩短原生与外部 Agent 的运行取消耗时。[聊天与会话](./session.md)
- **日历、Agent 商店、本地应用与企业微信。** 新增支持重复日程与 Agent 读写的统一日历工作区、Agent 商店、本地应用目录与记录存储、讨论录音与语音笔记、Google AI Ultra OAuth（`pi` 1.9.0），以及**企业微信**通道支持与 Slack / Telegram / 微信体验增强。[消息通道](./channels/index.md) · [企业微信](./channels/wecom.md)

### 移除项与升级说明

- **移除 Phone Use。** 实验性 Phone Use 功能已从运行时、Gateway、桌面端、网页端、移动端及文档中全面移除。
- **从 11 月版本（`v0.0.487` 及更早版本）升级。** 请同步更新 Gateway / 桌面应用以及已配对的手机客户端，以保持 `xopc Link`、A2UI 卡片与接管协议一致；升级后验证一次模型调用与关键通道连接。[GitHub Releases](https://github.com/xopcai/xopc/releases) · [升级与恢复](./update.md)

---

## 早期里程碑：2026 年 10 月 – 11 月 20 日（`v0.0.419` – `v0.0.487`）

- **Ada 与任务交付。** 从重复请求自动建议任务草稿、统一任务卡与自动/人工验收检查、运行中纠偏以及下一轮回复建议。[向 Ada 交办](./task-delegation.md) · [任务验收](./task-review.md)
- **项目、资料库与工作簿。** 项目预览与项目内定时自动化、资料库文件版本保存、可编辑工作簿的选区问答与 Excel 导出，以及网页笔记标题大纲与冲突草稿恢复。[处理文件与项目](./workspace-guide.md)
- **生成媒体与通道。** 对话内音乐与视频草稿生成及网页跨页持续播放，Slack 与 Discord 机器人接入，以及设备连接状态视图。[图像与生成媒体](./image-multimodal.md) · [Slack](./channels/slack.md) · [Discord](./channels/discord.md)
