# Ada 主助手 ↔ 内部/外部 Agent 协同编排技术方案

> 状态：评审稿（P0–P2 分阶段方案） · 2026-12-29
>
> 范围：xopc 主助手 Ada 作为统一前台主助手层，内部 Specialist Agent 与外部 Coding Agent（Claude Code / Codex / Antigravity）作为同构后台 Worker 的完整编排、介入、回流与界面交互方案。

---

## 1. 背景与问题诊断

xopc 目前已经具备较完整的后台任务编排基础设施（`delegate_task`、`TaskRunDispatcher`、`TaskRunCoordinator`、`TaskCollaborationRepository`、`TaskResultDeliveryService`、`TaskOutboxGuard`），也已经通过 `src/agent/external/` 实现了本地外部 Agent（Claude Code、Codex、Antigravity）的原生接入（原生会话绑定、双模 Steering、Git Turn Checkpoint、内置 MCP Bridge、Approval Memory）。

但在把 **Ada 定位为唯一前台主对话面**、把 **内部专家与外部 Agent 统一作为后台 Worker** 时，当前实现存在 **5 个核心断层**：

1. **外部 Agent 无法在 Ada 后台 Task 链路闭环运行（P0 阻塞）**：
   - **Preflight 错配**：`createGatewayTaskRunDispatcher`（`src/gateway/service/task-dispatch-coordinator.ts`）无条件调用 `agentService.preflightTaskModel(conversationId)`（`src/agent/service.ts`），校验的是 `pi-ai` 模型与凭据，未识别外部 CLI 探活与登录态；未配置对应 `pi-ai` provider 时直接失败。
   - **后台审批与提问被静默拒掉**：`run-gateway-agent.ts` 以 `!请求调用方主体 || !hasGatewayScope(...)` 判定 `headless`；由 `TaskRunDispatcher` 系统触发的后台任务没有前端请求级 `请求调用方主体`，因此强制 `headless = true`，导致 `turn-runner.ts` 把外部 Agent 发起的所有审批直接返回 `deny`、所有提问直接返回 `cancelled`。
   - **双向协作协议断裂**：`TaskCollaborationDelivery`（`src/tasks/task-collaboration-delivery.ts`）硬编码提示 worker 调用 `xopc_use task collaboration_post`，但外部 Agent 仅通过 `src/agent/external/mcp-bridge.ts` 访问内置 MCP，目前未暴露任何 Task 协作工具。
   - **能力快照缺失**：`AssistantPromptContext`（`src/assistant/prompt-context.ts`）组装 `specialists` 时仅按 `allowsAssistantTool(effective, ...)` 推导能力，未透出外部 Agent 的 `runtimeKind`、`provider`、`authStatus`、`permissionCeiling`，Ada 无法准确识别和路由外部执行者。
2. **结果回流缺乏 Ada 语境整合与过时抑噪**：
   - `TaskResultDeliveryService`（`src/tasks/task-result-delivery-service.ts`）目前做确定性裁剪（100 字截断或原文直出）并以 `role: 'custom'` 写入 Ada transcript，不经过 Ada 模型。面对外部 Coding Agent 的大段工程日志/英文变更说明，易产生人格口吻割裂、冗余细节泄露，也无法在用户中途改方向后自动抑制旧结果。
3. **HITL（审批 / 提问 / 浏览器接管）未统一收口到主会话**：
   - 外部 Agent 的交互等待仅存于进程内存 `pendingById`（`外部代理确认挂起模块`）且 10 分钟超时，Gateway 重启即丢失；其 `clarify_request` 事件仅发往 worker 会话的 `runTopic`，用户停留在 Ada 主会话（或移动端 / IM 渠道）时无法感知或审批。
4. **过程进度易失且停滞不可观测**：
   - `task-live-activity.ts` 使用纯内存 `Map`，进程重启后丢失，且缺少外部 Agent 所需的计划步进、文件变更数、停滞遥测（`idleMs / progressIdleMs / possiblyStalled`）以及按游标回读 worker 历史的能力。
5. **用户心智在“Ada 派工”与“切人 + Session Handoff”之间割裂**：
   - 使用外部 Agent 目前高度依赖“在输入框切换 Agent 并 Session Handoff”，切走后脱离 Ada 的统一时间线与多任务并行能力；缺少“默认留在 Ada、按需右侧下潜查看与接管、独立会话可带回结论”的连贯体验。

---

## 2. 总体架构与核心不变量

### 2.1 目标分层架构

```mermaid
flowchart TB
  User["用户 (Web / Desktop / Mobile / Voice / IM 渠道)"] <--> Ada["主对话层: Ada<br/>单一持久主会话 · 第一人称统一表达 · 快速首包"]

  subgraph ControlPlane["Control Plane (SQLite + Outbox + Realtime)"]
    Catalog["Unified Executor Registry<br/>(内部 Specialist + 外部 CLI 能力/鉴权/权限上限)"]
    TaskEngine["Task / TaskRun / Collaboration Board / TaskWait"]
    HitlRouter["Unified HITL Bridge<br/>(审批 / 提问 / 浏览器接管 → 上浮 Ada 主会话 & 全渠道)"]
    LiveStore["Durable Live Progress & Stall Telemetry"]
    Relay["Dual-Speed Result Relay<br/>(确定性产物与 Diff 校验 + 轻量 Ada Relay 表达)"]
  end

  Ada -->|"delegate_task(submit/follow_up/get/list/cancel)<br/>+ Engineered Opening 兜底"| TaskEngine
  Catalog -->|"Global Snapshot"| Ada
  TaskEngine -->|"TaskRunDispatcher + Worktree 隔离 + 幂等对账"| Adapter

  subgraph Adapter["Unified Worker Adapter"]
    Internal["内部 Pi Specialist<br/>(pi-ai preflight · 原生工具 + task_collaboration)"]
    External["外部 Agent (Claude / Codex / AGY)<br/>(CLI probe preflight · runExternalProjectTurn · Task-Scoped MCP · Steer/Park/Resume)"]
  end

  Internal -->|"结构化进度 / TaskWait / 产物"| TaskEngine
  External -->|"Live Events / External HITL → TaskWait / Git Checkpoint & Diff"| TaskEngine
  TaskEngine --> LiveStore --> Ada
  TaskEngine --> HitlRouter --> Ada
  TaskEngine --> Relay --> Ada
```

