<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center"><a href="https://xopc.ai">xopc</a></h1>

<p align="center">
  <strong>让重要的事持续向前。</strong><br />
  开源、本地优先的个人 AI 助理，陪你推进工作与日常。<br />
  透明可治理的长期记忆、可验收的任务交付，以及实时可见、一键接管的浏览器与电脑控制。<br />
  运行在你的电脑上，桌面、手机与 7 个常用聊天软件无缝接续。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@xopcai/xopc"><img src="https://img.shields.io/npm/v/@xopcai/xopc" alt="npm version"></a>
  <img src="https://img.shields.io/badge/license-MIT-yellow" alt="MIT License">
  <a href="https://github.com/xopcai/xopc/stargazers"><img src="https://img.shields.io/github/stars/xopcai/xopc?style=flat-square" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://xopc.ai/zh#download"><strong>下载桌面应用 →</strong></a> ·
  <a href="https://xopcai.github.io/xopc/zh/">使用文档</a> ·
  <a href="https://xopcai.github.io/xopc/zh/getting-started">快速上手指南</a>
</p>

<p align="center">
  <a href="https://xopc.ai/zh#handoff"><img src="docs/public/xopc-handoff-poster.jpg" width="720" alt="在电脑和手机上查看同一个 xopc 会话"></a>
  <br />
  在电脑上开始，到手机上接着聊。
  <br />
  <a href="https://xopc.ai/zh#handoff"><strong>看看 xopc 在电脑和手机上怎么用</strong></a> ·
  <a href="https://xopc.ai/media/product/handoff/v1/video.mp4">直接打开 MP4</a>
</p>

https://github.com/user-attachments/assets/b9f96383-dac3-4071-96ce-9696ccb1e559

<p align="center">
  <sub>72 秒产品演示：向 Ada 交办多文件汇总任务、在资料库审阅工作簿修改，并查看受治理的用户偏好（另见<a href="https://xopcai.github.io/xopc/zh/workspace-guide">工作空间实战指南</a>）。</sub>
</p>

## 为什么选择 xopc

