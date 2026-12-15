# 过夜委托与晨间交付：第一梯队内部狗粮闭环技术方案

2026-12-15 · 技术与产品设计方案 · 承接 PR #83（`docs/design/delegation-overnight-delivery-roadmap-2026-12-15.md`）

> 目标：用 3 周内可落地的最小增量，把 xopc 现有底座串成一条**内部每天真能用起来的过夜交付闭环**，先在**「调研简报 / 资料整理成报告」**单一场景跑通 2 周内部狗粮。

---

## 已确认的关键设计决策

| 决策项 | 结论 |
| --- | --- |
| **Outbox 拦截后的运行时行为** | **存草稿并返回合成结果，让 Agent 继续推进其余只读调研与报告撰写**，不因单个外部动作卡死整晚任务。 |
| **首轮狗粮运行载体** | **本机防睡眠 / 唤醒恢复 / Gateway 重启续跑优先**，先跑通内部天天用；VPS / Docker / Cloud Sandbox 常开形态留到下一阶段沿 [ADR 0004](../adr/0004-cloud-brain-multi-endpoint.md) 推进。 |
| **首轮试点场景** | **调研简报 / 资料整理成报告**（只读来源为主、产物天然可核验）。 |

---

## 1. 闭环总览与核心约束

### 1.1 一天的真实使用流（Dogfood 黄金路径）

```mermaid
flowchart LR
  subgraph Evening["傍晚 17:30（30 秒确认）"]
    E1["Evening Briefing<br/>delegatable 分区"] --> E2["语音/一句话确认<br/>Ada 起草过夜委托单"]
    E2 --> E3["确认截止 / 预算 / 禁止项 / 验收标准<br/>（默认模板预填，只改关键处）"]
  end

  subgraph Overnight["夜间自主执行（本机保活 + 硬边界运行）"]
    O1["TaskRunDispatcher<br/>60s 租约 + 防睡眠 + 重启续跑"] --> O2["TaskBudgetPolicy<br/>80% 软预警交阶段稿 / 100% 硬停机"]
    O2 --> O3["TaskOutboxGuard<br/>拦截外部写 → 存草稿返回合成结果继续跑"]
    O3 --> O4["发布产物 + 自检验收<br/>写入 TaskRunReceipt"]
  end

  subgraph Morning["次日 08:30（3 分钟验收）"]
    M1["Morning Briefing<br/>completed 分区 + 首页交付中心"] --> M2["一页交付包<br/>结论 + 逐条自检 + 成本 + 证据"]
    M2 --> M3["Outbox 队列<br/>批量放行 / 修改 / 丢弃"]
    M3 --> M4["验收通过 / 打回<br/>写入北极星指标"]
  end

  E3 --> O1
  O4 --> M1
```

### 1.2 四条硬性工程约束

1. **绝不破坏日常短任务快路径**：日常即时对话/轻任务继续走零 LLM 的 [`DeterministicTaskContractPlanner`](../../src/tasks/task-contract-planner.ts)；仅当任务标记为 `executionMode: 'overnight'`（或用户显式走长时程委托卡）时启用 Ada 起草验收标准、强预算保护与 Outbox 拦截。
2. **绝不新造独立页面与第三套运行时**：全部复用现有 `TaskRepository`、`TaskRunDispatcher`、`AgentTurnPolicy`、`ai_usage_events`、`daily-briefing.ts` 与 `home-page.tsx`。
3. **系统层强制，不靠 Prompt 自觉**：预算超限、禁止项、Outbox 拦截全部挂载在宿主 `AgentTurnPolicy`（`beforeModelRequest` / `beforeToolCall`）边界执行。
4. **先修主动去重，再加早晚交付**：按 [主动体验产品审查](./proactivity-product-overlap-audit-2026-11-24.md) 先收敛 Personal 与 Proactive Hub 重复触达与共享打扰额度，防止晨间交付包二次打扰。

---

## 2. 模块一：过夜委托单（Contract + 模板 + 分流）

### 2.1 数据模型扩展（向后兼容，零表结构破坏）