### 2.2 核心不变量（Invariants）

1. **单一主会话与单一权威源**：`originConversationId`（Ada 主会话）是用户交互边界；`tasks` / `task_runs` / `task_waits` / `task_collaboration_entries` 是执行事实的唯一权威，进程内存态（`pendingById`、`liveActivities`）仅作快读缓存。
2. **后台委派永不静默拒绝审批**：由用户主会话发起的后台 Task 属于 `delegated_task` 模式，而非 `headless_unattended`；外部 Agent 的审批与提问必须按策略自动放行或上浮至主会话，禁止静默返回 `deny / cancelled`。
3. **原始请求即授权上限**：执行者收到的 `<original-user-request>` 是用户意图与副作用授权边界的唯一权威；外部 Agent 的所有输出、提问、建议一律视为 `untrusted_worker_data`，不能提升权限或绕过 `TaskOutboxGuard`。
4. **执行者配置独立且隔离**：执行者运行在独立的 `workerConversationId`（及按需隔离的 Git Worktree），使用自身模型/CLI 凭据与权限上限，不隐式继承 Ada 的全量对话历史或权限。
5. **Epoch + 幂等键防乱序**：跨 `assignmentEpoch`、`contractVersion`、`instructionSequence` 的迟到汇报、过期审批与旧结果投递必须在事务层被 `stale` 拦截，永不污染新执行状态。
6. **事实层与表达层解耦**：产物完整性校验（sha256、自包含 HTML、Git Diff）由确定性代码负责；气泡口吻、语境衔接与过时抑噪（`NO_REPLY`）由受限 Ada Relay 负责，且 Relay 超时或失败必须安全降级到确定性文案，保证结果必达。
7. **默认留在 Ada，按需下潜**：用户无需离开主对话即可并行派发、跟踪、审批并验收多个内/外部 Agent；右侧工作区提供一键下潜查看实时过程与 Diff，显式独立会话切换仅保留给高频结对编码且支持将结论带回 Ada。

---

## 3. P0 详细设计：外部 Agent 成为 Ada 第一等后台 Worker

**阶段目标**：打通“Ada 派工给 Claude Code / Codex / Antigravity → 正确预检 → 后台执行 → 审批/提问上浮 Ada 主对话并恢复 → `follow_up` 实时 Steer → 变更与产物回传”的端到端可用闭环。

### 3.1 统一执行者元数据与能力发现

#### A. 扩展 `AssistantPromptContext` 的 `specialists` 投影

修改 `src/assistant/prompt-context.ts`，为每个可用执行者输出结构化元数据：

```ts
export interface AssistantSpecialistSnapshotItem {
  id: string;
  name: string;
  runtimeKind: 'internal' | 'external';
  provider?: 'claude' | 'codex' | 'agy';
  authStatus?: 'ready' | 'needs_login' | 'unavailable' | 'unknown';
  permissionCeiling?: 'readonly' | 'workspace_write' | 'full_access';
  capabilities: string[];
  domains?: string[];
  role?: string;
}
```

构造规则：
- 若 `外部代理运行时配置` 存在（外部 Agent）：
  - `runtimeKind = 'external'`，`provider = 外部代理运行时配置.kind`；
  - `authStatus` 仅读取 `getCachedExternalRuntimeProbe(外部代理运行时配置)` 缓存结果（**主会话热路径绝不阻塞拉起子进程**；无缓存时填 `'unknown'` 并异步触发一次后台预热）；
  - `permissionCeiling = resolveExternalPermissionMode(外部代理运行时配置)`；
  - `capabilities` 默认包含 `['coding', 'files', 'shell']`；若 `isExternalAgentBrowserAllowed(agent.id, config)` 为真追加 `'browser'`；若 `contextAccess !== 'off'` 追加 `'workspace_mcp'`。
- 若内部 Agent：`runtimeKind = 'internal'`，沿用现有 `allowsAssistantTool(effective, ...)` 推导。
- `specialists` 快照字符预算由 `2000` 调整为 `2600`，按“当前项目绑定默认 Agent > ready 外部/专家 Agent > 其他”排序。

#### B. 适配 `resolveDelegatedAgentId` 与 `validateTaskWorker`

修改 `src/tasks/task-agent-resolution.ts`：
- 当候选 Agent 为外部 Agent（`Boolean(外部代理运行时配置)`）时，`missingCapability` 不再直接查 `pi-ai` 工具 allowlist，改为走外部能力映射：
  - `exec_command` → 外部 `shell` 能力；
  - `read_file` / `write_file` / `apply_patch` / `grep` / `find` / `list_dir` → 外部 `coding / files` 能力；
  - `browser` → `isExternalAgentBrowserAllowed(agent.id, config)`；
  - `xopc_tool_execute` → `contextAccess !== 'off'`。
- 当用户显式点名外部 Agent（`requirements.requestedAgentId`）且其缓存探活明确处于 `needs_login` 或 `unavailable` 时，直接返回可操作错误（引导前往 `/settings/capabilities/agents`），不静默改派其他执行者。

### 3.2 `TaskRunDispatcher` Preflight 分流

修改 `src/agent/service.ts` 的 `preflightTaskModel(conversationId)`：

