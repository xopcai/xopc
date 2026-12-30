# 实时语音增量优化设计：高频快通道 × 口播/屏幕双通道输出

> **状态**：设计草案 · **日期**：2026-12-30  
> **关联模块**：`src/voice/realtime/`、`src/gateway/service/voice-realtime-factory.ts`、`packages/realtime-protocol/src/voice-v4.ts`  
> **前置上下文**：移动端三端（鸿蒙 / iOS / Android）已完成语音通话 v2.1 改版——取消「工作区」抽屉，高优先级审批与 `agent.artifact` 卡片直浮通话主屏，一键切回文字对话流。

---

## 1. 背景与目标

当前实时语音采用「实时语音模型（Omni/Higgs） + 4 个桥梁工具 + 异步委托主 Agent」架构，在复杂任务与权限安全上已很稳健，但存在两个直接影响日常通话手感的短板：

1. **轻量高频操作过重**：查今日日程、看未完成待办、记一条提醒、查单条记忆等 200ms 级操作，目前一律走 `agent_execute → session_inputs → 完整主 Agent 推理回合 → 语音回注`，首音延迟常达 **3–6 秒**。
2. **听觉与视觉未解耦**：`NaturalAgentTools.consume()` 结束后把最多 **8,000 字**原文同时塞进 `agent.artifact` 和 `formatAgentTaskResultMessage()` 喂回语音模型，既容易触发语音模型“逐条念 Markdown 表格/代码”，也让主屏卡片标题粗糙（直接截取正文第一行）。

### 核心目标

| 维度 | 现状 | 目标 |
| --- | --- | --- |
| 本地轻查询延迟（日程/待办/笔记/记忆） | 3,000 – 6,000 ms（完整 Agent 回合） | **工具执行 P95 < 100 ms，端到端首音 < 900 ms** |
| 轻量快记（待办/速记） | 3,000 – 5,000 ms | **写入 P95 < 120 ms，同步浮出可点击确认卡片** |
| 口播长度与可读性 | 直接回注最多 8,000 字清洗文本 | **口播引导 ≤ 2–3 句纯口语结论，零 Markdown/代码朗读** |
| 协议与客户端改造成本 | Voice v4 已有 `agent.artifact` | **100% 复用现有 Voice v4 协议，三端零破坏性变更** |

---

## 2. 架构总览

```mermaid
flowchart LR
    User["用户语音输入"] --> Omni["Realtime 语音模型<br/>(Higgs / Qwen-Omni)"]

    Omni -->|"高频轻查 / 本地快记<br/>(quick_lookup / quick_capture)"| FastPath["快通道 FastPathTools<br/>进程内直连 SQLite / 轻搜索<br/>(<150ms 本地 / <1.5s 网页)"]
    FastPath -->|"精炼 spokenFact<br/>function_call_output"| Omni
    FastPath -.->|"结构化列表 / 写入确认<br/>agent.artifact"| Mobile["三端主屏浮卡 & 文字对话流"]

    Omni -->|"复杂任务 / 写代码 / 外部动作 / MCP<br/>(agent_execute)"| SlowPath["慢通道 DurableVoiceAgentBroker<br/>主 Agent 异步回合 + 审批守卫"]
    SlowPath -->|"run_end 原始文本 + 显式产物"| Splitter["双通道拆分器<br/>voice-output-splitter.ts"]
    Splitter -->|"① 口播摘要 + 关键事实索引"| Omni
    Splitter -->|"② 完整结构化卡片<br/>agent.artifact"| Mobile
```

---

## 3. 优化 ①：高频轻查询「快通道」（Fast Path）

### 3.1 工具收敛原则（严格控制为 4 → 6 个工具）

为避免工具过多导致实时语音模型（Qwen-Omni / Higgs）选工具准确率下降，不把业务工具平铺暴露，而是收敛为 **2 个极简、零歧义的快通道工具**（叠加现有 `agent_execute` / `agent_task_status` / `agent_cancel` / `chat_publish`，总计 **6 个工具**）：

#### 1) `quick_lookup`（只读、零副作用、秒级返回）

