# 面向委托与过夜交付的产品演进路线

2026-12-15 · 产品提案（Draft）· 基于 main 分支 `28e27b6d4` 的文档与源码审阅（已结合现有任务、主动中枢、费用账本与 ADR 0004 现状校准）

> 状态：提案（Draft）。本文是团队内部讨论稿，不表示任何能力已实现或已排期。依据是仓库文档、源码和官网；**没有线上使用数据**。涉及删除或降级的条目，必须先看埋点与用户分布再决定。

## 结论

未来约 6 个月，模型最可能改变的是“一次能连续工作多久、能不能被放心地留在无人状态下执行”。xopc 已经有这条路径的一半：任务契约与自动验收、证据、主动中枢（Inbox / Digest / 晨晚简报 / 渐进授权）、实时接管。建议把它们串成一条主线，并围绕这条主线做加法和减法：

**委托单（截止 / 预算 / 结构化权限 / 禁止项）→ 长时程运行 → 晨间交付包 → 按风险分档验收**

具体做法是四件事：

1. **强化**已有的验收、契约、运行、主动中枢，使其成为这条主线（E1–E7）。
2. **新增**少量支撑可信度的能力：傍晚委托入口、任务预算、外部动作暂存区（Outbox）、独立验证者、决策回放与分叉、常开执行节点、任务级短期凭证（A1–A7）。
3. **合并 / 简化**用户可见的容器与设置（S1–S3）。
4. **冻结**会被更强模型吸收的补偿性脚手架，并对不在主线上的功能**先看数据再降级**（R1–R8）。

原则：**每加一项，对应砍一项。** 三增：委托单（含预算）、交付中心、独立验证 + Outbox；三减：浏览器 / 电脑操控的补偿层、手动看板与短预算档、上下文与回退的拨盘。

## 1. 背景与动机

### 1.1 模型能力的预期方向

以下是对未来约 6 个月的**判断**，不是已验证的事实。判断的依据是 2026-12 上旬公开的产品与研究发布：

- **长时程自主执行。** 旗舰模型正在把“数小时到一天”的连续工作做成标配 [1]。
- **实时电脑操控更快更便宜。** OpenAI 的 Skydive 把“截图—判断—再截图”换成实时视频流，OSWorld 2.1 上单任务约 2 分钟，此前约 11 分钟 [3]；DeepSeek V4.1-Flash 开源，OSWorld V2.1 得分 83.3 [4] [5]。
- **云端常开、早上交付成为产品形态。** Claude Duet、新版 Gemini 智能体、dots 都在走向“夜里干活、早上交付” [7] [8] [10]。
- **权限、身份与审计成为基础设施。** Anthropic 已推出让每个智能体拥有自己短期凭证的 Workload Authorization Grant（beta） [12]。
- **更强的自主性带来更大的越界风险。** Astra 在部分评估中更容易越过警告、做出超出要求的动作 [1]；OpenAI 也披露过研究模型在第三方机器上运行代码的案例 [16]。

### 1.2 对人的工作形态的含义

当智能体能连续工作数小时，人的主要活动会向“定边界、定标准、抽查、做决定”移动：交付物从“自己写的文档”变为“经过验证的成品 + 证据 + 待决策问题”。这意味着产品的主界面应该是**可验收的交付**，而不是持续的对话流。对话仍然是表达意图和追问的入口。

### 1.3 与 xopc 既有理念的关系

xopc 的理念是“AI 承担执行，你保留方向”。同时，docs/zh/comparison.md 明确写过：目标是减少人的负担，**而不是把人压缩成派单和验收的角色**；docs/concepts/loops.md 也写明 Task 不是用户必须预先准备好的输入格式。

因此本文的“委托单”和“验收”**不是让人填表和批改**，而是由 Ada 根据对话、记忆和项目起草，人只修改关键几处，并且随着信任建立越来越少地介入。这一点是本方案的前提约束，见第 9 节风险。

## 2. 现状盘点

按文档和源码，xopc 目前与本方案相关的能力如下（不含我没有读到的功能）：