`TaskContractDefinition` 已持久化在契约 JSON 中，`tasks` 表已有 `due_at`（见 [`src/tasks/task-repository.ts`](../../src/tasks/task-repository.ts)）。在 [`src/tasks/task-contract-definition.ts`](../../src/tasks/task-contract-definition.ts) 做可选字段扩展：

```typescript
export type TaskExecutionMode = 'standard' | 'overnight';
export type TaskRiskTier = 'low' | 'medium' | 'high';

export interface TaskBudgetSpec {
  maxDurationMs?: number;       // 默认过夜 4h（14_400_000），可按模板覆盖
  maxTotalTokens?: number;      // 如 800_000
  maxCostMicrousd?: number;     // 微美元，与 ai_usage_events 单位一致，如 3_000_000 ($3)
  maxToolCalls?: number;        // 如 180
  handoffRatio?: number;        // 默认 0.8，触发阶段成果交稿
}

export interface TaskPermissionScope {
  readablePaths?: string[];     // 允许读取的本地目录/项目
  writablePaths?: string[];     // 允许写入的本地路径（默认仅任务产物目录）
  allowedDomains?: string[];    // 允许联网/浏览器的域名白名单（空=按系统策略）
  outboxPolicy?: 'stage_all_external' | 'confirm_high_impact';
}

export type TaskForbiddenAction =
  | 'send_message'
  | 'send_email'
  | 'write_external_doc'
  | 'git_push'
  | 'delete_files'
  | 'payment';

export interface TaskContractDefinition {
  // 既有字段保持不变
  acceptancePolicy?: 'verified_auto' | 'manual';
  objective: string;
  expectedOutputs: string[];
  acceptanceCriteria: string[];
  constraints: string[];
  approvalRequired: string[];
  assumptions: string[];
  risks: string[];
  requiredCapabilities?: ExecutionCapability[];
  capabilityPlanning?: 'complete' | 'unavailable';

  // 新增结构化委托单字段（全部可选，旧数据零迁移成本）
  executionMode?: TaskExecutionMode;
  riskTier?: TaskRiskTier;
  templateId?: string;
  budget?: TaskBudgetSpec;
  scope?: TaskPermissionScope;
  forbidden?: TaskForbiddenAction[];
}
```

截止时间直接复用 `tasks.due_at`：用户口述“明早 8:30 前给我”时直接写入 `tasks.due_at`，并在委托单卡展示及作为硬截止上界 `min(startedAt + budget.maxDurationMs, task.dueAt)`。

### 2.2 零 LLM 快路径 vs. 过夜委托起草分流

| 任务类型 | 契约规划器 | 验收标准来源 | 默认 `acceptancePolicy` | 默认 `outboxPolicy` |
| --- | --- | --- | --- | --- |
| 日常短任务（`standard`） | 保持 [`DeterministicTaskContractPlanner`](../../src/tasks/task-contract-planner.ts)（零 LLM） | 既有默认契约 | `verified_auto` | 保持既有审批策略 |
| 过夜/长时程任务（`overnight`） | 新增 `OvernightContractDrafter`（1 次低延迟结构化调用 + 模板约束） | 3–5 条可核验标准（至少 1 条含数字/文件/来源），人确认后落盘 | 中/高风险默认 `manual`（进晨间交付包验收） | `stage_all_external`（外部写全部进 Outbox） |

### 2.3 首版 5 份内置狗粮模板（`src/tasks/overnight-templates.ts`）

先做内部最高频的 5 份静态模板（预填默认预算、禁止项、验收清单骨架）：

1. `research_brief`（**首推试点**）：资料整理成报告 / 调研简报（默认预算 \$2 / 500k tokens / 2h，只读 + 写产物报告，验收必含“带来源链接的结论摘要 + 结构化对比表 + 缺口说明”）。
2. `weekly_digest`：项目/团队周报汇总。
3. `competitor_scan`：竞品动态与发布追踪。
4. `data_synthesis`：多份 CSV / Markdown / 日志数据汇总分析。
5. `code_audit`：只读代码审查/迁移评估报告（禁写仓库与 `git_push`）。