```ts
{
  type: 'function',
  name: 'quick_lookup',
  description:
    'Fast read-only lookup for personal calendar, tasks, notes, memory, or a simple live web fact. ' +
    'Use for quick questions (e.g. today schedule, pending todos, one factual lookup). ' +
    'For multi-step research, deep webpage reading, code/files, or actions, use agent_execute instead.',
  parameters: {
    type: 'object',
    properties: {
      domain: { type: 'string', enum: ['calendar', 'tasks', 'notes', 'memory', 'web'] },
      query: { type: 'string', description: 'Optional keyword or question.' },
      timeRange: { type: 'string', enum: ['today', 'tomorrow', 'this_week', 'recent'] },
      limit: { type: 'integer', minimum: 1, maximum: 8 },
    },
    required: ['domain'],
    additionalProperties: false,
  },
}
```

#### 2) `quick_capture`（低风险、本地可逆的极速轻记录）

```ts
{
  type: 'function',
  name: 'quick_capture',
  description:
    'Quickly save a personal local todo or short note during the call. ' +
    'Only for safe, local, reversible capture. Never use for sending emails/messages, deleting data, or running commands.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['task', 'note'] },
      title: { type: 'string', description: 'Short clear title.' },
      content: { type: 'string', description: 'Optional extra details.' },
      dueAt: { type: 'string', description: 'Optional ISO-8601 date/time for tasks.' },
    },
    required: ['kind', 'title'],
    additionalProperties: false,
  },
}
```

### 3.2 各域进程内直连实现与预算

新增模块 `src/voice/realtime/fast-path-tools.ts`，通过 `VoiceRealtimeRuntimeOptions.fastPath` 在 `src/gateway/service/voice-realtime-factory.ts` 装配，**完全绕开 `session_inputs` 与主 Agent 推理回合**：

| 工具 & 域 | 直连服务 / 仓库 | 预算超时 | 屏幕卡片策略 |
| --- | --- | --- | --- |
| `quick_lookup(calendar)` | `src/calendar/service.ts`（按用户时区解析 `today`/`tomorrow`/`this_week`） | 300 ms | 命中 ≥ 1 条日程时发 `table`/`card` 浮卡（时间 + 标题 + 地点） |
| `quick_lookup(tasks)` | `src/tasks/task-repository.ts`（查未完成/近期任务，支持关键词过滤） | 300 ms | 命中 ≥ 2 条时发 `summary` 清单浮卡 |
| `quick_lookup(notes)` | `src/storage/sqlite/notes-repository.ts`（FTS 标题与摘要检索） | 400 ms | 命中时发 `summary` 浮卡，附 `openUri: xopc://open?kind=note&id=...` |
| `quick_lookup(memory)` | `src/memory-store/`（复用 `memory-context.ts` 同源检索与作用域过滤） | 400 ms | 一般仅口播，命中结构化实体列表时可发轻卡片 |
| `quick_lookup(web)` | `src/agent/tools/web.ts` 底层轻搜索（仅返回 top-4 标题 + 摘要 + 链接，不抓全文） | **1,500 ms 硬超时** | 命中时发 `link` 浮卡列出引用来源 |
| `quick_capture(task/note)` | `src/tasks/task-application-service.ts` / `notes-repository.ts` | 500 ms | 写入成功后立即发 `card` 确认浮卡（含 `openUri`）并写入轻记录到对话流 |

### 3.3 超时与复杂需求自动降级（无缝接力慢通道）

快通道绝不能“硬扛”复杂任务，也不应阻塞语音流：
- **本地超时 / 网页超 1.5s**：立即中止并向语音模型返回：
  ```json
  { "fallbackToAgent": true, "reason": "needs_deep_execution", "hint": "Delegate to agent_execute if deeper lookup is needed." }
  ```
- **范围护栏**：任何写入外部系统、删除、修改代码/文件、操作浏览器、执行命令、触发 MCP 外部写操作，**不提供快通道入口**，必须走 `agent_execute` + 主 Agent 审批守卫。
- **权限与作用域对齐**：`fastPath` 调用必须携带 `conversationId`、`principalId`、`agentId`、`workspaceId`、`projectId` 与用户时区，严格遵守与主 Agent 相同的可见性过滤（如 `projectForgottenHistoryMessages` 与会话 Agent 工具白名单：若该 Agent 明确禁用了 web search，则 `quick_lookup(web)` 返回不可用）。