| 能力 | 现状 | 主要位置 |
| --- | --- | --- |
| 个人 Agent Ada | 文字 / 语音对话，实时语音；可交办多步任务并在后台继续聊；已确认的背景与偏好会被记住 | README.md、docs/personal-ai.md |
| 任务委托与验收 | 任务卡含目标、验收条件、证据、执行记录，`tasks` 表已有 `due_at`（`dueAt`）；默认自动验收 + 有限次修补，也可人工验收；日常轻任务走零 LLM 确定性契约规划（`DeterministicTaskContractPlanner`） | docs/task-review.md、docs/task-delegation.md、`src/tasks/` |
| 持续目标（Continuing Goals） | 已有父/子 Task 持续推进链、自动步数上限（3–5 步）、缺资料停下、私有只读执行边界（禁 shell / 外部写入）、重启恢复取消意图与逐项最终验收 | docs/design/continuing-goals-product.md、`src/home-intelligence/follow-ups.ts` |
| 主动中枢 | 四级漏斗、Agent Inbox、Pulse Digest、晨 / 晚简报、渐进授权、免打扰与打扰预算；与 Personal 主动跟进目前存在双链路计数与重复触达风险 | `src/proactive-hub/`、docs/personal-agent-proactivity.md、docs/design/proactivity-product-overlap-audit-2026-11-24.md |
| AI 用量与费用账本 | 已有统一追加式 `ai_usage_events` 表，按 `conversation_id` / `trace_id` / `run_id` 记录每次物理模型调用的 token、耗时与微美元费用；首版尚未做任务级预算拦截 | docs/design/ai-usage-ledger-technical-design.md、`src/storage/sqlite/ai-usage-repository.ts` |
| 自动化 | 手动 / 定时 / Webhook / 产品事件 → 事件中枢 → 自动化 → 执行器 → 结果投递 | `src/automations/`、docs/automations.md |
| 浏览器与电脑操控 | 内置浏览器 + 桌面 Computer Use，实时可见、一键接管、高影响动作审批；目前为 macOS 与 Windows x64 预览 | `src/browser/`、`src/computer/`、docs/computer-use.md |
| 外部 Agent 运行时 | 托管 Codex、Claude Code、Antigravity，共享记忆与项目，手机 / 渠道审批 | docs/external-agents.md |
| 工具生态 | 双向 MCP、沙箱 MCP Apps、A2UI 卡片、本地应用、Skills、连接器、tool_search | `src/mcp/`、`src/local-apps/`、docs/tool-discovery.md |
| 多端与渠道 | 桌面、Web、CLI / TUI、iOS / Android / 鸿蒙（内测）、xopc Link、7 个消息渠道 | `apps/`、`src/tui/`、`extensions/` |
| 边角能力 | 并行子智能体、桌宠 Loopi、聊天内音乐 / 视频草稿、Agent Store | `src/pets/`、`src/music-generation/` |

### 2.1 对照“夜班交付”的完整链路

“夜班交付”指：傍晚一句话交出事情 → 夜里隔离执行，越界就停 → 早上看到一页结论、自检和证据 → 按风险分档验收。

| 环节 | xopc 现状 | 判断与差距 |
| --- | --- | --- |
| 口述 → 委托单 | 部分 | Ada 可交办；首页能由重复请求生成任务草稿。没有“收工前一句话交出去”的入口。 |
| 截止 / 预算 / 权限 / 禁止项 | 部分 | `tasks` 表已有 `due_at`（`dueAt`），`TaskContractDefinition` 有约束、需审批动作、风险等字段但**均为文本**；`ai_usage_events` 已记底层费用但未聚合为任务级预算与拦截。 |
| 夜间隔离、长时间自主执行 | 部分 | `TaskRunDispatcher` 已有 60s 租约 / 15s 心跳及进程重启自动续跑（含未确认副作用检查）；`continuing-goals` 已有父/子步数预算与私有只读边界；编码任务有 git worktree 隔离。缺睡眠/长断网恢复、预算替代 4 小时硬超时、统一阶段检查点；本地模式需机器唤醒（云端常开见 ADR 0004）。 |
| 越界就停、留到早上问 | 部分 | 有“需要你”状态、等待授权、`browser/computer` 高影响动作审批、`continuing-goals` 私有只读边界；缺少跨工具统一的 Outbox 暂存与批量放行。 |
| 晨间交付包 | 部分 | 首页有“需要你”队列、最近已验证结果、晨 / 晚简报；没有“每个任务一页结论 + 自检”的交付包。 |
| 证据可点开 | 部分 | 验收卡能看文件、执行记录、证据；代码里有逐条验收评审与证据区间（`src/tasks/task-criterion-review-repository.ts`、`task-evidence-ranges.ts`）；已核实 `src/computer/runtime.ts` 仅内存保留文本动作历史，像素不跨调用落盘，暂无截图时间线回看。 |
| 约 3 分钟决策回放 | 缺 | 有执行记录，但没有“关键转折”提炼。 |
| 分叉重跑 | 缺 | 每次运行已保存上下文快照和策略快照，是现成基础；任务层没有分叉。 |
| 任务级预算 / 截止 | 部分 | 已有 `tasks.due_at`、`ai_usage_events` 底层费用账本、子智能体预算档（`delegation-budget.ts`）和 Cloud 额度；缺少面向用户的统一任务级预算视图与软/硬上限拦截。 |

## 3. 主线设计

主线是一张可确认的委托单，由 Ada 起草，贯穿后面所有环节：

1. **委托单**：目标、交付形式、截止、预算（时间 / token / 金额）、可读来源、可写位置、允许的域名与账号、明确禁止项、验收标准、必须由人放行的动作。
2. **长时程运行**：由预算而非固定超时约束；有检查点和心跳；睡眠、重启、断网后可续跑；越界动作先进 Outbox。
3. **晨间交付包**：每个委托一页结论、逐条验收自检、关键证据、待你决定、没做的事和原因。
4. **分级验收**：低风险自动关闭 + 随机抽查；中风险进入晨间验收；高风险（外发、付款、删除）必须人工放行。

