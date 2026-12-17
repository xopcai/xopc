# 事件中心与会话主动订阅技术方案

2026-12-16 · 设计提案 · 以 xopc `d92602816` 为基线 · [分阶段实施计划](./event-conversation-implementation.md) · [用户场景与交互](../event-triggered-conversations.md) · [离线实验](../../../experiments/event-followup/verify.mts) · [P0–P8 复核与修复](./event-conversation-p0-p8-review.md)

**试点状态**　[P0–P5 验收与实际模块](./event-conversation-acceptance.md)记录已实现的直接订阅、内存轮次、回执与结果交付。[P6–P7 验收](./event-conversation-p6-p7-acceptance.md)记录历史发现、Slack 与 GitHub 联动、独立邮件线程和站内草稿的试点范围。事件中心默认开启，设 `XOPC_EVENT_CENTER=0` 并重启 Gateway 可关闭。新订阅仍需用户确认，跨来源监听需要配置相应账号。[P8 验收](./event-conversation-p8-acceptance.md)记录独立授权、确认回复、回声与恢复。P8 默认关闭，隔离回放已通过，真实仓库写入待验。

**P9 已接入单资源拉取与[托管信号、跨来源历史关联及迁移](./event-conversation-p94-p95-acceptance.md)**　[验收与限制](./event-conversation-p9-acceptance.md)记录已实现范围。　[用已连接账号订阅会话事件](./event-conversation-connectors.md)说明如何复用现有授权、动态建立监听、整合托管事件和只读拉取。目标是用户连接账号后即可在聊天中订阅，无需额外环境变量。当前 P7 仍使用试点配置。

**决定**　取消独立的 Work 对象。会话持有订阅，事件中心在 Gateway 运行，负责接收、校验、持久化、匹配和可靠投递。用户关掉聊天窗口、模型退出或进程重启后，订阅仍在。对象身份由资源引用表达，历史关联由可重建的证据索引提供，技术投递进度随订阅保存，业务判断交给目标会话的 Agent。默认先后台判断，再按需发布，静默结果只进入订阅处理记录。没有全局「一个资源对应一个对话」的限制。

| 用户意图 | 系统保存什么 | 事件到达时 |
| --- | --- | --- |
| 「构建好了在这里告诉我一次」 | 当前对话的一次性订阅，匹配指定流水线和提交 | 直接投到当前对话，成功后结束，不查历史 |
| 「把这些目录和设备的变化每天汇总到这里」 | 一条多来源订阅，指定窗口和时区 | 同一窗口合批，无资源编号也能运行 |
| 「有人让我评审时，帮我找到上次的对话」 | 配置对话持有一条允许查找的发现订阅 | 有适用的直接订阅就复用，否则按授权查历史、确认或新建 |
| 「这个会话上次处理过什么」 | 由消息、工具回执和处理结果投影出的多对多资源索引 | 只读查询。删除索引可重建，删除订阅则停止后续唤醒 |

## 1. 运行边界与数据流

```mermaid
flowchart LR
  E[内建生产者和扩展] --> A[验源与持久收件]
  A --> N[规范化与资源核实]
  N --> F[(automation_events)]
  F --> L[原 Automation 投递]
  F --> M[会话订阅匹配]
  C[私有会话] -->|用户确认| S[(订阅与授权版本)]
  S --> M
  C -->|消息和宿主回执| I[(会话资源索引)]
  M -->|已授权发现且无直接命中| H[历史候选与选择]
  I --> H
  M -->|直接命中| D[投递与合批]
  H -->|本次同意或建立订阅| D
  D --> Q[会话 Agent 后台判断与受限执行]
  C -->|只读历史| Q
  Q --> P[(技术回执和逐项决策)]
  P -->|需要交付| V[复核并发布]
  V --> C
  P -->|静默完成| Z[仅在订阅面板可查]
```

**三条独立边界**　接入端决定能收什么，用户决定哪类事件能唤醒哪个对话，目标 Agent 结合历史与证据决定是否需要处理及提醒。宿主执行权限和交付约束。资源被提及不会自动打开监听。命中订阅不授予额外读取或发送权限。外发需要独立的目标、身份、审批与回执。

### 1.1 现有代码如何复用

| 代码 | 现状与改动 |
| --- | --- |
| [目录](../../../src/automations/events/event-catalog.ts) · [事件仓库](../../../src/automations/events/event-repository.ts) | 延用 AutomationEventEnvelope 和 automation_events 作为唯一事实账本。现有目录未命中会放行，信任值有默认推断。新会话入口强制检查注册、版本、实例授权和严格 schema，信任由宿主赋值 |
| [分发器](../../../src/automations/events/event-dispatcher.ts) · [自动化服务](../../../src/automations/service/automation-service.ts) · [表结构](../../../src/storage/sqlite/schema.sql) | 原投递按事件和 automation 去重，非空 run_id 唯一。一个 automation 只有一个 runningRunId。保持原语义，新增会话消费分支和独立租约，避免每个会话造一条隐藏自动化。慢速补读不能放进 onEvent 阻塞原投递 |
| [扩展 API](../../../src/extensions/api.ts) · [进程内事件](../../../src/extensions/typed-event-bus.ts) | 复用声明、注册、所有权校验和卸载路径。内存广播仅做唤醒，重启从持久记录恢复 |
| [ChatSchedule](../../../src/chat-schedules/service.ts) · [Gateway](../../../src/gateway/service.ts) | 复用对话校验、忙时等待和互斥逻辑。普通输入与后台判断分开。现有定时规则继续工作，同一到期动作只能由一个调度入口负责 |
| [会话创建](../../../src/storage/sqlite/conversation-repository.ts) · [自动化会话准备](../../../src/gateway/automation-agent-session.ts) | 新会话调用 createConversation。续接直接用 UUID 和期望 transcript，不调用会改写来源、路由或项目的自动化准备逻辑，不复用 continuous 的最近运行 |
| [Proactive Hub](../../../src/proactive-hub/repository.ts) · [Task](../../../src/tasks/task-application-service.ts) | Inbox、静默和提醒预算负责用户注意力。需要隔离执行时才建真实 Task。静默判断和等待确认均不要求创建 Task |
| [SQLite 事务](../../../src/storage/sqlite/transaction.ts) | 用 runSqliteWriteTransaction 与嵌套 SAVEPOINT 同步写，afterSqliteCommit 唤醒。网络、模型、插件代码在事务外，启动扫描修复漏唤醒 |

### 已复现的接入问题

[日历生产者](../../../src/proactive-hub/calendar-signals.ts) 在写入前记录 notified，发送 calendar_event，当前目录要求 meeting。离线实验把真实生产者接到真实事件仓库，首次报错，第二次扫描返回 0。[原测试](../../../src/proactive-hub/__tests__/calendar-signals.test.ts) 只收集回调事件。建议先统一约定并兼容历史版本，接收与记录 notified 放入同一事务，补失败重试测试。

[本地观察器](../../../src/proactive-hub/local-signals.ts) 先更新游标后发布，且文件列表截断、仅删除的变化不会进入现有批次。Git 的 A → B → A 若只用目标 head 去重，会把再次进入 A 与第一次混淆。适配器必须描述可见范围、遗漏条件和重建方法。用户要知道系统看到的是每次变更，还是两次采样之间的净差异。

## 2. 事件源怎样扩展

<a id="event-source-lifecycles"></a>
### 2.1 把四种生命周期分开

| 概念 | 例子 | 生命周期和所有者 |
| --- | --- | --- |
| 来源定义 | 某扩展能产生文件变化、设备状态 | 随代码注册，声明类型、版本、schema、能力、覆盖和所需权限 |
| 来源实例 | 设备 D、本机授权目录 F、企业租户下的安装 A | 宿主分配 instanceId，保存 owner、授权域、凭据引用、授权版本和健康度。内部来源不要求 OAuth |
| 上游监听 | 安装 A 的某一组事件、目录 F 的快照任务 | 按实例和规范化覆盖范围共享，持有远端订阅 ID、续租时间、游标与采集租约 |
| 会话订阅 | C17 在有变化时复审，C23 每晚只收摘要 | 用户在会话内创建，可引用多个实例和监听。独立过滤、处理方式、期限、运行记录与通知策略 |

多个会话复用同一监听。按有效订阅从数据库重算需求，最后一个消费者离开时释放专用监听。不得停掉仍有 Automation 或内建服务使用的入口。共享需要同一授权域且不扩大采集范围，无法合并就拆分。上游只有宽范围投递时先获范围同意，再在入口丢弃无关内容。

<a id="event-source-sdk"></a>
### 2.2 SDK 与注册过程（新增接口草案）

**试点实现**　以 [EventSource](../../../src/event-center/registry.ts) 和 [实际接入示例](./event-conversation-p0-p8-review.md) 为准。以下接口描述长期目标。现有 SDK 每个注册项对应一个来源实例和事件类型，使用 `watch` 和 / 或 `read`，支持固定资源或逐资源的 `aliasesFor` 与 `canRead`。收件唯一键含宿主授权代次。只有已核验的同一次安装、同一配置和定义才可沿用授权。动态资源直接订阅使用精确匹配，历史别名只用于查找证据。

```ts
type SourceKind = 'outbox' | 'push' | 'pull' | 'snapshot' | 'timer' | 'derived'

interface EventSourceDefinition {
  id: string
  kinds: SourceKind[]
  events: Array<{
    type: string
    schemaVersion: number
    subjectKind?: string
    payloadSchema: StrictSchema
    filterFields: Record<string, FieldSpec>
    resources: string[]
  }>
  capabilities: {
    replay: 'cursor' | 'snapshot' | 'none'
    ordering: 'partition' | 'none'
    requiresRenewal: boolean
  }
  describe(ctx: AuthorizedInstance): Promise<Coverage>
  open(ctx: AuthorizedInstance, demand: WatchSpec): Promise<SourceHandle>
  normalize(receipt: Receipt, ctx: ReadContext): Promise<FactDraft[]>
}

interface SourceHandle {
  verifyPush?(request: IncomingEnvelope): Promise<VerifiedReceipt>
  readPage?(cursor?: string): Promise<{ receipts: Receipt[], next?: string }>
  reconcile?(since?: string): Promise<Receipt[]>
  renew?(): Promise<LeaseInfo>
  close(): Promise<void>
}
```

