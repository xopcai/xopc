# 通用事件管线与历史对话关联

2026-12-16 · 技术设计提案 · xopc `476ffae5e` · 未接入产品运行时

[产品场景与交互](../event-triggered-conversations.md) · [自动化可靠性契约](../automation-reliability-integration-contract.md) · [离线验证](../../../experiments/event-followup/verify.mts) · [路由示例](../../../experiments/event-followup/route.mts)

**设计结论**。把「从哪里获知变化」「变化属于哪件工作」「工作落在哪段对话」「下一步做什么」分成四个独立决策。复用现有 Automation Event Hub。新增的最小核心是订阅匹配、工作关联、批次和执行回执。一个事件可以只更新状态，可以使一个待办失效，也可以触发一个或多个工作。对话是可选的处理目标。

本文替代上一版产品提案中关于多事件投递共用 runId 的实现设想。本文的代码、表、配置和端点均为拟议接口，标明已存在的除外。

## 1. 用不同形态的来源验证边界

| 来源与事实 | 如何获取 | 怎么识别同一件事 | 合理结果 |
| --- | --- | --- | --- |
| 项目内任务进入阻塞，随后解除 | 本地事务 Outbox | taskId 和本次 waitId | 在任务来源对话更新一次，解除即撤销；不用模型也能完成 |
| 授权目录内一批资料发生变化 | 文件观察或快照差异 | 按资料集、目录授权 ID 或稳定文件 ID | 等写入稳定，按资料集在既有研究对话重做索引或摘要 |
| 自定义 Webhook 发来多笔订单更新 | 外部推送 | 经验证的租户、订单号，按订单拆分 | 一次请求产生 N 个工作，每个独立恢复 |
| 设备进入空闲、离开空闲 | 本地设备信号 | 设备和有效时间范围 | 只解除已排队工作的运行限制，不创建对话 |
| 指标超过阈值且连续维持 5 分钟 | 采样、聚合与定时核验 | 服务、环境和本次异常周期 | 第一次预警，持续期间合并，恢复时关闭本周期 |
| 已授权只读 MCP 工具只返回当前库存 | 受控轮询 | 商品、仓库和快照世代 | 只在越过阈值时启动补货讨论，不能声称观察到了两次采样间的每个变化 |
| 今天 17 点仍未收到对应反馈 | 本机持久定时器 | 已存在的承诺 ID 和版本 | 到期核对，已履行则静默，数据不全则提示无法核实 |
| 不同应用提供同一对象的进展 | 消息、Webhook、补拉组合 | 经授权验证的对象引用，来源线程作为证据 | 合并工作，独立保留每个答复目标 |
| 无自然对象的零散事件 | 任意来源 | 显式指定对话、规则的日历窗口或单次事实 | 汇总、单次处理或只记录，无需编造线程 ID |

**扩展性验收**。接入新传输方式只加来源适配器。已有业务换一个消息渠道只改事实映射。新业务有独特的版本比较或结束条件才加领域处理器。新交付渠道只增加交付适配器。核心模块不能出现 provider、PR、SHA、邮箱、channelId 的条件分支，不能要求所有事件都有账号、线程、版本号、可回复地址或可调用的模型。

## 2. 复用与修正

| 现有路径 | 当前约束和落点 |
| --- | --- |
| [事件定义](../../../src/automations/domain/types.ts) / [目录校验](../../../src/automations/events/event-catalog.ts) | 已有 id、type、source、subject、trust、版本、时间及因果链。目录未命中会直接返回，已注册项多为通用对象。新增可执行规则只消费注册过且通过严格 schema 验证的事实，未知事件不自动获得执行权 |
| [DomainOutboxDispatcher](../../../src/infra/domain-outbox-dispatcher.ts) | 内部事务先写 domain_outbox。当前来源映射未命中时回落为 tasks，新增领域应显式登记来源。扩展时保留旧类型并为未识别域建立隔离诊断。复制 correlation 和 causation 时必须维护原链路 |
| [事件仓库](../../../src/automations/events/event-repository.ts) | 接收时按 eventType、source、顶层等值字段匹配，targetAutomationIds 可指定目标。新规则在独立匹配阶段消费事实，只让冻结后的就绪事件向该规则创建一次自动化投递。既有规则继续原样工作 |
| [分发器](../../../src/automations/events/event-dispatcher.ts) / [运行服务](../../../src/automations/service/automation-service.ts) | 分发器处理投影后才领取运行投递。慢速读取不能塞入 onEvent。每条 automation 有 runningRunId，运行恢复会把已运行但中断的 Run 标为失败。让新动作只负责可靠提交工作，长任务由 TaskRun 接手 |
| [SQLite schema](../../../src/storage/sqlite/schema.sql) | idx_automation_event_deliveries_run 对非空 run_id 唯一，且 getAutomationEventForRun 只取一行。保留这个约束。多个事实通过批次成员表关联，一个批次生成一个 ready 事件、一条定向投递 |
| [Proactive Hub](../../../src/proactive-hub/repository.ts) | 已有筛选、静音、摘要与信号合并，合并信号仅保留最近部分事件 ID。用于注意力管理，完整工作回执单独保存。关闭提醒不自动取消显式委托 |
| [会话路由](../../../src/routing/conversation-route.ts) / [自动化会话准备](../../../src/gateway/automation-agent-session.ts) | 渠道路由会正规化参与者并可能合并私聊。自动化准备会写来源和项目。复用历史私有对话不经过这两步，也不改其 Agent、工作区、模型或权限 |
| [事务机制](../../../src/storage/sqlite/transaction.ts) | 同步 BEGIN IMMEDIATE、嵌套 SAVEPOINT、提交后回调可直接复用。持久化后才唤醒消费者，回调失败可从表恢复。数据库事务内不 await |