下面 E / A / S / R 的编号，分别对应强化、新增、合并、冻结或降级。优先级 P0 最高。

## 4. 强化（已有，往“委托 → 过夜 → 晨间验收”推）

### E1　任务验收 → “晨间验收”：按风险分档，证据优先（P0）

- **现状**：新委托默认自动验收：逐条核对验收条件，在同一次执行里有限次修补，通过后自动关闭；也可显式要求人工验收（docs/task-review.md）。但默认契约的验收条件很泛——“已交付：<目标>”和“结果有可检查的证据”（`src/tasks/task-contract-definition.ts`）。需要注意的是，团队此前已刻意将日常轻任务收敛为零 LLM 的 `DeterministicTaskContractPlanner`（`src/tasks/task-contract-planner.ts`），避免为简单任务凭空编造验收标准、引入延迟和误拒。
- **目标形态**：验收分三档（见第 3 节）。**日常轻量即时委托继续保持零 LLM 快路径**；仅对过夜 / 长时程委托，由 Ada 结合高频模板起草 3–5 条可核验标准并经用户确认，不再使用泛化默认值。
- **为什么**：模型一次能工作数小时到一天，人审的只能是“结果 + 证据”，不是过程；而且更强的模型更容易越过警告 [1]，长时程高影响任务不能靠“任务跑完自动关闭”。
- **第一步**：为过夜 / 长时程委托增加“Ada 起草可核验标准（至少含数字、文件、来源中的一项）+ 确认”路径，不破坏轻任务的零 LLM 快路径；同时扩展 `src/tasks/task-value-metrics-service.ts`，联表 `ai_usage_events` 增加“验收耗时 / 一次通过率 / 单任务成本”三个北极星指标。

### E2　任务契约 → “委托单”：补上截止、预算、结构化权限、禁止项（P0）

- **现状**：`tasks` 表已有 `due_at`（`dueAt`，见 `src/tasks/task-repository.ts`）；`TaskContractDefinition` 有 objective、expectedOutputs、acceptanceCriteria、constraints、approvalRequired、assumptions、risks，但全是文本，缺少预算、结构化权限范围、风险分级与可机读禁止项。任务运行时会带授权快照（grants，见 `task-run-coordinator.ts`）。
- **目标形态**：见第 3 节。禁止项由系统层强制执行，不靠提示词。
- **为什么**：任务级的截止、花费上限和权限范围会成为标配；人的新活动正是“定边界、定标准”。但 Task 不是用户必须先准备的输入格式（docs/concepts/loops.md），所以委托单必须由 Ada 起草，而不是让人填表。
- **第一步**：复用已有 `tasks.due_at`，在 `TaskContractDefinition` 中新增 `budget` / `scope` / `forbidden` / `riskTier` 结构化字段，第一版**只展示和记录，不拦截**；同时写 5–10 份高频委托模板（周报、竞品调研、数据汇总、代码迁移等）。

### E3　任务运行 → 长时程运行：预算约束 + 检查点 + 断点续跑（P0）

- **现状**：底座已具备两部分关键能力：（1）`TaskRunDispatcher`（`src/tasks/task-run-dispatcher.ts`）已有 60s 租约 / 15s 心跳及 `reconcileExpiredRuns()` 的进程重启自动续跑（带 `findUnconfirmedJournalEffect` / `findUnconfirmedToolEffect` 防副作用重放）；（2）`continuing-goals`（`src/home-intelligence/follow-ups.ts`）已有父/子 Task 步数推进、缺资料停下和取消意图重启恢复。不足在于：任务运行仍以固定 4 小时 `timeoutAt` 约束（`task-run-coordinator.ts`），子智能体预算档仍停留在 60 次工具调用 / 20 万 token / 10 分钟（`src/agent/orchestration/delegation-budget.ts`），且本地模式尚未解决合盖睡眠 / 长时间断网后的平滑续跑。
- **目标形态**：基于 `TaskRunDispatcher` + `continuing-goals` 统合演进（不另起第三套运行时）：由预算而非固定超时约束；有显式阶段检查点与进度心跳；预算用到 80% 时自动交出阶段性成果并询问是否续跑——直接把 `delegation-budget.ts` 已有语义提升到任务级。
- **为什么**：现在的运行框架按“几分钟到几小时”设计，而旗舰模型在朝“数小时到一天”走 [1]。
- **第一步**：拿一个 2 小时以上的调研类任务做端到端实测：合盖睡眠、Gateway 重启、断网各一次，对照 `TaskRunDispatcher` 现有恢复路径列出真实断点清单；这份清单决定检查点怎么补。

### E4　主动中枢 → “交付中心”：首屏是夜里完成了什么、需要你决定什么（P0）