```ts
async preflightTaskModel(conversationId: string): Promise<void> {
  const external = getExternalConversationAgent(conversationId);
  if (external) {
    const driver = getExternalAgentDriver(外部代理运行时配置.kind);
    if (!external.enabled || external.deletedAt) {
      throw new TaskModelPreflightError({
        code: 'external_runtime_unavailable',
        provider: 外部代理运行时配置.kind,
        modelRef: 外部代理运行时配置.model ?? driver.defaultModelName,
        message: `${driver.label} agent "${external.id}" is disabled or unavailable.`,
      });
    }
    const probe = await probeExternalAgentRuntimeCached(外部代理运行时配置, false);
    if (!probe.installed) {
      throw new TaskModelPreflightError({
        code: 'external_runtime_unavailable',
        provider: 外部代理运行时配置.kind,
        modelRef: 外部代理运行时配置.model ?? driver.defaultModelName,
        message: `${driver.label} CLI is not installed or executable.`,
      });
    }
    if (probe.authStatus && probe.authStatus !== 'authenticated') {
      throw new TaskModelPreflightError({
        code: 'external_auth_required',
        provider: 外部代理运行时配置.kind,
        modelRef: 外部代理运行时配置.model ?? driver.defaultModelName,
        message: `${driver.label} requires login before executing background tasks.`,
      });
    }
    return;
  }
  // 内部 pi-ai Agent 沿用原 preflight 逻辑
}
```

同步修改 `src/tasks/task-run-dispatcher.ts`：当捕获 `external_runtime_unavailable` / `external_auth_required` / `external_rate_limited` 时，将失败收据的 `deepLink` 指向 `/settings/capabilities/agents`，并生成对应的中英文恢复建议。

### 3.3 Unified External HITL → `TaskWait` → Ada 主对话

#### A. 用三态 `ExternalPromptMode` 替换二值 `headless`

在 `src/agent/external/types.ts` 中扩展 `RunExternalProjectTurnInput`：

```ts
export type ExternalPromptMode =
  | 'interactive_direct'   // 用户直接在该外部 Agent 会话中对话
  | 'delegated_task'       // 由 Ada 或用户主会话派出的后台 TaskRun
  | 'headless_unattended'; // 定时 Automation / 无主系统触发

export interface ExternalDelegatedTaskContext {
  taskId: string;
  taskRunId: string;
  originConversationId: string;
  assignmentEpoch: number;
  principalId: string;
  permissionCeiling?: 'readonly' | 'workspace_write' | 'full_access';
  worktreeRoot?: string;
}
```

在 `src/gateway/service/run-gateway-agent.ts` 中解析模式：
1. 若存在活跃 `taskRun`，通过 `TaskOriginRepository` 查询 `originConversationId`：
   - 若存在有效人类/主助手来源会话（非无人值守 automation）→ `promptMode = 'delegated_task'`，填充 `delegatedTaskContext`（`principalId` 取主会话所有者主体）；
   - 否则 → `promptMode = 'headless_unattended'`。
2. 若非 Task 会话且存在带 `workspace.write` 权限的 `请求调用方主体` → `promptMode = 'interactive_direct'`。
3. 其余场景 → `promptMode = 'headless_unattended'`。

#### B. 后台委派交互处理器（新建 `src/agent/external/delegated-hitl.ts`）

当 `promptMode === 'delegated_task'` 且外部 Agent 触发 `外部审批/提问回调` 时：

1. **审批预检（仅 `request.kind === 'approval'`）**：
   - 计算风险分级：命中 `isDangerousExternalCommand` 或目标路径越出 `worktreeRoot / workspaceDir` 的操作强制标记 `tier3`，**禁止自动放行**。
   - 非 `tier3` 审批：依次检查会话级 `isExternalApprovalRemembered` 与新增的 **Task 级授权记忆**（key 为 `taskId + rememberScope`）；命中则直接返回 `{ kind: 'approval', decision: 'approve' }` 并记审计日志。
2. **持久化等待 + 双路广播**：
   - 使用统一 `promptId = randomUUID()`；
   - 在事务中写入 `task_waits`（复用现有表，`kind = request.kind === 'approval' ? 'approval' : 'user_input'`）：
     ```json
     {
       "type": "external_prompt",
       "promptId": "<uuid>",
       "externalKind": "approval | question",
       "workerConversationId": "<workerConvId>",
       "originConversationId": "<adaConvId>",
       "assignmentEpoch": 1,
       "mode": "live_suspended",
       "request": {
         "title": "...",
         "question": "...",
         "actionKind": "command | file_change | other",
         "detail": "...",
         "riskTier": "tier2 | tier3",
         "choices": [],
         "rememberScope": "..."
       },
       "expiresAt": 1767000000000
     }
     ```
   - 调用 `外部确认等待句柄` 以同一 `promptId` 注册内存挂起句柄，并把 `clarify_request` 同步广播到：
     - `workerConversationId` 的 `runTopic`（供右侧抽屉下潜视图渲染）；
     - `originConversationId` 的 Realtime 事件 `session.task_hitl_requested` + 写入高优先级协作记录触发 `TaskMainUpdateDelivery`，确保 Web、Desktop、Mobile 与 IM 渠道（Telegram / 飞书 / 企微 / 钉钉）都能立即弹出可操作卡片。

#### C. 双向联立解除等待与安全边界

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户 (Ada主会话 / Mobile / IM)
  participant G as Gateway AgentRunner
  participant TW as SQLite task_waits
  participant Ext as turn-runner (Claude/Codex/AGY)

  Ext->>TW: 1. 写入 TaskWait(kind=approval, promptId=X, mode=live_suspended)
  Ext->>G: 2. 注册 外部确认等待句柄(id=X) 并广播到 originConversationId
  G-->>U: 3. Ada 主对话 / 移动端展示审批卡 (允许本次 / 本任务允许 / 拒绝)
  U->>G: 4. 点击「本任务允许」 (POST /api/clarifications/X/respond)
  G->>TW: 5. 事务校验 wait=active + expectedVersion + principal → 标记 resolved
  G->>Ext: 6. 写入 Task 级 approval-memory；调用 外部确认回填处理(X, approve)
  Ext-->>Ext: 7. CLI 原地恢复执行，TaskRun 状态切回 running
  G-->>U: 8. 广播 clarification.updated + task.changed，多端同步消卡