### 已复现的接入问题

[日历生产者](../../../src/proactive-hub/calendar-signals.ts) 在写入前记录 notified，发送 calendar_event，当前目录要求 meeting。离线实验把真实生产者接到真实事件仓库，首次报错，第二次扫描返回 0。[原测试](../../../src/proactive-hub/__tests__/calendar-signals.test.ts) 只收集回调事件。建议先统一约定并兼容历史版本，接收与记录 notified 放入同一事务，补失败重试测试。

[本地观察器](../../../src/proactive-hub/local-signals.ts) 先更新游标后发布，且文件列表截断、仅删除的变化不会进入现有批次。Git 的 A → B → A 若只用目标 head 去重，会把再次进入 A 与第一次混淆。适配器必须描述可见范围、遗漏条件和重建方法。用户要知道系统看到的是每次变更，还是两次采样之间的净差异。

## 3. 组件与依赖方向

```mermaid
flowchart TD
  S[事务 / 回调 / 拉取 / 设备 / 时间] --> A[来源适配器]
  A --> R[持久接收及去重]
  R --> N[规范化和可选补读]
  N --> E[已有 Automation Event Hub]
  E --> O[原有规则与主动感知]
  E --> M[订阅匹配记录]
  M --> K[工作关联与权限检查]
  K --> X[观察 / 取消 / 等待 / 待确认]
  K --> B[按工作合并并冻结批次]
  B --> Y[一条定向 ready 事件]
  Y --> D[已有 Dispatcher 与新动作]
  D --> C[会话下一轮]
  D --> T[独立 TaskRun]
  D --> H[受限宿主能力]
  C --> P[处理记录与结果交付]
  T --> P
  H --> P
  P --> W[对话 / Inbox / 经确认的外部动作]
```

建议按现有目录拆分。箭头表示调用方向，所有新增路径均为提议。

| 模块 | 职责 | 不允许做的事 |
| --- | --- | --- |
| `src/automations/events/sources/` | 来源注册、收件、去重和同步进度。扩展通过宿主注入的 publish 能力交付事实 | 操作会话、选择执行 Agent |
| `src/automations/followup/` | 规则编译、匹配、合批、冻结、恢复和回执 | 直接请求外部平台或做业务版本比较 |
| `src/routing/work-binding/` | 根据已核实引用定位工作，根据权限寻找目标、维护绑定代次 | 给事件正文赋权、采用模型生成的 UUID |
| `src/session/history-recall-policy.ts` 及新关联索引 | 过滤允许使用的历史证据，返回候选和理由 | 自动扩大搜索范围 |
| 各领域目录中的处理器 | 提取并验证业务引用，比较当前事实与检查点，输出执行建议、完成证据及停止条件 | 绕过宿主直接提交输入或外发 |
| `src/gateway/service/followup-coordinator.ts` | 装配宿主能力，管理启停、批次到期、任务与交付状态对账 | 成为第二个模型执行器或第二套重试服务 |

### 3.1 输入契约

传输投递、业务事实、工作归属和可执行命令分开。参考 [CloudEvents 1.0.2 的 source 与 id 约束](https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md)。xopc 现有 event_id 是全局主键，source 与 dedupe_key 另有唯一索引，外部原生 ID 不能直接用作全局 ID。

```ts
type SourceDescriptor = {
  sourceId: string
  kind: string
  delivery: 'push' | 'pull' | 'transaction' | 'snapshot' | 'timer'
  completeness: 'log' | 'latest_state' | 'best_effort'
  ordering: 'sequence' | 'entity_version' | 'unordered'
  supportsReconcile: boolean
  bindingRevision: number
}

type Reference = {
  namespace: string
  kind: string
  parts: readonly string[]
}

type FactMeta = {
  sourceId: string
  scopeId: string
  receiptId?: string
  observedAtMs: number
  revision?: string
  evidenceRefs: readonly string[]
  related: readonly Reference[]
}

// FactMeta is trusted host metadata linked by event ID.
type Fact = { event: AutomationEventEnvelope; meta: FactMeta }
type Target =
  | { kind: 'fixed'; bindingId: string }
  | { kind: 'by_reference'; resolverId: string }
  | { kind: 'window'; timezone: string; calendar: 'day' | 'week' }
  | { kind: 'per_event' }
  | { kind: 'observe' }

interface DomainHandler {
  resolve(fact: Fact, read: ScopedReader): Promise<VerifiedReference[]>
  plan(input: PlanInput, read: ScopedReader): Promise<Decision>
  validateResult(input: ResultInput): CheckpointUpdate
}
```

Reference 是候选引用。VerifiedReference 只能由宿主在允许的资源范围中解析或确认，不能从 JSON 类型断言得到。没有领域处理器时可使用注册过的 subject 直接取键、按窗口聚合或投递到固定目标。版本只作不透明值，比较规则归领域。来源能提供的只是事实，动作权限始终来自已保存规则与当前授权的交集。

**接收步骤**