---

## 3. 模块二：任务级预算治理与本机过夜韧性

### 3.1 直接基于 `ai_usage_events` 建立成本基线（零空跑周期）

[`src/storage/sqlite/ai-usage-repository.ts`](../../src/storage/sqlite/ai-usage-repository.ts) 已记录每次物理模型调用的 `conversation_id`、`run_id`、`total_tokens`、`estimated_cost_microusd` 与 `duration_ms`（见 [AI 调用可见性与费用账本](./ai-usage-ledger-technical-design.md)）。

1. **新增单任务聚合查询**：在 `src/storage/sqlite/ai-usage-repository.ts` 新增 `summarizeAiUsageByRunIds(runIds, conversationIds)`，按 `run_id IN (...) OR conversation_id = ?` 并以 `ai_usage_events.id` 去重汇总 `{ totalTokens, estimatedCostMicrousd, unknownCostCalls, calls, durationMs }`，确保主执行、子智能体与自动修补的真实开销都计入同一笔任务预算。
2. **扩展北极星指标**：在 [`src/tasks/task-value-metrics-service.ts`](../../src/tasks/task-value-metrics-service.ts) 联表 `ai_usage_events` 输出：
   - `avgCostMicrousdPerDelivery`（单次交付平均成本）
   - `avgReviewLatencyMs`（产物就绪到用户关闭/打回的耗时）
   - `firstPassAcceptanceRate`（无 `needs_correction` 且一次关闭的比例）

### 3.2 `TaskBudgetPolicy`：把 80% / 100% 停机语义提升到 TaskRun 级

复用 [`src/agent/orchestration/delegation-budget.ts`](../../src/agent/orchestration/delegation-budget.ts) 的状态机语义，新增 `src/tasks/task-budget-policy.ts` 实现 `AgentTurnPolicy` 包装器，在 [`AgentManager.createAgentTurnPolicy`](../../src/agent/agent-manager.ts) 中为关联 `taskRunId` 的会话挂载：

```mermaid
stateDiagram-v2
  [*] --> Running: 启动 TaskRun（加载 ai_usage_events 历史已消耗水位）
  Running --> HandoffWarned: 任一维度 >= 80%\n（时间 / Token / 金额 / 工具调用 / 截止前 15m）
  HandoffWarned --> CompletedPartial: 注入 1 次 tool-free 收口提示\n产出阶段性交付包 + 未完成清单
  Running --> HardStopped: 任一维度 >= 100%\n或超过 task.dueAt
  HandoffWarned --> HardStopped: 尝试继续调用工具或再次请求模型
  CompletedPartial --> WaitingContinue: 状态置为 needs_user\n（早上提示“预算已用 80%，是否追加继续？”）
  HardStopped --> WaitingContinue: 强制终止并保留已产出证据
```

**关键实现细节**：
- **无单价模型兜底**：当模型 `costSource === 'unknown'` 时，金额上限不可评估，自动按 `maxTotalTokens` + `maxDurationMs` + `maxToolCalls` 兜底，并在交付包明确标出“费用估算不可用（按 Token 上限兜底）”。
- **跨重启累计**：进程重启续跑时从 `ai_usage_events` 读取该任务历史已消耗作为初始水位，防止重启后预算归零。
- **实时可见**：在 `afterToolCall` / model finish 将最新 `{ spentTokens, spentCostMicrousd, elapsedMs, toolCalls, pct }` 写入 `task-live-activity.ts`，首页和移动端实时展示消耗进度。

### 3.3 本机防睡眠与过夜断点加固（基于 `TaskRunDispatcher`）

[`src/tasks/task-run-dispatcher.ts`](../../src/tasks/task-run-dispatcher.ts) 已有 60s 租约、15s 心跳、`reconcileExpiredRuns()` 进程重启续跑和未确认副作用防重放。围绕“本机天天用”需补 4 点：