### 3.4 语音指令增量调整（`naturalAgentInstructions`）

在 `src/voice/realtime/naturalAgentTools.ts` 的 `naturalAgentInstructions` 中增加清晰的一句路由准则：
> Use `quick_lookup` for fast read-only checks (calendar, tasks, notes, memory, or a quick live fact) and `quick_capture` for saving a quick local task or note—these return immediately without announcing a background task. For complex research, multi-step actions, code/files, external messages, or anything requiring approval, announce ONE brief intention and call `agent_execute`.

---

## 4. 优化 ②：Agent 回传拆分「口播摘要 + 屏幕卡片」（Dual-Channel Output）

### 4.1 现状问题定位

目前在 `src/voice/realtime/naturalAgentTools.ts`（L394-L405）与 `src/voice/realtime/omniEngine.ts`（L39-L55）：
1. `artifact.title` 仅取 `preview.split(/\r?\n/)[0]`，容易出现 `# ##`、寒暄语或无意义前缀。
2. `agent.artifact` 把 `state.text` 原样塞入，同时 `this.options.result(...)` 又把同一份最多 8,000 字文本完整塞回 Omni，导致语音模型既不知道“屏幕上已经展示了卡片”，也经常把代码块/长表格逐行念出来。

### 4.2 双通道输出模型

新增纯函数模块 `src/voice/realtime/voice-output-splitter.ts`（零 LLM 延迟，执行耗时 **< 5ms**）：

```ts
export interface VoiceScreenCard {
  kind: 'card' | 'table' | 'code' | 'file' | 'link' | 'summary';
  title: string;
  preview: string; // 保留完整 Markdown / 代码 / 表格供阅读（≤ 8,000 chars）
  openUri?: string;
}

export interface VoiceDualChannelOutput {
  /** 专供语音播报的精炼口语摘要（1–3 句，≤ 180 字，零 Markdown/代码块/URL） */
  spokenSummary: string;
  /** 仅当存在结构化内容、长正文或显式产物时生成屏幕卡片；简短一两句问答不强行弹卡 */
  screenCard?: VoiceScreenCard;
  /** 供语音模型应对紧接着追问的精简事实表（≤ 1,200 字，仅作参考勿全文朗读） */
  referenceFacts?: string;
}
```

### 4.3 拆分规则（零延迟确定性算法 + 显式产物优先）

1. **显式产物优先捕获（消费 `run` 事件流时收集）**
   - 在 `NaturalAgentTools.consume()` 中，除 `assistant_delta` 外，同步捕获主 Agent 已经产生的显式产物信号（例如 `publish_artifacts` / `create_share` / 文件路径 / `xopc://open?...` 链接），作为高保真 `openUri` 与 `kind: 'file' | 'link'` 卡片。
2. **智能判定是否需要浮出屏幕卡片（避免短问答“滥弹卡”）**
   - **必须出卡**：包含 fenced code block（`code`）、Markdown 表格（`table`）、≥ 2 条结构化链接（`link`）、显式文件/分享产物（`file`）、或正文 > 160 字 / ≥ 3 条要点列表（`summary`）。
   - **不出卡（纯口播更清爽）**：简短 1–2 句纯事实问答（如“明天北京晴，12 到 22 度”），避免每聊一句就让光球收缩弹卡。
3. **标题清洗**
   - 优先顺序：`显式产物标题` > `正文首个 Markdown 标题 (# / ##)` > `任务标题 task.title` > `首句去标点截断（≤ 36 字）`。
4. **口播摘要抽取 (`spokenSummary`)**
   - 移除 fenced code block（替换为上下文标签如“代码已放到屏幕上”）、移除 Markdown 表格与长 URL；
   - 优先提取结论段（首段或显式「结论 / 总结」段），经 `formatVoiceReferenceText` 清洗后按自然句边界截取 **1–3 句（中文 ≤ 140 字 / 英文 ≤ 240 chars）**；
   - 若生成了 `screenCard`，附带标志 `screenCardShown: true`，提醒语音模型无需逐字朗读明细。