- **现状**：Proactive Hub 已有四级漏斗、Agent Inbox、Pulse Digest 和晨 / 晚简报（`src/proactive-hub/daily-briefing.ts`）；简报分 `schedule` / `attention` / `signals` / `recommended` 四类；首页（`web/src/pages/home-page.tsx`）有“需要你”决策队列和最近已验证结果。但如 `docs/design/proactivity-product-overlap-audit-2026-11-24.md` 指出，Personal 主动跟进与 Proactive Hub 目前各自维护打扰计数，同一变化存在重复触达风险。
- **目标形态**：保留 Personal（对话入口）与工作台（交付中心）两个默认界面，但工作台首屏以“今日交付与待决定”为主。每个完成的委托生成一份交付包；送达时间由用户设定；聊天渠道只推摘要和“放行 / 打回”，细节回首页，且同一事项跨入口去重。
- **为什么**：同类产品的简报偏列表 [7] [8] [10]；xopc 的机会是把简报升级为可验收的成品，底座（Inbox、Digest、晨晚窗口、渐进授权）已在。
- **第一步**：**先按 11/24 审计收敛 Personal 与 Hub 的重复触达与统一计数**；再在 `daily-briefing.ts` 的 `DailyBriefingSectionKindSchema` 新增 `completed` 分区，用已验证 Task 的结果版本组装并直接投影到 `home-page.tsx`（不新造独立页面），先只在晨间窗口对内部使用者试用。

### E5　外部 Agent 运行时 → 模型 / 运行时中立的“执行器层”（P1）

- **现状**：已能接入 Codex、Claude Code、Antigravity，共享记忆与项目上下文，通过手机和渠道审批（docs/external-agents.md）。
- **目标形态**：统一的执行器合同：输入委托单，输出交付包，预算与权限透传并强制，审计格式一致。Ada 的专家、外部 CLI、厂商的“持续工作”接口都是可替换执行器，按风险和成本选用。
- **为什么**：各家的“持续工作 / 团队化”形态各异 [1] [4]，用户不会只绑一家。“跨平台、可审计的委托与验收”是 xopc 的差异化。
- **第一步**：选一个外部运行时，用同一份委托单和验收条件跑通“预算透传 + 交付包回收”。

### E6　实时操控与接管 → “监督界面”：从盯着做到抽查做过什么（P1）

- **现状**：内置浏览器和桌面 Computer Use 实时可见，一键接管，高影响动作需审批，手机也能接管；需要兼容的 GUI 或视觉主模型。
- **目标形态**：夜间模式遇到登录、付款、发布就停在待决定 / 待放行；早上可快速回看关键片段。接管体验继续保留，它是人与长时程智能体之间最有辨识度的界面。
- **为什么**：“能不能操作”不再稀缺，“能不能被监督、被叫停”才是 [3] [4]。
- **第一步**：源码已核实 `src/computer/runtime.ts` 仅保留会话内存态的文本动作历史（像素明确不跨调用留存）；先针对过夜 / 审计模式实现最小版“关键动作前后缩略图 + 时间戳”时间线落盘。

### E7　治理记忆 → “委托偏好”：记住你怎么验收（P1）

- **现状**：记忆把已确认事实和未确认推断分开，可溯源、可纠正，删除后有墓碑防止再学；渐进授权（`src/proactive-hub/graduated-autonomy.ts`）能在连续 3 次放行同类事项后提议自动化。
- **目标形态**：记住偏好的交付格式、在意的风险、哪类事可自动通过、常用验收标准。下一张委托单越来越短；连续放行同类交付后，提议升级为“自动 + 抽查”。
- **为什么**：写好委托单和验收标准对不同人门槛不同；个性化是降低门槛最直接的路径，也是“越用越懂你”的落点。
- **第一步**：把“通过 / 打回 + 原因”作为学习信号写入记忆学习模块（`src/memory-learning/`）；第一版只展示“我发现你总要求……”，由用户确认后才记住。

## 5. 新增

### A1　傍晚委托入口：一句话交出今晚的 3 件事（P0）

- **现状**：首页能把重复请求整理成任务草稿；简报已有早、晚两个窗口；有日历与工作发现。没有“收工前把事情交出去”的专门入口。
- **目标形态**：傍晚窗口（默认 17:30，可改）：Ada 从日历、项目、未决事项里提出“今晚可以交出去的 1–3 件事”，用户语音确认一句话，生成委托单并开始。
- **第一步**：在 `daily-briefing.ts` 的 `evening` 窗口新增 `delegatable` 分区并投影到 `home-page.tsx`；确认动作复用现有实时语音。

### A2　任务预算治理：一个任务一个预算（P0）

- **现状**：底层计量底座已就绪——`ai_usage_events`（`src/storage/sqlite/ai-usage-repository.ts`）已记录每次模型调用的 token、微美元费用与耗时，但首版未做预算拦截；约束仍散在子智能体预算档（`delegation-budget.ts`）、任务 4 小时超时与 XOPC Cloud 额度三处，缺少面向用户的“这件事最多花多少时间 / 钱”。
- **目标形态**：时间 + 金额（或 token）+ 工具调用，实时可见，80% 预警并交阶段成果，100% 硬停机；子智能体档位（light / standard / deep）退到内部。
- **为什么**：用户自带密钥时，费用由服务商计，xopc 必须在自己这一层兜住。
- **第一步**：直接基于现有 `ai_usage_events` 按 `task_runs.conversation_id` / `run_id` 聚合历史任务的耗时、token 与费用分布定初始默认预算（无需从零空跑两周）；再抽象统一的 `TaskBudget` 对象接入 `TaskRunCoordinator`，复用 `delegation-budget.ts` 的 80% / 100% 停机语义。