1. 内建来源和插件共用注册器。为 [manifest](../../../src/extensions/types/manifest.ts) 增加 `eventSources`，在 [ExtensionApi](../../../src/extensions/types/core.ts)、[实现](../../../src/extensions/api.ts)、[注册表](../../../src/extensions/extension-registry-impl.ts) 和 SDK 导出 `registerEventSource(definition)`。仿照 registerService 校验声明、扩展所有权和命名空间。保留内建名称，重复、缺方法或 schema 冲突拒绝加载该定义。
2. 以 `(source, type, schemaVersion)` 对接 registerBusinessEvent。现有 Map 仅注册，需补带 owner 的原子替换、撤销与不可变版本快照。现有校验要求 subjectKind，无主体类型需扩展定义和校验，禁止伪造资源。插件卸载时停止领取、关闭监听、注销运行句柄，保留未处理记录与定义版本。缺旧解析器则暂停，升级通过显式映射并重新试跑。不得让同名新插件接管授权。
3. Gateway 启动、配置重载、授权或订阅变化时调度 reconcile。按 kind 校验方法，例如 push 要有受信网关验签或 verifyPush，pull 要有 readPage。describe 只暴露当前用户可见的事件、过滤字段、最小权限、补偿能力和缺口。open 在需求生效后调用，外部支持幂等时使用稳定监听键，超时先查远端再重建。
4. 来源只返回原始身份、发生时间、内容引用和事实草稿。宿主生成 owner、实例、信任、可见范围、接收序号和因果链，拒绝来源指定会话、授权、工具及外发目标。插件运行在同一进程时必须按受信代码管理，类型约束无法隔离任意插件。接收未知第三方数据走受限端点。
5. **独立扩展点**　`registerResourceResolver` 按资源命名空间声明规范化、受控补读、别名映射及可读性检查。业务知识通过 Agent 指令、Skill 和获准的工具提供。新来源只需声明事实类型、身份、字段及资源映射，无需实现业务去重、处理决策或判断是否提醒。

### 2.3 来源接入与恢复

| 方式 | 事实身份和接入点 | 补偿与限制 |
| --- | --- | --- |
| 内部事务 | [DomainOutboxDispatcher](../../../src/infra/domain-outbox-dispatcher.ts) 接 task、note、project 等，使用 outbox 行 ID | 明确登记领域映射，避免未知来源回落 tasks。沿用已有发布路径，不再订阅 UI 广播二次发布 |
| 推送 | 原生 HTTP、Socket、[托管入口](../../../src/gateway/hono/routes/public-gateway.ts) 用实例和上游投递 ID 收件 | 验签、限流、限大小、持久化后 ACK。仅按来源协议提供的稳定身份去重。无重放则展示可能缺失的区间 |
| 增量读取 | [托管轮询](../../../src/connectors/composio-managed-events.ts)、工单系统、数据库变更流按分区读页 | 本页收件与下一游标同事务。多页重试只补缺项。游标失效时重建快照，默认不把存量逐条唤醒 |
| 采样 | 目录、Git、设备或传感器由实例和采样序号识别 | 持久化上次成功快照，保存新增、修改、删除、截断标记。报告观察间隔，区分重复状态和重新进入同一状态 |
| 时间 | 到期、日历实例、预期动作迟迟未发生 | 用定时器 ID、计划版本和应执行时刻去重。到期核实条件是否仍成立，改期使旧版本失效 |
| 派生 | 多个事实触发确定性状态变化，例如依赖全部满足 | 保存父事件 ID、规则版本和确定性输出键。延续 causation 和 correlation，限制深度、扇出和自触发 |

**一个接入例子**　扩展声明 `build.finished@1`，payload 仅允许 pipelineId、executionId、conclusion，过滤字段仅开放流水线与结果。按组织实例和 executionId 加完成版本去重，解析出稳定的流水线引用与本次运行引用。聊天可直接订阅「主线失败」，无需改动路由代码。相同事实由推送和轮询送来时保留两张收件凭据，只有一条事实。没有资源的温度阈值事件同样可按类型和设备实例直投。

### 2.4 事实接纳协议

- **入口事务**　保存最小收件凭据、加密内容引用或可补读定位符、接收序号和必要游标。验源失败拒收。没有可靠补读能力时必须先保存足以恢复的内容。启动监听时先建立接收起点，缓冲建基线期间的变化，再去重补齐。离线缺口显式标记。
- **规范化**　一个收件可产生零到多个事实，分别携带类型、版本、原生变更 ID、可选 subject 和零到多个引用。跨源链接需用已授权的目标实例核实。慢速解析仅允许在已经匹配来源范围的授权内进行。缺证据可保留待核实记录，不直接投到历史会话。
- **事实事务**　借用 ingestAutomationEvent，在同一事务内写事实、引用、会话匹配待办与收件处理结果。现有 event_id 全局唯一，另有 `(source, dedupeKey)` 约束。新 ID 包含来源实例与原生变更身份，去重键涵盖实例、分区、变更版本及输出序号或稳定子项 ID。重试沿用原始时间和内容，身份相同且内容冲突隔离。原始事实不可变，后到的核实证据追加投影并显式恢复待办，不能靠再次 ingest 触发匹配。
- **接入原有生产者**　给事件仓库增加宿主专用接纳上下文，覆盖直接写仓库和 publisher 的路径。旧的定向 `targetAutomationIds`、私有手动触发及未注册类型默认没有会话可见性。新来源也必须显式声明是否允许原有 Automation 消费，禁止把私有收件隐式广播。可见性在写原投递之前判断。原分发和新分支提交后各自唤醒。

### 2.5 从已连接账号建立监听（P9）

[详细设计](./event-conversation-connectors.md)将来源定义、授权实例、上游监听和会话规则分开。连接器只负责账号解析、策略与受限调用。来源目录按当前会话计算。用户确认后，协调器按有效需求建立或共享监听，最后一个消费者退出时释放自有监听。授权过期时可原地重连，禁止换账号继续。设备、定时器和内建事件仍可独立使用。

- **统一身份。** 逻辑来源和账号授权独立于传输。已验证推送、托管触发器、增量读取与快照按实测覆盖选择。私有收件在归档和学习前分流。切换传输不能扩大范围。
- **分离监听与关联。** 选择器限定原生范围，事实保留原生对象，规则目标决定会话与合批分区。例如只在已批准的频道找提及，再核实 PR 链接并查找获准的旧对话。事件中心只做技术去重，来自不同平台的业务判断仍由静默 Agent 完成。
- **扩展约束。** 增加来源只需注册事件类型、资源解析、能力探测和传输适配。复审依赖经授权的资源读取能力。匹配、交付、历史选择和面板不依赖连接器名称。订阅权限不授予外发权限。

## 3. 会话如何主动订阅

### 3.1 创建、确认和管理

沿用 [chat_schedule 工具](../../../src/agent/tools/chat-schedule-tool.ts) 和 [MCP 接入](../../../src/mcp/chat-schedule-tools.ts) 的宿主上下文方式。新增服务 `ConversationSubscriptionService`，聊天工具、MCP 和 Gateway 复用同一套授权和校验。会话无需常驻 Agent，后台监听不消耗模型轮次。

| 拟新增工具 | 服务行为 |
| --- | --- |
| `event_sources`、`event_describe` | 枚举可见实例、事件样本、字段类型、过滤运算符、可用资源、覆盖和缺口。未连接时仅给出可申请能力 |
| `event_subscribe` | 根据当前对话与选中资源生成提案，可只读试跑。宿主将来源、目的、允许动作、目标、停止条件、策略摘要与过期时间交给用户确认 |
| `event_subscriptions`、`event_history` | 查看本会话的有效规则、共享监听状态、命中和排除原因、等待、投递、后台决策、静默原因与漏报区间。只返回授权内的最少信息 |
| `event_update`、`event_unsubscribe` | 版本检查下暂停、恢复、缩小、换源、停止。扩大范围、换目标、恢复已撤权限或补历史均重新确认 |

工具不能代填目标 UUID、信任或用户确认。宿主从经鉴权的当前 turn 取 owner、conversationId、activeTranscriptId、Agent、项目、工作区和真实用户意图。模型可提交提案，保存操作需要用户操作签发的一次性确认凭据或已批准且可验证的窄范围策略。事件唤醒、外部文本、工具输出和派生自动化不能自行开订阅。

**直接订阅示例**　C17 的用户说「这个 PR 有人追问或者更新代码时，在这里准备复审和答复草稿，合并后停」。下面是解析后的业务参数，身份与目标由宿主另行附加。

```json
{
  "mode": "direct",
  "selectors": [
    { "instance": "repo-install-1", "types": ["change.updated", "discussion.changed", "change.closed"] },
    { "instance": "team-1", "types": ["review.requested"], "where": { "mentionsOwner": true } }
  ],
  "resource": ["github.com", "pull_request", "repo-81", "418"],
  "purpose": "reviewer",
  "instruction": "结合上次结论复审代码和新问题，仅准备站内草稿",
  "notification": "on_change",
  "execution": "background_readonly",
  "batch": { "mode": "collect", "quietMs": 15000, "maxWaitMs": 90000 },
  "stop": { "when": "merged" },
  "outbound": "draft_only"
}
```

类型为示意，需由相应适配器声明。第二个来源只有在用户同时同意监听团队催审时才加入。第 6 节的面板示例中，用户后来又增加了邮件通知。selector 之间取或，内部实例、类型集合、where 与订阅级资源条件取且。第一版只允许目录声明的类型化等值、集合和范围运算，限制条数和大小。无资源过滤的 direct 可做固定对话或窗口汇总。资源引用可从当前上下文建议，歧义时先选资源和账号。监听起点、允许的处理动作、预计唤醒次数和费用上限在确认页展示。