1. 生产者注册 sourceId、可发事件集合、真实 owner 和资源范围。外部来源绑定凭据，内部来源绑定模块授权，本地来源绑定设备及目录授权，定时器绑定规则和状态版本。由宿主设置 trust、scope、权限及链深，忽略载荷中的同名字段。
2. 能在本地验证并直接发布的内部变更沿用 domain_outbox。需要异步补读的回调先在短事务内保存可恢复的收件记录及受控引用，成功后 ACK。现有 [connector_webhook_deliveries](../../../src/storage/sqlite/connector-repository.ts) 仅有状态和摘要，单凭 claim 无法重建内容。可复用已有受控归档，缺少时增加最小收件存储，避免原文多份落盘。
3. 一个收件产生 0 到 N 条事实。收件键为来源实例和传输 ID，事实键为授权域、原生事实 ID、变化类型及版本。派生子事实带稳定子键，不能依靠数组顺序。无原生 ID 时优先使用受控的快照世代与差异项。只有时间窗口指纹时标记可能重复，涉及外发仍需单独核实。同键异内容进入冲突诊断。
4. 拉取分页时，已收页面和下一页令牌一起提交。完整快照才允许推断删除。游标失效重建基线，不自动重放全部旧事实。首次启用、用户主动补历史、生产重试各有独立语义。发现时刻和事实发生时刻分别记录，不能靠本机到达时间判定远端版本。
5. 先以受限 schema 校验并裁剪，再调用现有 ingestAutomationEvent。无业务内容的变化提示先由适配器补读。已存在原始事件的入口保留旧消费路径，只让新订阅选择一种规范事实。由匹配投影记录稳定消费身份，排除 ready、内部回执与自身输出，避免循环。

### 3.2 一条规则怎么描述

```json
{
  "revision": 7,
  "scopeId": "scope-team-a",
  "sources": [
    { "sourceId": "project-a", "types": ["task.changed.v2"] },
    { "sourceId": "deadline-a", "types": ["check.due"] }
  ],
  "purpose": "unblock",
  "target": { "kind": "by_reference", "resolverId": "task.wait" },
  "handler": "task.followup",
  "batch": { "quietMs": 5000, "maxWaitMs": 30000 },
  "onMissing": "inbox",
  "onAmbiguous": "confirm",
  "execution": "read_only_task",
  "external": "draft_only"
}
```

来源选择按 OR 合并，同一来源内部过滤条件按 AND。编译时验证字段类型、读取用途、模板参数、动作能力和时间范围。首版允许 eq、in、exists、changed、已核实的引用匹配及限定窗口，禁止脚本、任意表达式和未注册工具。变更检测由适配器提供上次与本次可信状态。规则配置使用不可变 revision，独立于每次运行更新的 automation.updatedAtMs。外部输入不能改写规则。

规则和实际执行的 Automation 保持一对一管理关系。可把订阅表达式存入新增的 action 配置或版本表，源选择器是其派生索引。避免在 Proactive、Chat Schedule 和 Automation 各存一份生效规则。原来的 `conversationMode` 列保留旧取值，新的 target 只在新动作内生效。

**没有收到事件怎么办**。创建待满足条件时写入 `(workId, conditionId, generation, dueAt)`。取消或履行条件时作废该代次。到期只产生 check.due，处理器回读事实并判断 fulfilled、missing、unknown。数据源离线、权限丢失和覆盖不完整都只能得到 unknown。超时和反馈并发时用条件代次原子抢占，发送前再次复核。设备空闲等条件只唤醒待处理工作，不制造新工作。

### 3.3 一个新来源最少要实现什么

来源适配器只接受宿主为当前实例颁发的能力。支持内部代码、扩展 SDK 和无代码映射三条接入路径。内部代码可以在业务事务内写 Outbox。扩展不用直接访问 SQLite。对稳定 JSON 的自定义推送，用户选择预注册 schema 及字段映射即可。未知 schema 先进入样本预览，不能把未校验的数据直接交给 Agent。

```ts
type Observation = {
  nativeKey: string
  occurredAtMs?: number
  type: string
  schemaVersion: number
  subject?: { kind: string; id: string }
  payload: Record<string, unknown>
}
type Page = {
  items: readonly Observation[]
  nextCursor?: string
  complete: boolean
}
type SourceAdapter =
  | { kind: 'push'; admit(request: RawRequest): VerifiedReceipt
      decode(receipt: VerifiedReceipt): Promise<readonly Observation[]> }
  | { kind: 'pull'; read(cursor: string | undefined, signal: AbortSignal): Promise<Page> }
  | { kind: 'snapshot'; scan(token: string | undefined, signal: AbortSignal): Promise<SnapshotPage> }
  | { kind: 'transaction'; map(row: DomainOutboxRow): readonly Observation[] }
  | { kind: 'timer'; due(condition: ConditionVersion): Observation }
```

这些类型是接口草图。VerifiedReceipt、ConditionVersion 等由宿主在本地构造。凭据不下发给规则表达式。注册表对每个 sourceKind 声明事件 schema、字段敏感性、稳定身份策略、支持的历史跨度和授权要求。连接生命周期独立于规则；相同授权范围的多个订阅可以共享一个上游监听器，按引用计数关闭。启停、续约、限速、退避、租约、回放和来源健康由宿主管理。信号没有稳定去重能力时，明确降低保证等级。

**以库存快照为例**。一个只读工具每次返回商品 ID、仓库 ID 和数量。适配器只负责按受控分页读取，宿主按完整快照编号比较同一商品在同一仓库的数量。某商品的连续值为 12、7、6、13、8，规则是低于 10 时提醒。第一次 12 建基线，7 开启缺货周期 1，6 更新同一周期，13 关闭，8 开启周期 2。两次进入低库存都需要触发，即使第二次的值也为 7。缺页或授权失效时不能用空结果关闭周期。

