<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center"><a href="https://xopc.ai">xopc</a></h1>

<p align="center">
  <strong>让重要的事持续向前。</strong><br />
  开源、本地优先的个人 AI 助理，陪你推进工作与日常。<br />
  运行在你电脑上的一台本地中枢——内置 Rust P2P 跨端直连、外部编程 Agent、带加密凭据库的实时浏览器与个人活空间，覆盖桌面、手机、网页、Chrome、终端与 7 个常用聊天软件。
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

大多数 AI 工具在你新开标签页、离开电脑或切换编程 Agent 后就会重置上下文。**xopc** 作为一台运行在你本机（`~/.xopc/`）的**本地优先**个人 AI 中枢，将透明可治理的长期记忆、对话、项目、文件、个人微应用（**活空间 / Spaces**）与实时浏览器自动化沉淀在同一个可持续的工作空间里，并让你在手边任何设备与聊天软件里随时接续。

- **一台本地中枢，Rust P2P 全端直连。** 在电脑上开始的工作，离开工位后可通过内置 Iroh QUIC **`xopc Link`** 在手机、Chrome 侧边栏、终端或聊天软件里无缝继续，核心数据始终留在你的机器上。
- **透明可治理的长期记忆。** 已确认事实与待核实推断分离存放，可追溯证据来源、随时编辑纠正，并具备**墓碑保护（Tombstone）**，删掉的内容绝不会被悄悄重新学回。[用户理解与隐私](https://xopcai.github.io/xopc/zh/user-understanding)
- **可验收的任务委派与隔离编码交接。** 将过夜或多步骤事务交给 Ada、后台专家或外部编程 Agent（**Claude Code**、**Codex**、**Antigravity**，运行在独立托管 Git Worktree 中），中途随时纠偏，并按验收条件核对真实成品。
- **内置实时浏览器、加密 Vault 与一键接管。** 桌面、网页与手机端实时观看 Agent 操作；敏感登录通过加密凭据库隔离输入（`browser_request_input`），验证码、扫码或支付则暂停等待一键人工接管（`browser_takeover`）。

| 常见工具 | xopc 往前走的一步 |
| --- | --- |
| **普通聊天 UI** | 沉淀透明可治理的长期记忆、项目、任务、多版本资料库与可回溯运行记录，跨会话跨设备不断档。 |
| **独立编程 CLI** | 将 Claude Code、Codex、Antigravity 接入你的记忆、托管 Git Worktree、内置浏览器与手机/IM 远程审批，并支持与 Ada 双向交接。 |
| **浏览器与自动化脚本** | 通过实时 WebRTC 画面全程可见，登录凭据隔离在本地加密 Vault 中，高影响动作强制显式授权。 |
| **纯云端 AI 助手** | 核心状态默认留在你电脑的 `~/.xopc/`，自由切换 23+ 自带 Key 云端模型或纯本地模型，并可按需扩展混合云伴侣模式。 |

进一步了解设计思路：[产品理念](https://xopcai.github.io/xopc/zh/product) · [产品定位与对比](https://xopcai.github.io/xopc/zh/comparison)。

---

## 一台本地中枢，全端无缝接续

默认情况下，你的**本地 Gateway** 运行在自己的电脑（或自托管主机）上，全部状态保存在 `~/.xopc/`。所有客户端与消息渠道都连接到这同一台中枢，共享同一套会话、记忆、事项中心、资料库、活空间与工具能力：

```text
                      你的电脑（本地 Gateway · ~/.xopc/）
    记忆 · 事项中心（任务 / 项目 / 自动化） · 资料库与笔记 · 活空间（Spaces）
     内置实时浏览器 + 加密 Vault · 智能体（Ada · Claude Code · Codex · AGY）
                                       │
         内置 Rust xopc Link（P2P QUIC 直连 · 局域网发现 · Wi-Fi↔5G 迁移）
               自动回退：Tailscale / HTTPS · 可选：混合云伴侣（预览）
                                       │
    ┌────────────────────┬─────────────┴───────────────┬────────────────────┐
    ▼                    ▼                             ▼                    ▼
  桌面应用             手机原生 App                  网页与浏览器          7 个聊天软件
 macOS / Win       iOS · Android ·              Web 控制台 · Chrome     微信 · 飞书/Lark
   Linux           鸿蒙（测试版）                侧边栏浏览器扩展        钉钉 · 企业微信
  CLI / TUI     xopc-net-core · 离线            本地或安全远程访问       Telegram · Slack
                队列 · 推送 · 语音                                           Discord
```

| 端与入口 | 支持平台与连接方式 | 核心体验与能力 |
| --- | --- | --- |
| **桌面应用** | macOS、Windows、Linux（Electron + 内置 Gateway 与 Rust `xopc-link` 守护进程） | 主工作台：Ada、事项中心、资料库、可编辑工作簿、活空间、Electron 原生内置浏览器（`WebContentsView`）、截屏提问、过夜任务合盖保活与后台托盘常驻。[桌面安装指南](https://xopcai.github.io/xopc/zh/desktop-app) |
| **手机原生 App** | iOS、Android、**鸿蒙（测试版）** · 扫码配对 + 电脑审批 · Rust **`xopc Link`** P2P 优先（支持局域网 / Tailscale / HTTPS 回退） | 随时接续电脑对话、加入实时语音通话、录制最长 4 小时流式语音笔记、通过 H.264 WebRTC 实时查看并一键接管浏览器、审批高风险动作、查阅活空间/笔记/资料库，并具备弱网 QoS 与离线草稿队列。[手机端指南](https://xopcai.github.io/xopc/zh/mobile-app) |
| **网页控制台** | 任意现代浏览器（本机或鉴权远程访问） | 完整的 Gateway 控制台，免安装客户端即可管理对话、Agent、模型、xopc Store、消息通道、自动化、日志与连接器。[远程访问](https://xopcai.github.io/xopc/zh/remote-access) |
| **Chrome 浏览器扩展** | Chrome 侧边栏（基于 Native Messaging 自动本地发现） | 边浏览网页边使用同一套持久会话，一键附带当前页面、选中文本或指定标签页作为上下文，并支持按授权执行网页操作。[Chrome 扩展指南](https://xopcai.github.io/xopc/zh/browser-extension) |
| **终端（CLI & TUI）** | macOS、Linux、WSL、Windows、Docker（`xopc`、`xopc agent`、`xopc gateway`） | 交互式 TUI、脚本化 CLI、无头服务器/Docker 部署及双向 MCP 桥接，与桌面端默认共享同一份 `~/.xopc/` 数据。[终端快速开始](https://xopcai.github.io/xopc/zh/first-5-minutes) · [Docker 部署](https://xopcai.github.io/xopc/zh/docker) |
| **7 个常用聊天软件** | 微信（Weixin）、飞书 / Lark、钉钉、企业微信、Telegram、Slack、Discord | 在日常聊天工具里直接给 Agent 发指令、交办任务并点击审批卡片；私聊默认支持配对码或白名单防护。[消息通道](https://xopcai.github.io/xopc/zh/channels/) |

### 运行与部署模式

xopc 默认**本地优先**，同时可根据你的在线与协作需求平滑扩展：

| 模式 | 状态与执行位置 | 适合场景 |
| --- | --- | --- |
| **纯本地独立运行 *(默认)*** | 所有数据与执行均在本机 `~/.xopc/` | 最大化隐私与掌控力，零云端依赖，直接操作本机文件夹、CLI 与浏览器。 |
| **自托管 / Docker** | 你自己的 Linux 服务器、NAS 或私有 XOPC Platform | 7×24 小时无头 Gateway、Docker 容器化部署或团队私有化运行。[Docker](https://xopcai.github.io/xopc/zh/docker) · [Platform](https://xopcai.github.io/xopc/zh/platform) |
| **混合云 + 本机伴侣 *(预览)*** | 托管 XOPC Cloud 工作空间，按需桥接你的本地桌面 | 笔记本合盖休眠时依然可通过手机和一键 IM Webhook 持续响应；电脑在线时自动桥接本地文件与工具。 |

---

## 核心产品能力

### 1. Ada：内置个人 Agent、实时语音与过夜委派

Ada 是内置在 xopc 中的个人 Agent，无需单独安装或额外注册即可开始协作。

- **文字、实时语音通话与 4 小时语音笔记：** 想法未成形时可直接文字开聊，或发起**可委派动作的实时语音通话**（由原生 Rust 媒体引擎驱动，支持口语回复与对话卡片双通道输出——挂断电话不会中断后台任务）；支持在手机与桌面端录制最长 **4 小时流式 AAC 语音/会议笔记**并实时转写。
- **过夜与后台委派不卡对话：** 将多步骤任务交给后台专家与异步子代理并行推进，支持**过夜委派预算锁**、发件箱审批、桌面防休眠保活与早间交付简报；需要临时发散时随时开启并行的**侧边对话（Side Chat）**。
- **中途纠偏与真实成品验收：** 执行中随时插话调整方向，完成后在任务卡上核对真实文件、来源依据与验收项，满意后再归档或基于原任务原地修订新版本。
- **克制的信号驱动主动协助：** **Signal Feeds** 负责聚合外部更新（`SignalFold`）与只读事实核查（`FactScout`），将重复诉求整理为定时任务草稿等待你批准，并严格遵守安静时段。

<a id="ada-film"></a>

https://github.com/user-attachments/assets/ad420115-3c49-4fda-bffb-6c2edad09f81

<p align="center">
  <sub><strong>Ada 短片 · 桥边的光（0:56）</strong> — Ada 记得你想拍河面晨光，算好出门节奏，还记得你喜欢木吉他，顺手为这段散步写了一首小曲。<br />
  <a href="https://xopc.ai/zh#film-ada">在 xopc.ai 观看 1080p 字幕版</a> ·
  <a href="https://xopc.ai/media/product/ada/v4/zh-CN/video.mp4">1080p 原画 MP4</a></sub>
</p>

[认识 Ada](https://xopcai.github.io/xopc/zh/personal-ai) · [交办与接收结果](https://xopcai.github.io/xopc/zh/task-delegation) · [任务验收](https://xopcai.github.io/xopc/zh/task-review) · [语音配置](https://xopcai.github.io/xopc/zh/voice)

### 2. 外部编程 Agent 与托管 Git Worktree

一键把你常用的编程 CLI——**Claude Code**、**Codex** 与 **Antigravity（AGY）**——作为一等 Agent 接入 xopc。

- **复用现有订阅与登录：** 直接复用本机已登录账号，支持实时模型发现与额度/限流状态查看。
- **隔离托管的 Git Worktree：** 委派的编码任务自动在零拷贝水合、加锁隔离的托管 Git Worktree 中运行，配套保守 GC 与专属交付审阅界面，后台改动绝不会弄脏你当前正在工作的分支。
- **完整上下文、浏览器与多模态对齐：** 自动注入过滤敏感信息后的协作简报，并通过渐进式 MCP 能力披露（`xopc_discover` / `xopc_call`）让外部编程 Agent 也能读写项目笔记、更新任务、渲染 A2UI 卡片、发送生成媒体，甚至驱动 xopc 内置浏览器验证页面改动。
- **双向 Session Handoff 与远程审批：** 先和 Ada 梳理需求，一键带着精炼上下文交给 Claude Code 或 Codex 实现，完成后再将变更摘要与文件清单交回 Ada；离开电脑后照样可在手机或 7 大聊天软件中远程审批。

[外部编程智能体指南](https://xopcai.github.io/xopc/zh/external-agents)

### 3. 内置实时浏览器、加密 Vault 与一键接管

让 Agent 替你执行真实网页流程，同时全程保持画面与凭据的双重掌控。

- **跨端实时画面：** 基于 Electron 原生内置浏览器（`WebContentsView`）、托管 Chrome 运行时及 Chrome 扩展，通过 H.264 WebRTC 将画面实时同步到桌面、网页以及 iOS / Android / 鸿蒙（测试版）客户端。
- **加密凭据库与双工具安全协议：** 表单填写、账号登录与验证码输入通过 `browser_request_input` 配合**本地加密 Credential Vault** 完成，原始凭据不暴露给大模型上下文或沙箱视图；遇到图形验证码、扫码或支付确认时自动触发 `browser_takeover`，桌面或手机端一键亲自接管、完成后一键交还。
- **Site Playbooks 与视觉定位：** 结合页面增量观测、视觉定位、熔断保护与可复用 Site Playbooks，稳健完成多步骤网页任务。

[浏览器控制与扩展](https://xopcai.github.io/xopc/zh/browser-extension)

### 4. 事项中心、资料库与活空间（Spaces）

将文件、笔记、日程与专属微应用统一沉淀在本地工作空间，告别一次性聊天的碎片化。

- **事项中心（任务 · 项目 · 自动化）与日历：** 将相关会话、授权文件夹、托管工作树、重复日程与运行记录绑定在同一项目语境中，下次打开无缝接着做。
- **资料库、全局笔记与可编辑工作簿：** 资料库保留多版本成品；全局笔记支持标题大纲、冲突恢复与长录音语音笔记；工作簿支持原地编辑、圈选单元格区域与 AI 对话，先审阅公式与数值 Diff 再应用或导出 Excel。
- **活空间（Living Spaces / Local Apps）：** 将高频需求或对话直接演进为沙箱化的个人微应用，底层使用本地 SQLite 数据表与 `@xopcai/extension-ui-sdk`；支持按需通过 **`*.xopc.space` 托管分享、轻量协同与一键 Remix *(预览)*** 跨网页与移动端复用。

[工作空间实战指南](https://xopcai.github.io/xopc/zh/workspace-guide) · [项目、任务与笔记](https://xopcai.github.io/xopc/zh/projects-tasks-notes)

### 5. 透明可治理的长期记忆

xopc 会持续沉淀你的目标、协作偏好、进行中项目与关键决定，让你不必反复自我介绍，同时也绝不做黑盒记忆。

- **事实与推断分离并保留证据链：** 明确表达的规则和事实与待验证的推断分开存放，每条理解均保留证据来源，并具备近期缓冲与周期整理护栏。
- **随时查看、纠正或彻底遗忘：** 所有记忆均可透明审阅和编辑；你删除的内容具备**墓碑保护（Tombstone）**，不会被系统悄悄重新学回。

[用户理解与隐私](https://xopcai.github.io/xopc/zh/user-understanding)

### 6. 开放模型、双向 MCP 与 xopc Store 生态

- **自由选择模型：** 内置 23+ 主流云端模型提供商（自带 API Key 或 OAuth），支持通过 `models.json` 接入自定义 OpenAI 兼容服务，或切换 Ollama、LM Studio、vLLM 等纯本地模型。[模型配置](https://xopcai.github.io/xopc/zh/models)
- **双向 MCP 与沙箱化 MCP Apps：** 对外可连接 `stdio`、Streamable HTTP 与 SSE MCP 服务（支持 OAuth 2.1 与 SEP-1865 沙箱化 MCP Apps）；对内可通过 `xopc mcp serve` 将 xopc 的工作空间、通道与工具暴露给外部终端或 IDE 调用。[MCP 配置指南](https://xopcai.github.io/xopc/zh/mcp)
- **富交互界面与统一 xopc Store：** 默认启用 **A2UI v1.0** 交互卡片（图表、表单、跨端审批卡）；桌面、网页与移动端统一接入 **xopc Store** 发现与管理技能（Skills）和连接器（Connectors，保留 BYOK 与自定义回退），并支持对话内图像、语音、音乐与视频草稿生成。[技能](https://xopcai.github.io/xopc/zh/skills) · [自动化](https://xopcai.github.io/xopc/zh/automations) · [近期变化](https://xopcai.github.io/xopc/zh/whats-new)

---

## 两种开始方式，先完成一件实际的事

想法还在酝酿时，**先和 Ada 聊聊**；手头已有文件、表格或代码时，**直接进入事项中心**。两种入口共用同一套本地记忆、任务与中枢。

| 你想做什么 | 可以这样开始 | 检查什么 |
| --- | --- | --- |
| 安排轻松的周末 | “周末想带相机出去走走，只有半小时。帮我把想法整理成一页小计划。” | 时间安排、待核实信息和可修改的计划 |
| 继续上次的项目 | “结合这个项目的笔记与任务，告诉我目前卡在哪里，先给出下一步建议。” | 背景来源、未决事项和下一步行动 |
| 把资料做成报表 | “把这些销售文件整理为汇总工作簿，保留来源、计算公式和异常项。” | 资料库版本文件、公式 Diff 和标出的异常项 |
| 安全委派改代码 | “在独立 worktree 里修掉这个不稳定的鉴权测试，改好后发我手机审批。” | 隔离 Git worktree、测试证明与交付审阅卡 |
| 搭建个人活空间 | “把我们的旅行笔记和预算做成一个行程 Space，方便我在手机上随时查改。” | 沙箱化微应用与跨端同步的本地 SQLite 记录 |

文件处理需要授予相应目录权限、工具或技能；语音、图像生成、浏览器控制与外部服务需按需完成各自配置。

---

<a id="desktop-app"></a>
<a id="get-started"></a>
<a id="quick-start"></a>

## 快速开始

### 1. 桌面应用（推荐，无需安装 Node.js）

桌面应用内置本地 Gateway、Node 运行时与 Rust `xopc-link` 守护进程，开箱即用。

**macOS（Homebrew）：**

```bash
brew install --cask xopcai/tap/xopc
```

**macOS、Windows、Linux 安装包：**

1. 前往 [xopc.ai 下载桌面版](https://xopc.ai/zh#download)，选择 **macOS**（`.dmg`）、**Windows**（`.exe`）或 **Linux**（`.AppImage` / `.deb`）。
2. 连接自己的模型 API Key、本机运行的本地模型服务（Ollama、LM Studio、vLLM），或按需接入 XOPC Cloud。
3. 打开 **Ada** 或 **事项中心**——先试一件小事，再带入真实项目目录或一键接入 Claude Code / Codex / Antigravity。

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

- **手机端（iOS / Android / 鸿蒙测试版）：** 在 [xopc.ai 移动端下载](https://xopc.ai/zh#mobile-download) 获取客户端，在电脑侧边栏点击**连接手机**，扫码并在电脑批准配对即可。默认通过 Rust **`xopc Link`** P2P 优先直连（支持局域网、Tailscale 与 HTTPS 自动回退）。[手机端配对指南](https://xopcai.github.io/xopc/zh/mobile-app)
- **Chrome 扩展：** 在桌面或网页端打开 **设置 → 设备访问 → 连接浏览器扩展**，按向导加载侧边栏并自动完成本地发现。[Chrome 扩展指南](https://xopcai.github.io/xopc/zh/browser-extension)
- **聊天软件：** 在 Gateway 控制台的 **能力 → 消息通道（Channels）** 中配置微信、飞书/Lark、钉钉、企业微信、Telegram、Slack 或 Discord（云端模式下支持 Telegram、Slack、飞书、钉钉一键自动唤醒 Webhook *(预览)*）。[消息通道指南](https://xopcai.github.io/xopc/zh/channels/)

---

## 数据、隐私与安全边界

xopc 会接触个人上下文并具备真实工具执行能力，因此清晰的边界与模型选择同样重要：

- **本地优先存储：** 核心状态、SQLite 数据库、记忆、会话与工作空间默认保存在本机 `~/.xopc/`。连接 XOPC Platform 不会自动上传你的整个本地数据库或工作空间。
- **模型数据边界：** 选择云端模型时，完成当前轮次所需的上下文、图片或音频会发送给对应服务商；需要完全留在本机处理的工作，请切换本地模型并检查数据源与工具权限。
- **凭据与界面沙箱隔离：** 浏览器登录使用本地加密 **Credential Vault**，原始密码与敏感信息不会暴露给大模型提示词或沙箱页面；Spaces / Local Apps 与 MCP Apps 运行在受控沙箱中，仅拥有声明式宿主能力权限，绝不直通本机 Shell。
- **最小权限与不可信入站隔离：** 只启用当前需要的目录、工具、连接器和消息通道；来自即时通讯工具的消息一律视为不可信输入，私聊建议使用 **pairing（配对）** 或 **allowlist（白名单）**，群聊建议使用白名单与 @ 触发。
- **高影响动作保留人工确认：** 执行确认取决于工具策略与授权范围；对外部发送、删除、购买或账号变更等高影响动作，请保留人工确认。

详见[用户理解与隐私](./docs/zh/user-understanding.md)、[消息通道安全](https://xopcai.github.io/xopc/zh/channels/)与[配置参考](https://xopcai.github.io/xopc/zh/configuration)。

---

## 文档导航

| 你想做什么 | 对应指南 |
| --- | --- |
| 认识 Ada、语音通话与克制的主动协助 | [认识 Ada](https://xopcai.github.io/xopc/zh/personal-ai) · [语音配置](https://xopcai.github.io/xopc/zh/voice) |
| 交办任务、中途纠偏与验收成果 | [交办与接收结果](https://xopcai.github.io/xopc/zh/task-delegation) · [任务验收](https://xopcai.github.io/xopc/zh/task-review) |
| 处理项目、笔记、资料库与工作簿 | [工作空间实战指南](https://xopcai.github.io/xopc/zh/workspace-guide) · [项目、任务与笔记](https://xopcai.github.io/xopc/zh/projects-tasks-notes) |
| 接入 Claude Code、Codex 与 Antigravity | [外部编程智能体](https://xopcai.github.io/xopc/zh/external-agents) |
| 连接手机、Chrome 扩展与 7 个聊天软件 | [手机应用](https://xopcai.github.io/xopc/zh/mobile-app) · [Chrome 扩展](https://xopcai.github.io/xopc/zh/browser-extension) · [消息通道](https://xopcai.github.io/xopc/zh/channels/) · [远程访问](https://xopcai.github.io/xopc/zh/remote-access) |
| 扩展模型、技能、MCP 与连接器 | [模型](https://xopcai.github.io/xopc/zh/models) · [技能](https://xopcai.github.io/xopc/zh/skills) · [MCP](https://xopcai.github.io/xopc/zh/mcp) · [连接器](https://xopcai.github.io/xopc/zh/connectors/) |
| 配置实例、Docker 自托管或开发扩展 | [配置指南](https://xopcai.github.io/xopc/zh/configuration) · [Docker](https://xopcai.github.io/xopc/zh/docker) · [扩展](https://xopcai.github.io/xopc/zh/extensions) · [XOPC Platform](https://xopcai.github.io/xopc/zh/platform) |
| 了解近期版本变化 | [近期变化](https://xopcai.github.io/xopc/zh/whats-new) · [GitHub Releases](https://github.com/xopcai/xopc/releases) |

---

## 常见问题

<details>
<summary><strong>xopc 是托管云服务吗？</strong></summary>

不是。xopc 开源且**本地优先**——默认完全独立运行在你自己的电脑上，配置与状态保存在 `~/.xopc/`。你也可以按需使用 Docker 自托管，或连接 XOPC Cloud / 混合云本机伴侣 *(预览)*，无需放弃本地数据归属。
</details>

<details>
<summary><strong>“本地优先”是否意味着数据绝不会离开电脑？</strong></summary>

“本地优先”强调的是长期数据的存储位置与归属权。如果你选择了云端大模型，完成该次请求所需的上下文会发送给对应模型服务商；若希望内容完全不离开本机，请使用本地模型（Ollama、LM Studio、vLLM）。
</details>

<details>
<summary><strong>手机连电脑为什么不需要折腾 VPN 或公网端口映射？</strong></summary>

xopc 在桌面端、Gateway 与三端手机 App 中内嵌了自研 Rust P2P 传输层（**`xopc Link`**，基于 Iroh QUIC）。扫码配对并在电脑审批后，手机默认优先 P2P 直连（支持局域网自动发现、Wi-Fi↔5G 连接迁移，以及 Tailscale / HTTPS 自动回退），无需手动配置防火墙或端口转发。
</details>

<details>
<summary><strong>笔记本合盖或休眠后还能用吗？</strong></summary>

在纯本地独立模式下，手机与聊天软件连接的是你正在运行的电脑，电脑休眠后会暂停远程响应（手机端会自动缓存离线草稿并在恢复后重试；桌面端也提供过夜任务合盖保活选项）。如果你希望电脑合盖时依然 7×24 小时在线，可以将 xopc 部署在常开服务器 / Docker 中，或按需启用**混合云 + 本机伴侣 *(预览)*** 模式。
</details>

<details>
<summary><strong>xopc 会自动记住关于我的一切吗？</strong></summary>

不会。用户理解完全透明且可治理：明确事实与待验证推断分离存储，随时可以查看、确认、编辑或删除，删除内容受墓碑机制保护不会被悄悄学回。密码和密钥应存放在加密 Credential Vault 中，而不是记忆系统。
</details>

<details>
<summary><strong>必须使用付费云端模型吗？</strong></summary>

不必须。你可以自带 API Key、通过外部编程 Agent（Claude Code、Codex、Antigravity）复用现有 CLI 订阅，或直接运行本地模型（Ollama、LM Studio、vLLM）。
</details>

---

## 社区交流

欢迎加入 xopc 社区，交流使用经验、分享工作流与活空间，并一起参与项目建设。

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
pnpm install
pnpm run dev:init               # 初始化隔离的 ~/.xopc-dev（端口 18791）
pnpm run dev:gateway            # 启动前台开发 Gateway
pnpm run dev -- <command>       # 通过 tsx 运行开发 CLI（如 gateway status）
pnpm run build && pnpm run test:all && pnpm run lint
```

**[AGENTS.md](./AGENTS.md)** · **[CONTRIBUTING.md](./CONTRIBUTING.md)**（英文）

**反馈：** [Bug 反馈](https://github.com/xopcai/xopc/issues/new?template=bug_report.yml) · [功能建议](https://github.com/xopcai/xopc/issues/new?template=feature_request.yml) · [Q&A 讨论](https://github.com/xopcai/xopc/discussions/categories/q-a) · [安全漏洞反馈](https://github.com/xopcai/xopc/security/advisories/new)（请勿公开发布漏洞细节）

**技术栈：** TypeScript、Node.js ≥ 26.12.1、pnpm workspace、SQLite；内置大模型与 Agent 运行时 `@earendil-works/pi-ai` / `@earendil-works/pi-agent-core`；**Rust** 原生网络与语音媒体引擎（`xopc-link` / Iroh QUIC、`xopc-net-core`、`xopc-voice-media`）；React + Vite + Tailwind v4 网关控制台；Electron 桌面端；原生 iOS、Android 与鸿蒙（测试版）客户端。

## 致谢

- 大模型接入：[@earendil-works/pi-ai](https://github.com/earendil-works/pi-mono) · 运行时：[@earendil-works/pi-agent-core](https://github.com/earendil-works/pi-mono)
- 用户理解：受 [OpenWiki](https://github.com/langchain-ai/openwiki) 从证据沉淀知识的思想启发，在 XOPC 中重新实现为带治理合成和逐轮上下文规划的原生能力，详见[用户理解](./docs/zh/user-understanding.md)
- 灵感来自 [openclaw/openclaw](https://github.com/openclaw/openclaw) 与 [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

## Code signing policy（代码签名政策）

Windows 签名申请状态、拟定职责和桌面隐私说明见[代码签名政策](./docs/zh/code-signing.md)。当前下载尚未由 SignPath 签名。

---

<p align="center"><sub>由 <a href="https://github.com/xopcai">xopcai</a> 维护 · <a href="https://xopc.ai">xopc.ai</a></sub></p>