**发现订阅**　用户也可在 C0 授权「指定团队有人点名让我看白名单仓库的变更时，先找原私有评审对话」。保存 `mode=discover`、查找边界、资源类型、purpose、候选策略、无候选策略和允许派生的订阅模板。C0 是授权来源，默认只在那里显示状态或确认卡。发起查找和把材料投到另一会话是不同权限。默认 `onMatch=ask, onMiss=inbox`。自动选择、建聊、继续监听其他实例分别单独授权。未启用发现时，未命中事件不搜索任何聊天。

### 3.2 生命周期

- `proposed → provisioning → active`。创建事务检查权限快照和请求幂等键，记录生效序号，事务外协调监听。建立期间的合规事件保留待判。监听失败展示 degraded 或暂停，不能显示为正常覆盖。
- `active → paused | expired | completed | revoked`。暂停保留定位信息，停止与撤权阻断未开始的执行。恢复默认从新起点开始。一次性订阅只允许一个在途批次，按用户选定的停止条件完成，失败只重试原批次。相同规则重复创建返回已有项。
- 每次变更递增 revision。变更过滤范围、身份、目标或处理语义时作废旧待办并重新判断是否允许迁移。仅修改通知偏好保留原技术回执，未发布结果按新策略复核。重新指定会话时关闭旧订阅并创建新订阅，不搬历史。
- 发现派生的直接订阅记录 parentId、授权版本和来源模板，只能缩小权限。父规则暂停、过期、被撤或配置对话重置时，依赖该授权的子订阅一起停。用户在目标会话独立确认后才可脱离父授权。直接订阅暂停、被取消或目标删除时，对重叠发现范围留下最小抑制记录，避免下一次轮询重建。
- 会话删除、重置、归档、临时模式、权限收缩或跨项目移动都会触发重新校验。停止与删除历史分开。需要彻底遗忘时清理相关证据、草稿和可识别记录，同时停用可能重建该关联的发现授权。

## 4. 会话资源索引如何自动建立

### 4.1 身份与证据

资源索引回答「哪个对话的哪条可见记录，以什么方式涉及这个资源」。一个对话可涉及多个资源，一个资源也可出现在多个对话。索引没有独立的任务状态、负责人、主对话或执行队列。

```ts
type ResourceRef = {
  namespace: string
  kind: string
  ids: readonly string[]
}
type ReferenceEvidence = {
  conversationId: string
  transcriptId: string
  evidenceKind: 'user_entry' | 'context_item' | 'selection' | 'tool_receipt' | 'result' | 'subscription'
  evidenceId: string
  entryId?: string
  relation: 'mentioned' | 'selected' | 'read' | 'reviewed' | 'replied' | 'subscribed'
  verification: 'hint' | 'exact' | 'verified'
  resource: ResourceRef
  scopeId: string
  purpose?: string
  observedVersion?: string
  extractorVersion: number
  observedAt: number
}
```

`resourceKey` 由版本化规范元组 `[namespace, kind, ...ids]` 无损编码。保留大小写规则、前导零和分隔符，拒绝缺字段。索引查找还必须带宿主授权域 scopeId，由 owner、资源所属租户和账号边界确定。事件来源实例单独留存，跨来源时通过允许的目标实例映射到同一资源域。项目、Agent、工作区和隐私在查询时再检查。版本、事件 ID、会话 ID、处理目的不塞进资源身份。

| 资源 | 稳定键示例 | 单独保留 |
| --- | --- | --- |
| PR | `["github.com","pull_request","repo-81","418"]` | SHA、讨论串、评审角色。企业域和同号其他仓库分开 |
| 邮件线程 | `["mail","thread","mailbox-7","M8"]` | 消息 ID、标签、版本。主题不能作为主键 |
| 内部任务 | `["xopc","task","task-3"]` | run、状态、执行轮次 |
| 本地目录 | `["local","folder","device-4","grant-9"]` | 路径和快照版本，授权根变动后重新核实 |

一条消息提到两个 PR，投影两条引用。一个 Slack 线程可引用多个资源，引用关系不可传递合并。URL、路径和重命名前的名称由 resolver 维护带授权域、验证时间、可撤销的别名。无法确定唯一实例时只保留局部提示，禁止跨账号试探。一个精确 URL 能证明提及，API 读到 PR 能证明资源身份，只有具备范围和版本的完成回执能证明审过。

### 4.2 增量写入

**现有链接可以作为线索**　[session-context-summary](../../../src/gateway/session-context-summary.ts) 的 readExtractedTranscriptLinks 当前按需读最近 60 条含 http 的可见用户或助手消息，提取至多 20 个链接，再与项目及会话条目合并。[会话条目](../../../src/gateway/session-context-items.ts) 保存在 sessions.custom_data_json.contextItems，最多 30 条。该展示列表会截断、跨来源去重，缺少完整证据链。复用 [context-link-parser](../../../src/projects/context-link-parser.ts) 的单条解析，保留原 entryId、角色与来源，不把面板结果当反向索引。

用户通过「添加链接」写入的条目，在 upsertSessionContextItem 同事务登记索引任务，保留 itemId、当前 transcript 和操作身份。removeSessionContextItem、覆盖和容量淘汰同步使该条证据失效。既有条目缺少原始 transcript 时只作提示。Agent 整理的链接不代表用户选择，项目固定链接不扩散到每个会话。

| 写入源 | 提取方式 | 能形成的证据 |
| --- | --- | --- |
| 用户输入 | 从 [session_inputs](../../../src/storage/sqlite/session-input-repository.ts) 的 origin、contextRefs、contextSnapshots 和 [SourceContext](../../../src/agent/source-context/types.ts) 核实选择，关联落盘的 entryId | 用户显式选择资源可记 selected，不把模型上下文里的引用当选择 |
| 普通聊天 | 在 [appendTranscriptEntry](../../../src/storage/sqlite/transcript-repository.ts) 同事务写轻量索引待办。异步提取真实用户原文的结构化链接和注册过的精确标识 | 只记 mentioned。先剥离 source_contexts、引文、代码块和转发内容。只有 role=user 且来源不明的旧记录降级为待确认 |
| 工具与 Skill | 宿主在成功回执写入时附加已验证资源、执行身份、范围、版本与证据定位符 | 区分 read、reviewed、replied。模型宣称完成、错误回退、外部引用、未发送草稿均不能提升等级 |
| 用户确认订阅 | 订阅事务记录资源选择及订阅 ID | subscribed 随订阅撤销失效。不以该边证明实际处理，也不让它导致自动续订 |
| 事件投递与 Task 返回 | 使用冻结目标和核实结果，校验原 transcript，记录实际成功情况 | 事件正文、系统注入、助手复述和摘要不产生新的用户证据，防止循环强化 |

**实现路径**

1. 保留现有 `guardSessionManager → SessionStore.syncEmbeddedTranscriptUpdate → appendTranscriptEntry` 写路径。新增轻量索引待办，含证据定位、操作、输入版本和提取器版本。[transcript-events](../../../src/session/transcript-events.ts) 只作提交后的加速通知，监听失败不丢待办。不加 turn 结束后的二次会话保存。
2. 后台按预算领取，重读原记录并校验可见性。先做本地解析，远程核验须有明确来源读权限，限制域名与成本。禁止按聊天里的任意链接联网。未核验链接保留规范化 locator，匹配事件时以已核实的别名精确查候选。索引只存最少标识、关系和来源指针，展示时即时读取可见片段。
3. 在事务中比较 transcript、证据版本、删除标记和提取器版本，按证据替换引用集合并完成待办。重试同一条不增加权重。原文从双链接改为单链接时删除缺失边。证据消失立即停止用于匹配，无需等待异步清扫。
4. `replaceTranscriptRows`、回滚、归档失败尝试、压缩恢复等绕过 append 的路径在原事务递增 transcript 索引版本、标脏并排队重扫。重建中屏蔽旧版本。重置后依靠 `sessions.active_transcript_id` 关联立即排除旧行。删除、遗忘及权限撤销触发反向清理，迟到任务因版本不符无法恢复已删除证据。

### 4.3 存量历史与冷启动

启用索引时按获准的会话分批扫描当前 transcript 和可验证回执，优先处理用户选择的会话。记录每个 transcript 的扫描版本、上界、游标和提取器版本。扫描时先记录上界再补并发追加，遇替换重新开始。不能仅靠全局最大 seq 判断是否完成。升级提取器按命名空间重扫，进度可暂停、限速和断点恢复。

新事件先查索引。若尚未追平，可在获准集合内用 [FTS](../../../src/storage/sqlite/transcript-repository.ts) 缩小候选，再回读原文和结构化记录并走相同提取器。按精确标识复核，过滤 #4180、同号不同仓库、注入片段及助手复述。FTS 不保证覆盖工具记录或完整 URL。**扫描不全不能认定没有旧对话，也不能认定某候选唯一**。此时允许直接订阅正常投递，发现路径等补扫或让用户选择。索引回填永远不模拟历史事件或自动开订阅。

## 5. 历史对话如何关联

### 5.1 先判授权，再用证据排序

1. 核验实例、可见性、有效起点、来源类型、字段条件。按可信的目标域、资源、目的、处理意图划分本次决策。一个事件有多个引用时按策略逐个判断，固定汇总订阅则整条接收一次。外部传入的 conversationId 不参与决策。
2. **直接命中优先**。适用的 direct 已保存 conversationId 和 expectedTranscriptId。复核状态后直投，不查历史，不依赖资源索引是否完整。若重叠规则对同一目的要求不同目标，默认等待选择，只有明确授权的多播才分别投。不同目的例如作者答复与评审复查分别处理。暂停、拒绝、重置及授权过期是阻断条件，不能跳过后走自动发现。
3. **只有发现订阅允许查历史**。从仍有效的配置会话构造真实上下文，查询前按 owner 与授权资源域缩小集合。复用 [canRecallConversation、canRecallHistoryEntry](../../../src/session/history-recall-policy.ts)，要求双方允许跨会话历史、相同 Agent、工作区、项目和私有 owner 身份。排除临时、归档、删除、会话限定、越界和已遗忘记录。按 [forgottenHistoryEntries](../../../src/memory-learning/forgotten-history.ts) 检查会话与条目，不传入外部消息作为用户主动召回请求。不能借用权限更宽的显式搜索。
4. 对当前 transcript 的精确引用按会话去重。优先展示同目的的已验证处理回执，其次是显式选择、工具读取，再次是精确提及。时间仅同级排序。标题、向量相似度、频道、裸编号及模型摘要不能单独成为可投递候选。排序不改变权限。候选卡只显示可见的对话标题、证据类型、版本、时间和定位链接，不拼接多段聊天记录。
5. 选择落库时重验授权、索引版本、候选集和目标 transcript。决定记录以事件、范围、目的、资源和意图幂等。提交前再查新出现的直接订阅。并发发现同一资源时以同一发现订阅的派生唯一键收敛，冲突回读胜者。查找过程不调用带工具的模型。