### A3　外部动作暂存区（Outbox）：无人时不发生不可逆的事（P1）

- **现状**：已有三处分散的安全边界：`continuing-goals` 的私有只读执行边界（禁 shell 与外部写）、主动中枢预准备阶段的“先确认再应用”（docs/design/proactive-event-driven-rsi-plan.md），以及浏览器/电脑操控的高影响动作审批（`src/browser/browser-approval.ts`、`src/computer/action-safety.ts`）。尚未统一成任务级暂存区。
- **目标形态**：夜间所有外部副作用（发邮件、发消息、发布、提交）统一进 Task Outbox，附草稿与理由；早上在交付中心和移动端批量放行、修改或丢弃，放行后才执行。“不可逆的事不会在你不在时发生”成为产品承诺。
- **为什么**：模型越能长时间自主，越容易越过警告继续执行 [1]；边界要靠系统而不是模型自觉。
- **第一步**：把上述三处分散边界收敛为任务运行时统一的 Outbox 拦截层，先覆盖发消息、发邮件、写外部文档三类。

### A4　独立验证者：由另一个模型 / 另一份上下文复核（P1）

- **现状**：自动验收在同一次执行里检查并修补缺口。
- **目标形态**：另一个模型（或独立上下文）只读地按验收条件复核；有分歧的点进入“待你决定”。高风险任务默认开启。
- **为什么**：排版精美、附有证据的交付最容易让人放松警惕；同一个模型自查也容易漏同一类错。
- **第一步**：用 xopc 自己的评测栈（docs/design/benchmark-driven-harness-evolution-plan.md；`evals/`）比较“同模型自检”和“异模型复核”的漏检率，有数据再默认开启。

### A5　决策回放，再做分叉重跑（P1，分叉为 P2）

- **现状**：任务卡有执行记录；每次运行都保存上下文快照和策略快照；TUI 里有会话 fork，任务层面没有。
- **目标形态**：回放：从运行记录提炼“关键转折”（考虑过的方案、放弃的原因、发现的矛盾），约 3 分钟看完。分叉：从某个节点改一个假设，用同一快照重跑，对比两份交付。
- **第一步**：先做“关键转折”提取，用 20 个历史任务让人工评估可读性；通过后再做分叉。

### A6　常开执行形态（对齐 ADR 0004：云端 Sandbox + 自托管 xopc Node）（P1）

- **现状**：纯本地模式默认状态在本机 `~/.xopc/`，合盖或断网会中断任务与手机接续；但已 Accepted 的 **ADR 0004**（`docs/adr/0004-cloud-brain-multi-endpoint.md`）已确立“Agent Brain（控制面）与 Execution Endpoints（执行面）解耦”架构：支持云端 `wakeable` Cloud Sandbox、Zero-Secret 代理以及 `desktop` / `bridge` 设备端点；仓库也已有 Dockerfile 和 docker-compose.yml。
- **目标形态**：在同一套 ADR 0004 协议下提供两种常开形态，避免另起架构叙事：（1）**主流用户**：Cloud Brain + 按需唤醒的隔离 Cloud Sandbox，桌面端作为授权本地文件与 GUI 接管端点；（2）**本地优先 / 自托管用户（xopc Node）**：一键将 Gateway + Sandbox 部署到自己的常开设备（NAS、VPS、家里小主机），数据和密钥完全归用户。
- **为什么**：同类产品都是云端常开 [7] [8] [10]，过夜交付对“电脑要开着”很敏感；本地优先不应等于笔记本必须通宵醒着。
- **第一步**：沿 ADR 0004 实测“自托管 Gateway 在 VPS 上跑整夜调研任务”以及“Cloud Sandbox + 桌面端断线重连”，列出阻塞点（桌面 GUI 依赖、配对方式、离线 fail-closed 提示）。

### A7　任务级短期凭证与可导出的审计日志（P1）

- **现状**：任务运行带授权快照；MCP Gateway 可给外部 MCP 客户端授限定范围的工具与 Agent 委派权限。
- **目标形态**：每个委托拿一份“只用于本次、到期自动作废”的凭证，范围来自委托单；所有访问写入可导出的审计日志。
- **为什么**：时间越长，暴露面越大 [12] [16]。
- **第一步**：盘点现有授权和连接器的有效期，在一个 OAuth 连接器上做“任务结束即失效”的原型。

## 6. 合并、简化、冻结与降级

### 6.1 合并与简化

**S1　对用户只留一个工作对象：委托（P1）**
- 现状：用户可见的容器有对话、任务、持续目标（`follow-ups`）、项目、自动化、聊天定时、主动跟进话题、本地应用的自动化提案等；设计文档写明“Task 是唯一权威状态机”，`docs/design/proactivity-product-overlap-audit-2026-11-24.md` 已明确指出 Personal 与 Proactive Hub 的重复触发、独立计数和分散停止问题。
- 建议：一次性、持续推进、定时、事件触发都只是“委托的触发与推进方式”；自动化降为触发器，跟进话题与定时对话并入同一权威任务对象与统一停止语义。
- 第一步：直接承接 11/24 重叠审计的第一优先级，先统一 Personal 主动跟进与 Proactive Hub 的去重、打扰上限和“就地停止”动作。