- **受治理的用户记忆。** 已确认事实与待核实推断分离存放，可追溯来源、随时编辑，并具备删除墓碑保护，避免被悄悄重新学回。[用户理解与隐私](https://xopcai.github.io/xopc/zh/user-understanding)
- **可验收的任务委派。** 用明确的验收条件交办多步骤事务，执行中随时纠偏或补充要求，并在任务卡上核对真实文件与检查结果。[交办与接收结果](https://xopcai.github.io/xopc/zh/task-delegation) · [任务验收](https://xopcai.github.io/xopc/zh/task-review)
- **渐进式授权与实时接管。** 实时观看 Agent 在内置浏览器或桌面电脑控制中的每一步操作，高影响动作停下确认，桌面或手机端均可一键「我来操作」与交还控制。[电脑控制](https://xopcai.github.io/xopc/zh/computer-use)
- **本地优先，多端直达。** 核心状态默认保存在本机 `~/.xopc/`，支持自带 API Key 或本地模型；可通过桌面、网页、终端、手机端（内置 P2P `xopc Link` 直连）以及微信、飞书/Lark、钉钉、企业微信、Telegram、Slack 与 Discord 随时协作。[消息通道](https://xopcai.github.io/xopc/zh/channels/)

## 我们的愿景

让每个人都能拥有自己的个人 AI 助理，在工作和生活中获得持续的帮助，有更多时间和精力，去做自己在意的事。

**AI 承担执行，方向仍在你手里。** 我们希望 AI 逐渐接住繁琐、重复、可验证的执行工作，而目标、判断和最终决定始终归你。[了解产品理念](https://xopcai.github.io/xopc/zh/product)。

## 两种方式，从同一个 xopc 开始

**先和 Ada 聊聊。** Ada 是 xopc 内置的个人 Agent，无需单独安装。通过文字或语音分享你的背景、偏好和目标；需要时把多步骤任务交办给后台专家推进，同时继续对话，再回来验收成品。[认识 Ada](https://xopcai.github.io/xopc/zh/personal-ai)。

**直接进入工作空间。** 带入文件和目标，整理资料、在可编辑表格中先审阅 AI 修改再应用、修改代码或制作汇报。把对话、资料库多版本成品与项目背景留在一起，下次无缝接着做。[工作空间指南](https://xopcai.github.io/xopc/zh/workspace-guide)。

对话和工作空间是两种开始方式，工作与生活中的事情都可以在这里处理。从整理工作资料到安排周末出行，在同一个 xopc 里开始。可用能力取决于连接的模型、工具和授权。

## 近期产品更新

- **内置浏览器与电脑控制实时接管。** 默认采用 Electron 原生内置浏览器（`WebContentsView`）与自研 Rust 桌面驱动 `xopc-HCU`，并在桌面、网页及 iOS / Android / HarmonyOS 上支持 H.264 WebRTC 实时画面与一键接管。[电脑控制](https://xopcai.github.io/xopc/zh/computer-use)
- **内置 P2P `xopc Link` 与交互式富界面。** 移动端可通过内嵌 Iroh P2P 通道直连本机 Gateway；新增 A2UI v1.0 交互卡片、沙箱化 MCP Apps 及跨端高风险动作审批。[远程访问](https://xopcai.github.io/xopc/zh/remote-access) · [MCP](https://xopcai.github.io/xopc/zh/mcp)
- **外部 Agent 运行时、侧边对话与异步子代理。** 支持一键接入 Codex、Claude Code 与 Antigravity，叠加记忆上下文、内置浏览器与手机/消息渠道审批，并新增并行侧边对话（Side Chat）、异步后台子代理与企业微信/Slack/Discord 支持。[外部编程智能体](https://xopcai.github.io/xopc/zh/external-agents) · [近期变化](https://xopcai.github.io/xopc/zh/whats-new)

## 先完成一件实际的事

| 你想做什么 | 可以这样开始 | 检查什么 |
| --- | --- | --- |
| 安排轻松的周末 | “周末想带相机出去走走，只有半小时。帮我把想法整理成一页小计划。” | 时间安排、待核实信息和可修改的计划 |
| 继续上次的项目 | “结合这个项目的笔记与任务，告诉我目前卡在哪里，先给出下一步建议。” | 背景来源、未决事项和下一步 |
| 把资料做成报告 | “把这些销售文件整理为汇总表，保留来源、计算依据和异常项。” | 保存的文件、汇总数字和异常项 |
| 交办后继续聊 | “把本周计划整理成一页文件，做好后告诉我；我们继续讨论下周的重点。” | 任务卡、实际文件和修改结果 |

资料处理需要相应文件访问权限、工具或技能；语音、图像、浏览器和外部服务也需要各自配置。[交办与接收结果](https://xopcai.github.io/xopc/zh/task-delegation) · [工作空间实战指南](https://xopcai.github.io/xopc/zh/workspace-guide) · [快速上手](https://xopcai.github.io/xopc/zh/getting-started)。

## 核心能力

| 能力 | 用途 |
| --- | --- |
| **透明可治理的记忆** | 保存会话、项目背景和有据可查的用户理解，随时查看、纠正或彻底遗忘 |
| **委派与可验收交付** | 将多步骤任务交给 Ada、后台专家或外部运行时（Codex、Claude Code、Antigravity），中途随时纠偏并按验收条件核对成果 |
| **工作空间与资料库** | 处理授权文件、笔记、多版本资料库成品、支持 AI 改动审阅的可编辑工作簿与运行记录 |
| **实时浏览器与电脑控制** | 实时观看浏览器和桌面操作过程，高影响动作停下确认，桌面或手机端随时一键接管与交还 |
| **工具与开放生态** | 按需启用技能、双向 MCP 与沙箱化 MCP Apps、50+ 本地应用、连接器、图像与语音 |
| **一台本地中枢，全端接续** | 桌面、网页、终端、手机（内置 P2P `xopc Link` 直连），以及微信、飞书/Lark、钉钉、企业微信、Telegram、Slack 和 Discord |

[电脑控制](https://xopcai.github.io/xopc/zh/computer-use)在 macOS 和 Windows x64 上提供桌面预览，需要本机应用授权和兼容的 GUI 模型或视觉主模型。移动端能力随平台与版本变化，Agent 仍在连接的电脑上运行。

<a id="desktop-app"></a>
<a id="get-started"></a>
<a id="quick-start"></a>

## 快速开始

### 桌面应用

1. [下载 xopc](https://xopc.ai/zh#download)，选择 macOS、Windows 或 Linux。
2. 连接 XOPC Cloud、自己的模型 API Key，或本地模型服务。
3. 打开个人 Agent 或聊天，先发送一个小请求，再带入真实资料。

[桌面安装说明](https://xopcai.github.io/xopc/zh/desktop-app) · [模型设置](https://xopcai.github.io/xopc/zh/how-to/configure-first-model)。

### 终端安装

macOS、Linux、WSL：

```bash
curl -fsSL https://xopc.ai/install.sh | bash
xopc onboard --quick
xopc
```

Windows PowerShell：

```powershell
irm https://xopc.ai/install.ps1 | iex
xopc onboard --quick
xopc
```

已具备 Node.js **26.12.1+** 时，也可执行 `pnpm add -g @xopcai/xopc`。[终端快速开始](https://xopcai.github.io/xopc/zh/first-5-minutes)包含镜像与排障说明。

### 在手机上继续

[下载渠道与连接步骤](https://xopcai.github.io/xopc/zh/mobile-app)。扫码并在电脑上批准配对后，查看进展、发送指令；保持电脑唤醒且 xopc 正在运行。

## 数据与控制

核心状态默认存储在本机 `~/.xopc/`。可使用云模型或本地模型；选择云服务时，相关请求上下文、图片或音频会由对应提供商处理。连接 XOPC Cloud 不会自动上传整个本地数据库或工作空间。

数据源、工具和频道按需授权。执行确认取决于工具策略和你的授权范围；浏览器控制不会为每次点击弹出确认。先明确任务范围，涉及发送、删除、购买或账号变更时，要求先展示结果并等待你确认。[隐私与记忆](https://xopcai.github.io/xopc/zh/user-understanding)。

## 找到对应指南

| 你想做什么 | 指南 |
| --- | --- |
| 设置个人智能体 | [认识 Ada](https://xopcai.github.io/xopc/zh/personal-ai) |
| 交办并修改成果 | [任务交付](https://xopcai.github.io/xopc/zh/task-delegation) |
| 处理文件与项目 | [工作空间](https://xopcai.github.io/xopc/zh/workspace-guide) |
| 检查结果与重试 | [任务验收](https://xopcai.github.io/xopc/zh/task-review) |
| 增加服务和能力 | [模型](https://xopcai.github.io/xopc/zh/models) · [技能](https://xopcai.github.io/xopc/zh/skills) · [MCP](https://xopcai.github.io/xopc/zh/mcp) · [连接器](https://xopcai.github.io/xopc/zh/connectors/) |
| 配置实例与扩展 | [配置](https://xopcai.github.io/xopc/zh/configuration) · [扩展](https://xopcai.github.io/xopc/zh/extensions) · [XOPC Platform](https://xopcai.github.io/xopc/zh/platform) |
| 查看更新 | [近期变化](https://xopcai.github.io/xopc/zh/whats-new) · [GitHub Releases](https://github.com/xopcai/xopc/releases) |

## 社区交流

欢迎加入 xopc 社区，交流使用经验、分享作品，并一起参与项目建设。

| 渠道 | 适合内容 |
| --- | --- |
| [GitHub Discussions](https://github.com/xopcai/xopc/discussions) | 技术问答、想法讨论和长期可检索的信息 |
| [Discord](https://discord.gg/ZmK8FzZHG) | 实时交流、作品展示和贡献者协作 |
| [X（@xopcai）](https://x.com/xopcai) | 官方公告、产品动态和版本更新 |
| [微信群](https://xopcai.github.io/xopc/zh/community#wechat) | 中文交流、上手帮助和版本动态 |
| [GitHub Issues](https://github.com/xopcai/xopc/issues) | 已确认的 Bug 和可执行的功能建议 |

参与前请阅读[社区指南](https://xopcai.github.io/xopc/zh/community)和[行为准则](./CODE_OF_CONDUCT.md)。安全漏洞请通过 [GitHub Security Advisories](https://github.com/xopcai/xopc/security/advisories/new) 私下提交，不要发布到公开讨论区或交流群。

---

## 常见问题

**xopc 是云服务吗？** — xopc 应用运行在你的机器上，配置与状态默认保存在 **`~/.xopc/`**。它可以保持独立运行，也可以显式连接 XOPC Cloud 或企业自己的平台；连接不会自动迁移本地数据库。

**“本地优先”是否意味着数据绝不会离开电脑？** — 不一定。如果选择云端模型，与当前请求相关的对话和上下文会发送给对应模型服务商；需要完全留在本机的工作，请使用本地模型并检查数据源和工具权限。

**xopc 会自动记住关于我的一切吗？** — 不会。用户理解可以被查看、确认、纠正和删除；未经确认的推断不应该被当作权威事实。密码、密钥和其他高度敏感信息不应交给记忆系统。

**必须使用付费云端模型吗？** — 不必须。自带 API Key 或用本地模型（Ollama、LM Studio、vLLM）。

**最快怎么试用？** — [桌面端](#快速开始) 适合 GUI 用户，终端用户执行 `xopc onboard --quick && xopc`。

**它和普通聊天 UI 有什么区别？** — 聊天只是入口。xopc 会把对你的理解、长期目标、项目、Task、决定和执行记录保留下来，让同一个智能体可以跨越时间和入口继续工作。

**能在手机或即时通讯里用吗？** — 可以。用 [移动端 App](https://xopcai.github.io/xopc/zh/mobile-app) 扫码连接，或在 Gateway 中配置[消息通道](https://xopcai.github.io/xopc/zh/channels/)。

**还有问题？** — 去 [GitHub Discussions](https://github.com/xopcai/xopc/discussions/categories/q-a) 提问。

---

## 安全

xopc 会接触个人上下文，也可能获得执行工具，因此能力边界与模型选择同样重要：

- 只启用当前需要的数据源、工具和频道；
- 使用云端模型前，确认可以发送给服务商的上下文范围；
- 来自即时通讯的消息一律视为**不可信输入**，私聊建议使用 **pairing（配对）** 或 **allowlist（白名单）**；
- 保持 gateway 监听地址、访问 token 和 API Key 私密；
- 对发送、删除、购买以及其他高影响动作保留人工确认。

详见[用户理解与隐私](./docs/zh/user-understanding.md)、[频道安全](https://xopcai.github.io/xopc/zh/channels)和[配置参考](https://xopcai.github.io/xopc/zh/configuration)。

---

## 参与贡献

```bash
pnpm install && pnpm run dev
pnpm run dev:gateway            # 开发 gateway 使用 ~/.xopc-dev + info 日志
pnpm run build && pnpm run test:all && pnpm run lint
```

**[AGENTS.md](./AGENTS.md)** · **[CONTRIBUTING.md](./CONTRIBUTING.md)**（英文）

**反馈：** [Bug 反馈](https://github.com/xopcai/xopc/issues/new?template=bug_report.yml) · [功能建议](https://github.com/xopcai/xopc/issues/new?template=feature_request.yml) · [Q&A 讨论](https://github.com/xopcai/xopc/discussions/categories/q-a) · [安全漏洞反馈](https://github.com/xopcai/xopc/security/advisories/new)（请勿公开发布漏洞细节）

**技术栈：** TypeScript、Node.js ≥ 26.12.1、pnpm workspace。内置 LLM 层 `@earendil-works/pi-ai`，React 网关控制台，Electron 桌面端。

## 致谢

- 大模型接入：[@earendil-works/pi-ai](https://github.com/earendil-works/pi-mono) · 运行时：[@earendil-works/pi-agent-core](https://github.com/earendil-works/pi-mono)
- 用户理解：受 [OpenWiki](https://github.com/langchain-ai/openwiki) 从证据沉淀知识的思想启发，在 XOPC 中重新实现为带治理合成和逐轮上下文规划的原生能力，详见[用户理解](./docs/zh/user-understanding.md)
- 灵感来自 [openclaw/openclaw](https://github.com/openclaw/openclaw) 与 [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

---

<p align="center"><sub>由 <a href="https://github.com/xopcai">xopcai</a> 维护 · <a href="https://xopc.ai">xopc.ai</a></sub></p>

## Code signing policy（代码签名政策）

Windows 签名申请状态、拟定职责和桌面隐私说明见[代码签名政策](./docs/zh/code-signing.md)。当前下载尚未由 SignPath 签名。