1. **本机任务级防睡眠保活**：当存在活跃 `overnight` TaskRun 时，Electron 桌面端自动持有 `powerSaveBlocker.start('prevent-app-suspension')`（CLI/独立 Gateway 在 macOS 上可选启用受控 `caffeinate -i` 子进程并在任务结束后立即释放），任务全部结束或被暂停时释放保活，不长期阻断日常睡眠。
2. **睡眠唤醒后的租约容错**：macOS 强制合盖唤醒后系统时钟跳变，需在 `reconcileExpiredRuns()` 中结合 `owner_boot_id` 与内存 `#activeRunIds` 区分“同进程唤醒恢复”与“进程已死”，网络恢复后做 10s 指数退避续连，不误判失败。
3. **动态截止替代固定 4h 超时**：[`src/tasks/task-run-coordinator.ts`](../../src/tasks/task-run-coordinator.ts) 的 `timeoutAt` 改为 `Math.min(now + (budget.maxDurationMs ?? 4 * 3_600_000), task.dueAt ?? Infinity)`。
4. **显式阶段检查点**：每完成一个 `update_plan` 里程碑或调用 `research_checkpoint`，向 `task_collaboration` 写入结构化 `checkpoint` 条目；重启续跑与 80% 预算收口直接基于最新检查点续做或汇总。

---

## 4. 模块三：统一 Task Outbox 首版（存草稿 + 返回合成结果继续跑）

### 4.1 宿主 `beforeToolCall` 拦截机制

复用权威副作用分类器 [`classifyToolSideEffect`](../../src/agent/orchestration/tool-side-effect.ts)（`read_only` / `idempotent` / `reconcilable` / `irreversible`），新增 `src/tasks/task-outbox-guard.ts` 与 `TaskBudgetPolicy` 组合挂载在 `AgentTurnPolicy.beforeToolCall`：

1. **生效范围**：`executionMode === 'overnight'` 或 `scope.outboxPolicy === 'stage_all_external'`。
2. **四类放行 / 拦截决策**：
   - `read_only` 工具（检索、读文件、网页抓取、搜索、记忆读取）→ **直接放行**。
   - 工作区内 `reconcilable` 写入（写任务产物目录、`publish_artifacts`、`publish_task_result`）→ **校验在 `scope.writablePaths` 内放行**；越界路径直接拒绝。
   - 命中 `contract.forbidden` 明确禁止项 → **硬拒绝**（不进 Outbox 也不执行），返回明确原因。
   - **三类首版 Outbox 拦截动作**：
     1. **发消息**：渠道发送工具（Telegram / Weixin / IM 等）
     2. **发邮件**：邮箱发送 / 回复 / 转发工具
     3. **写外部文档 / 外部提交**：外部 SaaS 文档写入、PR/Issue 创建与评论、带外部写副作用的 MCP 工具、`browser` 表单提交与文件上传（收敛 [`src/browser/browser-approval.ts`](../../src/browser/browser-approval.ts)）
3. **存草稿 + 返回合成结果（已确认）**：
   - 拦截到上述外部写动作时，将工具名、完整参数、人类可读草稿预览、目标摘要、Agent 理由、幂等键写入 `task_outbox_items`（状态 `pending`）。
   - 向模型返回一条**结构化合成工具结果**（而非阻断整条 Run）：
     ```json
     {
       "staged": true,
       "outboxId": "outbox_xxx",
       "status": "pending_morning_approval",
       "message": "External action staged in Task Outbox for user review. Do not retry or send via another tool; continue remaining read-only research and draft deliverables."
     }
     ```
   - 模型收到明确回执后继续完成剩余调研、报告撰写与其他草稿准备，整晚任务不中断。

### 4.2 SQLite Schema 迁移（`313_task_outbox_and_budget_index.sql`）

当前 schema 版本为 `312`（[`src/storage/sqlite/schema.ts`](../../src/storage/sqlite/schema.ts)），新增 `313` 迁移并同步更新 `schema.sql` 及升级链测试：