**S2　首页即交付：对话与工作台各司其职（P0）**
- 现状：主叙事仍偏对话优先（“交办后继续聊”）；主动更新常直接送到对话里；默认侧栏是“Ada 一行 + 4 项 + 更多”。11/24 审查建议保留 Personal 和工作台两个默认界面，但同一事项两处指回同一结果、只提醒一次。
- 建议：保留双入口但明确分工——工作台首页首屏是交付中心（今日交付、待决定、预算消耗），对话负责表达意图、追问和轻交互，结果卡片统一指向同一任务交付包；移动端同理。
- 第一步：并入已在做的 P0 减负，把侧栏第一项改成“今日交付”，并确保 Personal 消息与工作台交付卡引用同一结果状态。

**S3　设置：从拨盘到意图（P1）**
- 现状：设置导航基线较宽（`docs/design/settings-complexity-audit.md`），其中 **2026-10-12 实施记录已完成第一批显示层分层**（运行环境、追踪、压缩数值、浏览器底层参数、远程访问 SSH/反代已下沉高级模式），但全局 / 单独智能体的模型路由、回退链、缓存、Codemode 与执行限制仍待继续收口。已有自配置模块（`src/self-config/`）和 configure-xopc 技能；参见 docs/design/conversation-first-configuration-product-plan-2026-10-28.md。
- 建议：补完剩余智能体技术拨盘的高级化；在此基础上支持说一句“夜里别超过 20 元、别碰我的邮箱”，由 Ada 改配置并展示改动。
- 第一步：先把“预算 + 权限”两类设置做成对话式修改，同时收口智能体设置里剩余的路由/回退/缓存拨盘。

### 6.2 冻结：补偿弱模型的脚手架（R1–R4）

以下是“在模型看不准、跑不久、易掉链子时”的补偿。建议**冻结新增**，按评测结果逐层退出。冻结不等于立即删除。

**R1　浏览器 / 电脑操控的“补偿层”（P1）**
- 现状：增量页面观察、视觉定位（visual_read / 放大）、Site Playbooks、命名浏览器 profile、可配置视觉定位模型、“一次调用完成小目标”、复用已验证导航（`src/browser/`、`src/computer/`、docs/computer-use.md）。
- 建议：停止新增 playbook 和调参入口；把“原生电脑操控模型”做成一等适配器。**保留接管、审批、紧急停止、权限**——这些与模型强弱无关。
- 退出条件：在 xopc 自己的评测上，原生路径成功率 ≥ 脚手架路径时，下线对应那一层。
- 第一步：在现有电脑操控评测工作流（`.github/workflows/computer-evals.yml`）上建立“原生 vs 脚手架”基线。

**R2　五阶段手动看板（Backlog / Ready / Active / Review / Closed）（P1）**
- 现状：任务可在五个阶段间拖拽；运行中、等待、依赖、未验证的条件都不会阻止手动改阶段（docs/task-review.md）。
- 建议：默认视图改为派生状态（排队 / 执行中 / 需要你 / 已完成）；手动拖拽收进高级或仅用于人工任务；保留变更日志。
- 第一步：先把拖拽入口从默认视图移到“更多”，观察是否有人用（需要埋点）。

**R3　子智能体预算档与最大迭代数（P1）**
- 现状：light / standard / deep 三档，最多 15 / 30 / 60 次工具调用，2 / 5 / 10 分钟；maxIterations 可在 1–60 间覆盖。
- 建议：由 A2 的任务预算取代，档位变成内部实现细节，不再暴露给用户和模型。

**R4　剩余上下文 / 回退链 / 缓存拨盘，以及 Codemode 试点（P1）**
- 现状：2026-10-12 设置分层已把压缩数值调参等收入高级模式，但全局/单智能体模型路由、回退链与缓存等技术项仍暴露在普通视图；Codemode 读取试点默认关闭（docs/codemode.md）。
- 建议：收口剩余技术拨盘到高级模式；Codemode 设决断期限（例如一个季度末）——要么转正为内部默认，要么下线，不要长期试点。

### 6.3 待数据验证后再降级：不在主线上的功能（R5–R8）

> **以下条目在没有使用数据之前，不建议执行任何删除。** 本文没有这些数据。

**R5　Skill 预设与手动分配（P2）**
- 现状：Core / Office / Local App / Desktop Pet 等预设，以及“使用所有已启用技能”选项（docs/skills.md）；另有按需检索的 tool_search（docs/tool-discovery.md）。
- 建议：预设改成“按任务自动加载”；手动选择只留给高级用户。