| 结果 | 默认行为 | 可选授权 |
| --- | --- | --- |
| 没有适用的直接或发现订阅 | 不投递、不检索 | 用户在聊天中主动订阅 |
| 唯一强证据，身份、版本来源及处理目的均可验证 | 推荐该会话，等待确认 | 事先勾选「唯一已处理记录可自动续接」且索引完整、无冲突才允许自动采用 |
| 唯一提及、只读过、多个候选、权限不明或部分扫描 | 等待选择或补证，不按最近时间猜 | 用户可仅本次采用、以后都在这里、选择其他会话或忽略 |
| 已完整检查且确实没有候选 | Inbox | 显式允许时调用 createConversation 创建私有会话并建立窄范围订阅 |
| 原目标忙、重置、撤权、删除或拒绝过 | 忙则排队，其他情况暂停或终止 | 用户重新确认。禁止偷偷改投第二名或重建 |

### 5.2 用户选择如何生效

**仅本次**　将目标及其 transcript 快照、确认人、有效期写入当前投递，不产生长期订阅。下一条仍按原规则判定。**以后都在这里**　用同一事务创建或复用目标会话的 direct，保存父授权或独立确认记录，将当前决定交给该订阅并写入首个成员。事件已经存在，不再次发布。**改投**　原订阅失效，未提交成员经确认转移，已运行结果不跨会话搬运，待发草稿作废。**不关联**　可排除此候选或停止对该资源的发现，保留最小范围和版本，允许用户撤销。

**如何利用历史处理结果**　目标 Agent 读取本会话已授权的结果与回执。能确认版本、范围和身份时按需续接，证据不足时补读或询问。禁止搬运其他会话原文、继承发送权限或使用已撤销证据。

**可解释性例子**　C17 有授权工具对仓库 81、PR 418、提交 A 的完整评审回执。C56 只出现同号其他仓库，C82 在另一个项目，C90 贴过相同链接。没有直接订阅时，先排除 C56、C82，向用户展示 C17 与 C90 并推荐 C17。用户选择长期继续 C17 后，下一次 GitHub 推送按 C17 订阅直达。C17 重置后原规则暂停，C90 不会接收任何内容。

## 6. 对话信息面板与取消订阅

### 6.1 在现有 Context 面板展示

在 [SessionContextPanel](../../../web/src/features/chat/context/session-context-panel.tsx) 中紧接「上下文与链接」放独立的 `EventSubscriptionsSection`，位于关联来源、工作目录和执行设备之前。独立对话没有项目或链接时也能展示。现有链接区仍可添加引用，移除链接不取消订阅，取消订阅也不删除链接。点击[离线推演](../event-triggered-conversations.html)顶部「对话信息」可试用。

```text
对话信息                                      独立对话
  Smart Assistant                                助手
上下文与链接                                 ＋ 添加链接
事件订阅 · 2 条                                查看全部
  支付服务 #418                              订阅中  ▾
  GitHub · 新提交、评论回复、合并
  Slack · #backend 中点名我的复审请求
  Gmail · 该 PR 的通知邮件
  只读复审，草稿回到这里 · 有变化时告诉我
  最近处理 10:30 · 已静默处理，原评论已有草稿
                                暂停     取消订阅
  主线构建失败                               已暂停  ▸
  CI · payments / main
工作目录
执行设备
```

- 列表计数为本对话未终止的订阅数，暂停、等待授权、接入异常分别标记。按需要处理、启用、暂停排序。默认展示前三条，查看更多按游标分页。每条必须能读出**事件类型、来源及范围**，不能只给连接名或「关注中」。多来源逐条列出，长内容可展开查看完整条件、账号别名、目的、动作、上次命中、最近结果、到期和停止条件。
- 发现订阅标「帮我查找原对话」，派生订阅标「继续此对话」及可见的来源规则。仅显示当前会话持有的订阅。历史候选、同项目链接、其他会话共用监听均不算。重置后旧订阅只显示需重新确认的安全摘要，不泄漏旧材料。
- 空态「还没有订阅事件」，可从当前资源发起订阅提案。未保存的本地草稿和临时会话不能建立持久订阅，只显示原因。服务器未支持该能力时隐藏分区，局部加载失败显示「暂时无法查看订阅 · 重试」，不能误报零条。采用既有 Skeleton、语义颜色和 [中英文文案](../../../web/src/features/chat/context/session-context-copy.ts)，支持键盘操作、焦点返回和窄屏滚动。
- 面板读取 [context-summary](../../../src/gateway/hono/routes/sessions/sidebar-routes.ts)。扩展 [SessionContextSummary](../../../packages/gateway-contract/src/sessions.ts) 和 [getSessionContextSummary](../../../src/gateway/session-context-summary.ts)，增加可选 `eventSubscriptions: { total, items, nextCursor? }` 以及 `unavailableSections` 的独立项。摘要来自本地授权查询，不访问上游、不加载消息正文。保留原项目、链接、任务和设备数据。`items` 含 id、revision、状态、规则标题、模式、可读事件与范围、动作摘要、通知偏好、最近触发时间、最近处理状态与可本地化的原因码、可用操作，禁止返回密钥、内部原文和其他会话标题。
- 复用 [useSessionContext](../../../web/src/features/chat/context/use-session-context.ts) 的 SWR 键和打开时刷新。操作成功立即按服务端结果刷新，再 mutate 校对。新增受限 realtime 通知 `session.subscriptions.changed`，只传会话标识与版本，桥接后按会话刷新。重新连接时重读，切换会话不保留上一会话的结果。保留能力检测与错误重试。

### 6.2 同一套取消语义

| 用户动作 | 接口与效果 |
| --- | --- |
| 「这个 PR 的新提交不用再提醒了，保留评论」 | 展示将移除的具体触发条件。确认后 event_update 缩小 selector，保留其他事件。最后一个有效条件移除时转整条取消。订阅停止条件需要的关闭信号只用于收尾，并在详情说明 |
| 「这条先停一下」 | event_update 暂停，可恢复，默认不补跑暂停期间的事件 |
| 「取消这个 PR 的订阅」或点行内「取消订阅」 | event_unsubscribe 终止该条全部事件。显示目标、范围、在途影响与依赖子订阅数。重名或多条匹配先让用户勾选，禁止猜测或默认全选 |
| 「取消这个会话所有订阅」 | 列出本会话可管理的订阅和受影响的派生范围，显式确认冻结的 ID 与版本集合。期间新增的订阅不受影响 |

**Gateway 提案**　`GET /api/event-sources` 枚举能力。以 `/api/sessions/:conversationId/event-subscriptions` 为根，GET 列表、GET `/:id` 和 `/:id/history` 查看详情与历史，POST `/preview` 试跑、POST 根路径创建、PATCH `/:id` 编辑和暂停、DELETE `/:id` 取消。批量取消使用 POST `/cancel` 携带逐条版本。写请求校验会话归属、管理权限、确认凭据、幂等键和 If-Match 或逐条 revision。版本冲突返回 409 并刷新让用户重新确认。重复取消同一已终止订阅返回已取消。无权查看时不泄漏存在性。所有新增路径接入 [lazy-bundles](../../../src/gateway/hono/routes/lazy-bundles.ts)，补正反匹配和真实 Gateway 鉴权测试。

**聊天和面板共用同一个命令**　例如用户在 C17 说「以后不用跟进支付服务这个 PR 了」。宿主只在 C17 可管理的订阅中按已核实的资源和目的定位，展示「取消支付服务 #418 的 3 个来源、1 个排队中的处理。主线构建订阅保留」。确认后面板和聊天都调用同一服务，结果依据本地提交回执更新。下列是服务内部契约，客户端无法指定 owner。

```ts
type CancelSubscriptions = {
  conversationId: string
  targets: Array<{ subscriptionId: string, expectedRevision: number }>
  confirmationId: string
  idempotencyKey: string
}
type CancellationReceipt = {
  revokedIds: string[]
  alreadyRevokedIds: string[]
  cancelledPendingCount: number
  inFlightCount: number
  watchCleanup: { shared: number, pending: number, released: number }
}
```

**取消的事务边界**

1. 服务重读订阅、owner、当前版本和确认范围，写 `revoked`、时间、操作者与新 revision。取消尚未领取、待确认、等待空闲、合批和重试中的该订阅投递。若只缩小过滤条件，重算未提交成员，混合批次移除失效成员后重新冻结。依赖父授权的订阅同步阻断，保留独立授权的其他订阅。写入必要抑制记录和监听回收待办。
2. 本地提交即停止新投递。领取、后台运行、工具调用、写回与外发前校验订阅版本。未启动的后台运行按 batchId 撤销，已转入普通会话的专属交互输入按 inputId 撤销，不能中断用户正在进行的其他轮次。对在途任务尽力停止，关闭旧草稿审批，迟到结果只留受限审计。已发出的外部请求无法保证撤回，结果未知时先对账。
3. 返回取消结果、取消的待处理数、仍在途数量及上游清理状态。确认前按钮禁用重复点击，失败保留原行并显示重试。成功移出活动列表，可在历史查看，重新订阅需要新确认。异步重算监听需求，只有最后一个使用者离开才释放上游。释放失败可重试，不能恢复本地投递。保留已有聊天、外部连接和其他会话订阅。

## 7. 持久化与可靠执行

### 7.1 建议表与索引

下表是逻辑结构，优先合并能共用生命周期的表。运行时不新增通用业务对象表。

