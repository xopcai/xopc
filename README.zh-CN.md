<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center"><a href="https://xopc.ai">xopc</a></h1>

<p align="center">
  <strong>让重要的事持续向前。</strong><br />
  开源、本地优先的个人 AI 助理，陪你推进工作与日常。<br />
  运行在你电脑上的一台本地中枢——桌面、手机、网页、浏览器扩展、终端与 7 个常用聊天软件无缝接续。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@xopcai/xopc"><img src="https://img.shields.io/npm/v/@xopcai/xopc" alt="npm version"></a>
  <img src="https://img.shields.io/badge/license-MIT-yellow" alt="MIT License">
  <a href="https://github.com/xopcai/xopc/stargazers"><img src="https://img.shields.io/github/stars/xopcai/xopc?style=flat-square" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="https://xopc.ai/zh#download"><strong>下载桌面与移动端 →</strong></a> ·
  <a href="https://xopc.ai/zh#film">观看官方宣传片</a> ·
  <a href="https://xopcai.github.io/xopc/zh/">使用文档</a> ·
  <a href="https://xopcai.github.io/xopc/zh/getting-started">快速上手指南</a>
</p>

```bash
# macOS 桌面应用（Homebrew 安装，内置运行时，无需安装 Node.js）
brew install --cask xopcai/tap/xopc

# 终端 CLI & TUI（macOS / Linux / WSL — 自动准备 Node.js 26.12.1+）
curl -fsSL https://xopc.ai/install.sh | bash
```

https://github.com/user-attachments/assets/c61de66f-33d0-449c-b193-616e8d5ac898

<p align="center">
  <sub><strong>官方发布短片 · 下一站，测试通过（0:40）</strong> — 在电脑上改好布局，下班路上拿起手机接着同一段对话跑完 <code>pnpm test</code> 并确认修复效果。<br />
  <a href="https://xopc.ai/zh#film">在 xopc.ai 观看 1080p 字幕版</a> ·
  <a href="https://xopc.ai/media/product/launch/v10/zh-CN/video.mp4">1080p 原画 MP4</a> ·
  <a href="#ada-film">观看 Ada 短片 ↓</a></sub>
</p>

---

## xopc 是什么？

**AI 承担执行，方向仍在你手里。**

大多数 AI 工具在你新开标签页、离开电脑或切换编程 Agent 后就会重置上下文。**xopc** 作为一台运行在你本机（`~/.xopc/`）的本地优先个人 AI 中枢，将长期记忆、对话、文件资料、任务交付与浏览器自动化沉淀在同一个可持续的工作空间里，并让你在手边任何设备与聊天软件里随时接续。