该例可以把两个周期汇总到相同采购对话，也可以按周期各建一段。工作键选择商品和仓库，周期 ID 作为状态机子键。若要求每周期隔离历史则把周期加入分组键。把工具换成仓库推送只变更输入适配器。把低库存提醒换成每日补货汇总只变更规则、分组和动作。原来的会话绑定与审批实现都不用改。

## 4. 历史对话关联

### 4.1 先找同一件事，再找承接它的对话

```text
source receipt  1 ── 0..N facts
fact            N ── M    work           via verified references
work            1 ── N    bindings       only one active primary per purpose and audience
conversation    1 ── N    work           explicit aggregate chat allowed
work            1 ── N    batches        immutable once submitted
batch           1 ── 0..1 primary execution receipt
batch           1 ── N    deliveries     destination-specific
```

- **来源标识**定位外部投递。换采集方式或重复投递不应改变工作身份。
- **引用**定位一个客观对象。使用结构化元组，如任务、文件、订单或一次告警周期。需要稳定的命名域与资源边界。路径改变、资源重建、账号重连如何处理由来源验证，不能只靠名字。
- **工作键**建议为 `H(canonicalJSON([owner, resourceBoundary, purpose, groupingKey]))`。resourceBoundary 由经过授权的资源域决定，不能简单用传输连接 ID，否则同一对象跨来源永远无法汇合。不同主体之间即使 URL 相同也不能自动合并。保留带版本的元组用于核验和解释。
- **绑定**选择处理目标。存储随机 UUID workId、conversationId、expectedTranscriptId、Agent、项目、工作区、受众、generation、绑定来源与证据。conversationId 不编码业务信息。相同工作换对话只增加代次，不改历史批次。
- **检查点**说明哪些事实已经完整处理、哪些只是观察过。检查点与对话分开，换对话后只有仍在授权范围内的结构化结论可迁移。重置不意味着同意把旧历史带回来。

| 分组方式 | groupingKey 来源 | 适用约束 |
| --- | --- | --- |
| fixed | 用户确认的目标槽位 | 可在一个聊天中跟进多件事。若要分别记录完成度，工作键仍加对象子键，只共享目标 |
| by_reference | 领域核实的稳定引用 | 不含 automationId、消息 ID 或内容版本。不同意图能否共享工作由 purpose 确定 |
| window | 汇总槽位、时区和窗口起点 | 跨日、夏令时、晚到数据按明确时区与允许迟到时间处理 |
| per_event | 规范事实 ID | 仅适合独立请求。重放同一事实不能再建一次 |
| observe | 无 | 更新信号、检查点或取消待办，不分配对话 |

同一来源线程可以先后讨论多件事，因此保存的是「引用过」的多对多关系。只有唯一、已核实、仍有效且不与当前内容冲突的引用，才允许从该线程继承对象。多个明确对象分别处理，代词指向不明时只提供选择。不能把整条 Slack 线程、邮箱发件人或文件夹名称永久当作同一工作。

### 4.2 三种历史证据，三种权限

| 证据 | 允许做什么 | 不足之处 |
| --- | --- | --- |
| 用户在某个对话启用关注、明确选定目标或系统按授权新建并登记主绑定 | 后续可自动回到该对话，仍须复查身份、受众、代次及 transcript | 同一对话不意味着上次工作成功 |
| 经验证的工具结果、Task 来源、结构化交付、绑定过的文件或业务引用 | 推荐候选。确有用户授权的唯一原始目标关系才可直接沿用，例如已明确约定回 Task 来源对话 | 读过对象、曾经讨论过对象不代表同意后台写入 |
| 用户原文中的链接、标题、关键词或语义相似 | 仅用于候选召回与排序。无明确绑定时，即使只有一个高分候选也需确认 | 不证明对象身份、完成度、发信权限或受众 |

**先过滤权限，再返回候选。** 后台使用创建规则时已确认的私有来源上下文，重新解析当前 Agent、项目、工作区和身份。只有 Slack 等外部身份、没有合法的本地主人上下文时，不虚构一个来源对话去搜历史。可按已授权绑定执行，或者进入 Inbox 选择目标。用户允许创建新对话也不能自动获得跨会话搜索权。