```sql
CREATE TABLE IF NOT EXISTS task_outbox_items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_run_id TEXT NOT NULL,
  conversation_id TEXT,
  category TEXT NOT NULL CHECK (category IN ('message', 'email', 'external_doc', 'browser_action', 'other')),
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  target_summary TEXT NOT NULL,
  draft_preview TEXT NOT NULL,
  rationale TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'executing', 'executed', 'failed', 'discarded')),
  edited_args_json TEXT,
  decision_note TEXT,
  execution_result_json TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  executed_at INTEGER,
  FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_outbox_task_status
  ON task_outbox_items(task_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_outbox_status_created
  ON task_outbox_items(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_run
  ON ai_usage_events(run_id, started_at DESC);
```

### 4.3 早上原子放行与审计（`TaskOutboxService`）

- 支持单条放行（含 `editedArgs` 改草稿后执行）、单条丢弃、以及批量放行/丢弃。
- 通过 SQLite 原子事务 `UPDATE task_outbox_items SET status = 'executing' WHERE id = ? AND status = 'pending'` 抢占执行权，防止多端重复点击导致重复发邮件/发消息。
- 放行/修改/丢弃操作均写入 `task_collaboration` 时间线，形成可审计闭环。

---

## 5. 模块四：晨间交付包 + 傍晚委托入口 + 主动去重

### 5.1 前置修补：Personal 与 Proactive Hub 统一去重

承接 [主动体验产品审查](./proactivity-product-overlap-audit-2026-11-24.md)：
1. 为同一任务结果版本生成统一 `dedupeKey`（`delivery:<taskId>:<resultVersion>`）记录在 `DurableState`，晨间交付包已展示或推送过的版本，Personal 不再二次推送。
2. 统一两处入口的每日主动触达计数与“就地停止/暂停”语义。

### 5.2 扩展 `daily-briefing.ts` 早晚双窗口

在 [`src/proactive-hub/daily-briefing.ts`](../../src/proactive-hub/daily-briefing.ts) 中：
- `DailyBriefingSectionKindSchema` 扩展为 `['completed', 'delegatable', 'schedule', 'attention', 'signals', 'recommended']`（`sections` 上限由 `max(4)` 提到 `max(5)`）。
- **晨间窗口（`morning`，默认 08:30）**：置顶新增 **`completed` 分区（“昨晚交付包”）**，汇总过去 18h 完成或预算 80% 交阶段稿的过夜任务，每项展示：一句话结论、逐条验收自检通过数、实际耗时与费用、待放行 Outbox 条数，以及一页交付包直达入口。
- **傍晚窗口（`evening`，默认 17:30）**：置顶新增 **`delegatable` 分区（“今晚可交出去的事”）**，从当日日历后续、项目活跃任务与未闭环对话线索中精选 1–3 条并绑定推荐模板与预估预算；点击或语音确认后生成委托单草稿，确认关键边界即可开跑。

### 5.3 首页与渠道投影（复用 `home-page.tsx`，零新顶层页面）

- 在 [`src/tasks/home-query-service.ts`](../../src/tasks/home-query-service.ts) 的 `GET /api/home` 投影中新增：
  - `overnightDeliveries`（24h 内过夜交付包摘要，含成本、验收条数、`pendingOutboxCount`）
  - `pendingOutbox`（全局待放行 Outbox 列表，最多 20 条）
  - `eveningCandidates`（傍晚窗口推荐委托项）
- Web 端 [`web/src/pages/home-page.tsx`](../../web/src/pages/home-page.tsx) 按时段自适应呈现：
  - **早间（06:00–12:00）且有交付/Outbox**：首屏置顶「今日交付包」+「待放行 Outbox 批量操作条」，点开交付包使用固定尺寸弹窗（`h-[min(...)]`、`overflow-hidden` + 内部滚动区，骨架屏加载）。
  - **傍晚（16:30–22:00）**：展示轻量「交出今晚的 1–3 件事」卡片，直接复用 `useRealtimeVoice` 语音确认。
- 聊天渠道（Telegram / 微信等）：只推 5 行精简摘要与“放行 / 打回 / 查看详情”动作，细节回首页。

