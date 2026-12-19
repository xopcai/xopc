# TUI 终端交互 Playbook

基于 2026-12-19 的 xopc 工作树。供设计走查、研发对齐、QA 回归和问题定位使用。与 [交互与表达规范](./interaction-language.md) 和 [Browser Use 交互 Playbook](./browser-use-interaction-playbook.md) 保持同一套产品语言，用来检验终端用户能否清楚识别当前运行宿主、模式与权限、实时任务状态，并在全程键盘操作下安全交付结果。

- [定位与架构原则](#定位与架构原则)
- [入口、双后端与视口边界](#入口双后端与视口边界)
- [状态机与核心流转](#状态机与核心流转)
- [看到什么、下一步做什么](#看到什么下一步做什么)
- [场景卡（S01–S10）](#场景卡s01s10)
- [SOTA 对标与演进路线图](#sota-对标与演进路线图)

---

## 定位与架构原则

**产品定位**：xopc TUI 是面向开发者与高级用户的 **键盘优先个人 AI 驾驶舱（Keyboard-First Cockpit）**——本地秒开可离线编码，连入 Gateway 可与 Desktop / Web / Mobile 共享同一套实时会话、权限治理与任务交付契约。

**保留现有 TUI 渲染方案**：继续基于 `@earendil-works/pi-tui` 的 **`TuiMainScreen`**（主屏差量渲染 + 原生终端 scrollback + OSC 133 提示符分区 + OSC 9;4 终端进度条 + 内联 `editorContainer` 选择器宿主），保留终端原生滚屏、拖拽复制与低闪烁特性，不强行切换全屏 alt-screen 模式。

### 5 条交互铁律

1. **先改交互，再加说明**：底部状态栏与输入框直接呈现真实状态（Git 分支、Plan/Default 模式、审批档位 `ask/auto/full`、沙箱、实时 `thinkingLevel`、待发图片附件数、排队数），消除重复启动提示与 `(not bound)` 死文案。
2. **风险前置，授权有记忆（Diff-in-Front-of-Question）**：任何需要审批的动作先结构化展示操作、目标/命令、工作目录、删除目标、越界/联网标记与风险等级，再提供「拒绝 / 允许本次 / 本会话同类允许」；切换其他弹层或会话时不静默误拒挂起审批。
3. **意图—范围—状态—下一步**：不直接向用户倾倒原始 JSON；工作结果与能力状态严格分层（已接收 / 处理中 / 审查中 / 等你审批 / 连接恢复中 / 已中断保留部分结果 / 本轮结束）。
4. **单键可达，永不丢现场**：输入草稿、图片附件、排队消息在切换会话或重连时受保护；空闲态 `Tab` 归还给补全/缩进，仅在运行中作为 Follow-up 排队；`Ctrl+L` 清屏不破坏 `/copy` 与进行中流式状态。
5. **双后端一致，诚实暴露宿主边界**：Embedded 与 Gateway 保持同一交互契约，在存在真实宿主差异之处（如 `!` 本机 Shell 执行目录、本机图片附件路径、远端项目/工作区）用短标签明确标明执行端。

---

## 入口、双后端与视口边界

| 入口 / 模式 | 启动命令 | 运行后端与存储 | 能力与边界 |
| --- | --- | --- | --- |
| 本地嵌入式 TUI（默认） | `xopc` 或 `xopc tui` / `xopc tui --local` | `EmbeddedBackend`（进程内 `AgentService` + 本地 SQLite + 本地扩展宿主） | 零网关依赖秒开；支持本地扩展、`/project`、`/login`、`/logout`、`/trust`；未发首条消息前以本地草稿暂存 |
| 恢复历史会话 | `xopc resume [uuid]` | 默认嵌入式；加 `--gateway` / `--url` 连远端 | 无参启动直接打开交互式会话选择器；退出 TUI 时打印可复制的 `xopc resume` 命令 |
| 远程 Gateway TUI | `xopc tui --gateway` 或 `xopc tui --url <url>` | `GatewayRealtimeBackend`（REST + `WS /api/realtime/v1/ws` + 幂等回执 `input-receipts`） | 与 Desktop/Web/Mobile 实时同步；支持 `run:<id>` 断连重放；远端管理动作需 `owner` + `gateway.admin`；本地 `!` Shell 仍运行在终端本机 |
| 逐行交互 / 脚本单次 | `xopc agent -i` / `xopc agent -m "..."` | 非全屏流式输出 | 用于非 TTY、CI 脚本或极简管道场景；`xopc tui` 在非 TTY 下 fail-fast 并提示非交互命令 |

### 主屏 6 层垂直布局（`TuiMainScreen`）

| 区域 | 组件 | 职责与规则 |
| --- | --- | --- |
| 1. 顶栏 | `TuiHeader` | 版本、连接宿主、当前会话；开启 `showStartupHints` 时展示一行紧凑键位提示 + `/start` 引导，不在消息流重复打印 |
| 2. 主流区 | `ChatLog` | 用户消息、Thinking 块（按 `showThinking` 折叠）、工具卡（编辑类折叠态展示文件数与 `(+A -R)` 统计）、审查块、语义单元、本地 Bash 块 |
| 3. 实时活动轨 | `statusContainer` (`Loader`) | 覆盖 `sending`/`waiting`/`streaming`/`running`/`reviewing`/`compacting`/`stalled`/`recovering`/`aborting`；瞬态提示改走 `chatLog.addStatus` 不覆盖运行态 |
| 4. 排队输入条 | `PendingInputPreview` | 仅在存在 `queued`/`steering`/`interrupted` 输入时显示；`↑` 编辑最后一条排队输入、`Ctrl+X` 删除 |
| 5. 输入与弹层宿主 | `editorContainer` | 默认挂载 `CustomEditor`；打开选择器、审批框、`TextViewer`、`TranscriptOverlay` 时内联切换焦点并在关闭后归还编辑器 |
| 6. 双行底栏 | `TuiBottomBar` | 第 1 行：`cwd (git branch) · [Plan/Sandbox/approval:tier] · [agent] · session`；第 2 行：左 `连接 · 活跃状态 · tokens · ctx% · 附件数 · SHELL · Qn`，右 `(provider) model • thinking:<real-level>` |

依据 [src/tui/tui.ts](../../src/tui/tui.ts)、[src/tui/components/tui-header.ts](../../src/tui/components/tui-header.ts)、[src/tui/components/tui-bottom-bar.ts](../../src/tui/components/tui-bottom-bar.ts)、[src/tui/xopc-tui-keybindings.ts](../../src/tui/xopc-tui-keybindings.ts)、[src/gateway/hono/routes/tui.ts](../../src/gateway/hono/routes/tui.ts)。

---

## 状态机与核心流转

### 对话回合、并发输入与断连恢复

```mermaid
stateDiagram-v2
  [*] --> Idle: 连接就绪 · 加载历史与草稿

  Idle --> Sending: Enter 提交 (文本 + 图片附件)
  Sending --> Waiting: run_start
  Sending --> Idle: 发送失败 (resetRunStatus + 保留附件与提示)

  state ActiveRun {
    Waiting --> Streaming: assistant_message_start / delta
    Streaming --> ToolRunning: tool_start / tool_update
    ToolRunning --> Streaming: tool_end
    Streaming --> Reviewing: review_start / review_delta
    Reviewing --> Streaming: review_end / review
    ToolRunning --> AwaitingInput: clarify_request / approval
    AwaitingInput --> ToolRunning: 提交回应 (恢复 running 与 Watchdog)
  }

  ActiveRun --> ActiveRun: Enter (Steer 转向) · Tab (Follow-up 排队) · /side (旁问)
  ActiveRun --> Stalled: 30s 无流活动 (非 AwaitingInput)
  ActiveRun --> Recovering: WS 重连或序列 Gap (保留 activeRunId 先恢复)
  Stalled --> Recovering: 自动或 /recover
  Recovering --> Streaming: resumeChat 重附着成功
  Recovering --> Stalled: 无法重附着 (提示 /recover 或 Esc)

  ActiveRun --> Aborting: Esc / /abort
  Aborting --> Idle: 确认停止 (保留已有产出)
  ActiveRun --> Idle: run_end / error (排空剩余 compactionQueue)
```

### 规划模式、权限档位与安全审批闭环

```mermaid
flowchart LR
  Start["复杂或高风险需求"] --> Plan["Plan 模式 (Shift+Tab / /plan)<br/>仅只读工具 + OS 只读沙箱"]
  Plan --> Proposal["检查代码并形成方案"]
  Proposal -->|"切回实施"| Default["Default 模式<br/>校验运行/后台任务/子 Agent 空闲"]
  Default --> Perms["/permissions 配置<br/>沙箱(read-only / workspace-write / net) + 审批档位(ask / auto / full)"]
  Perms --> Gate{"触发敏感操作?"}
  Gate -->|"低风险 / 已命中 Session Grant"| Exec["执行工具"]
  Gate -->|"需要审批"| Modal["结构化审批卡<br/>操作 · 目标/命令 · CWD · 删除目标 · 越界/联网 · 风险等级"]
  Modal -->|"Deny (默认首项)"| Denied["拒绝本次操作 · 保留已完成部分"]
  Modal -->|"Approve this operation"| Exec
  Modal -->|"Approve for this session"| Grant["写入会话内授权"] --> Exec
  Modal -->|"Esc 取消 / 暂缓"| Cancel["未授予权限 (切会话/弹层不误拒挂起审批)"]
  Exec -->|"切回 Plan 或降权"| Revoke["自动清除会话内授权与外部 MCP 临时授权"]
```

依据 [src/tui/tui-run-state.ts](../../src/tui/tui-run-state.ts)、[src/tui/tui-agent-events.ts](../../src/tui/tui-agent-events.ts)、[src/tui/tui-clarification.ts](../../src/tui/tui-clarification.ts)、[src/tui/tui-control-commands.ts](../../src/tui/tui-control-commands.ts)、[src/agent/session/interaction-policy.ts](../../src/agent/session/interaction-policy.ts)。

---

## 看到什么、下一步做什么

| 用户看到 | 触发与状态来源 | 可执行的动作 |
| --- | --- | --- |
| 空闲态 · 底栏显分支 / 模式 / `thinking:<level>` | `activityStatus === 'idle'` | 直接输入、`@file` 补全、`/` 命令、`!` 本机命令、`Shift+Tab` 切 Plan、`Alt+M` 选模型、`Ctrl+P` 轮换模型 |
| `⠋ Working / Running / Reviewing (Xs)` | `activeRunId != null` 且处于 `busyStates` | `Enter` 转向（Steer）、`Tab` 排队（Follow-up）、`/side` 临时旁问、`Esc` 中断 |
| `Pending inputs (N)` + `Q<N>` | `chatInputState.inputs` 有排队项 | 空输入框按 `↑` 编辑最后一条、`Ctrl+X` 删除最后一条 |
| 底栏 `N image(s)` | `pendingImageAttachments.length > 0` | 发送随附、`/attachments` 检查或逐项移除、`/attachments clear` 清空 |
| 底栏 `SHELL` + 绿色/灰色边框 | `editorMode === 'shell'` 或 `!`/`!!` 前缀 | 输入本机命令执行；`Esc` 退出 Shell 模式 |
| 审批卡（含命令/目录/风险/删除目标） | `clarify_request (kind='approval')` | 选择 `Deny`、`Approve this operation` 或 `Approve for this session`；超时或失败可用 `/answer` 重试 |
| `Output stale · esc to interrupt` | 30s Watchdog 或 `resumeChat` 重附着失败 | `/recover` 拉取持久化历史并重连，或 `Esc` / `/abort` 停止 |
| `Called apply_patch` → `preview · 1 file (+A -R)` | 折叠态 Diff 工具卡 | 按 `Alt+O`（或 `/tools`）展开查看带行号和字符级高亮的 Diff；按 `/diff` 查全量工作树变更 |
| `Branch forked` / `Transcript tree` | `/tree` 或 `/fork` | 基于标准 UUID 创建分支会话并无缝切换，继续在新分支使用 `/side`、`/diff` 与权限控制 |

---

## 场景卡（S01–S10）

每个场景从新的测试会话或隔离工作区开始，同时核验 **Embedded（`--local`）** 与 **Gateway（`--gateway`）** 两条路径。

### S01 冷启动、工作区绑定与项目信任
1. 在代码仓目录运行 `xopc` 与 `xopc tui --gateway`，确认顶栏仅展示一套启动提示（无重复卡片），首条消息前不产生空历史会话。
2. 在含项目资源的目录触发 `/trust`，核验信任状态与默认 Agent 绑定；使用 `xopc resume` 验证无参弹选择器、退出打印可复用恢复命令。

**验收**：启动无 `(not bound)` 死提示；草稿切换会话后完整恢复文本与附件；非 TTY 下给出明确报错与替代命令。依据 [src/cli/commands/tui.ts](../../src/cli/commands/tui.ts)、[src/tui/components/tui-header.ts](../../src/tui/components/tui-header.ts)。

### S02 上下文注入、快捷键与多模态输入
1. 空闲态输入前缀并按 `Tab`，验证触发补全/默认编辑行为而非意外发送；输入 `@` 验证工作区文件补全。
2. 通过 `Ctrl+V` 贴图或 `/attach <path>` 附图，核对底栏实时显示 `N image(s)`；用 `/attachments` 移除单项；按 `Ctrl+G` 调 `$EDITOR` 验证大粘贴展开、退出恢复渲染且不残留临时目录。
3. 使用 `Ctrl+R` 模糊搜索历史提示词，`Ctrl+P` / `Alt+P` 轮换模型，`Alt+M` 开模型选择器，`Alt+T` 切换思考级别。

**验收**：空闲 `Tab` 不误提交；底栏实时反映 `thinking:<level>` 与附件数量；默认快捷键无 Emacs 冲突、无 `(not bound)`。依据 [src/tui/xopc-tui-keybindings.ts](../../src/tui/xopc-tui-keybindings.ts)、[src/tui/components/tui-bottom-bar.ts](../../src/tui/components/tui-bottom-bar.ts)。

### S03 流式输出、工具卡片与代码 Diff 审阅
1. 发起多工具与代码编辑任务，观察折叠态编辑卡展示 `preview · N file(s) (+A -R) (...; Alt+O to expand)`，按 `Alt+O` 展开核对行号与字符级差异高亮。
2. 按 `Ctrl+L` 清屏，随后执行 `Ctrl+O` / `/copy` / `/copy code` 并继续观察在途流式回复。
3. 运行 `/diff` 核对搜索 `/`、`n`/`N`、`g` 跳行、`[`/`]` 切换文件；运行 `/review` 验证流式审查期间 Spinner 与 Watchdog 保持活跃。

**验收**：`Ctrl+L` 清空视口后 `/copy` 仍可复制最近回答、进行中流式气泡与工具卡不丢失；审查期间 `reviewing` 处于活跃态不熄灭进度。依据 [src/tui/components/chat-log.ts](../../src/tui/components/chat-log.ts)、[src/tui/components/tool-execution.ts](../../src/tui/components/tool-execution.ts)。

### S04 Plan 模式、权限档位与安全审批闭环
1. 按 `Shift+Tab` 切入 Plan 模式，核对底栏同时保留 Git 分支与 `Plan · read only`；验证写入工具被结构化拦截、OS 沙箱生效。
2. 切回 Default，运行 `/permissions` 分别切换 `Workspace sandbox · network off/on` 与审批档位 `ask` / `auto` / `full`，核对运行中切换被拒绝并提示先停止任务。
3. 在 `ask` 档位触发敏感命令审批，核对审批卡展示操作、命令文本、工作目录、删除目标、越界/联网标记、风险等级与原因；分别测试 `Deny`、`Approve this operation`、`Approve for this session`（二次同类命令免打断），以及降权/切回 Plan 后临时授权自动失效。

**验收**：审批提交后 `activityStatus` 恢复为活跃运行态（Watchdog 不永久失效）；打开普通弹层不静默提交 `cancel` 拒绝待办审批。依据 [src/tui/tui-clarification.ts](../../src/tui/tui-clarification.ts)、[src/tui/tui-control-commands.ts](../../src/tui/tui-control-commands.ts)。

### S05 运行中转向（Steer）、排队（Queue）与旁问（`/side`）
1. 在长回合运行中发送 `Enter` 转向与 `Tab` 排队，使用 `↑` 修改最后一条排队消息、`Ctrl+X` 删除排队消息；在 `/compact` 期间连续排队 2 条消息，核对两条消息按序完整执行。
2. 运行中触发 `/side <问题>` 流式旁问并按 `Enter` 追问，验证主回合运行状态、工具流与历史完全不受干扰；按 `Esc` 立即取消旁问。

**验收**：Compaction 期间队列不丢第 2+ 条消息；`sendChat` 失败时 `runStatus` 正确回到 `idle` 并保留附件。依据 [src/tui/tui.ts](../../src/tui/tui.ts)、[src/tui/tui-side-chat.ts](../../src/tui/tui-side-chat.ts)。

### S06 历史回溯、会话树与分支 Fork
1. 执行多轮对话后打开 `/tree`（测试 5 种过滤模式、折叠、打标签 `Shift+L`）并回车分叉；再打开 `/fork` 从指定用户消息分叉。
2. 切入分叉后的新会话，验证会话 ID 为合法 UUID，并在新会话中立即测试 `/side`、`/diff`、`/plan`、`/search`、`/timeline`。

**验收**：`/tree` 与 `/fork` 生成标准 UUID，Embedded 与 Gateway 下切换、继续对话及调用 `/api/tui/sessions/:id/*` 零报错。依据 [src/tui/tui-transcript-tree-picker.ts](../../src/tui/tui-transcript-tree-picker.ts)、[src/tui/tui-picker-overlay.ts](../../src/tui/tui-picker-overlay.ts)。

### S07 后台进程、PTY 终端接管与本机 Shell
1. 让 Agent 启动后台长进程与 `tty:true` 进程，使用 `/ps` 查看列表、`/ps <id>` 实时查看输出、`/stdin <id> <text>` 注入管道输入、`/terminal <id>` 接管真实终端并按 `Ctrl+]` 无损分离、`/stop <id|all>` 停止。
2. 输入 `!` 进入 Shell 模式（核对底栏 `SHELL` 标识）、执行 `!git status`（写入上下文）与 `!!htop`（全屏且不入上下文），验证 Plan/Sandbox 模式下本机命令同样受 OS 沙箱约束。

**验收**：`Ctrl+]` 分离后进程继续运行且 TUI 渲染恢复干净；`stdioFilter` 在全屏子进程与 `$EDITOR` 期间正确暂停/恢复。依据 [src/tui/tui-terminal.ts](../../src/tui/tui-terminal.ts)、[src/tui/tui-local-shell.ts](../../src/tui/tui-local-shell.ts)。

### S08 子 Agent 委派监控与干预
1. 触发主 Agent 委派子 Agent，使用 `/subagents` 查看列表、观看实时输出、打开保存的 Transcript、对运行中子 Agent 执行 `Steer` 或 `Stop`，对已结束子 Agent 执行 `Resume`。

**验收**：子 Agent 状态与输出可准确观测；停止或归档/删除父会话时自动清理运行中的子 Agent 与后台任务。依据 [src/tui/tui-control-commands.ts](../../src/tui/tui-control-commands.ts)、[src/agent/orchestration/child-run-monitor.ts](../../src/agent/orchestration/child-run-monitor.ts)。

### S09 能力生态管理（Models / MCP / Plugins / Skills / Worktrees）
1. 测试 `/model`、`/scoped-models`、`/login`、`/logout`（本地模式）、`/skills`（插入 `/skill:<id>`）、`/mcp [probe|tools|login|logout]`、`/plugins`（市场浏览、能力审查后安装、向导配置、更新/回滚/移除）与 `/worktree [list|create|use|remove]`。

**验收**：插件安装与更新必须经过能力差异审查确认；MCP/插件错误给出可执行下一步；Gateway 模式下明确区分本机路径与远端执行宿主。依据 [src/tui/tui-capability-controls.ts](../../src/tui/tui-capability-controls.ts)、[src/tui/tui-management.ts](../../src/tui/tui-management.ts)。

### S10 弱网断连恢复与跨端协同（Gateway 模式）
1. Gateway 运行长任务期间人为制造 WS 断连或事件序列 Gap，观察 TUI 自动执行历史合并与 `resumeChat` 重附着，不把可恢复 Gap 直接短路为报错终止。
2. 在另一客户端（Desktop/Web）向同一会话发起运行，验证 TUI 通过 `sessions` 主题自动附着并实时渲染流输出。

**验收**：断连与序列 Gap 后 `activeRunId` 不被同步误清，恢复后无重复气泡、无丢帧；`seenStreamEventKeys` 长会话下保持有界内存。依据 [src/tui/backends/gateway-realtime-backend.ts](../../src/tui/backends/gateway-realtime-backend.ts)、[src/tui/tui-agent-events.ts](../../src/tui/tui-agent-events.ts)。

---

## SOTA 对标与演进路线图

对标 **Claude Code / OpenCode / Codex CLI / Gemini CLI**，分三阶段收敛差距（坚持保留 `TuiMainScreen` 主屏架构）：

### Wave 0：止血与契约修复（本轮直接落地）
- 补齐无冲突默认快捷键（`app.tools.expand` `Alt+O`、`app.model.select` `Alt+M`、`app.model.cycleForward/Backward` `Ctrl+P`/`Alt+P`、`app.thinking.cycle` `Alt+T`），消除全局 `(not bound)`；空闲态 `Tab` 不再误发消息。
- 修复 `/tree` 与 `/fork` 的非 UUID 崩溃（统一 `randomUUID()`）。
- 补全结构化审批卡（展示命令/目录/删除目标/越界/联网/风险等级 + `approve_session`）与 `/permissions` 的 `approvalTier (ask/auto/full)` 控制；恢复审批后 `activityStatus`；隔离弹层关闭与审批拒绝。
- 修复状态机与恢复竞态：`reviewing` 纳入 `busyStates` 与 Watchdog、`progress` 不破坏 `activityStatus`、Gateway `onGap` 不再同步清空 `activeRunId`、`sendChat` 失败重置 `runStatus`、`compactionQueue` 全量排空、`Ctrl+L` 保留状态仅清视口、`seenStreamEventKeys` 有界裁剪、`EmbeddedBackend` 消除 750ms 延迟启动竞态与 `getSessionInfo` 丢字段。
- 修复底栏实时 `thinkingLevel`、保留 Git 分支、新增附件数与 `SHELL` 徽章；消除启动重复提示；折叠 Diff 展示文件与增删统计；修复 `openExternalEditor` 粘贴展开与临时目录清理。

### Wave 1：SOTA 终端阅读与操控质感
- 全局 Command Palette 收敛高频命令、模型、Agent、工作树与会话切换。
- 代码块与 Diff 接入轻量终端语法高亮；`TextViewer` 保留 Diff 色彩并支持宽屏 Side-by-Side Diff；支持单工具卡展开与 **OSC 52** 远程剪贴板回退。
- `/worktree`、`/mcp`、`/plugins`、`/subagents` Transcript 告别裸 JSON 展示；`/terminal` 升级为 Realtime WS 流式 PTY 通道；接线 `@skill` 补全与 `@file#L1-L20` 行号锚定。

### Wave 2：双后端拉齐与个人 AI 跨端闭环
- Gateway 模式补齐 `/project`、工作区 Skills 信任透传与草稿配置一致性；Embedded 模式补齐重启恢复。
- 对齐检查点 `/rewind`（还原对话 / 还原代码 / 同时还原）。
- 在 TUI 接入 `/tasks` 交付与验收摘要、**Browser Use 人工接管跨端引导卡**（桌面端一键唤起 + 交还自动续流），以及升级 `/side` 对接后端持久 Side-Chat。