1. 直接查 active binding。禁用、撤权、已归档、已删除、工作区变更、目标变为共享、transcript 不匹配任一发生，进入 paused 或 needs_confirmation。**失效绑定不是首次无绑定**，不得从历史再捞一个旧目标悄悄续跑。
2. 无绑定时查 `conversation_evidence`。新增工作在宿主验证完对象、用户确认和结果落地时写入 `scope, refKey, conversationId, transcriptId, entryId, relation, evidenceOrigin, version, observedAt`。写入应与原业务写入同一事务或走 domain_outbox。不能只靠进程内 [transcript-events](../../../src/session/transcript-events.ts) 监听。对删除、遗忘、撤权和重置执行失效。
3. 启用前的历史按需回查。参照 [deep-recall](../../../src/agent/context/deep-recall.ts) 先限制 owner 私聊、同 Agent、项目和规范工作区，限定 active transcript、启用历史权限、排除归档及内部执行聊天。调用 [canRecallConversation 和 canRecallHistoryEntry](../../../src/session/history-recall-policy.ts)，不能用范围更宽的 canSearchConversation 替代。用 [forgottenHistoryEntries](../../../src/memory-learning/forgotten-history.ts) 且不传事件原文，避免把外部文字当成用户要求恢复遗忘信息。
4. [transcript_fts](../../../src/storage/sqlite/transcript-repository.ts) 只作候选发现。限定范围后分批检索，先验精确 URI、稳定资源 ID 与受信工具记录，再验证原始字段。FTS 会拆词，且 [row-mappers](../../../src/storage/sqlite/row-mappers.ts) 只抽取部分文本，结构化结果可能没有索引。对用户消息调用 stripUserMessageForDisplay，排除系统注入、引用附件和自动化输入。缺少可验证作者或来源时降为弱证据。不能把全文搜索未命中当作从未做过。
5. 候选按已验证关系、精确原文引用、工作目的匹配、最近有关时间排序。最多展示三个允许查看的候选和理由。命中上限时明确标记截断。选择操作包括本次使用、以后都在这里、另开、忽略。一次性选择不写长期主绑定。拒绝记录限定于当前用途和证据版本。
6. 选择时带上 expectedRevision 和候选证据版本，事务内重验。未命中且策略允许新建时，用 [createConversation](../../../src/storage/sqlite/conversation-repository.ts) 原子建私有聊天和绑定。两个事件同时首次命中，写锁内第二次读取，唯一索引兜底，失败回滚整个建聊事务，不能留下空聊天。
7. 注入时仅提供变更、允许的结论、未决项及来源引用。原对话继续时由 SessionStore.loadMessages 加载模型上下文。隔离 Task 只拿经过筛选的上下文包，禁止从多段聊天拼出一段模拟历史。路由权限、读取权限、写入权限和外发权限分别检查。

**选择流程**

```text
resolve(rule, work, currentGrant):
  if denied(currentGrant): return blocked
  binding = lookupCurrentOrStopped(work)
  if binding exists:
      if invalid(binding) or conflictingExplicitTarget: return pause
      return resume(binding)
  if work has explicit authorized target: return bindAfterRecheck
  if history allowed:
      candidates = scopedEvidenceLookup(work)
      if candidates exist or search incomplete: return confirm
  if rule allows creation: return createOnce(work)
  return inbox
```

纠正主绑定时旧代次停止，尚未提交的批次重新规划，在途结果留在原批次，旧草稿失效。已发生的历史记录不搬运。删除后根据用户的保留设置只存必要的停用标志或直接停用对应订阅，不能保留可恢复原文的索引。没有重新授权时禁止跨账号迁移。

## 5. 事务、合批与执行

### 5.1 逻辑存储

以下是建议的持久状态。先复用现有事件、Task、输入和交付表。无需把每个逻辑对象都变成新服务。

| 表或扩展 | 关键字段和约束 |
| --- | --- |
| event_sources / event_receipts | 实例、授权版本、游标、最近核对、健康度。需要异步规范化才新增收件行，UNIQUE(source_id, delivery_key)，保存内容摘要与受控引用 |
| event_facts | event_id 主键关联 automation_events，保存 host scope、source_id、receipt 引用、版本、证据引用。无须复制 payload。老事实缺失授权字段时不能参与显式委托 |
| followup_rules / followup_selectors | automation_id、不可变 revision、owner、scope、策略快照。按 source_id、type、schema_version 检索候选。规则变动与索引同事务 |
| followup_matches | PRIMARY KEY(event_id, automation_id)，记录命中时 revision、状态、计划重试、租约代次及拒绝原因。按 due_at 扫描，重复投影不能重复执行 |
| followup_work / followup_refs | UNIQUE(scope_id, purpose, key_hash)，核对规范元组。保存工作状态、checkpoint_version、当前条件代次。来源引用是多对多边，带来源、证据和有效期 |
| conversation_evidence | 按 (scope_id, ref_key, relation, observed_at) 检索。历史条目、来源会话和 transcript 都要能反查失效 |
| conversation_bindings | PRIMARY KEY(work_id, generation)，对活动主绑定建部分唯一索引。保存 conversation_id、expected_transcript_id、受众、Agent、项目、授权版本、状态和用户选择证据 |
| followup_batches / followup_members | batch_id、work_id、generation、rule_revision、intent、窗口、输入快照摘要和状态。成员 UNIQUE(event_id, automation_id, work_id, intent)，同一事实可拆到多个工作 |
| followup_submissions | batch_id 唯一，关联 ready_event_id、automation_run_id 和一个 task_id + task_run_id 或 session_input_id 或宿主回执。分别建立非空唯一约束 |
| followup_conditions / followup_checkpoints | 持久到期条件、版本、处理成功的证据、覆盖范围、待解决项。按 work_id、handler、维度更新，不把版本强转整数 |
| 交付记录 | 直接复用 task_result_deliveries、task_outbox_items 等实际交付表。外部动作补充不可变目标、内容摘要、源版本、批准代次及结果待核对状态 |

关键约束示意，列名以最终迁移为准。

```sql
CREATE UNIQUE INDEX one_active_primary ON conversation_bindings(work_id)
  WHERE state='active' AND role='primary';

CREATE UNIQUE INDEX one_buffer ON followup_batches
  (work_id, generation, automation_id, rule_revision, intent)
  WHERE state='buffering';

CREATE UNIQUE INDEX one_inflight ON followup_batches(work_id, intent)
  WHERE state IN ('frozen','submitted','running');

CREATE UNIQUE INDEX one_fact_per_intent ON followup_members
  (event_id, automation_id, work_id, intent);
```

一个工作可以同时有一个冻结批次和一个缓冲批次。不同意图可以计算，但同一检查点维度使用版本条件写入，同一对话的输入由会话协调器串行。第一版将同一 scope、purpose 和对象的多个执行规则视为配置冲突，只允许一个负责执行，多条观察与通知规则仍可并存。规则无法静态判断重叠时运行时检查，冲突进入 Inbox。