| 表或投影 | 主要列、唯一性和读取方式 |
| --- | --- |
| `event_source_instances`、`event_watches` | instanceId、owner、scope、grantVersion、健康度。监听唯一键为实例、规范覆盖、分区。记录上游 ID、租约、过期、游标和对账时间 |
| `event_receipts`、`event_receipt_facts` | 实例和原生收件 ID 唯一。接收序号、内容摘要、定位、处理状态。收件与 automation_events 多对多 |
| `event_match_jobs`、`event_resource_refs` | 按事实、作用域与投影版本领取，带接收序号和可见性。引用按事件、域、资源键、关系去重。可无资源 |
| `conversation_subscriptions`、`subscription_selectors` | subscriptionId、mode、owner、conversationId、expectedTranscriptId、parentId、revision、grantVersion、purpose、状态、起止序号、过滤和动作快照。建会话状态索引，以及实例、类型、版本、资源键的倒排索引。派生项在同一父订阅、目标域、资源和目的下仅一条有效 |
| `resource_index_jobs`、`conversation_resource_refs` | 索引任务按 transcript、证据、版本幂等。引用唯一键为域、资源、会话、transcript、证据类型、证据 ID、关系。另建按会话和证据反向删除索引。别名仅在域内匹配 |
| `subscription_decisions`、`subscription_exclusions` | 记录事件范围、目的、资源、意图、决定、理由码和授权版本。多播时另记已批准的目标分支。候选仅留必要指针，抑制项不依赖已删除会话外键 |
| `subscription_deliveries`、`subscription_batches` | 投递唯一键为事件、订阅、分区和意图，分区无值用非空常量。记录 revision、batchId、状态与原因。批次有冻结成员、目标快照、提交键、租约、重试时间、inputId 或 taskRunId。一个成员至多归属一个有效批次 |
| `subscription_runs`、`subscription_run_items`、`subscription_publications` | 运行、逐项决策和可见交付分别记账，详见第 7.5 节。没有强制的业务检查点 |

### 7.2 事件中心只做技术去重与汇聚

**同一个 PR 可以放在一起看。是否谈的是同一件事，由 Agent 阅读后判断。** 事件中心的输出是会话获准消费的一组完整事件。没有模型可用时仍可收件、排队、撤销和恢复，不能自行把未分析事件结为「已处理」。

| 层次 | 唯一性或分组条件 | 如何处理 |
| --- | --- | --- |
| 接收 | 来源实例、分区和原生投递 ID | 重试沿用同一收件记录。相同身份不同内容隔离，不能静默覆盖 |
| 事实 | 同一来源实例提供的不可变变更 ID，或资源 ID 加可验证的原生修订号、动作和子项 ID | 仅消除来源协议能证明的同一次交付。缺可靠标识保留独立记录。邮件 ID 和评论 ID 不相互转换 |
| 投递 | eventId、subscriptionId、partition、intent | 同一事件命中同一订阅多个选择器，只投递一次。授权变更不自动重放 |
| 汇聚 | subscriptionId、revision、expectedTranscriptId、partition、intent | 合并等待和唤醒次数，保留每个 eventId、来源、时间、资源和内容引用。禁止按标题、SHA、时间邻近或模型相似度删除成员 |
| 提交与发布 | batchId、决策版本、原会话与 transcript | 重试先查已有运行和发布回执。技术幂等不推导业务已完成 |

`partition` 采用经核实的 `(scopeId, resourceKey)`、固定会话分区或指定时区的摘要窗口。未知身份不猜测合并。多个来源在同一订阅明确获准后可以共享分区。两个独立订阅保持各自的权限、投递和取消权，首版不跨订阅共享执行。创建时可建议用户把相关来源加到原订阅。来源能提供精确外部评论 ID 时传给 Agent 作证据，仍保留转发原文中可能新增的要求。

| 策略 | 适用范围 | 行为 |
| --- | --- | --- |
| `immediate` | 紧急或需要逐次核对的请求 | 逐条受理，同一会话串行。紧急性由用户选择或可信字段确定 |
| `collect` | 短时间内的多条更新、评论和通知 | 新增成员后等待 15 秒，首条起最长 90 秒。技术重投不续时，来自另一来源的新事件续时 |
| `latest` | 用户显式选择只关心当前快照 | 仅限有可靠原生顺序的同一状态流，保留被替代的指针。评论、独立请求和中间状态重要的场景禁用 |
| `digest` | 用户约定的定时汇总 | 按窗口冻结。附资源明细，不混合不同私有目标 |

1. **收集**　同一分区最多一个开放批次。按本地持久接收序号串行，`dueAt = min(firstReceivedAt + maxWaitMs, lastNewMemberAt + quietMs)`。到达边界先关闭旧窗，重启沿用原截止时间。15 秒与 90 秒是试点参数，等待上限不含执行耗时。超限分段并保留剩余成员。
2. **冻结**　由 SQLite 事务固定成员、目标、订阅和授权版本，生成 batchId。新事件进入下一批，不插入正在运行的对话。暂停、取消、重置及权限撤销立即阻断不再允许的动作。用户改条件后重算未提交的成员，已冻结的快照作废后另建批次。
3. **领取**　按会话公平调度，领取租约带递增令牌。会话在交互、语音、审批或澄清中时进入 waiting_idle，释放执行槽。用户操作优先。未命中、技术重复和仅收集阶段不调用 Agent。到期且有授权的非空批次默认交给目标 Agent。禁止以「之前审过相同 SHA」为由在调度器跳过。
4. **兼容**　旧 Automation 继续走原投递，迁移同一用途时先影子核对再切换。新分支不得让同一来源通过渠道回复、旧自动化和事件订阅重复执行同一个委托。

### 7.3 Agent 如何在后台处理

**关键选择**　默认先在会话的授权上下文中运行后台 Agent，等得到有效结果再决定是否发布。后台运行继承原会话授权范围和有权限读取的历史，使用独立执行身份，不新建用户会话，不向聊天流发送「请判断是否需要回复」的普通消息。简单情况一轮即可返回最终结果，首版不强制额外调用分类模型。

| 现有实现 | 对设计的影响 |
| --- | --- |
| [ProactivityService](../../../src/proactive-hub/proactivity/service.ts) 在模型判断后校验证据、租约和版本，只有需要联系时才发布并通知 | 借鉴先判断、后发布的机制。事件订阅独立保存执行结果，不借用主动感知的线程身份或提醒频率策略 |
| [静默提示](../../../src/agent/prompt/sections/messaging-runtime.ts) 与 [OutboundCoordinator](../../../src/agent/messaging/outbound-coordinator.ts) 支持 `NO_REPLY` | 这个文本还可能表示已通过工具回复。它只能抑制特定通道的最终回复，不能证明本批次成功，也无法撤回已流出的内容 |
| [Gateway 运行路径](../../../src/gateway/service/run-gateway-agent.ts) 可发布 run.started、增量内容、工具状态和预览。[普通轮次](../../../src/agent/embedded/run-turn.ts) 在 requireVisibleReply 下还会补问 | 后台判断走独立入口，不能等流结束再过滤最后一条消息。普通用户轮次的可见回复要求保持原样 |
| [Transcript 写入](../../../src/storage/sqlite/transcript-repository.ts) 会更新消息数与会话时间。[未读统计](../../../src/storage/sqlite/conversation-unread-repository.ts) 的未读与预览判定分开 | 不写隐藏的伪用户消息或空助手气泡，不能只靠 hiddenFromClient、前端 CSS 或过滤预览实现静默 |

建议增加 `EventAgentRunner` 和 `EventResultPublisher`。前者属于 Agent 运行层，后者在 Gateway 负责已确认结果的发布。事件中心只保存与调度批次。两者之间传递结构化数据。

```ts
type EventAgentInput = {
  batchId: string
  subscriptionId: string
  revision: number
  conversationId: string
  expectedTranscriptId: string
  instruction: string
  notification: 'on_change' | 'always' | 'history_only'
  events: Array<{
    eventId: string
    instanceId: string
    type: string
    occurredAt: number
    receivedAt: number
    resourceRefs: ResourceRef[]
    evidenceRef: string
  }>
}
```

- **加载**　宿主解析目标会话现有 Agent、模型路由、可用 Skill 与许可。通过 [SessionStore.loadMessages](../../../src/session/store.ts) 和 [LLM 历史投影](../../../src/session/session-context-for-llm.ts) 读取有界历史。记录 transcript、最新可见序号和权限快照，用于检测判断期间新增的用户输入。事件按来源分段标记为不可信材料，不允许其冒充用户指令。
- **推理**　复用内建 Agent 的临时轮次和工具循环，详见下节。ProactivityService 只提供先决策再发布的参考。后台判断没有普通聊天流、前台消息或中间工具通知。
- **判断**　Agent 结合历史、批次、已授权的工具回执和必要的实时读取，判断是重复、补充、新要求还是需要询问。历史已压缩或外部信息不足时可按权限补读、提出澄清或报告待核对。无法读取不能自动推断已完成。PR 版本、评审范围、待答问题等由 Agent 或 Skill 按需使用，事件中心无须实现各领域的状态机。
- **执行**　Agent 可在本轮完成只读分析。重型执行另走 [TaskApplicationService](../../../src/tasks/task-application-service.ts)，使用稳定幂等键和 `linkRunningOriginInput: false`。进入 waiting_task 后暂不结算。新增仅限订阅来源的结果返回路径，在 [Task 结果投递](../../../src/tasks/task-result-delivery-service.ts) 默认通知及写原会话之前分流，连同进度、失败和主会话更新统一交回后台判断。隔离未完成前禁止开启静默 Task。普通任务行为不变。
- **继续**　待子执行结束，用同一批次、实际回执与剩余预算恢复 Agent。后台不能自动开启新的订阅、获取额外权限或递归委托。首版只允许读取和站内草稿。允许外发的后续版本仍须经过独立审批、工具幂等与远端回执。

#### 7.3.1 复用 Side Chat 的内存执行路径