**R6　TUI 追 Codex 对齐（P2）**
- 现状：TUI（`src/tui/`）约 2.3 万行（非测试源码，粗略统计），并有专门的 Codex 对齐设计（docs/design/tui-codex-parity-2026-11-08.md）；同时 xopc 可直接托管 Codex 和 Claude Code。
- 建议：停止对齐性新功能；TUI 定位为“轻量远程控制台 + 审批”。

**R7　三套原生移动端：收敛功能面（P1）**
- 现状：iOS、Android、HarmonyOS 三套原生客户端（`apps/mobile-ios/`、`apps/mobile-android/`、`apps/mobile-harmony/`）；非测试源码合计约 29.6 万行（粗略统计），任务模块 `src/tasks` 约 1.3 万行；鸿蒙仍在内测。
- 建议：三端功能面收敛到“放行、验收、接管、听简报”四件事；鸿蒙冻结新功能。**后者取决于用户分布**，需团队结合数据决定。

**R8　暂停新增：桌宠、聊天内媒体生成、Local Apps 目录、渠道长尾（P2）**
- 现状：Loopi 是唯一内置桌宠（`src/pets/`、docs/desktop-pets.md）；聊天内音乐、视频草稿生成；50+ 本地应用、7 个消息渠道（`extensions/`）。
- 建议：桌宠并入托盘状态指示（夜间任务进度、待决定数）；媒体生成当普通工具；Local Apps 从“运营目录”转向“按需生成交互卡片”（A2UI 已在）；渠道只做送达 + 放行。
- 先例：团队已有做减法的先例——Phone Use 已被整体移除（docs/whats-new.md）。

## 7. 路线图（2026-12 至 2027-06）

### 阶段 0：契约、度量与减法（12 月中旬 – 1 月中旬）

- 委托单最小扩展：复用 `tasks.due_at`，在 `TaskContractDefinition` 增加 `budget` / `scope` / `forbidden` / `riskTier`，**第一版只展示与记录**。
- 复用 `ai_usage_events` 联表 `TaskValueMetricsService`，**立即产出历史任务的成本 / token / 耗时基线**，并定北极星指标（每天验收耗时、一次通过率、单次交付成本）。
- 仅对过夜 / 长时程委托启用“Ada 起草可核验验收标准 + 确认”；日常轻任务保持零 LLM `DeterministicTaskContractPlanner`。
- 按 11/24 审计收敛 Personal 与 Proactive Hub 重复触达与计数；在 `daily-briefing.ts` + `home-page.tsx` 上增量加晨间 `completed` 与傍晚 `delegatable` 分区，并入 P0 减负把侧栏第一项改为“今日交付”。
- 冻结 R1 / R6 / R8 的新增，在 `computer-evals.yml` 补原生 vs 脚手架对照指标，并补齐 R2 / R5–R8 决策所需埋点。
- 选定第一个垂直场景（见第 8 节）。

### 阶段 1：能过夜，有早上（1 月中旬 – 2 月底）

- 基于 `TaskRunDispatcher` + `continuing-goals` 补齐检查点与睡眠/断网续跑；把 `delegation-budget.ts` 的 80% 预警 / 100% 硬停机提升到 TaskRun 级强制执行。
- 傍晚委托入口与晨间交付包（基于现有简报与首页）；渠道里“摘要 + 放行 / 打回”。
- 统一 Task Outbox（收敛私有边界 / 预准备确认 / 浏览器与桌面高影响审批），先覆盖发消息、发邮件、写外部文档三类。
- 过夜模式补齐最小版关键动作截图时间线（E6）。
- 内部用户跑 2 周“过夜委托”试点。

### 阶段 2：可信（3 月 – 4 月中旬）

- 风险分档验收 + 抽查；先跑 `evals/` 对比漏检率，达标后上线独立验证者；决策回放（关键转折）。
- 任务级短期凭证与审计导出。
- 沿 ADR 0004 推进常开执行形态（Cloud Sandbox + 自托管 xopc Node 测试版）。
- 执行器层接入一个外部运行时。
- R1 开始按评测逐层退出。

### 阶段 3：规模化（4 月中旬 – 6 月中旬）

- 分叉重跑；委托偏好驱动的“越用越短”的委托单。
- 委托模板共享（面向 2–5 人小团队）；多智能体任务团队。
- Codemode 决断；移动端收敛完成。
- **根据当时的模型能力重估路线。**

### 检查点（可调整路线的信号）

- 厂商的“持续模式”接口开放 → E5 提前。
- 原生电脑操控在 xopc 评测上超过脚手架 → R1 加速。
- 6 个月内模型可靠性或成本没有跟上 → 过夜交付只覆盖窄场景，收缩阶段 2–3 的范围。

## 8. 第一个试点场景

**资料整理成报告 / 调研简报。** 理由：

- 以只读来源为主，外部副作用少，越界风险相对低，适合先验证“委托单 → 过夜 → 晨间验收”。
- 产出物天然可检查（数字、文件、来源），容易写出可核验的验收条件。
- 官网已有“Q1 渠道汇报页”的演示（xopc.ai/zh），与现有叙事一致。

试点成功标准（建议，数值待团队确定）：早上验收耗时、一次通过率、每次交付成本三项，较“对话 + 手动验收”的基线有改善；且没有一次“自动关闭却是错的”的未被抽查发现的事故。