- **一台本地中枢，全端无缝接续。** 在电脑上开始的工作，离开工位后可在手机、Chrome 侧边栏、终端或常用聊天软件里无缝继续，核心数据始终留在你的机器上。
- **透明可治理的长期记忆。** 已确认事实与待核实推断分离存放，可追溯来源、随时编辑，并具备删除墓碑保护，避免被悄悄重新学回。[用户理解与隐私](https://xopcai.github.io/xopc/zh/user-understanding)
- **可验收的任务委派与多 Agent 交接。** 将多步骤事务交给 Ada、后台专家或外部编程 Agent（**Claude Code**、**Codex**、**Antigravity**），中途随时纠偏，并按验收条件核对真实成品。
- **实时可见、一键接管的内置浏览器。** 实时观看 Agent 在浏览器中的每一步操作，高影响动作自动停下确认，桌面或手机端均可一键「我来操作」与交还控制。

进一步了解设计思路：[产品理念](https://xopcai.github.io/xopc/zh/product)。

---

## 一台本地中枢，全端无缝接续

你的**本地 Gateway** 运行在自己的电脑（或自托管主机）上，默认将全部状态保存在 `~/.xopc/`。所有客户端与消息渠道都连接到这同一台中枢，共享同一套会话、记忆、项目、任务与工具能力：

```text
                       你的电脑（本地 Gateway · ~/.xopc/）
             记忆 · 会话 · 项目 · 资料库 · 任务 · 内置实时浏览器
          智能体：Ada · 后台专家 · Claude Code · Codex · Antigravity
                                         │
    ┌────────────────────┬───────────────┴───────────────┬────────────────────┐
    ▼                    ▼                               ▼                    ▼
  桌面应用             手机原生 App                  网页与浏览器          7 个聊天软件
 macOS / Win       iOS · Android ·              Web 控制台 · Chrome     微信 · 飞书/Lark
   Linux           鸿蒙（测试版）                侧边栏浏览器扩展        钉钉 · 企业微信
  CLI / TUI       内置 P2P xopc Link            本地或安全远程访问       Telegram · Slack
                 LAN / Tailscale / HTTPS                                     Discord
```

| 端与入口 | 支持平台与连接方式 | 核心体验与能力 |
| --- | --- | --- |
| **桌面应用** | macOS、Windows、Linux（Electron + 内置本地 Gateway） | 主工作台：内置 Ada、项目工作空间、资料库、可编辑表格、Electron 原生内置浏览器（`WebContentsView`）、快捷键截屏提问与后台托盘常驻。[桌面安装指南](https://xopcai.github.io/xopc/zh/desktop-app) |
| **手机原生 App** | iOS、Android、鸿蒙（测试版）· 扫码配对 + 电脑端审批 · 内置 P2P **`xopc Link`** 直连（支持局域网 / Tailscale / HTTPS 自动回退） | 随时接续电脑上的同一段对话、录制语音笔记、通过 H.264 WebRTC 实时查看并一键接管电脑浏览器、审批高风险动作、查阅资料库与全局笔记、接收消息推送，并支持断网草稿队列自动重试。[手机端指南](https://xopcai.github.io/xopc/zh/mobile-app) |
| **网页控制台** | 任意现代浏览器（本机或鉴权远程访问） | 完整的 Gateway 控制台，免安装客户端即可管理对话、Agent、模型、消息通道、定时任务、日志与连接器。[远程访问](https://xopcai.github.io/xopc/zh/remote-access) |
| **Chrome 浏览器扩展** | 连接本地 Gateway 的 Chrome 侧边栏 | 边浏览网页边使用同一套持久会话，一键附带当前页面、选中文本或指定标签页作为上下文，并支持按授权执行网页操作。[Chrome 扩展指南](https://xopcai.github.io/xopc/zh/browser-extension) |
| **终端（CLI & TUI）** | macOS、Linux、WSL、Windows、Docker（`xopc`、`xopc agent`、`xopc gateway`） | 交互式 TUI、脚本化 CLI、无头服务器/Docker 部署及 MCP 服务桥接，与桌面端默认共享同一份 `~/.xopc/` 数据。[终端快速开始](https://xopcai.github.io/xopc/zh/first-5-minutes) · [Docker 部署](https://xopcai.github.io/xopc/zh/docker) |
| **7 个常用聊天软件** | 微信（Weixin）、飞书 / Lark、钉钉、企业微信、Telegram、Slack、Discord | 在日常聊天工具里直接给本机 Agent 发指令、交办任务并点击审批卡片；私聊默认支持配对码或白名单防护。[消息通道](https://xopcai.github.io/xopc/zh/channels/) |

> **多端协作边界说明：** Agent 执行、本地工具与文件工作空间始终运行在你的电脑（或自托管 Gateway）上；手机端、浏览器扩展与聊天软件与该在线 Gateway 实时同步。部分移动端能力随系统平台与版本存在差异。

---

## 核心产品能力

### 1. Ada：内置个人 Agent 与可验收任务交付

Ada 是内置在 xopc 中的个人 Agent，无需单独安装即可开始协作。

- **文字、实时语音与语音笔记：** 想法还没理顺时可直接文字开聊或发起带历史上下文的实时语音通话；外出时在手机录一段语音，回来已整理成笔记与待办。
- **后台委派不卡对话：** 将多步骤任务交办给后台专家与异步子代理（async subagents）并行推进，主对话继续聊别的；需要临时发散时可随时打开并行的**侧边对话（Side Chat）**。
- **中途纠偏与真实成品验收：** 任务执行中随时插话改方向，完成后在任务卡上核对真实文件、来源依据与验收项，满意后再归档或基于原任务修订新版本。
- **克制的主动协助：** 反复提过的事务会自动整理为定时任务草稿等待你确认启用；持续关注的话题严格遵守你的安静时段，不无故打扰。

<a id="ada-film"></a>

https://github.com/user-attachments/assets/ad420115-3c49-4fda-bffb-6c2edad09f81

<p align="center">
  <sub><strong>Ada 短片 · 桥边的光（0:56）</strong> — Ada 记得你想拍河面晨光，算好出门节奏，还记得你喜欢木吉他，顺手为这段散步写了一首小曲。<br />
  <a href="https://xopc.ai/zh#film-ada">在 xopc.ai 观看 1080p 字幕版</a> ·
  <a href="https://xopc.ai/media/product/ada/v4/zh-CN/video.mp4">1080p 原画 MP4</a></sub>
</p>

[认识 Ada](https://xopcai.github.io/xopc/zh/personal-ai) · [交办与接收结果](https://xopcai.github.io/xopc/zh/task-delegation) · [任务验收](https://xopcai.github.io/xopc/zh/task-review)

### 2. 外部编程 Agent 接入与上下文无缝交接

一键把你常用的编程 CLI——**Claude Code**、**Codex** 与 **Antigravity（AGY）**——作为一等 Agent 接入 xopc。

- **复用现有 CLI 登录与订阅：** 直接使用本机已登录账号，支持模型发现与额度/限流状态查看。
- **叠加记忆、项目上下文与内置浏览器：** 自动注入过滤敏感信息后的协作简报，并挂载受控本地 MCP 权限，让外部编程 Agent 能读写项目笔记、更新任务状态，甚至调用 xopc 内置浏览器（`browser_use`）验证页面改动。
- **跨 Agent 上下文交接（Session Handoff）：** 先和 Ada 梳理需求或审阅纪要，一键带着精炼上下文交给 Claude Code 或 Codex 实现；或在多个编程 Agent 间切换接手，不用从头解释背景。
- **随时随地远程审批：** 离开电脑后，照样可以在手机 App 或微信、飞书、Slack 等聊天软件中查看进展并审批权限请求。

[外部编程智能体指南](https://xopcai.github.io/xopc/zh/external-agents)

### 3. 工作空间、资料库与可编辑工作簿

将文件、笔记、日程与多版本成品统一沉淀在本地工作空间，告别一次性聊天的碎片化。

- **项目、全局笔记与日历：** 把相关会话、授权文件夹、任务卡、重复日程与运行记录绑定在同一项目语境中，下次打开无缝接着做。
- **多版本资料库与 AI 改动审阅：** 资料库保留成品版本演进；支持直接打开可编辑电子表格/工作簿，圈选单元格区域与 AI 对话，先审阅公式与数值 Diff 再决定应用或导出为 Excel。

[工作空间实战指南](https://xopcai.github.io/xopc/zh/workspace-guide)

### 4. 内置实时浏览器与一键人工接管

让 Agent 替你执行真实网页流程，同时全程保持可视化掌控。

- **跨端实时画面：** 默认采用 Electron 原生内置浏览器（`WebContentsView`）并兼容 Chrome 扩展，通过 H.264 WebRTC 将画面实时同步到桌面、网页及 iOS / Android / 鸿蒙客户端。
- **随时暂停与一键接管：** 遇到登录验证、敏感输入或高影响提交自动停下等待确认；随时点击**一键接管**亲自操作，完成后一键交还给 Agent 继续执行。

[浏览器控制与扩展](https://xopcai.github.io/xopc/zh/browser-extension)

### 5. 透明可治理的长期记忆

xopc 会持续沉淀你的目标、协作偏好、进行中项目与关键决定，让你不必反复自我介绍，同时也绝不做黑盒记忆。

- **事实与推断严格分离：** 明确表达的规则和事实与待验证的推断分开存放，每条理解均保留证据来源。
- **随时查看、纠正或彻底遗忘：** 所有记忆均可透明审阅和编辑；你删除的内容具备**墓碑保护（Tombstone）**，不会被系统悄悄重新学回。

[用户理解与隐私](https://xopcai.github.io/xopc/zh/user-understanding)

### 6. 开放模型、双向 MCP 与交互式扩展生态

- **自由选择模型：** 内置 23+ 主流云端模型提供商（自带 API Key 或 OAuth），支持通过 `models.json` 接入自定义 OpenAI 兼容服务，或切换 Ollama、LM Studio、vLLM 等纯本地模型。[模型配置](https://xopcai.github.io/xopc/zh/models)
- **双向 MCP 与沙箱化 MCP Apps：** 对外可连接 `stdio`、Streamable HTTP 与 SSE MCP 服务（支持 OAuth 与沙箱化 MCP Apps 界面）；对内可通过 `xopc mcp serve` 将 xopc 的工作空间、通道与工具暴露给外部终端或 IDE 调用。[MCP 配置指南](https://xopcai.github.io/xopc/zh/mcp)
- **富交互界面与开放扩展：** 支持 **A2UI v1.0** 交互卡片（图表、表单、跨端审批卡）、技能（Skills）与 Agent 插件、本地应用（Local Apps）、连接器（Connectors）、定时自动化（Automations）以及对话内图像、语音、音乐与视频生成。[技能](https://xopcai.github.io/xopc/zh/skills) · [自动化](https://xopcai.github.io/xopc/zh/automations) · [近期产品更新](https://xopcai.github.io/xopc/zh/whats-new)

---

## 两种开始方式，先完成一件实际的事

想法还在酝酿时，**先和 Ada 聊聊**；手头已有文件、表格或代码时，**直接进入工作空间**。两种入口共用同一套本地记忆、任务与中枢。

| 你想做什么 | 可以这样开始 | 检查什么 |
| --- | --- | --- |
| 安排轻松的周末 | “周末想带相机出去走走，只有半小时。帮我把想法整理成一页小计划。” | 时间安排、待核实信息和可修改的计划 |
| 继续上次的项目 | “结合这个项目的笔记与任务，告诉我目前卡在哪里，先给出下一步建议。” | 背景来源、未决事项和下一步行动 |
| 把资料做成报表 | “把这些销售文件整理为汇总工作簿，保留来源、计算公式和异常项。” | 资料库版本文件、公式 Diff 和标出的异常项 |
| 交办后继续推进 | “把本周计划整理成一页文档，做好后告诉我；我们顺便继续讨论下周重点。” | 后台任务卡、实际产出文件和中途修订版本 |

文件处理需要授予相应目录权限、工具或技能；语音、图像生成、浏览器控制与外部服务需按需完成各自配置。

---

<a id="desktop-app"></a>
<a id="get-started"></a>
<a id="quick-start"></a>

## 快速开始

### 1. 桌面应用（推荐，无需安装 Node.js）

桌面应用内置本地 Gateway 与运行时，无需预先安装或升级本机 Node.js。

**macOS（Homebrew）：**

```bash
brew install --cask xopcai/tap/xopc
```

**macOS、Windows、Linux 安装包：**

1. 前往 [xopc.ai 下载桌面版](https://xopc.ai/zh#download)，选择 **macOS**（`.dmg`）、**Windows**（`.exe`）或 **Linux**（`.AppImage` / `.deb`）。
2. 连接 XOPC Cloud、自己的模型 API Key，或本机运行的本地模型服务（Ollama、LM Studio、vLLM）。
3. 打开 **Ada** 或 **聊天**——先试一件小事，再带入真实项目目录或一键接入 Claude Code / Codex。

[桌面安装说明](https://xopcai.github.io/xopc/zh/desktop-app) · [配置首个模型](https://xopcai.github.io/xopc/zh/how-to/configure-first-model)

### 2. 终端安装（CLI & TUI）

下方一键安装脚本会在本机 Node.js 版本较低时自动准备独立的 **Node.js 26.12.1+** 运行时，无需手动升级系统全局 Node。

**macOS、Linux、WSL：**

```bash
curl -fsSL https://xopc.ai/install.sh | bash
xopc onboard --quick
xopc
```

**Windows PowerShell：**

```powershell
irm https://xopc.ai/install.ps1 | iex
xopc onboard --quick
xopc
```

若本机已安装 **Node.js 26.12.1+**，也可手动执行 `pnpm add -g @xopcai/xopc` 或 `npm install -g @xopcai/xopc`。[终端快速开始](https://xopcai.github.io/xopc/zh/first-5-minutes)包含国内镜像、[Docker 部署](https://xopcai.github.io/xopc/zh/docker)（免装 Node）与排障说明。

### 3. 连接手机、浏览器与聊天软件

- **手机端（iOS / Android / 鸿蒙测试版）：** 在 [xopc.ai 移动端下载](https://xopc.ai/zh#mobile-download) 获取对应客户端，在电脑侧边栏点击**连接手机**，扫码并在电脑上批准配对即可接续工作；保持电脑唤醒且 xopc 正在运行。[手机端配对指南](https://xopcai.github.io/xopc/zh/mobile-app)
- **Chrome 扩展：** 在桌面或网页端打开 **设置 → 设备访问 → 连接浏览器扩展**，按向导加载侧边栏。[Chrome 扩展指南](https://xopcai.github.io/xopc/zh/browser-extension)
- **聊天软件：** 在 Gateway 控制台的 **消息通道（Channels）** 中配置微信、飞书/Lark、钉钉、企业微信、Telegram、Slack 或 Discord。[消息通道指南](https://xopcai.github.io/xopc/zh/channels/)

---

## 数据、隐私与安全边界

xopc 会接触个人上下文并具备工具执行能力，因此清晰的边界与模型选择同样重要：

- **本地优先存储：** 核心状态、记忆、会话与工作空间默认保存在本机 `~/.xopc/`。连接 XOPC Cloud 不会自动上传你的整个本地数据库或工作空间。
- **模型数据边界：** 选择云端模型时，与当前请求相关的上下文、图片或音频会发送给对应服务商；需要完全留在本机处理的工作，请切换本地模型并检查数据源与工具权限。
- **最小权限按需授权：** 只启用当前需要的目录、工具、连接器和消息通道；妥善保管 Gateway 监听地址、访问 Token 与 API Key。
- **审慎处理外部消息：** 来自即时通讯工具的消息一律视为不可信输入，私聊建议使用 **pairing（配对）** 或 **allowlist（白名单）**，群聊建议使用白名单与 @ 触发。
- **高影响动作保留人工确认：** 执行确认取决于工具策略与你的授权范围（浏览器自动化不会为每次点击弹窗）；对外部发送、删除、购买或账号变更等高影响动作，请保留人工确认。

详见[用户理解与隐私](./docs/zh/user-understanding.md)、[消息通道安全](https://xopcai.github.io/xopc/zh/channels/)与[配置参考](https://xopcai.github.io/xopc/zh/configuration)。

---

## 文档导航

| 你想做什么 | 对应指南 |
| --- | --- |
| 认识 Ada 并配置克制的主动提醒 | [认识 Ada](https://xopcai.github.io/xopc/zh/personal-ai) |
| 交办任务、中途纠偏与验收成果 | [交办与接收结果](https://xopcai.github.io/xopc/zh/task-delegation) · [任务验收](https://xopcai.github.io/xopc/zh/task-review) |
| 处理项目文件、资料库与工作簿 | [工作空间实战指南](https://xopcai.github.io/xopc/zh/workspace-guide) |
| 接入 Claude Code、Codex 与 Antigravity | [外部编程智能体](https://xopcai.github.io/xopc/zh/external-agents) |
| 连接手机、Chrome 扩展与 7 个聊天软件 | [手机应用](https://xopcai.github.io/xopc/zh/mobile-app) · [Chrome 扩展](https://xopcai.github.io/xopc/zh/browser-extension) · [消息通道](https://xopcai.github.io/xopc/zh/channels/) · [远程访问](https://xopcai.github.io/xopc/zh/remote-access) |
| 扩展模型、技能、MCP 与连接器 | [模型](https://xopcai.github.io/xopc/zh/models) · [技能](https://xopcai.github.io/xopc/zh/skills) · [MCP](https://xopcai.github.io/xopc/zh/mcp) · [连接器](https://xopcai.github.io/xopc/zh/connectors/) |
| 配置实例、Docker 自托管或开发扩展 | [配置指南](https://xopcai.github.io/xopc/zh/configuration) · [Docker](https://xopcai.github.io/xopc/zh/docker) · [扩展](https://xopcai.github.io/xopc/zh/extensions) · [XOPC Platform](https://xopcai.github.io/xopc/zh/platform) |
| 了解近期版本变化 | [近期变化](https://xopcai.github.io/xopc/zh/whats-new) · [GitHub Releases](https://github.com/xopcai/xopc/releases) |

---

## 常见问题

**xopc 是托管云服务吗？**
不是。xopc 运行在你自己的电脑上，配置与状态默认保存在 `~/.xopc/`。它可以完全独立运行，也可以按需连接 XOPC Cloud 或企业自建平台，连接不会自动迁移你的本地数据库。

**“本地优先”是否意味着数据绝不会离开电脑？**
“本地优先”强调的是数据归属与架构位置。如果你选择了云端大模型，完成该次请求所需的上下文会发送给对应模型服务商；若希望内容完全不离开本机，请使用本地模型（Ollama、LM Studio、vLLM）。

**它和普通聊天 UI 或终端编程 CLI 有什么区别？**
聊天只是入口之一。xopc 将透明可治理的长期记忆、可验收的后台任务、带版本和 Diff 审阅的工作空间、可一键接管的实时浏览器、外部编程 Agent 交接，以及跨电脑/手机/聊天软件的多端接续整合在同一个本地中枢里。

**离开电脑后，能在手机或聊天软件里继续用吗？**
可以。通过扫码配对[手机原生 App](https://xopcai.github.io/xopc/zh/mobile-app)（支持内置 P2P `xopc Link` 直连以及局域网、Tailscale、HTTPS），或接入 7 个常用[消息通道](https://xopcai.github.io/xopc/zh/channels/)即可随时继续——只需保持电脑唤醒且 xopc 正在运行。

**xopc 会自动记住关于我的一切吗？**
不会。所有用户理解都可以随时查看、确认、编辑和删除，未经确认的推断不会自动变成权威事实。密码、密钥等高度敏感信息不应交给记忆系统。

**必须使用付费云端模型吗？**
不必须。你可以自带 API Key、通过外部编程 Agent 复用现有 CLI 订阅，或直接运行本地模型（Ollama、LM Studio、vLLM）。

---

## 社区交流

欢迎加入 xopc 社区，交流使用经验、分享工作流，并一起参与项目建设。

| 渠道 | 适合内容 |
| --- | --- |
| [GitHub Discussions](https://github.com/xopcai/xopc/discussions) | 技术问答、想法讨论和长期可检索的信息 |
| [Discord](https://discord.gg/ZmK8FzZHG) | 实时交流、作品展示和贡献者协作 |
| [X（@xopcai）](https://x.com/xopcai) | 官方公告、产品动态和版本更新 |
| [GitHub Issues](https://github.com/xopcai/xopc/issues) | 已确认的 Bug 和可执行的功能建议 |

参与前请阅读[社区指南](https://xopcai.github.io/xopc/zh/community)和[行为准则](./CODE_OF_CONDUCT.md)。安全漏洞请通过 [GitHub Security Advisories](https://github.com/xopcai/xopc/security/advisories/new) 私下提交，切勿公开发布。

---

## 参与贡献

```bash
pnpm install && pnpm run dev    # 通过 tsx 运行 CLI
pnpm run dev:gateway            # 开发 Gateway 使用 ~/.xopc-dev + info 日志
pnpm run build && pnpm run test:all && pnpm run lint
```

**[AGENTS.md](./AGENTS.md)** · **[CONTRIBUTING.md](./CONTRIBUTING.md)**（英文）

**反馈：** [Bug 反馈](https://github.com/xopcai/xopc/issues/new?template=bug_report.yml) · [功能建议](https://github.com/xopcai/xopc/issues/new?template=feature_request.yml) · [Q&A 讨论](https://github.com/xopcai/xopc/discussions/categories/q-a) · [安全漏洞反馈](https://github.com/xopcai/xopc/security/advisories/new)（请勿公开发布漏洞细节）

**技术栈：** TypeScript、Node.js ≥ 26.12.1、pnpm workspace。内置 LLM 层 `@earendil-works/pi-ai`，React 网关控制台，Electron 桌面端，原生 iOS / Android / 鸿蒙客户端。

## 致谢

- 大模型接入：[@earendil-works/pi-ai](https://github.com/earendil-works/pi-mono) · 运行时：[@earendil-works/pi-agent-core](https://github.com/earendil-works/pi-mono)
- 用户理解：受 [OpenWiki](https://github.com/langchain-ai/openwiki) 从证据沉淀知识的思想启发，在 XOPC 中重新实现为带治理合成和逐轮上下文规划的原生能力，详见[用户理解](./docs/zh/user-understanding.md)
- 灵感来自 [openclaw/openclaw](https://github.com/openclaw/openclaw) 与 [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

## Code signing policy（代码签名政策）

Windows 签名申请状态、拟定职责和桌面隐私说明见[代码签名政策](./docs/zh/code-signing.md)。当前下载尚未由 SignPath 签名。

---

<p align="center"><sub>由 <a href="https://github.com/xopcai">xopcai</a> 维护 · <a href="https://xopc.ai">xopc.ai</a></sub></p>