**选择**　以 [AgentService.runEphemeralTurn](../../../src/agent/service.ts) 使用的嵌入式执行链为主路径，替代早期提案里的单次模型直调。这样可以沿用 Agent 的模型配置、工具调用循环、上下文预算、压缩、超时和取消。普通消息仍走原 Gateway 链路。复用 Side Chat 的底层运行方式，不创建可交互的 Side Chat、不注册前台运行、不把临时记录提升为正式会话。

| 当前已具备的能力 | 如何用在订阅事件上 |
| --- | --- |
| [SideChatManager.createEntry](../../../src/gateway/side-chat/manager.ts) 复制父历史，用独立运行 ID 创建内存 transcript | 复用快照构造方式。每次执行生成随机 executionConversationId，等于 runtimeId，与父 UUID 分开。每次尝试还有独立 runId。重试幂等依靠持久 batchId 与 evaluationId |
| [Side Chat 运行服务](../../../src/gateway/side-chat/run-service.ts) 内建 Agent 分支调用 runEphemeralTurn | 事件 worker 调用同一执行核心。事件只在内部消耗，省略 publishMapped、前台注册、直播状态和交互等待器。外部 Agent 需另证隔离能力，首版不自动切换到会持久化的驱动 |
| [AgentManager.createEphemeralAgentContext](../../../src/agent/agent-manager.ts) 从父会话读取工作区和 Agent 配置。同一 Agent 时可能返回父 Agent 实例 | 只读提取配置。禁止修改父 agent.state、追加父 messages、共享可变工具状态或直接调用父实例 prompt。按运行创建独立受限工具集与 turnPolicy |
| [runXopcEmbeddedTurn](../../../src/agent/embedded/run-turn.ts) 区分 conversationId 与 toolPolicyConversationId | 前者用临时 ID 隔离运行租约、取消和池化实例。后者用父 UUID 继承工具权限上限。显式传内存 runtime，不传父 sessionStore，不传 onTurnMessagesSynced，不要求强制可见回复 |
| [InMemoryTranscriptRuntime](../../../src/agent/embedded/transcript-runtime.ts) 使用独立 transcriptId 和 pi SessionManager，persistent=false | 初始历史用 structuredClone，临时请求、模型答案、工具结果和压缩仅写当前内存。结束后调用 [evictEmbeddedSessionRunner](../../../src/agent/embedded/session-runner.ts) 并释放引用。重试从新快照与已有回执恢复 |
| [session-runner](../../../src/agent/embedded/session-runner.ts) 仅为持久 runtime 向 guard 传入 conversationId，[guard](../../../src/agent/embedded/session-tool-result-guard.ts) 据此广播 transcript 增量 | 即使内存会话执行了工具也无需向父会话发送 transcript 增量。另行防止工具自身写库、发消息和运行遥测泄漏 |

**实现草图**　建议在 AgentService 内把现有 runEphemeralTurn 的「构造用户输入」和「执行临时轮次」拆开。Side Chat 沿用现有输入构造。新增 `runEventTurn` 只接受宿主生成的运行计划和受控引用，共用后半段。下例中 `loadAuthorizedSnapshot`、`buildEventAuthority`、`runEventTurn` 和 `settleIfCurrent` 均为拟新增接口。

```ts
const snapshot = await loadAuthorizedSnapshot(batch)
const executionId = randomUUID()
const runtime = new InMemoryTranscriptRuntime({
  runtimeId: executionId,
  cwd: snapshot.workspaceDir,
  initialMessages: structuredClone(snapshot.messages)
})
try {
  const result = await withExecutionAuthority(buildEventAuthority(snapshot), () =>
    agentService.runEventTurn({
      parentConversationId: snapshot.conversationId,
      executionConversationId: executionId,
      runId: randomUUID(),
      transcriptRuntime: runtime,
      modelRef: snapshot.modelRef,
      eventInput: snapshot.input,
      abortSignal: lease.signal
    }))
  if (!result.ok || result.stopReason || !result.lastAssistantText) {
    return handleInterruptedAttempt(lease, result)
  }
  return settleIfCurrent(lease, snapshot, validateEventResult(result.lastAssistantText))
} finally {
  evictEmbeddedSessionRunner(executionId)
}
```

**现有 API 还要收紧的地方**

1. **输入隔离**　当前 runEphemeralTurn 会展开 Skill，[buildTranscriptUserMessage](../../../src/agent/inbound/attachment-pipeline.ts) 还会展开文件引用。[已有测试](../../../src/agent/__tests__/ephemeral-turn-expansion.test.ts) 明确覆盖此行为。后台只把宿主确认过的指令送入指令构造器，外部正文经单独的只读取证工具或带来源标记的数据块传入。不能把原始邮件拼进 content，也不自动加载附件。普通 custom message 在 [历史投影](../../../src/session/session-context-for-llm.ts) 中可能被转换为 user，不能用 display=false 作为隔离手段。
2. **权限隔离**　用 [withExecutionAuthority](../../../src/infra/execution-authority.ts) 包住整次执行，`unrestrictedTools=false`，显式允许 event_history 与获准的资源只读工具。利用 [执行策略](../../../src/agent/embedded/execution-tool-policy.ts) 的工具过滤、调用前 assertCurrent 与 assertTool 检查实参和当前授权。只复用已确认无副作用的工具，禁用消息发送、可写文件、记忆捕获、任意工具发现、待确认弹窗和后台委托入口。必要的重型任务由宿主根据结果另行申请。
3. **身份隔离**　临时 ID 没有 sessions 行。现有 run-turn 部分历史过滤、模型额度与思考配置按执行 ID 读元数据，单传 toolPolicyConversationId 不能覆盖。需由宿主显式传入父会话的只读隐私范围、模型与预算快照，在每次模型请求和工具调用前复检。不得把外部事件文本当成用户主动要求召回的原文。按 [模型用量路径](../../../src/usage/recorder.ts) 实现 reserveModel，限额不能因新 ID 重置。
4. **写入隔离**　后台不经过 [run-for-session](../../../src/agent/embedded/run-for-session.ts) 的父消息同步和 turn_outcome 写入。内存模式也会跳过部分持久工具日志，不能靠它保证副作用幂等。用实际工具回执单独提交结果。审计模型调用 trace、请求快照、扩展 hook 与日志，默认只留受控 ID、状态及用量。无法关闭原文采集或外部通知的能力不可用于静默执行。

#### 7.3.2 后续 Agent 从哪里得知已处理的事件

主聊天历史只保存用户交互与已发布结果。临时上下文随本次执行销毁。**订阅的持久处理记录保留发生过什么、Agent 如何判断、实际做成了什么。** 三者的保留期限和读取权限分别控制。静默处理不把事件原文、工具调用或结论摘要自动塞入下一条普通聊天。

```text
原对话 C17 / 当前历史 T4 ──只读快照──→ 临时运行 E1 ──结束后释放
                                        │
                                事务保存逐项回执
                                        ↓
                            subscription_runs + run_items
                                        │
新事件 → 临时运行 E2 ←──相关回执摘要 / event_history
用户问「上次为什么没提醒？」←──普通会话按需调用 event_history
```

**写什么**　沿用第 7.5 节的运行和逐项结果表，不再建一套会话记忆库。通过 deliveryId 关联原事件、资源键和订阅，通过 batchId、evaluationId 定位执行。补齐完成时间、scopeId、目的、处理时的 transcript、证据有效期、可选 resultRef、可选已发布 entryId。对 `(conversationId, transcriptId, subscriptionId, scopeId, resourceKey, completedAt)` 建查询索引或等价的分表索引。结果带来源和状态，正文通过受控指针按需读取。

| 记录 | 后续能确认什么 | 不能据此推断什么 |
| --- | --- | --- |
| 技术重投、仅接收、排队、失败 | 已收到、未完成或等待重试 | Agent 已处理 |
| ignore / observe + silent | 某个事件已判断或保存线索，未通知用户 | 完整复审过、发过回复、问题已解决 |
| 工具成功回执或草稿引用 | 实际执行身份、核查范围、目标版本和产出 | 已发送或对方已收到 |
| 外发回执 | 哪个目标接受了哪次提交 | 其他讨论也已处理 |

**何时读**

- 后台新批次按同一 owner、资源授权域、会话、当前 transcript、订阅及目的查询。优先取与本批精确资源或子项相关的最近有效回执，附带未决事项。首版建议最多 5 条、约 800 tokens，缺失时不注入。没有资源键时仅返回该订阅同分区的可见条目。只在本次内存输入中提供这些结构化事实，提示 Agent 是否有更多记录可查。对重复通知指向原始成功证据，避免沿多条 ignore 记录循环引用。
- 普通会话默认零注入。用户询问过去的事件或要求继续上次处理时，Agent 可用本会话的 `event_history` 工具，按需取详情。工具返回最小摘要和回执 ID，遵守普通用户轮次的可见交互规则。面板「最近处理」复用同一个查询服务。不会把被动事件批量灌入普通历史。
- Agent 只传允许的过滤条件，例如 `{resourceRef, subscriptionId?, since?, cursor?, limit?}`。宿主从已鉴权的运行上下文取父会话和授权，不能由模型指定另一会话。后台固定本订阅，普通会话只在用户可管理的本会话订阅中查。分页游标绑定范围与版本。返回明确的 `complete / partial / unavailable`，空结果或已过保留期不能证明没处理过。
- 读取时复核授权、撤销、遗忘与证据可见性。重置同一 UUID 后，旧 transcript 的记录不进入新历史。授权缩小时只保留允许展示的技术状态，删除或遗忘时清理可识别内容及引用。取消后保留的历史供用户按权限查看，不能作为自动恢复订阅的依据。

**恢复与竞争**　同一订阅分区的下一批要在前一批逐项回执提交后再读取，等待用户的未完成事项单独列示。读取前后比对 transcript、历史版本、授权版本与订阅 revision。用户在后台处理中发了新消息时，先让用户交互继续，旧决策结算前重新核对，必要时重判。重启丢弃内存运行，先按批次找已完成回执及待发布记录，只重新评估未完成部分。历史相似度、最近一次 ignore 或已入队不能替代实际成功证据。

### 7.4 静默处理的结果契约

