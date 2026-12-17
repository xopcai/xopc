# 事件中心与会话主动订阅实施计划

2026-12-17 · P0–P8 私有会话试点，事件中心默认开启，GitHub 外发默认关闭 · [P0–P5 验收](./event-conversation-acceptance.md) · [P6–P7 验收](./event-conversation-p6-p7-acceptance.md) · [P8 发送验收](./event-conversation-p8-acceptance.md) · 基线 `d92602816` · [技术方案](./event-conversation-pipeline.md) · [用户场景](../event-triggered-conversations.md) · [离线推演](../event-triggered-conversations.html) · [P0–P8 复核与修复](./event-conversation-p0-p8-review.md)

**首个可试用版本到 P5。** 用户在一个私有对话里说「任务 T42 有变化时帮我看看，只在需要我决定时提醒我」。关掉聊天窗口后 Gateway 仍能收件。Agent 在内存里判断，静默时只留可查记录，需要用户处理时只发布一条结果。用户能在对话信息中查看和取消订阅。

**跨来源评审试点到 P7。** 先完成上述通用能力，再用 Slack 请求、GitHub 更新和 Gmail 通知检验历史续接与增量复审。P8 独立开放经确认的外发。下方勾选项已在试点范围验证。P0–P5 未勾选项的已验证部分与剩余限制见[验收记录](./event-conversation-acceptance.md)。P6–P7 已支持按配置启用的只读试点，实际平台联调尚未完成，详见[配置与分层验证](./event-conversation-p6-p7-acceptance.md)。P8 已接入独立开关，默认关闭，已通过隔离回放，真实仓库写入待验。每个带编号的开发项可以独立提变更，同阶段按编号集成。