[现有自动化存储](../../../src/automations/storage/automation-repository.ts) 用 INSERT OR REPLACE。增加指向 automations 的级联外键之前先改为 ON CONFLICT DO UPDATE 并验证更新不会删除订阅。现有 [pruneAutomationHistory](../../../src/automations/storage/automation-run-repository.ts) 默认清理超过 30 天的已投影事件，要保护未终结匹配、待决条件和需要重放的批次。完结后只留按用途授权的最小收据，不让长期绑定依赖事件正文永久保留。

### 5.2 七个提交点

| 阶段 | 一次短事务提交什么 | 中断后从哪里继续 |
| --- | --- | --- |
| T0 接收 | 收件凭证和受控内容引用，或原业务变更和 domain_outbox | 依收件键重试。平台 ACK 在提交后 |
| T1 发布 | 已验证事实、授权元数据和匹配行。多页采集还需提交对应游标 | 事实 ID 和匹配主键去重。已确认的页面可独立恢复 |
| T2 规划 | 核实归属后写工作、证据、绑定或待确认记录，并加入缓冲批次 | 慢速补读在事务外，提交时比较租约代次、权限和工作版本 |
| T3 冻结 | 冻结成员集合、目标代次、处理计划、证据摘要，发布 **一个** ready 事件与定向投递 | 提交失败成员和 ready 一起回滚。提交成功但未唤醒由 Dispatcher 下一轮发现 |
| T4 受理 | 受限任务创建和 submission 同事务；已有会话输入按稳定 clientMessageId 独立提交 | 已有 submission 返回原收据。提交输入后崩溃先查原输入 |
| T5 完成 | 验证业务证据，条件更新检查点、覆盖范围和工作状态，创建或关联结果交付 | 未达成不能更新成功基线。重复完成只认原回执 |
| T6 送达 | 原对话写入和 delivered 标记同事务，提交后通知。外部写入单独审批和核对 | 通知重试绝不重跑计算。远端未知时先确认 |

**T1 具体接点**。在 [ingestAutomationEvent](../../../src/automations/events/event-repository.ts) 新事件插入成功的同一事务，通过窄接口写入匹配行。确保所有来源都经过该接口，包括直接使用 automationEventPublisher 的内部 Outbox。匹配只做索引与有界字段处理，坏规则在保存时禁用或单独记录，不能阻塞事实入库。命中时记录规则版本，后续不能用最新规则重解释旧事实。现有 onEvent 投影继续服务主动感知，不能再重复生成显式匹配。对于内部 ready，要求可信调用点、已冻结批次和绑定关系一致，拒绝普通 webhook、手动运行及普通用户规则冒用。

**T2 具体接点**。在 [AutomationEventDispatcher](../../../src/automations/events/event-dispatcher.ts) 的生命周期中增加独立、有预算的规划 drain，沿用现有 SQLite 领取、续租、退避和死信模式。不能让网络等待阻塞原 dispatch 循环。通过 `WHERE state=? AND lease_epoch=?` 拒绝超时 worker 的迟到提交。重启只重新领取过期租约。需要主人选择、重新授权或等待条件时不占用执行槽。决策集合为 ignore、observe、invalidate、wait、confirm、execute。根据域内版本重读现状，不能用统一的最后到达覆盖全部状态。

**T3 批次算法**。短窗口内的到期时间为 `min(firstSeen + maxWait, lastSeen + quiet)`。窗口由本机已接收时间计算，业务窗口另按规则时区计算。到期时先读成员及 version，事务外补读并生成计划，短事务中再检查 version。新事实已入组就重新规划，超过最大等待时间则先封存一个截止序号，后续事实进入下一批，防止持续更新饿死。冻结后不能修改成员。删除和解决信号可以令冻结计划失效，不能静默改写已批准内容。

```ts
// Proposed call inside the same SQLite transaction as batch.freeze().
ingestAutomationEvent({
  id: 'ready:' + batch.id,
  source: 'followup',
  type: 'followup.batch.ready',
  subject: { kind: 'batch', id: batch.id },
  dedupeKey: batch.id,
  trust: 'system',
  correlationId: batch.workId,
  payload: { batchId: batch.id, revision: batch.ruleRevision }
}, { targetAutomationIds: [batch.automationId] })
```

批次成员表记录所有根事实。单个 correlationId 只用于追踪，不能当归属证明。保留首因与完整成员关系，链深从最大父深度递增。重复发布必须复用原事件的 ID、内容、来源及目标，并检查 deliveryCount。规则暂停或版本不符时不冻结。不要在事务内调用会立即异步 dispatch 的服务包装器。对未提交的事务，用 [afterSqliteCommit](../../../src/storage/sqlite/transaction.ts) 唤醒，轮询负责兜底。

**T4 执行选择**