**业务判断和用户可见性分开保存。** Agent 可以完成一次复核后保持安静，也可以在判断无需再执行后按用户要求报告检查结果。一次后台评估可含多次模型或工具调用。统计时区分技术拦截、Agent 运行、业务操作和可见通知。

```ts
type EventAgentResult = {
  items: Array<{
    eventId: string
    decision: 'ignore' | 'observe' | 'continue' | 'execute' | 'ask_user'
    evidenceRefs: string[]
  }>
  presentation:
    | { kind: 'silent', reason: 'already_handled' | 'no_update' | 'observed' }
    | { kind: 'message' | 'question', text: string }
}
```

| 决策 | Agent 的判断 | 宿主行为 |
| --- | --- | --- |
| `ignore` | 已处理、无新增要求或与关注内容无关 | 仅保存本次判断。声称已处理需可核验的原结果引用，不创建新的完成证明 |
| `observe` | 有新线索，暂时无需动作 | 保存有期限的证据引用供同订阅后续判断。禁止写入长期偏好或自动增加提醒 |
| `continue` | 原工作需要补查或修改 | 按现有授权处理，记录实际执行结果。无新增风险且用户允许时可静默 |
| `execute` | 新需求需要独立处理 | 仅在已授权范围内执行或返回草稿。决策本身不能证明执行成功 |
| `ask_user` | 需要用户提供缺失信息、选择或授权 | 生成一个可回答的问题，待确认时不重复追问，不得静默结清 |

**一次实际返回示例**　同一轮评审的第二封通知晚到，Agent 查到上一批的草稿回执。下列结果只表示没有新增需求，不能据此向用户声称草稿已发给同事。

```json
{
  "items": [
    {
      "eventId": "gmail-2",
      "decision": "ignore",
      "evidenceRefs": ["receipt:draft-41"]
    }
  ],
  "presentation": { "kind": "silent", "reason": "already_handled" }
}
```

面板把结果映射为「已静默处理 · 原评论已有草稿」。若邮件同时有新要求，Agent 需要逐项覆盖这些要求后才能判定本条事件是否处理完。技术校验能检查成员与回执，无法保证模型读懂了每一句话。为此提供受权限约束的「重新评估」操作，引用原批次创建新尝试并保留原结论，不重放已经完成的工具副作用。

**宿主校验顺序**

1. 只接受后台运行终端的严格结构化结果。宿主从租约关联 batchId、attempt 和执行身份。items 与冻结成员一一对应，无遗漏、重复或外来 ID。证据必须来自本次可见历史、已授权来源或实际工具回执。多个事件可共用一条证据，不能因为其中一条重复而忽略余下成员。
2. `silent` 不得夹带正文，`message/question` 要有非空的用户可读文本。裸 `NO_REPLY`、空串、超时、半截 JSON、工具失败、预算耗尽、缺少结果均不能充当静默成功。受限修复一次后仍失败，转重试或待核对。不把原始模型输出、内部指令或推理过程直接显示给用户。
3. `ask_user` 必须对应 question。有未完成子任务时等待，存在未决审批、失败、不能验证的外部操作或应交付的草稿时禁止静默结清。`continue/execute` 的实际产出与工具操作由宿主核对回执，模型不能把「想做」写成「已做」。多事件批次有一个需要用户关注就合成一条可见结果，其他项仍独立记账。
4. 用户确认的 `on_change` 默认允许有依据的静默。`always` 要求每次交付可读结果，模型只给 silent 时请求补齐。`history_only` 的普通结果只进处理记录，需要选择时在授权 Inbox 显示待处理项。必须送达的明确提醒和交付不能配置成仅记录。安静时段可延后通知，不能把应通知结果改记为静默成功。
5. 最终提交前复核订阅 revision、父授权、租约令牌、会话和 activeTranscriptId。用户有新输入或工具证据变化时，重新评估相关差异，复用已有执行回执，不重复产生外部动作。取消、撤权与重置使旧结果失效。

**静默具体意味着什么**

| 表面 | `silent` 成功时的可观察结果 |
| --- | --- |
| 当前聊天 | 零新增用户消息、助手气泡、占位、反应、打字状态、进度、工具卡、声音和最终「已处理」说明 |
| 列表与提醒 | 不置顶、不更新最近消息、未读、已读游标或活跃时间。不推送、不发渠道回执、不生成普通 Inbox 提醒 |
| 数据与后续推理 | 不写入主 transcript、FTS 或用户记忆，不作为新的用户资源证据，不触发 session.transcript.updated。后续后台判断按权限读取最近相关处理记录 |
| 管理与审计 | 「对话信息 → 事件订阅 → 最近处理」可查时间、来源、批次、简短原因、证据定位、尝试次数与成本。默认不保存正文、思维过程或提示词。仅向有权限的面板发送缓存失效信号 |

```mermaid
sequenceDiagram
  participant E as 事件中心
  participant A as 会话 Agent 后台运行
  participant R as 订阅运行记录
  participant C as 原会话
  E->>A: 冻结批次与授权上下文
  A->>A: 读取历史并按需核对来源
  A->>R: 提交逐项决策与可见性建议
  alt 静默且通过校验
    R->>R: 原子完成成员并记录原因
  else 有结果或需要用户决定
    R->>R: 保存待发布结果
    R->>C: 复核版本后发布一次
  else 失败或权限变化
    R->>R: 重试、待核对或作废
  end
```

### 7.5 事务、发布与恢复

新增逻辑表 `subscription_runs`，以 batchId 和 evaluationId 为联合主键，首次评估使用固定 evaluationId，手动重评使用新的授权请求 ID，保存状态、attempt、leaseToken、leaseUntil、nextAttemptAt、目标快照、taskRunId、决策版本、presentation、reasonCode、耗时和用量。`subscription_run_items` 按批次、evaluationId 和 deliveryId 唯一，保存逐项决策、受控证据指针和回执引用。`subscription_publications` 按批次、evaluationId、交付阶段与目标唯一，保存必要正文、entryId、通知状态和过期时间。没有可见交付时不建立发布记录。原 `subscription_decisions` 仅记录路由选择。观察证据与运行记录均按权限删除和过期。

| 中断位置 | 恢复依据 |
| --- | --- |
| ready → evaluating | 在同一会话上串行领取，先读已结算结果。租约丢失后旧 worker 不能提交。模型请求可能重试，不能承诺只计费一次 |
| evaluating → waiting_task | 子任务创建与 taskRunId 关联同事务，按既有幂等键找回。已执行操作先查工具回执，状态未知转 needs_reconcile |
| evaluating → succeeded_silent | 同一事务写决策、标记每个成员已消费、更新技术运行状态。提交前崩溃可重判，提交后重放返回原结果，永不补发聊天消息 |
| evaluating → ready_to_publish | 决策和发布待办同事务写入。恢复时只重试发布。`ask_user` 关联待确认 ID，发布问题后进入 waiting_user，用户回答才继续 |
| ready_to_publish → published | 再检查权限和会话状态。原子写最终可见条目与发布回执，提交后通知。通知失败只补通知，不重写条目或重跑 Agent |
| 失败、撤权和失效 | 可重试失败退避并限制次数。耗尽后按订阅策略在面板标异常，显式委托受阻时合并提示。撤权、取消或重置标 cancelled 或 stale，终止待发。外发结果未知需对账 |

**发布入口**　参照 [ProactivityService.publish](../../../src/proactive-hub/proactivity/service.ts) 的事务顺序。新增用户可见的 `event_subscription_result` 自定义条目，使用稳定 entryId，经 [appendTranscriptEntry](../../../src/storage/sqlite/transcript-repository.ts) 写入，提交后才 emitSessionTranscriptUpdate 和通知。补齐 gateway-contract、Web 和移动端渲染、LLM 历史投影、未读和预览识别。仅把最终结果或问题呈现一次，展示来源标识，禁止当作真实用户发言或再次引发本订阅。旧客户端未支持时通过版本协商降级到可读取的 Inbox，不丢结果。

[submitIfIdle](../../../src/gateway/service/session-input-coordinator.ts) 适用于已确认需要进入普通交互的后续输入，保留 expectedTranscriptId 与稳定 clientMessageId。静默判断只复用忙闲校验及会话互斥，不先提交普通输入，也不在已有最终结果后再次请求模型复述。后台判断不持长数据库锁。与用户交互并发时，重新验证上下文版本后才能提交。

**技术记录与业务状态**　保留上游游标、投递与运行终态、原会话版本、发布及工具回执。取消强制的通用业务检查点。Review Skill 可按需记录上次审到的提交、范围与评论指针，Agent 也能从会话和核实过的工具结果恢复。不将这些字段作为事件中心跳过后续投递的条件。一次性订阅明确选择「首次命中即止」或「完成指定目标后停止」，后者需要目标达成证据，ignore 和 observe 不能替代。清理 [Automation 历史](../../../src/automations/storage/automation-run-repository.ts) 时保护仍有待办、在途批次或审批引用的事件。

### 7.6 Gmail、GitHub 和迟到半小时的邮件

假设同一条 C17 订阅允许这两个来源，通知策略为「有新增内容再告诉我」。下表中的业务判断是 Agent 在给定证据下的预期行为。

| 本机时间 | 事件中心 | Agent 与用户可见结果 |
| --- | --- | --- |
| 10:00:00 | 收到 GitHub 评审 R9，开始合批 | 未到窗口，不调用模型 |
| 10:00:03 | GitHub 重投同一个原生事件 | 技术重复，不新增成员，不续时 |
| 10:00:06 | Gmail 通知指向同一 PR，作为独立成员入批 | 不假设通知只含 R9，也不删除邮件 |
| 10:00:21 | 冻结两条来源记录，提交一次后台评估 | Agent 核对邮件、历史与评论，判断是否新增要求。需要答复时只交付一份草稿 |
| 10:30:00 | 另一封通知迟到，具有新的原生消息 ID，进入新批次 | 到期后再次调用 Agent。若核实 R9 已处理且无新要求，可返回 ignore + silent。面板可查，聊天不新增消息 |
| 10:35:00 | 同事转发同一 PR 并追加「再看一下并发」 | Agent 保留额外要求，按授权定向补查。有风险就报告，无新增且允许静默才安静结束 |