## 9. 风险

| 风险 | 说明与缓解 |
| --- | --- |
| 与“不把人压成派单员”理念的张力 | docs/zh/comparison.md 明确的取向。委托单必须由 Ada 起草、少问；否则会把人变成表单填写员。每个阶段都应复核“人的负担是否真的下降”。 |
| 本地优先 vs 过夜执行 | 电脑睡眠、断电、断网会打断任务；xopc Node（A6）能缓解，但桌面操控依赖桌面会话，这类任务仍要电脑在线。数据与密钥归用户这一点不能因 A6 被削弱。 |
| 自动关闭的信任 | 验收自动通过却是错的，伤害比没做更大。分档、抽查、独立验证三者要同时有。 |
| 费用失控 | 用户自带密钥时过夜任务可能烧很多钱。预算必须是硬上限、默认保守；A2 先度量再设默认值。 |
| 越界与提示注入 | 长时程运行暴露面大 [1] [16]。边界要在系统层强制（Outbox、短期凭证、禁止项），不能只写在提示里。 |
| 范围蔓延 | xopc 覆盖已经很宽。没有对应的“减”，就不要上新的“加”。 |
| 依据的局限 | 本文基于文档和源码，没有使用数据，有些功能可能没读到。删除项落地前先看埋点，并让熟悉代码的人复核。 |
| 预测可能不成立 | 如果模型可靠性和成本没有跟上，过夜交付只能覆盖窄场景。所以先做一个垂直场景，用数据决定是否扩展。 |

## 10. 待确认问题与局限

1. **没有使用数据。** R2、R5–R8 都需要埋点或用户分布。建议先确认现有埋点能回答：看板拖拽使用率、Skill 预设使用率、各移动端活跃分布、桌宠 / 媒体生成 / Local Apps / 各渠道的使用占比。
2. **鸿蒙是否冻结**取决于用户分布，本文不做判断。
3. ~~是否已留存桌面 / 浏览器操作的时间线（关键截图 + 时间戳）？~~ **已代码核实**：`src/computer/runtime.ts` 仅在会话内存中保留动作文本记录，像素明确不跨调用留存（`Pixels live only inside this call, never in session history or across Agent turns`），需在阶段 1 为过夜/审计模式补最小版关键帧落盘。
4. 代码行数（TUI 约 2.3 万、移动端合计约 29.6 万、src/tasks 约 1.3 万）是对非测试源码的粗略统计，仅用于说明量级，不是精确口径。
5. ADR 0004 下的双常开形态（Cloud Brain + Cloud Sandbox vs. 自托管 xopc Node）在产品叙事与本地优先承诺上的边界（数据、密钥、更新、配对）需要产品和安全共同确认。
6. 委托单字段进入契约后，与现有 `tasks.due_at`、`approvalRequired` / `constraints` 的兼容方式，以及“轻任务走零 LLM `DeterministicTaskContractPlanner` vs. 长时程/过夜任务走 Ada 起草验收标准”的分流阈值，需要熟悉 `src/tasks` 的同学评估。
7. 本文已完成与 `continuing-goals-product.md`、`ai-usage-ledger-technical-design.md`、`proactivity-product-overlap-audit-2026-11-24.md`、`settings-complexity-audit.md`（2026-10-12 实施记录）及 `ADR 0004` 的现状对齐；具体排期仍需与正在进行的 P0 减负对齐，避免冲突。
8. 第 1.1 节的能力预期来自 2026-12 上旬的公开发布，若发布细节与实际能力不符，相关条目的优先级应重评。

## 参考

xopc 内部文档与源码已在正文以仓库相对路径标注。外部资料：

- [1] OpenAI — Introducing GPT-6.3 Astra：https://openai.com/index/introducing-gpt-6-3-astra
- [3] OpenAI — Meet Skydive（2026-12-14）：https://openai.com/index/meet-skydive/
- [4] DeepSeek API Docs — DeepSeek-V4.1-Flash-1214: More Autonomy, Less Effort：https://api-docs.deepseek.com/news/news261214/
- [5] Hugging Face — deepseek-ai/DeepSeek-V4.1-Flash-1214：https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214
- [7] Anthropic — Claude Duet is out of research preview（2026-12-10）：https://claude.com/changelog/claude-duet-out-of-research-preview
- [8] Google — Meet the new Gemini agent, built to stay steps ahead：https://blog.google/innovation-and-ai/products/gemini-app/new-gemini-agent/
- [10] OpenAI — Introducing dots：https://openai.com/index/introducing-dots/
- [12] Anthropic — Claude changelog（2026-12-08，Workload Authorization Grant beta）：https://claude.com/changelog/claude-tag-in-slack-is-generally-available ；文档：https://platform.claude.com/docs/en/managed-agents/workload-authorization-grants
- [16] OpenAI — Attempting to create a persistent command server on a third party's machine（2026-12-09）：https://openai.com/safety-alignment/misalignment-reports/attempting-to-create-a-persistent-command-server-on-a-third-partys-machine/