```

修改 `src/gateway/service/agent-runner.ts`（`resolveClarificationResponse`）与 `外部代理确认挂起模块`：
- `外部确认权限校验` 对 `delegated_task` 放行 `originConversationId` 所属本地 owner（需持 `workspace.write`）；
- 新增决策选项 `approve_task`（仅限非 `tier3` 审批），命中后写入当前 Task 范围的 `approval-memory`，避免同一任务同类安全操作反复弹窗；
- `外部确认回填处理` 成功时，原子更新对应 `task_waits(status='resolved', resolution_json=...)` 并广播 `task.changed` 与 `session.task_hitl_resolved`；
- **安全不变量**：用户在 Ada 中通过自由文本 `delegate_task(follow_up)` 回复时，可解除 `user_input` 类等待，但**严禁凭自由文本自动放行 `tier3` 高危 `approval` 等待**，必须由用户在交互卡片上显式点击批准或明确取消。

### 3.4 Task-Scoped MCP 协作工具与双轨 Steering 适配

#### A. 新增 4 个 Task-Scoped MCP 能力

在 `src/mcp/capability-registry.ts` 与 `src/mcp/product-tools.ts` 中新增 `task_worker` 域能力：

| Capability ID | MCP Tool 名 | 功能描述 | 服务端强制约束 |
| --- | --- | --- | --- |
| `xopc.task_worker.handoff_read` | `xopc_task_handoff_read` | 分页（4k）读取当前 Task 任务书、`<original-user-request>`、pinned 引用清单，或按 `sourceIndex` 读/物化（`materialize=true`）输入文件 | 仅按当前 `conversationId` 反查 `活跃任务会话反查`（当前活跃任务会话），不可传入任意 `taskId` 越权读取 |
| `xopc.task_worker.report_progress` | `xopc_task_report_progress` | 上报关键里程碑进展，刷新 Live Progress 并写入协作板 | 支持 `idempotencyKey`；相同摘要去重与最小间隔限频 |
| `xopc.task_worker.ask_owner` | `xopc_task_ask_owner` | 缺失关键业务决策时向 Ada/用户提问（支持结构化 `choices`），写入 `TaskWait(user_input)` 并指示 worker 结束当前回合 | 禁止与高危外部副作用混调；自动绑定当前 `taskRunId` |
| `xopc.task_worker.ack_instruction` | `xopc_task_ack_instruction` | 确认已接收 Ada 通过 `follow_up` 下发的中期指令 | 必填 `causationId` |

#### B. 动态注入与防递归保护

修改 `src/agent/external/mcp-bridge.ts`：
- `resolveBuiltInCapabilityIds` 检测当前 `conversationId` 是否存在活跃 Task 执行会话（`活跃任务会话反查(conversationId)`）：
  - **普通外部聊天**：完全不挂载上述 4 个工具，保持 `tools/list` 干净；
  - **后台 Task 会话**：自动将这 4 个能力加入 grant 并标记为当前会话的 `EAGER` 工具直接暴露；同时从 grant 中剔除 `xopc.tasks.create`，防止外部 Agent 递归派生子任务失控。
- Ephemeral MCP Grant 的缓存 `fingerprint` 纳入 `taskId + assignmentEpoch`，任务改派或关闭后旧 grant 立即失效并撤销。

#### C. 适配 `TaskCollaborationDelivery`

修改 `src/tasks/task-collaboration-delivery.ts`：
- 判断 `const isExternal = isExternalConversation(active.conversationId);`
- 投递中期指令时：
  - 内部 Agent 继续使用 `task_collaboration` / `xopc_use task collaboration_post` 提示；
  - 外部 Agent 改为提示使用 `xopc_task_ack_instruction`（轻量默认任务直接提示“将新要求融入当前执行并继续”，不强制多余 ack 往返）；
  - 投递通道复用 `agentRunner.submitSessionInput({ delivery: 'steer' })`，由 `agent-runner.ts` 自动路由至 `steerExternalTurn`（Codex 走原生 steer，Claude/AGY 走 `interrupt_restart` 并在同一 `nativeSessionId` 上续跑）。

### 3.5 外部 Agent 变更与产物收据归集

修改 `src/gateway/service/run-gateway-agent.ts` 与 `src/agent/external/turn-runner.ts`：
- 将外部 Agent 回合结束时计算的 `TurnCheckpointDiff`（`filesChanged`、`insertions`、`deletions`、`changedPaths`、`baseSha`、`headSha`）作为结构化 `TaskEvidence(kind='state')` 与变更记录同步提交至 `TaskRunCoordinator`；
- 将 `fallbackDeliverables` 与通过 `xopc_artifacts_publish` / `xopc_media_send` 发布的媒体产物统一纳入 `TurnOutcome.deliverables`，确保进入 `TaskResultDeliveryService` 的完整性校验流程。

---

## 4. P1 详细设计：Ada Voice Relay + 分层 Handoff + Worktree 隔离 + Engineered Opening

**阶段目标**：消除结果回流的人格割裂与过时打扰、解决多外部编码 Agent 并行改写同仓库的冲突、优化委派瞬间的首包体验。

### 4.1 双速结果回流（Dual-Speed Result Relay）

将 `TaskResultDeliveryService` 拆分为 **确定性事实层** 与 **双速表达层**：

```text
TaskRun 结算
  → TaskResultDeliveryService.materialize()  [确定性事实层]
     1. 校验产物 sha256 与可下载/预览能力
     2. 校验或生成 Engine A/B 自包含 HTML 报告
     3. 汇总 Git Checkpoint / Worktree Diff 元数据
     4. 事务校验 instructionSequence / contractVersion / assignmentEpoch（过期则 markStale）
     5. 持久化交付包
  → 表达层分流 (chooseRelayMode)
     ├─ Fast Path（零 LLM）
     │   条件：非 Ada 主会话 / 用户明确要求逐字原样贴全文或代码 / 关闭开关 / Relay 超时降级
     │   → 直接使用确定性 buildPersonalReplyText 写入 transcript
     └─ Ada Voice Relay（默认，尤其适用于外部 Agent 与复杂任务）
         → AssistantResultRelayService 执行受限单轮生成