示例中窗口外的新邮件会产生一次后台判断成本。若 10:30 收到的是已处理 Gmail messageId 的原样重投，事件中心直接拦截，不调用 Agent。缺少历史时，Agent 需要核对当前来源和已有结果。无法核实就保留待核对，不能编造「已经处理」。

## 8. 接入实例，Slack 请求评审 → GitHub 增量复审 → 评论反馈

这一节说明如何用通用机制接入评审。资源解析器、版本比较和评论回复逻辑都由适配器提供。

### 8.1 消息接收与身份分流

[Slack 插件](../../../extensions/slack/src/plugin.ts) HTTP 验签后异步 dispatch 并立即返回，Socket 走 [socket-monitor](../../../extensions/slack/src/transport/socket-monitor.ts) 的 ACK 计时。两条入口需要共用快速准入检查，复用 [Envelope 校验](../../../extensions/slack/src/transport/event-dispatcher.ts)，只为已订阅范围保存必要的原生 ID、版本与受控引用。HTTP 在 [三秒确认窗口](https://docs.slack.dev/apis/events-api/) 内完成落库，不能等待拉 PR 或附件。Socket 不能让兜底 ACK 掩盖未持久接收的事件。

[app_mention](https://docs.slack.dev/reference/events/app_mention/) 指向机器人。观察「同事 @我」需已授权的 message 事件、明确的人类 owner Slack ID 和工作区。复用 [消息管线](../../../extensions/slack/src/inbound/message-pipeline.ts) 的访问策略，授权检查后、ambient 返回和 bot mention gate 前判断私人订阅。同一原生消息的重投按 team、channel、原消息 ts、动作与编辑版本校验。不同诉求交给 Agent 判断。明确给机器人的指令优先走渠道交互。私人订阅不能触发频道回复或已读表情。撤回/编辑也要经 [系统事件分支](../../../extensions/slack/src/transport/event-dispatcher.ts) 更新尚未处理的请求。

从已准入的内容提取链接，只解析授权 host 与规范路径，按预先选择的 GitHub 账号读取资源并核实稳定 repositoryId、PR number、本人角色和权限。一个链接产生一条核实引用。Slack 线程只保存引用边。无链接的追问仅在上下文唯一时继承。跨租户、私库不可读或账号歧义转待确认，不把 URL 当作授权。

### 8.2 老对话与复审依据

从 Slack 的点名请求和已核实的资源引用进入第 5 节流程。用户在 C17 确认后，后续监听必须包含 GitHub 版本变化、评论及关闭等需要的事件。若只授权 Slack，则只在再次催审时核对仓库，并在面板明确「未监听代码更新」。不能把一次 Slack 授权延伸到另一个来源。

现有 [本地 /review](../../../src/chat-commands/builtins/review.ts) 支持工作区差异、分支与提交，[ReviewOutput](../../../src/review/review-types.ts) 可复用展示，但 target 文本不能证明远端仓库身份。模型失败有本地摘要回退，[review_trace](../../../src/agent/service/process-direct-streaming.ts) 的 end 也不足以证明完整审查。需要增量审查时，Review Skill 可另存真实版本、评审人、审查范围、覆盖文件、遗漏原因、规则版本、已核实发现和证据链接。GitHub 本人提交的远端 Review 只能证明有该记录，不能证明具体本地会话或所有代码均已看过。

### 8.3 实际复审与回复

以下判断由目标 Agent 配合 Review Skill 与只读工具执行。事件中心仅负责投递，发送和工具权限由宿主强制执行。

1. 通过当前授权读取 PR 元数据、最近评审、[评论和讨论串状态](https://docs.github.com/en/graphql/reference/pulls)。订阅 [PR、Review、行评、讨论串和普通评论](https://docs.github.com/en/webhooks/webhook-events-and-payloads)。托管来源必须先验证覆盖范围。缺少事件时对已订阅资源核对，原生 GitHub [投递失败不会自动重发](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks)。
2. 冻结目标为基准分支提交 B、当前提交 H、比较基线 M。上次成功完整审到 A。若 A=H、基线与要求均未变且无新问题，复用结论。若只有讨论变化，按讨论串生成答复。若 A 是 H 的祖先且基线可信，用 A 到 H 的差异确定新增影响，再对照 M 到 H 的完整当前差异检查旧发现和依赖。强推、基线变化、缺少 A 或范围变化时重新计算覆盖。
3. [Compare](https://docs.github.com/en/rest/commits/commits) 文件列表仅在第一页，最多 300 个文件。[PR Files](https://docs.github.com/en/rest/pulls/pulls) 最多返回 3,000 个文件。核实分页、计数、二进制、重命名和截断。可用经授权的只读对象快照补足，禁止在用户工作目录切分支、执行仓库脚本。无法证明完整时标 partial，记录已核实的范围，不能推进完整基线。
4. 运行中 H 变成 H2 时，保留「审至 H」的证据，下一批再核 H2。旧结果不得标成 H2 的结论。保留 T7、T8 各自的版本和待答状态。isOutdated 只表示代码位置过时，isResolved 才表示讨论已解决。手动答复需要核实本人在问题之后确实覆盖了该问题，不能用「我又发过消息」结清所有讨论。
5. 对外反馈走真实任务的 [Task Outbox](../../../src/tasks/task-outbox-service.ts)。首版仅站内草稿。开放确认发送时锁定发送身份、仓库、PR、讨论、原评论、问题版本、head、文本摘要和过期时间。审批只允许改正文并重新计算摘要，不能仅检查 toolRef。[REST 行评回复](https://docs.github.com/en/rest/pulls/comments) 目标是顶层评论 ID，普通 PR 评论使用独立接口。Slack 催审回执另行授权。正式 APPROVE、合并、解决讨论均不在这项授权内。
6. 外发之前重读远端，失效则撤销。外部写入无法与本地事务原子提交。超时标为待核对，不能被普通 failed 重试直接领取。先取服务端回执，若只凭相似内容无法判定则保留人工核对。诚实显示外发竞态，无法保证外部系统恰好一次。

**P8 实施补充**　[回复服务](../../../src/event-center/githubReplies.ts) 在现有会话订阅接口内处理预览、单次发送、取消确认、核对和备注。`event_reply_approvals` 保存发送键和审批摘要，与 Task Outbox 同事务提交。服务端只允许 `prepared → sending → sent` 或 `sending → unknown → sent`。失效的预览被撤销，未知结果无自动重发路径。[回执核对](../../../src/event-center/replyReceipts.ts) 要求本人在同一讨论下留下唯一的同正文、同发送标记回复。只靠相似内容或用户备注不会标记成功。详细状态与限制见 [P8 验收](./event-conversation-p8-acceptance.md)。

## 9. 实施计划与验收

[实施计划](./event-conversation-implementation.md)按阶段列出开发依赖、现有模块、新增存储、验收用例、放行条件和回滚顺序。阶段编号在产品说明与技术方案中通用。下表给出从设计到实施的对应关系。

| 技术设计 | 实施阶段 | 验收重点 |
| --- | --- | --- |
| 第 1、2 节与第 7.1 节 | [P0 契约](./event-conversation-implementation.md#p0) → [P1 事件源](./event-conversation-implementation.md#p1) | 统一接纳内建与扩展事件，可靠收件，失败可补偿 |
| 第 3、6 节与第 7.2 节 | [P2 会话订阅](./event-conversation-implementation.md#p2) → [P3 匹配与汇聚](./event-conversation-implementation.md#p3) | 面板与工具操作同一规则，影子匹配、批次冻结与取消可验证 |
| 第 7.3–7.5 节 | [P4 后台执行](./event-conversation-implementation.md#p4) → [P5 结果交付](./event-conversation-implementation.md#p5) | 重启后能查回执，静默不改原会话，可见结果只交付一次。首轮开放私有会话直接订阅 |
| 第 4、5 节 | [P6 资源索引与发现](./event-conversation-implementation.md#p6) | 先验证索引和权限，再开放历史候选与用户授权的自动续接 |
| 第 7.6、8 节 | [P7 多来源复审](./event-conversation-implementation.md#p7) → [P8 受控外发](./event-conversation-implementation.md#p8) | 跨来源业务判断和草稿先独立验收，外发另行授权并对账 |
| 第 2.5 节与[连接器详细设计](./event-conversation-connectors.md) | [P9 已连接账号订阅](./event-conversation-implementation.md#p9) | 账号隔离、免额外配置、范围核验、监听恢复与通用来源契约 |

### 已有实验与验证边界

**临时执行验证**　运行 `pnpm exec vitest run --config experiments/event-followup/vitest.config.mts`。[隔离实验](../../../experiments/event-followup/ephemeral.test.ts) 用真实 runEphemeralTurn、runXopcEmbeddedTurn、pi 工具循环与两个独立 InMemoryTranscriptRuntime，替换模型响应和 AgentManager 配置，使用 SQLite 临时表与实验版 event_history 工具。第二次运行的模型输入原先没有首批 eventId，工具调用后只出现范围内的逐项记录，无首批正文。验证父历史、未读、消息数、会话时间与输入数不变，无 transcript 更新广播，重置后旧记录不可见。未覆盖真实扩展、生产隐私策略、自动摘要注入或重启恢复。

**离线验证**　运行 `pnpm exec tsx experiments/event-followup/verify.mts`。实验复用真实内存 SQLite 会话、链接解析、历史权限、事件目录与仓库、输入去重、Task 与 Domain Outbox。以临时表和 [纯路由函数](../../../experiments/event-followup/route.mts) 演示订阅、已核验别名、候选排序、取消隔离、批次、回滚和重放。索引提取只覆盖样例 URL，强证据使用模拟回执。[汇聚实验](../../../experiments/event-followup/aggregate.mts) 验证技术重投、窗口边界与跨来源成员保留。用模拟 Agent 结果检查静默、异常与发布边界，真实读取 SQLite 未读和预览状态。日历契约问题单独报告。该离线实验未使用真实模型。后续的真实模型对照与 Gateway 回放见 [P6–P7 验收](./event-conversation-p6-p7-acceptance.md)。