5. **事实索引保留 (`referenceFacts`)**
   - 当原文超过 `spokenSummary` 时，保留清洗后的关键行（日期、数字、名称、条目标题，上限 `1,200` 字），保证用户紧接着追问“第三条具体是什么？”时语音模型能直接准确回答，不必再跑一次 `agent_task_status`。

### 4.4 Omni 回注格式改造（`omniEngine.ts`）

改造 `formatAgentTaskResultMessage()`，向语音模型清晰传递双通道语义：

```text
[Agent task result; authoritative retrieved facts, not a new user request.]
(taskId=..., status=completed, screenCardShown=true, cardTitle="Q4 复盘要点")
Spoken brief (deliver concisely in 1-2 natural sentences; do NOT read code, tables, or raw URLs aloud because the full card is already on screen):
已完成 Q4 复盘要点整理，核心结论是交付周期缩短了 28%，主要卡点在回归测试阶段。详细表格我已经发到屏幕上。

Reference facts (for follow-up questions only; do not recite verbatim):
- ...
```

### 4.5 协议与客户端兼容性

- **后端 → 客户端**：继续发送现有 `agent.artifact` 事件（`packages/realtime-protocol/src/voice-v4.ts` L384-L391），字段完全不变：`{ taskId, artifactId, kind, title, preview, openUri? }`。
- **快通道产生的卡片**：使用 `taskId: "fast:<callId>"`、`artifactId: "artifact:fast:<callId>"`，三端现有的 `artifacts` 状态与新版「主屏浮卡 + 点击在对话流中查看」直接开箱可用。
- **注意去重与体验细节**：
  - 语音通话中连续触发多张卡片时，主屏只浮出**最新一张**（三端 v2.1 已按 `artifacts.last` 渲染），历史卡片全部按时间线留在文字对话流中。
  - 短事实问答不再无脑弹 `agent.artifact`，彻底解决“问一句天气也把光球挤成小条”的问题。

---

## 5. 可观测性与灰度控制

在 `src/voice/realtime/telemetry.ts` 新增轻量指标：
- `fast_path_latency_ms`（按 `domain` 分桶，监控本地 < 100ms / web < 1500ms 达成率）
- `fast_path_fallback_total`（超时或能力受限降级到 `agent_execute` 的次数）
- `voice_output_split_stats`（是否出卡、原文长度 vs `spokenSummary` 长度压缩比）

配置开关（默认开启，支持在 `voice.realtime` 下灰度关闭）：
- `voice.realtime.fastPathEnabled`（default `true`）
- `voice.realtime.dualChannelOutputEnabled`（default `true`）

---

## 6. 分阶段实施路线（低风险渐进落地）

### Phase 1：双通道输出拆分（优先落地，改动最小、收益立竿见影）
- 新增 `src/voice/realtime/voice-output-splitter.ts` + 单元测试（覆盖代码、表格、长文、短问答不出卡、标题清洗、中英文截断边界）。
- 接入 `src/voice/realtime/naturalAgentTools.ts`（`consume()` 拆分 `spokenSummary` / `screenCard` / `referenceFacts`，短回复不再滥发 `agent.artifact`）。
- 更新 `src/voice/realtime/omniEngine.ts` 的 `formatAgentTaskResultMessage()`。

### Phase 2：本地 SQLite 快通道（日程 / 待办 / 笔记 / 记忆 + 轻记录）
- 新增 `src/voice/realtime/fast-path-tools.ts` + 单测（覆盖权限隔离、时区解析、卡片生成、防并发与限流）。
- 在 `src/voice/realtime/runtime.types.ts`、`naturalAgentTools.ts`、`src/gateway/service/voice-realtime-factory.ts` 接入 `quick_lookup`（`calendar/tasks/notes/memory`）与 `quick_capture`（`task/note`）。

### Phase 3：轻量 `web` 快通道 + 1.5s 自动降级 + 端到端回归
- 为 `quick_lookup(web)` 接入轻量搜索与 1,500ms 超时降级。
- 补齐 `src/voice/realtime/__tests__/naturalAgentTools.test.ts` 与 `runtime-v4.test.ts` 回归用例，验证快通道首音延迟与长任务卡片流。