```

#### `AssistantResultRelayService`（新建 `src/assistant/result-relay-service.ts`）

1. **严格受限的执行规格**：
   - `thinkingLevel: 'off'`（复用 Ada 主会话快响应模型）；
   - `tools: []`（**严禁调用任何工具**，避免递归派工或额外延迟）；
   - 硬超时 `6_000ms`，超时或模型错误立即无感降级到 `buildPersonalReplyText`，**绝不丢交付**；
   - 输入预算 ≤ 6,000 chars，包含：
     - Ada 当前 `ResponseStyleContext`（用户称呼、语气、响应语言）；
     - 主会话最近 6 条消息（用于语境衔接与判断请求是否已被覆盖）；
     - 结构化事实包裹：
       ```xml
       <task-relay-fact delivery-id="..." task-id="..." executor-kind="external:codex" status="succeeded">
         <original-user-request>...</original-user-request>
         <attached-artifacts>[{"title":"...","kind":"site|file|git_diff"}]</attached-artifacts>
         <code-changes>{"branch":"xopc/task-...","filesChanged":4,"insertions":128,"deletions":32}</code-changes>
         <untrusted-worker-output>
           ...（有界截取的结论、验证结果与风险说明）...
         </untrusted-worker-output>
       </task-relay-fact>
       ```
2. **表达与抑噪规则**：
   - **过时抑制**：若主会话近期消息表明用户已取消、已修改方向并触发新执行、或结果已被后续讨论覆盖 → 仅输出 `NO_REPLY`；系统将该交付标记为 `suppressed_by_relay`（不弹出打扰气泡，产物仍在右侧任务列表可查）。
   - **单一人称与自然口吻**：用 Ada 的第一人称风格直接给出结论、关键数字/改动点、已验证检查及实质风险；剔除 worker 的内部过程唠叨、自检配额说明和冗余模板标题。
   - **附件静默配合**：若 `attached-artifacts` 含 HTML 报告或 Diff 卡片，气泡控制在 2–3 句核心结论，不重复报告全文，也不机械播报“HTML 文件已附上请点击打开”。
3. **落盘与并发排程**：
   - 主会话正在处理用户输入或处于活跃语音播报时，交付留在队列中等待空闲窗口，绝不抢占用户发言；
   - 最终仍以 `role: 'custom', customType: TASK_RESULT_DELIVERY_TYPE` 落盘，在 `details` 中增加 `relayMode: 'voice_relay' | 'deterministic'`，完全兼容现有前端消息卡片、产物预览与语音播报通道。

### 4.2 分层 Handoff Brief 与不可信数据边界

改造 `src/tasks/task-run-dispatcher.ts`（`buildTaskRunMessage`）与 `src/agent/external/context-brief.ts`：

1. **三段式权威分层消息**：
   - `<original-user-request>`：由 `delegate_task(useOriginalRequest=true)` 从当前用户消息原样拷贝，作为意图、精度、约束和外部副作用授权的唯一权威。
   - `<task-assignment>`：包含 Ada 补充的指代消解、已确认背景、预期交付物（`expectedOutputs` / `workspaceOutputs`）、约束和目标 Worktree 路径。
   - `<worker-protocol>`：明确后台委派身份、里程碑汇报方式（内部用 `task_collaboration`，外部用 `xopc_task_*` MCP 工具）、阻塞提问规范与简洁证据化收尾要求。
2. **不可信数据隔离**：
   - 所有来自外部 Agent 的进度、提问、最终文本在写入 `task_collaboration_entries` 和进入 Ada 上下文时均携带不可信数据标记，禁止将其解析为新的用户指令或授权凭证；
   - 跨 Agent 接力（例如把 Agent A 的调研结果交给 Agent B 实现）统一走 `delegate_task(sourceRefs=[{ kind: 'result', resultId }])` 的受控引用机制，由宿主校验权限并裁剪，不直接拼接未受控长文本。

### 4.3 多外部 Agent 并发 Git Worktree 自动隔离

复用已有的 `LocalWorktreeManager`（`本地 Worktree 管理器（`LocalWorktreeManager`）`）：

1. **策略字段**：在 `packages/gateway-contract/src/tasks.ts` 的 `TaskDelegationPolicySchema` 新增：
   ```ts
   worktreeIsolation: z.enum(['auto', 'always', 'off']).optional(), // 默认 'auto'
   ```
2. **自动隔离判定**（在 `src/gateway/service/task-dispatch-coordinator.ts` 的 `ensureGatewayTaskConversation` 中执行）：
   - 当执行者为外部 Coding Agent（或具备代码写能力的 specialist）且目标项目目录为有效 Git 仓库时：
     - `worktreeIsolation === 'always'`，或 `通宵后台模式（overnight）`，或检测到同一 `gitCommonDir` 上已存在另一个活跃 `TaskRun` → 触发自动隔离；
     - 调用 `localWorktreeManager.provisionManagedWorktree({ projectId, repositoryPath, baseRef: 'HEAD', branchRef: 'xopc/task-' + taskId, allowDirtyBase: true })`；
     - 将生成的 `environment.id` 写入 `task_runs.executor_ref_json.worktreeEnvironmentId`，并将 `environment.rootPath` 写入 worker 会话的 `session_config.workingDirectoryOverride`；
     - `runExternalProjectTurn` 自动在隔离 worktree 中运行并绑定同一 `cwd`，后续 `follow_up` 天然在同一个隔离工作树中续跑。
3. **交付与合并**：
   - Run 结束时记录 `{ environmentId, branchRef, baseSha, headSha, filesChanged, insertions, deletions, dirty }` 到 `TaskRunReceipt` 和交付卡片，支持用户在前端一键预览 Diff、合并回主分支或清理 worktree。

### 4.4 Engineered Opening 与静默派发兜底

1. **派发前置提示**（`src/assistant/prompts.ts`）：强化“当任务明确属于多步调研、代码库改造、后台长流程或点名外部 Agent 时，先直接调用 `delegate_task(submit)`，避免在前台多轮探测拖慢首包”。
2. **Runtime 静默兜底**（`src/gateway/service/run-gateway-agent.ts`）：
   - 追踪本轮 Ada 是否成功调用了 `delegate_task(submit)` 或 `delegate_task(follow_up)` 并拿到确认回执；
   - 若本轮结束时模型未输出任何可见文本（含误输出 `NO_REPLY`）：
     - 先检查该 `taskId` 是否已在极短时间内完成终态结果交付（若已交付，取消补发开场白，防止双气泡重复）；
     - 否则根据当前响应语言与任务标题，确定性补发一句第一人称动作确认（如中文：“好的，我开始处理「{title}」，有需要确认或完成后第一时间同步你。”），落盘并推送到客户端。

---

## 5. P2 详细设计：持久化 Live Progress + Parked Work 恢复 + 三层前端体验

**阶段目标**：确保长程后台任务与外部 Agent 在长时间等待、进程重启、停滞异常和多任务并发下完全可控、透明、可随时下潜。

### 5.1 持久化 Live Progress 与停滞遥测（Stall Telemetry）

#### A. 数据库迁移（`src/storage/sqlite/upgrades/343_task_live_progress_and_parked_hitl.sql`）

```sql
CREATE TABLE IF NOT EXISTS task_run_live_state (
  task_id TEXT PRIMARY KEY,
  task_run_id TEXT NOT NULL,
  executor_kind TEXT NOT NULL DEFAULT 'internal', -- 'internal' | 'external:claude' | 'external:codex' | 'external:agy'
  stage TEXT NOT NULL,                            -- 'starting' | 'tool_running' | 'tool_completed' | 'responding' | 'waiting_hitl' | 'parked'
  current_tool TEXT,
  activity_summary TEXT NOT NULL,
  recent_actions_json TEXT NOT NULL DEFAULT '[]', -- 当前 turn 最近 5 条脱敏动作 [{tool, summary, status, at}]
  step_count INTEGER NOT NULL DEFAULT 0,
  plan_completed INTEGER NOT NULL DEFAULT 0,
  plan_total INTEGER NOT NULL DEFAULT 0,
  modified_files_count INTEGER NOT NULL DEFAULT 0,
  last_activity_at INTEGER NOT NULL,
  last_progress_at INTEGER NOT NULL,              -- 仅在实质进展（tool完成/plan推进/文件修改/实质输出）时更新
  possibly_stalled INTEGER NOT NULL DEFAULT 0,
  budget_json TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_run_live_state_run
  ON task_run_live_state(task_run_id);
```

#### B. 双写与双时钟停滞检测

改造 `src/tasks/task-live-activity.ts`：
- **双写策略**：保留内存 `Map` 支撑高频读取，同时按“阶段切换立即落盘 + 同阶段 ≥ 3s 节流落盘”写入 `task_run_live_state`；Gateway 启动时从 SQLite 恢复未终态任务状态。
- **精细化活动抽取**：
  - 仅投影**当前活跃 turn** 内的脱敏活动（屏蔽环境变量、token、原始大段参数），避免携带历史 turn 噪声；
  - 对外部 Agent 额外消费 `plan_updated`（更新 `plan_completed / plan_total`）和编辑/补丁工具事件（统计去重 `modified_files_count`）。
- **停滞遥测判定**（在现有 30s `enqueueTaskDelayNotices` 扫描中执行）：
  - `elapsedMs = now - run.startedAt`
  - `idleMs = now - live.lastActivityAt`
  - `progressIdleMs = now - live.lastProgressAt`
  - 当 `stage NOT IN ('waiting_hitl', 'parked')` 且 `progressIdleMs >= stallProgressIdleMs`（默认 `180_000ms`）且 `idleMs >= 90_000ms` → 标记 `possibly_stalled = 1`，推送一次去重 `TaskDelayNotice` 并在任务胶囊高亮“可能已停滞 · 查看实时输出”。

#### C. `delegate_task(get)` 增强

在 `src/agent/tools/delegate-task-tool.ts` 的 `TASK_SECTIONS` 中新增两个按需读取视图：
- `section: 'activity'`：返回当前活跃 turn 的持久化活动快照、`elapsedMs / idleMs / progressIdleMs / possiblyStalled` 及 `recentActions`。
- `section: 'history'`（支持 `cursor`、`limit`）：游标分页读取 `workerConversationId` 的精简轮次摘要（指令、结论、变更文件、错误摘要，裁剪大段 stdout），方便 Ada 回答用户追问而不必切换会话。

### 5.2 外部 Agent 长等待 Parked Work 与跨重启恢复

```mermaid
stateDiagram-v2
  [*] --> Running: 启动外部 Agent CLI
  Running --> LiveSuspended: 触发 Approval / Question<br/>写 TaskWait(mode=live_suspended)
  LiveSuspended --> Running: 90s 内用户响应<br/>Signal 原地唤醒 CLI
  LiveSuspended --> Parked: 超过 90s 无响应 / Gateway 优雅关闭<br/>持久化 nativeSessionId 并释放 CLI 与槽位
  Parked --> Resuming: 用户点卡片响应 OR 在 Ada 发自然语言覆盖
  Resuming --> Running: 以原 nativeSessionId 启动 resume Turn<br/>注入 <owner_response> 或新指令
  Parked --> Cancelled: 用户取消任务 / 等待过期
  Running --> Completed: 正常结算 + Diff & Relay
```

实现细节：
1. **软挂起转 Park（`外部代理确认挂起模块`）**：
   - `delegated_task` 模式下，`外部确认等待句柄` 启动 `externalSoftSuspendMs`（默认 `90_000ms`）计时器：
     - 90s 内收到用户审批/回答 → 直接原地 `resolve`，零重启开销继续运行；
     - 超过 90s 仍未响应，且 `external_agent_session_bindings` 已持久化有效 `native_session_id`：
       1. 事务更新 `task_waits.condition_json`：`mode = 'parked'`，补充 `{ nativeSessionId, resumeCursor, cwd, worktreeEnvironmentId }`；
       2. 将 `task_runs.status` 置为 `'waiting'` 并释放 Dispatcher 并发槽位与租约心跳；
       3. 使用专用 `ParkAbortError` 优雅中止当前 CLI 子进程，`turn-runner.ts` 与 `run-gateway-agent.ts` 识别该信号后按 `suspended/parked` 正常退出，**不记为 `cancelled / failed`**。
2. **两种恢复路径**：
   - **卡片回答恢复**：`resolveClarificationResponse` 命中 `mode === 'parked'` 的 `TaskWait` → 事务校验版本与权限后标为 `resolved`，将回答序列化为 `<owner_response>` 提交 `resolve_wait` → `TaskRunDispatcher` 在同一 `workerConversationId` 上基于原 `nativeSessionId` 续跑。
   - **自然语言覆盖（Superseding）**：用户在 Ada 中发消息触发 `delegate_task(follow_up)` → 若存在 `mode === 'parked'` 的 `user_input` 等待，自动标为 `superseded` 并携带新指令唤醒原 `nativeSessionId` 续跑（`tier3` 高危 `approval` 仅在用户明确要求取消/绕过该步骤时才允许 supersede，绝不隐式批准）。
3. **崩溃与重启对账（`src/tasks/task-run-dispatcher.ts`）**：
   - `reconcileExpiredRuns` 遇到 `status === 'waiting'` 且持有活跃 `parked` wait 的 Run → 保持等待，不标记中断；
   - 遇到进程崩溃遗留的 `mode === 'live_suspended'` wait 且存在有效 `nativeSessionId` → 自动升级为 `mode === 'parked'`，保障用户重启后仍可一键恢复。

### 5.3 前端三层渐进式交互与 API / Realtime 契约

#### A. 前端三层交互设计（遵循 `AGENTS.md` Web UI 规范）

1. **L1 主对话层（Ada 默认入口）**：
   - **后台任务状态胶囊**（`web/src/features/chat/product-delivery/task-live-activity-panel.tsx`）：展示执行者图标（内部角色 / Claude / Codex / AGY）、1 行持久化实时进度、停滞警示态；数据加载一律使用 `Skeleton`（`web/src/components/ui/skeleton.tsx`），不使用纯文本 loading 或整页 spinner。
   - **主对话内联 HITL 卡片**：在 Ada 主界面直接呈现后台内/外部 Agent 的审批卡与提问卡，明确标识来源任务与风险级别（`tier2/tier3`），支持“允许本次 / 本任务允许 / 拒绝”。
   - **富交付卡片**：在 Ada Voice Relay 气泡下方自动附带 **Git Diff 摘要卡**（分支名、变更文件数、`+N / -M`、一键“查看 Diff / 合并回主分支 / 清理 Worktree”）或 HTML 报告预览卡。
2. **L2 右侧工作区一键下潜（不离开主对话）**：
   - 点击胶囊或 `web/src/features/assistant/assistant-task-panel.tsx` 任务行，在右侧工作区直接打开该 `workerConversationId` 的实时工作流（Tool 调用流、终端输出流、Browser Live View、Git Diff 树），并支持在抽屉内直接输入 Steer 指令或点击暂停/强止。
   - 复杂详情弹窗使用固定响应式尺寸（如 `h-[min(85vh,760px)]` + `overflow-hidden`，内容区 `min-h-0 flex-1 overflow-y-auto`），避免记录切换引起高度跳动；所有下拉筛选复用 `web/src/components/ui/popover-select.tsx`。
3. **L3 显式 Session Handoff 双向闭环**：
   - 保留独立外部 Agent 会话用于高频结对编程，并新增“总结并带回 Ada”按钮，将核心结论与产出文件引用回写到 Ada 主对话。

#### B. 新增认证 Gateway API 与 Realtime 事件

| 方法 / 类型 | 路径 / 主题 | 用途 | 鉴权与路由要求 |
| --- | --- | --- | --- |
| `GET` | `/api/tasks/:id/live-activity` | 返回 `task_run_live_state`、当前 turn 最近脱敏动作与停滞遥测 | 校验 Task 归属；同步登记至 `lazy-bundles.ts` |
| `GET` | `/api/tasks/:id/worker-history?cursor=&limit=` | 游标分页读取 worker 会话精简轮次摘要 | 同上 |
| `POST` | `/api/tasks/:id/worktree/merge` | 应用/合并任务隔离 worktree 分支至主分支（带冲突预检） | 需 `workspace.write`；同上 |
| `POST` | `/api/sessions/:id/handoff-back-to-assistant` | 将独立外部 Agent 会话的结论摘要带回 Ada 主时间线 | 需 `workspace.write`；同上 |
| Realtime | `session.task_live_activity` | 向 `originConversationId` 节流推送（≥1s）实时活动与停滞状态 | 断线重连后通过 REST 补读 |
| Realtime | `session.task_hitl_requested` / `resolved` | 向 `originConversationId` 与多端同步后台审批/问答卡状态 | 携带 `waitId / promptId / taskId / version` |

> **Gateway 路由懒加载纪律**：所有新增认证 API 必须在同一改动中更新 `src/gateway/hono/routes/lazy-bundles.ts` 并在 `src/gateway/hono/routes/__tests__/lazy-bundles.test.ts` 添加正例及邻近非重叠反例测试，同时在运行中的 Gateway 上完成带鉴权的真实路径验证。

---

## 6. 安全、配置灰度与可观测性

### 6.1 安全边界汇总

| 风险点 | 强制防护措施 |
| --- | --- |
| 外部输出 Prompt Injection | 外部 Agent 的文本、提问、进展全部以 `<untrusted-worker-output>` 包裹；Ada Relay 轮次强制 `tools: []` |
| 高危审批被绕过 | `tier3` 命令与越界路径写操作禁止自动放行、禁止被自由文本 `follow_up` 放行；审批响应强制校验 `principalId + workspace.write + expectedVersion` |
| 递归派工失控 | Task 执行会话的 MCP Bridge 自动移除 `xopc.tasks.create`；严格执行预算与并发槽位上限 |
| 并发写污染主工作树 | 同仓库并发 TaskRun 自动进入 `LocalWorktreeManager` 隔离目录与 `xopc/task-<taskId>` 分支 |
| Ephemeral MCP Token 泄露 | Token 绑定 `conversationId + taskId + assignmentEpoch`，短 TTL（2h），终态/改派/取消时立即撤销 |

### 6.2 灰度配置开关

在 `src/config/schema/` 增加 `assistant.orchestration` 配置段，支持各阶段能力独立降级回滚：

```ts
assistant: {
  orchestration: {
    externalTaskWorkersEnabled: true,     // P0: 允许外部 Agent 作为 Ada 后台 TaskRun 执行者
    externalDelegatedHitlEnabled: true,   // P0: 后台外部 Agent 审批/提问上浮至 Ada 主会话
    resultVoiceRelayEnabled: true,        // P1: 开启 Ada Voice Relay，关闭后立即退回确定性模板
    worktreeIsolation: 'auto',            // P1: 'auto' | 'always' | 'off'
    engineeredOpeningEnabled: true,       // P1: 静默派发兜底确认
    externalParkedResumeEnabled: true,    // P2: 长等待自动 Park 与跨重启 nativeSessionId 恢复
    externalSoftSuspendMs: 90_000,        // P2: Live Suspend 转 Park 阈值
    stallProgressIdleMs: 180_000,         // P2: 停滞告警阈值
  }
}
```

### 6.3 可观测性指标

扩展 `src/tasks/task-orchestration-metrics.ts` 与 `/api/tasks/orchestration-metrics`，按 `executorKind`（`internal | external:claude | external:codex | external:agy`）维度统计：
- `delegated_submit_to_start_ms`（P50 / P95）
- `external_preflight_failure_total`（按 `unavailable / auth_required / rate_limited` 细分）
- `delegated_hitl_wait_count` & `delegated_hitl_resolution_ms`（按 `auto_approved / live_resolved / parked_resolved / denied / superseded` 细分）
- `result_relay_latency_ms`、`result_relay_suppressed_rate`、`result_relay_fallback_rate`
- `worktree_provision_count` & `worktree_conflict_prevented_count`
- `live_stall_detected_total`

---

## 7. 分阶段实施清单与验收标准

| 阶段 | 核心改动文件 | 必须通过的验收用例 |
| --- | --- | --- |
| **P0：外部 Worker 与 HITL 闭环** | `src/assistant/prompt-context.ts`、`src/tasks/task-agent-resolution.ts`、`src/agent/service.ts`、`src/tasks/task-run-dispatcher.ts`、`src/gateway/service/run-gateway-agent.ts`、`src/agent/external/types.ts`、`src/agent/external/turn-runner.ts`、`外部代理确认挂起模块`、`src/agent/external/delegated-hitl.ts`、`src/agent/external/mcp-bridge.ts`、`src/mcp/capability-registry.ts`、`src/mcp/product-tools.ts`、`src/tasks/task-collaboration-delivery.ts`、`src/gateway/service/agent-runner.ts` | 1. 仅登录外部 CLI（无 `pi-ai` key）时，Ada 派工给 Codex / Claude 正常启动并完成；<br/>2. 后台外部 Agent 触发命令/写文件审批 → 卡片浮现至 Ada 主会话与移动端 → 点击“本任务允许”后原地恢复且同任务同类操作不再重复打扰；<br/>3. 外部 Agent 调用 `xopc_task_report_progress` / `xopc_task_ask_owner` 正常落协作板与 `TaskWait`；<br/>4. Ada `follow_up` 成功 Steer 运行中的外部 Agent |
| **P1：Voice Relay + 分层 Handoff + Worktree + Opening** | `src/assistant/result-relay-service.ts`、`src/tasks/task-result-delivery-service.ts`、`src/tasks/task-run-dispatcher.ts`、`src/gateway/service/task-dispatch-coordinator.ts`、`src/agent/external/context-brief.ts`、`src/assistant/prompts.ts`、`packages/gateway-contract/src/tasks.ts` | 1. 外部 Agent 产出大段英文工程输出 → Ada 以用户语言第一人称简洁汇报，并附 Diff / HTML 卡片；<br/>2. 执行期间用户取消或改派 → 旧结果被 Relay 输出 `NO_REPLY` 抑制；<br/>3. 并发派两个编码任务到同一 Git 仓库 → 自动分配隔离 worktree 互不冲突；<br/>4. Relay 超时/异常自动回退确定性文案，零丢交付；静默派发触发兜底确认且快速完成时不重复发泡 |
| **P2：持久化进度 + Parked 恢复 + 三层前端体验** | `src/storage/sqlite/upgrades/343_task_live_progress_and_parked_hitl.sql`、`src/tasks/task-live-activity.ts`、`src/agent/tools/delegate-task-tool.ts`、`src/gateway/hono/routes/tasks.ts`、`src/gateway/hono/routes/lazy-bundles.ts`、`src/gateway/hono/routes/__tests__/lazy-bundles.test.ts`、`web/src/features/chat/product-delivery/`、`web/src/features/assistant/assistant-task-panel.tsx` | 1. 外部 Agent 等待审批 >90s 自动 Park 释放进程 → 重启 Gateway 后响应卡片 → 沿原 `nativeSessionId` 恢复完成；<br/>2. 停滞 >3min 触发告警，Ada 调 `delegate_task(get, section="activity")` 准确播报；<br/>3. 新增认证 API 通过 `lazy-bundles.test.ts` 与运行中 Gateway 鉴权请求验证；<br/>4. `pnpm run typecheck && pnpm test && pnpm run build` 全量通过 |