- 推荐在 [AutomationActionSchema](../../../src/automations/domain/validation.ts) 和 [AutomationActionExecutor](../../../src/automations/service/action-executor.ts) 注册受管的 `conversation_followup`。执行时按既有 Run 持久化的 triggerEvent 加载批次并检查 readyEventId、automationId、revision、目标代次、权限和取消位。重放必须沿用原批次，手动重算创建新批次且默认不外发。
- 新动作的 AutomationRun 仅证明**已受理**。发布结果和成功通知都由工作状态负责，受理动作关闭默认成功广播。界面分开显示「已受理、处理中、待确认、已送达」。长任务不占整条规则的 runningRunId。取消工作须传播至实际输入或 TaskRun，只取消已结束的受理 Run 没有效果。
- 受限 Task 使用 [TaskApplicationService.create](../../../src/tasks/task-application-service.ts) 和真实 system actor。令 idempotencyKey 为 `followup:<batchId>`，冻结请求内容，指定 originConversationId、activation.start 和受限执行者，传 `linkRunningOriginInput:false` 避免绑定用户正在进行的其他输入。外层事务包住 create 和 submission，任何创建失败或没有有效 runId 都要回滚或进入经验证的等待状态。已有回执优先，不能假设重复 create 总能返回已结束的 runId。提交后由 [TaskRunDispatcher](../../../src/tasks/task-run-dispatcher.ts) 执行。
- 需要在指定聊天继续推理时抽取现有 [submitIfIdle](../../../src/gateway/service/session-input-coordinator.ts)，携带 expectedTranscriptId、delivery=next、clientMessageId、系统来源。新增不可信 event_context，在 [source-context](../../../src/agent/source-context/injector.ts) 里单独包裹，不能伪装成 trusted chat_schedule。先写提交意图，再锁内入队，最后绑定 sessionInputId。忙则等待，重置则停止。若无法在实际执行与恢复时收窄工具、历史及模型权限，改走只读 Task 或仅提示。
- [服务恢复](../../../src/automations/service/automation-service.ts) 当前会把运行中的中断记为失败。对新动作在通用失败分支前先核对 submission、taskRun 或稳定输入 ID。找到则恢复受理结果，未找到且确定没有效果时重试相同批次，无法判定时转核对。原运行的定向投递和告警保持一致，不能另起重复任务。

**T5 和 T6**。[Task 结果入队](../../../src/tasks/task-result-delivery-repository.ts) 已携带 originTranscriptId，[交付服务](../../../src/tasks/task-result-delivery-service.ts) 还检查 assignmentEpoch、任务版本与最新运行。对事件任务增加批次代次和目标 active_transcript_id 检查，在同一个写事务里完成。即使已有结果，权限变化也不能回填到另一段历史。结果交付可能因无可发布内容不入队，必须以任务终态和业务验证决定检查点，不能仅看通知。避免 Task 主更新、自动化成功、Proactive 三条路径重复提醒。

## 6. 接入实例，Slack 请求评审 → GitHub 增量复审 → 评论反馈

这一节只提供适配器实现。移除本节的领域代码，前五节仍可处理目录、任务、设备和时间事件。

### 6.1 消息接收与身份分流