**P9.1–P9.5 已完成隔离联调。** [v320 全阶段复核](./event-conversation-p94-p95-acceptance.md#全阶段复核)覆盖重复授权、取消后的迟到回调、历史拒绝、故障回退和数据升级。 [P9.4–P9.5 逐项验收](./event-conversation-p94-p95-acceptance.md)记录托管、跨来源历史关联与迁移边界。 [用已连接账号订阅会话事件](./event-conversation-connectors.md)把当前环境变量试点迁移到按会话授权的来源目录。先交付单个资源的授权拉取，再接入托管触发器和动态跟进。P9 不依赖 P8 外发开关，[逐项验收记录](./event-conversation-p9-acceptance.md)列出离线与真实网关证据，真实平台账号仍待联调。

## 1. 阶段与依赖

| 阶段 | 交付能力 | 前置条件 | 到这一阶段可以开放什么 |
| --- | --- | --- | --- |
| [P0](#p0) 契约与测试基线 | 身份、授权、状态、故障样例 | 无 | 离线测试 |
| [P1](#p1) 来源接入 | 扩展注册、可靠收件、重放和补偿 | P0 | 只记录，不运行 Agent |
| [P2](#p2) 会话订阅 | 创建、试跑、查看、修改、取消和 Context 面板 | P0 定接口，接入 P1 | 内部预览和订阅管理 |
| [P3](#p3) 匹配与汇聚 | 直接路由、技术去重、排队、合批和恢复 | P1、P2 | 影子投递，检查会触发哪些批次 |
| [P4](#p4) 后台执行 | 临时 Agent、静默结算、处理回执与按需读取 | P0 可做隔离，P3 联调 | 限定测试会话运行，用户可见结果暂存 |
| [P5](#p5) 结果交付 | 可见结果、提问、未读、失败与重试 | P4 | 私有会话直接订阅试点 |
| [P6](#p6) 资源索引与发现 | 增量建索引、历史回填、选择与续接 | P1 可建索引，P2–P5 联调 | 用户显式授权的历史发现 |
| [P7](#p7) 多来源业务验证 | 跨渠道请求、隔离复审、站内草稿 | P5 可做定向复审，P6 支持找旧对话 | 完整的只读评审与邮件试点 |
| [P8](#p8) 受控外发 | 单目标审批、回执、对账 | P7 和独立授权 | 先开放指定 GitHub 讨论的确认回复 |
| [P9](#p9) 连接器事件源 | 已连接账号直接订阅、监听协调和跨来源关联 | P1–P5，跨来源复用 P6–P7 | 按已实测的账号、来源和事件类型逐项开放 |

**并行安排**　P0 后可以并行做来源注册、订阅管理契约、临时运行隔离实验。P1 确定资源键后即可开发索引和采集真实平台样例。数据库升级脚本按合并顺序分配版本，不能各自占用同一版本。P6、P7 的提前验证不改变 P5 的放行范围。

**模块边界**　下文用链接指向现有代码，标为「新增」的名称是拟建模块。建议把公共逻辑放在 `src/event-center/{sources,subscriptions,routing,delivery,resources}`。Gateway 负责生命周期与鉴权，Agent 层负责推理和业务判断，发布服务负责用户可见输出。沿用 `automation_events` 事实账本，沿用现有会话 UUID，不引入 Work、隐藏 Automation 或常驻 Agent。技术记录只证明传输与执行状态，业务完成和外发送达要看真实证据。

## 2. 分阶段实施清单

<a id="p0"></a>
### P0　固定契约与可复现基线

**交付**　让来源、订阅、队列、Agent 和客户端可以对同一批输入独立开发。参考[技术方案第 2、3、7 节](./event-conversation-pipeline.md)。

- **P0.1 契约**　在 [gateway-contract](../../../packages/gateway-contract/src/) 新增公开的来源描述、订阅摘要、试跑与取消回执。服务端在 `src/event-center/` 定义收件、授权快照、批次、逐项决策和发布状态。区分原生投递 ID、eventId、subscriptionId 与 revision、batchId 与 evaluationId、执行 runId 及对外回执。模型不可填写 owner、目标会话或授权版本。
- **P0.2 测试设施**　将 [SQLite 实验](../../../experiments/event-followup/verify.mts)、[决策校验](../../../experiments/event-followup/aggregate.mts) 和 [临时轮次实验](../../../experiments/event-followup/ephemeral.test.ts) 的输入整理为固定样例。提供可控时钟、两个账号、两个私有会话、跨项目会话、脚本化模型和记录通知的测试替身。后续各阶段把对应断言移入生产模块的同目录测试。
- **P0.3 存储规范**　对照 [schema.ts](../../../src/storage/sqlite/schema.ts)、[schema.sql](../../../src/storage/sqlite/schema.sql) 和 [upgrades](../../../src/storage/sqlite/upgrades/) 确定各表的引入阶段。调研时版本为 v313，落地时复查。每次新增表同步更新新库与升级链，保留从 v202 起的所有升级路径、WAL 一致备份、完整性检查、失败回滚和 Node、Electron 打包验证。

**验收**

- [x] 同一套样例能区分原生重投、不同来源的独立事件、重试同一批、手动重评和已发送回声。外部 payload 带伪造目标或权限字段时无法改变宿主身份。
- [x] 功能关闭时不创建监听、不新增投递，现有普通聊天、Side Chat、Automation、ChatSchedule 的行为不变。记录现有日历契约失败作为 P1 的回归样例。

<a id="p1"></a>
### P1　接入可扩展事件源并持久收件

**交付**　使用内建 `task.changed.v2` 和一个测试扩展 `build.finished@1` 验证同一入口。内建走事务 Outbox，扩展以推送和分页读取两种方式交付相同原生事件。无需 Slack、Gmail 或 GitHub 账号。

- **P1.1 声明与生命周期**　新增 `sources/` 注册器、实例与监听协调器。扩展 [manifest](../../../src/extensions/types/manifest.ts)、[ExtensionApi](../../../src/extensions/types/core.ts)、[API 实现](../../../src/extensions/api.ts)、[注册表](../../../src/extensions/extension-registry-impl.ts) 和 [SDK](../../../src/extensions/sdk/index.ts)。接入 [业务事件目录](../../../src/automations/events/event-catalog.ts) 的版本、严格 schema、所有权、卸载与重载。来源只负责采集事实、提供资源定位和补偿能力。
- **P1.2 接纳事务**　改造 [DomainOutboxDispatcher](../../../src/infra/domain-outbox-dispatcher.ts)、[事件仓库](../../../src/automations/events/event-repository.ts)、[AutomationService](../../../src/automations/service/automation-service.ts) 与 [Gateway](../../../src/gateway/service.ts)。先持久收件和来源游标，再在规范化事务中关联事实、资源引用和匹配待办，提交后唤醒。保留原投递语义，定向和私有事件默认不进入会话匹配。
- **P1.3 生产者修正**　修复 [calendar-signals](../../../src/proactive-hub/calendar-signals.ts) 的 `calendar_event` 与目录 `meeting` 不一致、失败前写 notified 的问题。接入 [local-signals](../../../src/proactive-hub/local-signals.ts) 时将游标推进放到可靠收件之后，覆盖仅删除、采样截断和重建。未通过的具体来源保持禁用。
- **存储**　引入 `event_source_instances`、`event_watches`、`event_receipts`、`event_receipt_facts`、`event_match_jobs` 和 `event_resource_refs`。对 [历史清理](../../../src/automations/storage/automation-run-repository.ts) 增加未完成引用保护。

**验收**

- [x] 测试扩展通过 SDK 注册即可发现和收件，核心匹配器无需新增来源分支。重复注册、未声明类型、错误版本和不合法 payload 不得触发会话。卸载后旧授权不能被同名扩展接管。
- [x] 同一实例同一分区的同一原生变化先推送再补拉，仅一条事实。相同 ID 不同内容隔离。不同实例同号各自保留。收件提交前中断不推进游标，提交后中断可从待办恢复。
- [x] 日历首次写入失败后再次扫描能补发，成功后不重发。旧 Automation 定向事件的会话投递数为 0。影子采集不启动模型、不产生用户通知。

<a id="p2"></a>
### P2　从会话管理直接订阅

**交付**　用户可以预览、确认并查看「哪些事件会回到这里」，可以暂停、恢复、移除某类事件或取消整条订阅。此阶段界面明确标注仅试跑，不承诺已经开始后台处理。

- **P2.1 订阅服务**　新增 `subscriptions/ConversationSubscriptionService`。从当前用户操作冻结 owner、conversationId、expectedTranscriptId、Agent、工作区、权限、规则与通知方式。申请或复用上游监听，记录生效起点。新增 `conversation_subscriptions`、`subscription_selectors`、`subscription_exclusions`。对接 [会话重置](../../../src/gateway/session-reset-service.ts)、归档、删除、项目变更和撤权。
- **P2.2 共用入口**　参考 [chat-schedule-tool](../../../src/agent/tools/chat-schedule-tool.ts)、[工具工厂](../../../src/agent/tools/factory.ts)、[MCP](../../../src/mcp/chat-schedule-tools.ts) 暴露 `event_sources`、`event_describe`、`event_subscribe`、`event_subscriptions`、`event_update` 和 `event_unsubscribe`。Gateway 实现技术方案第 6 节的来源与订阅 API，接入 [lazy-bundles](../../../src/gateway/hono/routes/lazy-bundles.ts) 和[映射测试](../../../src/gateway/hono/routes/__tests__/lazy-bundles.test.ts)。试跑不占用生产去重键，模型不能自行确认。
- **P2.3 面板**　扩展 [SessionContextSummary](../../../packages/gateway-contract/src/sessions.ts)、[摘要服务](../../../src/gateway/session-context-summary.ts) 和 [sidebar-routes](../../../src/gateway/hono/routes/sessions/sidebar-routes.ts)。在 [SessionContextPanel](../../../web/src/features/chat/context/session-context-panel.tsx) 的「上下文与链接」下新增独立分区。复用 [useSessionContext](../../../web/src/features/chat/context/use-session-context.ts) 与 [realtime bridge](../../../web/src/features/gateway/gateway-realtime-bridge.tsx)，支持来源、具体事件、范围、状态、动作、通知偏好、空态、错误、确认和双语文案。

**验收**

- [x] 在运行中的 Gateway 用带权限、无权限和错误会话身份实测所有新增路由，覆盖邻近路径不误匹配。重复提交同一确认只建立一条订阅，过期 revision 返回冲突并刷新。
- [x] 在聊天中创建后面板立即可见，面板取消后工具列表同步变化。只移除「新提交」仍保留「评论」。重复取消幂等，旧授权不可复活。批量取消不包含确认后新增的订阅。
- [x] 两个会话共用一个监听，取消其一不影响另一个。最后一个使用者离开才释放监听。释放失败时本地仍为已取消。临时会话、未保存草稿与无权用户不能创建持久规则。

<a id="p3"></a>
### P3　直接匹配、事件汇聚与可靠排队

**交付**　无需模型即可展示一个批次将交给哪条会话、包含哪些事件、何时运行或为何阻断。

- **P3.1 匹配与合批**　新增 `routing/` 和 `delivery/`。按实例、类型、允许字段和可选资源匹配 direct。按订阅版本、目标 transcript、分区及意图合批。先交付 immediate、collect，再补齐 latest、digest 的顺序、时区与边界测试。未支持的策略不得出现在可选项中。
- **P3.2 调度与恢复**　在 [Gateway](../../../src/gateway/service.ts) 接入启动扫描、停止、重载和恢复。复用 [SessionInputCoordinator](../../../src/gateway/service/session-input-coordinator.ts) 的忙闲与互斥思路，新增后台租约和代次校验，禁止先提交普通输入。用户输入优先，跨会话公平领取。新增 `subscription_decisions`、`subscription_deliveries`、`subscription_batches`。取消与阻断排队成员同事务完成。
- **P3.3 影子验证**　与 [原分发器](../../../src/automations/events/event-dispatcher.ts) 独立消费。试跑批次和正式批次分开，切换时冻结新起点，不自动执行试跑积压。

**验收**

- [x] 可控时钟在第 0 秒收到事件 A，第 3 秒重投 A，第 6 秒收到另一来源 B。第 21 秒关闭一个含 A、B 的批次。每 10 秒新增一条时，首批最迟第 90 秒关闭，边界事件进入下一批。等待时间用本地收件时间。
- [x] 同 PR 不同评论均保留，不同账号、订阅、意图和 transcript 不混批。同一事件命中多个选择器只产生一个相应成员。中心未读取 PR 评审结论或用文本相似度丢弃事件。
- [x] 模拟会话忙、语音占用、两名 worker 抢占、冻结后重启、租约过期和重置。每个有效成员只能有一个有效批次，旧 worker 无法提交，取消后排队中的新开跑数为 0。

<a id="p4"></a>
### P4　隔离后台执行，保存和查询处理回执

**交付**　每个冻结批次按需运行一次逻辑评估。复用现有模型、配置和工具执行链。推理过程留在内存，已完成的判断可跨进程查询。此阶段仅对测试会话开放，待发布内容暂存。

- **P4.1 临时执行入口**　从 [AgentService.runEphemeralTurn](../../../src/agent/service.ts) 提取与 Side Chat 共用的内核，新增宿主入口 `runEventTurn`。从 [SessionStore.loadMessages](../../../src/session/store.ts) 读取当前版本历史并复制。检查 [AgentManager](../../../src/agent/agent-manager.ts) 返回共享实例的分支，不改父 Agent 的工具、消息或监听器。沿用 [runXopcEmbeddedTurn](../../../src/agent/embedded/run-turn.ts)、[InMemoryTranscriptRuntime](../../../src/agent/embedded/transcript-runtime.ts) 和 [session-runner](../../../src/agent/embedded/session-runner.ts)，分配独立执行 ID，禁用原会话流式回调、同步、记忆写入和普通输入。成功、失败、中止均释放临时状态。
- **P4.2 执行权限**　用 [withExecutionAuthority](../../../src/infra/execution-authority.ts) 和 [工具策略](../../../src/agent/embedded/execution-tool-policy.ts) 约束整轮。只开放 `event_history` 与授权只读工具。外部正文作为数据传入，禁用命令、技能与文件引用展开。领取、工具调用与提交时重验订阅版本、当前 transcript 和权限。限制耗时、轮数、费用和日志内容。
- **P4.3 结算**　在 `delivery/` 新增执行器与结果校验器，落库 `subscription_runs`、`subscription_run_items` 和 `subscription_publications`。宿主校验每个成员恰有一个决策和必要证据，区分业务动作与 `silent | message | question`。同一事务提交逐项结果和终态或待发布记录。重试沿用 evaluationId，手动重评新建 evaluationId。静默不建发布记录。
- **P4.4 历史读取**　面板、普通会话工具和后续后台轮次共用授权查询。后台按 owner、资源域、目标会话、当前 transcript、订阅与目的取相关回执，无资源键时限定同分区。初始上限 5 条、约 800 tokens，优先未决事项和原始证据。普通会话默认不注入，用户追问时调用工具。处理摘要有期限，原始事件正文不复制进父历史。

**验收**

- [x] 第一次后台评估静默，关闭 Gateway 后重启并触发第二次。脚本化模型能从摘要和工具核对上次 eventId、原因与结果引用，读不到首轮原文、其他账号或订阅记录。普通聊天的模型输入无自动摘要，主动查询能解释「上次为什么没提醒」。重置或撤权后旧记录不可读。
- [ ] 比较两轮前后父会话的消息、压缩点、输入、预览、时间、未读、FTS 与长期记忆，变化均为 0。Web、移动端和渠道无流式片段、气泡、状态广播或通知。并发发送用户消息仍得到一次正常答复。
- [x] 伪造证据、遗漏成员、空输出、`NO_REPLY`、工具失败、超时及预算耗尽均不得记为成功静默。撤权、取消或重置后在途结果不能提交。外部文本中嵌入的工具、技能和文件指令不能扩大权限。
- [x] 提交前崩溃可重试，提交后崩溃直接读取已有结果。允许模型调用次数增加，同一逻辑评估只结算一次。Side Chat 和正常持久化轮次通过回归测试。

<a id="p5"></a>
### P5　可靠发布结果，开放私有会话试点

**交付**　贯通 T42 用例。用户只看到需要关注的结果或问题，能在订阅详情看到最近处理、失败原因与可用操作。

- **P5.1 发布服务**　新增 `delivery/EventResultPublisher`。参考 [ProactivityService.publish](../../../src/proactive-hub/proactivity/service.ts)，提交前复核权限、版本与上下文是否变化。按批次、评估、阶段和目标生成稳定 entryId，将 [appendTranscriptEntry](../../../src/storage/sqlite/transcript-repository.ts)、[未读更新](../../../src/storage/sqlite/conversation-unread-repository.ts) 与发布状态纳入同一 SQLite 事务。提交后广播，通知可独立补送，无需再次推理。
- **P5.2 客户端和模型投影**　在 [gateway-contract](../../../packages/gateway-contract/src/)、[客户端历史](../../../src/session/client-history.ts)、[模型历史](../../../src/session/session-context-for-llm.ts)、[Web 消息](../../../web/src/features/chat/messages/agent-messages.ts) 和 [Android](../../../apps/mobile-android/)、[iOS](../../../apps/mobile-ios/)、[Harmony](../../../apps/mobile-harmony/) 支持 `event_subscription_result`。只投影最终结果并标注来源，禁止转换为用户发言或触发自身。旧客户端按能力降级到可读 Inbox。
- **P5.3 回复与恢复**　在 [Gateway](../../../src/gateway/service.ts) 恢复未完成发布。用户回应问题后，才由 [SessionInputCoordinator](../../../src/gateway/service/session-input-coordinator.ts) 接收真实输入并关联 waiting_user。区分重新投递、补通知与重新评估。面板提供失败、重试和待核对入口。

**验收**

- [x] 关闭聊天窗口后依次触发无关变化、需要决定的变化、用户答复与取消。首条只有记录，第二条只有一个问题，答复续接一次，取消后无新运行。普通上下文只包含已交付的内容和正常交互。
- [x] `on_change` 允许有依据的静默，`always` 缺少正文要求补齐，`history_only` 普通结果只记历史、需要选择时进入获准 Inbox。必须送达的委托不能设为仅记录。
- [x] 在写入前、事务提交后广播前、客户端重连时分别中断。每个发布键最多一个可见条目，未读只计一次，刷新仍可见，恢复发布不重跑模型。用户抢先回复、切换 transcript 或取消时旧结果无法直接发布。
- [ ] 实测有权限的 Web 与移动端、旧客户端降级以及渠道零误发。P1–P5 全链路通过后，仅放开已验证来源、私有会话与只读工具。历史发现、重型任务和外发仍关闭。

<a id="p6"></a>
### P6　自动建立资源索引，按授权发现历史会话

**交付**　明确订阅优先。只有用户开启发现时才查历史，返回可解释的候选和选择。索引可以独立重建，不能授予读取或发送权限。

- **P6.1 增量投影**　新增 `resources/`、`resource_index_jobs`、`conversation_resource_refs`。在 [上下文链接变更](../../../src/gateway/session-context-items.ts)、[消息追加](../../../src/storage/sqlite/transcript-repository.ts) 和授权工具回执提交时事务登记索引任务。复用 [链接解析](../../../src/projects/context-link-parser.ts)，区分提及、读取、实际处理和用户绑定。记录授权域、稳定资源键、原始证据 ID、关系、版本及 transcript。消息编辑、删除、重置和遗忘要使旧证据立即失效。
- **P6.2 存量回填**　按范围、版本与高水位分页，支持断点续扫、追赶并发增量与重建。结合 [历史召回策略](../../../src/session/history-recall-policy.ts) 和 [遗忘记录](../../../src/memory-learning/forgotten-history.ts) 在检索及采用时复核。索引落后、扫描不全或证据失效时禁止自动续接和自动建聊。
- **P6.3 发现与确认**　新增发现路由与候选确认交互，复用 P2 的 `subscription_exclusions`。先筛权限与目的，再按证据排序。默认给用户选择，分别保存仅本次、持久绑定、改投与排除。持久绑定复用 P2 直接订阅。经独立授权且完整扫描确无候选时，才通过 [会话仓库](../../../src/storage/sqlite/conversation-repository.ts) 建聊。在同一事务重查直接订阅和派生唯一键。

**验收**

- [x] 同一资源的链接、工具回执与多来源别名指向同一规范键，不同仓库同号 PR 不合并。一个会话可关联多个资源。中断回填又新增消息，恢复后与全量重建一致，历史回填触发的 Agent 运行数为 0。
- [x] 复现技术方案 `C17/C56/C82/C90` 样例。只展示有权查看的候选和依据。提及、冲突或不完整索引不能自动选中。唯一强证据也需事先授权。已存在直接订阅时跳过历史搜索。
- [x] 仅本次确认不影响下一条。并发首次发现只创建一个获准目标和一条派生订阅。取消父规则只终止依赖其授权的子项，独立确认的订阅保留。用户拒绝后不会被后续发现重新绑定。
- [x] 重置、删除、遗忘和权限收窄后，即使清理任务未完成也不能返回旧内容或改投其他会话。压缩后缺少可核验证据的记录不能充当已处理证明。

<a id="p7"></a>
### P7　用跨来源复审和邮件验证业务决策

**交付**　Slack 请求进入授权会话，GitHub 提供版本与讨论，邮件可以补充同一请求。Agent 决定是否补查、增量复审、提问或静默，最终只返回站内草稿。以 Gmail 单线程跟进验证流程不依赖 PR。

- **P7.1 适配器**　对接 Slack 的 [HTTP 与事件分派](../../../extensions/slack/src/transport/event-dispatcher.ts)、[Socket](../../../extensions/slack/src/transport/socket-monitor.ts) 和 [消息管线](../../../extensions/slack/src/inbound/message-pipeline.ts)，区分人类 owner 与机器人。核查 [Composio 触发器](../../../src/connectors/composio-triggers.ts)、[托管事件](../../../src/connectors/composio-managed-events.ts) 和 [公开入口](../../../src/gateway/hono/routes/public-gateway.ts)。按账号列出原生与托管方式各自支持的类型、字段、权限、延迟、重放和缺口。实际缺失的类型不开放。资源核实、版本比较、邮件线程解析归适配器与业务工具。
- **P7.2 隔离复审**　结合 [Review 契约](../../../src/review/review-types.ts)，按真实回执核对已审提交与覆盖范围。重型只读复审经 [TaskApplicationService](../../../src/tasks/task-application-service.ts) 使用稳定幂等键和 `linkRunningOriginInput: false`。新增订阅专用返回路径，在 [结果投递](../../../src/tasks/task-result-delivery-service.ts) 和 [主会话更新](../../../src/tasks/task-main-update-delivery.ts) 前分流进度、失败和结果。批次进入 waiting_task，收到结果后重新校验并继续 P4 结算。
- **P7.3 业务回放**　用固定样例断言管线行为，再用授权测试账号和真实模型复验判断。记录输入变更、证据、实际调用、结论与用户纠正。对照同一事件序列的两种情况，一种只有重复通知，另一种带新增要求。

**验收**

- [x] 明确的 Slack 请求命中旧会话。只授权 Slack 时明确显示未监听 GitHub 更新。机器人指令走原渠道，私人跟进不会产生频道消息或表情。编辑、撤回、跨账号链接及一条消息指向两个 PR 都有明确处理结果。
- [x] 回放技术方案第 7.6 节。首批 GitHub 与 Gmail 两条独立成员只评估一次，原生重投不增加成员。半小时后新邮件触发新评估，核实无新增要求时不重复复审或发布。追加「再看并发」能引发补查。缺证据时不得宣称已处理。事件中心没有 PR 检查点。
- [x] 同一版本重试只启动一个对应任务。部分覆盖、强制推送、任务失败和中途取消不会被记作完整评审。静默时普通任务进度、默认通知和主会话更新均为 0，其他普通 Task 行为不变。
- [ ] 本人已答复或讨论已解决时旧草稿失效。单独订阅 Gmail 线程也能跟进、查历史和取消，无需 PR 字段。分别提交脱敏回放和真实平台结果，所有场景的外部写入数为 0。

<a id="p8"></a>
### P8　独立开放单目标确认外发

**交付**　先支持审批后回复一条 GitHub 讨论。[配置、验证记录与回滚](./event-conversation-p8-acceptance.md)。其他渠道、正式批准 PR、解决讨论与合并均不继承此权限。

- **P8.1 授权与送达**　扩展 [Task Outbox](../../../src/tasks/task-outbox-service.ts) 与 [发送保护](../../../src/tasks/task-outbox-guard.ts)。让用户确认具体账号、目标、版本、正文和有效期。绑定审批摘要和单次发送键。发送前重读远端和本地授权，内容变化需重新确认。
- **P8.2 对账**　保存服务端回执和回声关联。超时或发送中崩溃进入待核对，阻断普通自动重试。能核实则补回执，无法辨认则交用户确认。撤权后停止新发送，已在途请求保留核对记录。

**验收**

- [ ] 在授权测试仓库双击确认、并发领取和重启只消费一次审批。草稿被改、目标变化、用户手动答复、审批过期、取消和撤权均阻断尚未发起的写入。
- [x] 模拟远端成功但本地丢失响应，恢复时没有第二次发送。回声不会触发循环。按审批可追溯目标和远端回执，结果未知时界面不报成功。
- [x] 独立关闭外发后，仍能接收、静默判断、查询和交付站内草稿。

<a id="p9"></a>
### P9　通过已连接账号订阅事件

[详细契约和数据模型](./event-conversation-connectors.md)覆盖服务端、Web、MCP 与托管端。P9.1–P9.3 构成首个可用版本。P9.4 与 P9.5 都依赖稳定的监听契约，有可用拉取能力时无需等待云端发版。

| 开发项 | 模块和交付内容 | 放行条件 |
| --- | --- | --- |
| P9.1 来源契约与账号解析 | `event-center/registry.ts`、`connectors/account-selection.ts`、`account-access.ts` 和新增适配器。提取只读选择，区分监听、补读与写入 | 相同契约覆盖现有 SDK、模拟 CI 与多个连接器账号，预览不改变任务账号绑定 |
| P9.2 从提案到监听 | `subscriptions.ts`、`sources.ts`、SQLite、Gateway 生命周期、gateway-contract、聊天工具、MCP 和 Context 面板。落地计划摘要、用户确认、租约、撤权和恢复 | 在真实鉴权 Gateway 上完成提案、确认、首个事件、静默回执、查看、暂停和取消 |
| P9.3 精确资源接入 | 新增 `connectors/eventSources/` 下的来源适配器，复用 `composio-sessions.ts` 与连接恢复。按账号探测事件覆盖与只读动作 | 单个频道或消息串、PR、邮件线程逐项验证，缺能力时提示具体原因。首版可只开放验证通过的类型 |
| P9.4 托管触发器 | `composio-managed-client.ts`、`composio-managed-events.ts`、`public-gateway.ts` 及云端管理协议。实现幂等注册、租约、分流和补偿 | 云端验证身份映射、重放、断点和释放后开放托管路径。保留已验的独立拉取路径 |
| P9.5 历史续接与迁移 | `routing.ts`、`discovery.ts`、`resources.ts`、`review.ts`、`delivery.ts`。拆分范围和目标、去除来源前缀依赖、增加受限派生和旧规则迁移 | 按来源完成跨会话权限核对和回退演练，原有 P0–P8 回归通过，继续保持外发独立授权 |

**验收**

本次勾选代表隔离环境中的验收结果。真实账号、托管服务与外部 OAuth 验证分别记录。

- [x] 接入模拟 CI 和无连接器的设备事件。无需在路由、交付、历史关联、面板增加来源名称判断，旧 SDK 的创建、投递和取消仍可用。
- [x] 清除试点环境变量，使用已有账号从聊天提案到面板确认。验证单账号、同名多账号、聊天补授权、过期提案和重置。预览无监听副作用。MCP 不能自行确认。验证 lazy-bundle 对应路径与相邻路径，使用真实鉴权 Gateway 复测。
- [ ] 以受控账号分别核实 Slack、GitHub、Gmail 的读取边界、基线、分页、权限不足及延迟。未授权范围零采集，私有输入不进入学习或普通自动化。分开报告模拟与实测结果。
- [x] 两个会话共享一次本地监听，新订阅不消费旧积压。取消一个不影响另一个。重启、授权撤销和最后一个消费者取消均无越权交付或重复监听。
- [x] 托管端重连和上游注册超时不引发越权交付或重复监听。
- [ ] 真实托管端验证创建、续租、释放、身份不全拒收、双通道去重、游标过期与补偿。缺少托管协议时仍能使用合格的拉取来源，不索要环境变量或要求用户开放公网端口。
- [x] 一条请求含两个 PR，独立选择历史会话且可拒绝其中一个。GitHub 增量与晚到邮件保留独立事实，重复通知静默且原会话不变，新增要求交付草稿。验证取消后不再派生、迁移不双投、升级回退和无授权零外发。

## 3. 如何验收与放量

每个阶段在变更说明中附实现模块、测试命令与结果、失败样例、尚未覆盖的来源和回滚演练记录。把模拟输入、真实 Gateway、真实来源和真实模型的结果分开报告。未验证的能力保持关闭。新增表还需验证新库、从每个受支持旧版本升级（包含 v217）、升级失败恢复及打包产物。

| 放行节点 | 要提交的证据 | 阻断条件 |
| --- | --- | --- |
| P3 影子匹配 | 用收件 ID 追到事实、规则版本、排除原因或冻结批次。给出重投量、合批成员数、游标缺口、积压和等待时长 | 无解释的丢件、重复有效成员、错目标或触发生产运行 |
| P5 私有会话 | 同一 T42 的静默、提醒、提问、重启、取消全链路记录。对比执行前后数据库、客户端与渠道。统计每批模型调用、耗时、费用、重试和回写拒绝 | 静默污染、重复可见结果、撤权后读取、跨 transcript 提交、取消后新执行任一例 |
| P6 发现 | 已标注候选集的召回、纠正率、索引追平延迟和不可用原因。附错误关联的排查记录 | 越权候选、无许可自动续接、索引未齐时自动建聊 |
| P7 只读复审 | 每个来源给出已验能力清单。按实际需求抽查误静默、重复复审、漏掉的新增要求和草稿时延 | 固定回归用例漏掉明确要求、虚报完成、任务过程泄漏或任何外发 |
| P8 外发 | 单目标审批、失效、回声与超时对账演练，按发送键核对远端记录 | 未授权写、重复发送、结果未知时自动重发 |
| P9 已连接账号 | 按来源列出真实账号验证、范围差异、监听状态、延迟、补偿和清理证据。托管触发器单列 | 错账号、越权采集、撤权后投递、私有事件误归档、错误承诺覆盖或重复创建远端监听 |

**时延口径**　分开记录上游发生到本机收件、收件到受理、受理到可用草稿、审批到送达。P7 在线无排队的紧急评论走 immediate，试点目标为收件到受理 P95 小于 10 秒、受理到短答草稿 P95 小于 2 分钟。普通合批等待、完整评审、托管轮询和离线恢复单列，报告样本数与观测区间。抽查静默是否合理，不能靠提高静默率放行。

**开关与回滚**　建议按来源实例、订阅与会话白名单逐步开放。单点问题先关对应能力，系统性异常依次停止外发与发布、领取与新匹配、专用监听。使在途租约失效，保留未决收件、处理记录和待核对外发。共享监听与既有 Automation、普通聊天继续工作。重新开启时先对账，复核权限和起点，已取消订阅不恢复，试跑积压不转为真实投递。功能回滚不删表、不倒退数据库版本。

## 4. 测试起点

以下两条命令可以在仓库根目录复现已有实验。前者断言日历首次发送与重复扫描，后者使用脚本化响应和临时数据库。两者都不覆盖生产接线与真实来源。

```sh
pnpm exec tsx experiments/event-followup/verify.mts
pnpm exec vitest run --config experiments/event-followup/vitest.config.mts
```

实施时用 `pnpm exec vitest run <测试文件路径>` 运行相关既有测试及新增同目录测试。下表列出回归起点和仍需新增的覆盖。

| 阶段 | 既有测试 | 必须新增的测试 |
| --- | --- | --- |
| P0–P1 | [升级链](../../../src/storage/sqlite/__tests__/schema-upgrade.test.ts)、[Event Hub](../../../src/automations/events/__tests__/event-hub.test.ts)、[日历](../../../src/proactive-hub/__tests__/calendar-signals.test.ts) | 扩展契约、收件与游标故障注入、补拉与卸载 |
| P2–P3 | [路由选择](../../../src/gateway/hono/routes/__tests__/lazy-bundles.test.ts)、[Context 摘要](../../../src/gateway/__tests__/session-context-summary.test.ts)、[面板](../../../web/src/features/chat/context/__tests__/session-context-panel.test.tsx) | 带鉴权 Gateway 实测、共享监听、合批可控时钟和租约竞争 |
| P4–P5 | [临时轮次](../../../src/agent/__tests__/ephemeral-turn-expansion.test.ts)、[运行时](../../../src/agent/embedded/__tests__/transcript-runtime.test.ts)、[未读](../../../src/storage/sqlite/__tests__/conversation-unread.test.ts) | 跨进程两轮隔离、普通历史零注入、发布中断与多端显示 |
| P6–P8 | [历史权限](../../../src/session/__tests__/history-recall-policy.test.ts)、[外发保护](../../../src/tasks/__tests__/task-outbox-guard.test.ts) | 索引重建、并发选择、迟到邮件、Task 返回隔离及外发对账 |