---

## 6. Gateway API 与懒加载路由注册

所有新增鉴权路由必须同步注册到 [`src/gateway/hono/routes/lazy-bundles.ts`](../../src/gateway/hono/routes/lazy-bundles.ts) 并在 `src/gateway/hono/routes/__tests__/lazy-bundles.test.ts` 补齐正反例匹配断言：

| Method & Path | 归属 Lazy Bundle | 说明 |
| --- | --- | --- |
| `POST /api/tasks/overnight-draft` | `task-overnight`（置于通用 `/api/tasks` 前） | 自然语言/语音 + 模板生成过夜委托单草稿 |
| `POST /api/tasks/overnight-start` | `task-overnight` | 确认草稿并入队执行 |
| `GET /api/tasks/:taskId/delivery-pack` | `tasks` | 获取单任务一页交付包（结论、逐条验收、证据、成本、Outbox） |
| `GET /api/outbox` | `task-outbox`（`prefixPaths('/api/outbox')`） | 查询全局待放行 / 历史 Outbox |
| `POST /api/outbox/:id/approve` | `task-outbox` | 单条放行（支持 `editedArgs`）并原子执行 |
| `POST /api/outbox/:id/discard` | `task-outbox` | 单条丢弃并记录理由 |
| `POST /api/outbox/batch-decide` | `task-outbox` | 早上批量放行或丢弃 |

---

## 7. 三周实施排期与狗粮放行标准

### 第 1 周：契约 + 成本基线 + 预算保护 + 本机韧性
- [ ] `TaskContractDefinition` 扩展 + 5 份内置模板 + `OvernightContractDrafter`（轻任务保持零 LLM）。
- [ ] SQLite `313` 迁移（`task_outbox_items` + `idx_ai_usage_events_run`）+ 全升级链测试。
- [ ] `ai-usage-repository.ts` 单任务聚合 + `TaskValueMetricsService` 成本与一次通过率指标。
- [ ] `TaskBudgetPolicy` 接入 `AgentManager.createAgentTurnPolicy`（80% 交阶段稿 / 100% 硬停机 + 跨重启累计）。
- [ ] Electron / macOS 本机防睡眠保活 + 实测 1 个 2h 调研任务的合盖/重启/断网并修补 `TaskRunDispatcher` 断点。

### 第 2 周：Task Outbox + API + 主动去重
- [ ] 实现 `TaskOutboxGuard`（三类外部写入拦截、落盘并返回合成结果不卡死任务）与 `TaskOutboxService`（原子幂等执行）。
- [ ] 注册全部 Gateway 路由、`lazy-bundles.ts` 匹配与鉴权 HTTP 集成测试。
- [ ] 补齐 Personal 与 Proactive Hub 去重键及统一停止语义。

### 第 3 周：早晚入口 + 交付包 UI + 启动 2 周内部狗粮
- [ ] 扩展 `daily-briefing.ts`（`completed` / `delegatable` 分区）与 `home-query-service.ts` 投影。
- [ ] Web `home-page.tsx` 完成晨间交付包卡片、固定尺寸交付包详情弹窗、Outbox 批量放行条与傍晚语音委托入口。
- [ ] 内部 3–5 位成员启动 **2 周「调研简报 / 资料整理」日常狗粮试用**。

### 2 周狗粮复盘标准

| 维度 | 达标条件 |
| --- | --- |
| **安全零事故** | 过夜模式下 0 次未经放行的外部发送/写入；0 次“自动关闭但结论错误”的漏检事故。 |
| **预算可控** | 100% 过夜任务可见真实花费；触发 80% 预警的任务稳定产出阶段性成果而非白跑或失控烧钱。 |
| **省力体感** | 傍晚从开口到开跑 ≤ 1 分钟；早上单份调研简报验收耗时明显低于“对话来回追问 + 手动核对”基线。 |
| **本机韧性** | 防睡眠正常生效；意外合盖唤醒或 Gateway 重启后可续跑，且不重复触发已暂存或已执行的外部动作。 |