[Slack 插件](../../../extensions/slack/src/plugin.ts) HTTP 验签后异步 dispatch 并立即返回，Socket 走 [socket-monitor](../../../extensions/slack/src/transport/socket-monitor.ts) 的 ACK 计时。需要在两条入口共享快速 admission，复用 [Envelope 校验](../../../extensions/slack/src/transport/event-dispatcher.ts)，只为已订阅范围保存必要的原生 ID、版本与受控引用。HTTP 在 [三秒确认窗口](https://docs.slack.dev/apis/events-api/) 内完成落库，不能等待拉 PR 或附件。Socket 不能让兜底 ACK 掩盖未持久接收的事件。

[app_mention](https://docs.slack.dev/reference/events/app_mention/) 指向机器人。观察「同事 @我」需已授权的 message 事件、明确的人类 owner Slack ID 和工作区。复用 [消息管线](../../../extensions/slack/src/inbound/message-pipeline.ts) 的访问策略，授权检查后、ambient 返回和 bot mention gate 前判断私人订阅。两个事件描述同一消息时，用 team、channel、原消息 ts、编辑版本做业务去重。明确给机器人的指令优先走渠道交互。私人订阅不能触发频道回复或已读表情。撤回/编辑也要经 [系统事件分支](../../../extensions/slack/src/transport/event-dispatcher.ts) 更新尚未处理的请求。

从已准入的内容提取链接，只解析授权 host 与规范路径，按预先选择的 GitHub 账号读取资源并核实稳定 repositoryId、PR number、本人角色和权限。一个链接产生一条核实引用。Slack 线程只保存引用边。无链接的追问仅在上下文唯一时继承。跨租户、私库不可读或账号歧义转待确认，不把 URL 当作授权。

### 6.2 老对话与复审依据

举例，C17 中用户贴过精确 PR URL，C56 只有同号 PR，C82 是另一个工作区，C90 在同一项目也提过精确 URL。先剔除 C82，排除 C56，展示 C17 和 C90 的授权证据。即便 C17 含一条 review 记录也只作为推荐理由。用户选「以后继续 C17」时，写入绑定代次 1。下一次 GitHub 事件核实出同一对象，直接查主绑定。若 C17 已重置，暂停并提示重新绑定，不能悄悄切到 C90。

现有 [本地 /review](../../../src/chat-commands/builtins/review.ts) 支持工作区差异、分支与提交，[ReviewOutput](../../../src/review/review-types.ts) 可复用展示，但 target 文本不能证明远端仓库身份。模型失败有本地摘要回退，[review_trace](../../../src/agent/service/process-direct-streaming.ts) 的 end 也不足以证明完整审查。新处理器单独保存真实版本、评审人、审查范围、覆盖文件、遗漏原因、规则版本、已核实发现和证据链接。GitHub 本人提交的远端 Review 只能证明有该记录，不能证明具体本地会话或所有代码均已看过。

### 6.3 实际复审与回复

1. 通过当前授权读取 PR 元数据、最近评审、[评论和讨论串状态](https://docs.github.com/en/graphql/reference/pulls)。订阅 [PR、Review、行评、讨论串和普通评论](https://docs.github.com/en/webhooks/webhook-events-and-payloads)。托管来源必须先验证覆盖范围。缺少事件时对已绑定对象核对，原生 GitHub [投递失败不会自动重发](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks)。
2. 冻结目标为基准分支提交 B、当前提交 H、比较基线 M。上次成功完整审到 A。若 A=H、基线与要求均未变且无新问题，复用结论。若只有讨论变化，按讨论串生成答复。若 A 是 H 的祖先且基线可信，用 A 到 H 的差异确定新增影响，再对照 M 到 H 的完整当前差异检查旧发现和依赖。强推、基线变化、缺少 A 或范围变化时重新计算覆盖。
3. [Compare](https://docs.github.com/en/rest/commits/commits) 文件列表仅在第一页，最多 300 个文件。[PR Files](https://docs.github.com/en/rest/pulls/pulls) 最多返回 3,000 个文件。核实分页、计数、二进制、重命名和截断。可用经授权的只读对象快照补足，禁止在用户工作目录切分支、执行仓库脚本。无法证明完整时标 partial，记录已核实的范围，不能推进完整基线。
4. 运行中 H 变成 H2 时，保留「审至 H」的证据，下一批再核 H2。旧结果不得标成 H2 的结论。保留 T7、T8 各自的版本和待答状态。isOutdated 只表示代码位置过时，isResolved 才表示讨论已解决。手动答复需要核实本人在问题之后确实覆盖了该问题，不能用「我又发过消息」结清所有讨论。
5. 对外反馈走真实任务的 [Task Outbox](../../../src/tasks/task-outbox-service.ts)。首版仅站内草稿。开放确认发送时锁定发送身份、仓库、PR、讨论、原评论、问题版本、head、文本摘要和过期时间。审批只允许改正文并重新计算摘要，不能仅检查 toolRef。[REST 行评回复](https://docs.github.com/en/rest/pulls/comments) 目标是顶层评论 ID，普通 PR 评论使用独立接口。Slack 催审回执另行授权。正式 APPROVE、合并、解决讨论均不在这项授权内。
6. 外发之前重读远端，失效则撤销。外部写入无法与本地事务原子提交。超时标为待核对，不能被普通 failed 重试直接领取。先取服务端回执，若只凭相似内容无法判定则保留人工核对。诚实显示外发竞态，无法保证外部系统恰好一次。

## 7. 实施切片与验收

| 变更 | 交付与验证 |
| --- | --- |
| 1 来源契约 | 先修复日历契约与先记游标问题。来源注册、脱敏回放、来源 → 真实 Event Hub 契约测试，覆盖内部 Outbox、快照、推送、时间。仅影子运行 |
| 2 通用路由 | 实现 fixed、by_reference、observe，任务阻塞与本地目录两个非通信来源先验收，建立权限、绑定、候选、撤销和回放。按需补 window、per_event |
| 3 批次受理 | 新动作、定向 ready、短事务提交、Task 或输入回执、恢复与诊断。生产前用故障注入覆盖 T0–T6 |
| 4 评审处理器 | 再接入 Slack 和 GitHub，演练旧对话确认、版本变化、同线程多 PR、撤回、手动答复和过时草稿。验收前仅允许只读和站内草稿 |
| 5 受控交付 | 单目标审批、执行栅栏、未知结果核对，按实际平台能力决定开放范围 |

拟议管理接口放在已认证的 `/api/automations/:id/followup` 下。GET 返回规则、来源健康和生效范围，POST /preview 限授权样本、无生产写入，GET /batches/:batchId 返回因果链、脱敏证据和阶段，POST /bindings/resolve 带 expectedRevision、候选令牌、作用范围和 Idempotency-Key，POST /batches/:batchId/reconcile 只恢复未完成阶段。跨规则 ID 拒绝，绑定候选需服务端重验，默认不返回原文。同步更新 [lazy-bundles](../../../src/gateway/hono/routes/lazy-bundles.ts)、正反映射断言和真实 Gateway 鉴权测试。

新表按 [当前 schema](../../../src/storage/sqlite/schema.ts) 的下一可用版本升级。保留 v202 起升级链、WAL 一致备份、完整性验证及 Node 和 Electron 迁移资产。关闭功能时停止新匹配、撤销未提交批次、保留已执行回执，不能破坏已有自动化。指标按来源统计接收滞后、覆盖缺口、冲突和死信，按工作统计误关联、确认率、合并率、过期结果拦截、重复执行与未核实外发。日志不写正文、授权头或完整外部 URL。

### 可复现实验

在仓库根目录运行 `pnpm exec tsx experiments/event-followup/verify.mts`。仅使用内存 SQLite。它调用实际历史权限、FTS、会话、事件仓库、TaskApplicationService 和 DomainOutboxDispatcher，临时表模拟绑定、成员和受理收据。示例路由器使用已验证的引用作为输入，未实现真实平台鉴权与对象解析。

实测七组断言通过，覆盖跨来源键和扇出、历史范围和歧义、唯一绑定、事务回滚与重放、Task 受理与原 transcript、重置和代次、内部任务与其他来源路由。另有一项已复现的日历生产者与目录不兼容，单独输出 KNOWN GAP。已有 8 个相关测试文件共 198 项通过。未做外部订阅、真实账号读写、多进程竞争、真实崩溃恢复或新链路端到端验证。
