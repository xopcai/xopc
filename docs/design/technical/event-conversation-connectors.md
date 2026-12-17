# P9　用已连接账号订阅会话事件

2026-12-17 · [P9.1–P9.3 实现与验收](./event-conversation-p9-acceptance.md) · 代码基线 `7f0e84cea`，SQLite v317 · [产品场景](../event-triggered-conversations.md) · [事件管线](./event-conversation-pipeline.md) · [实施与验收](./event-conversation-implementation.md#p9)

**当前实现**　SQLite v320 已通过 [P9.1–P9.5 隔离复核](./event-conversation-p94-p95-acceptance.md#全阶段复核)，已接入[多来源关联、托管信号与旧规则迁移](./event-conversation-p94-p95-acceptance.md)。[单资源授权拉取](./event-conversation-p9-acceptance.md)继续独立运行。下文接口与表名含扩展设计，实际请求和边界以逐项验收记录为准。配套云端尚未部署，真实平台账号尚未联调。

**用户只需连接账号、在会话里说明关注范围、确认订阅。** 已连接且权限足够时，不再索要 Token、环境变量、Webhook URL 或手写 JSON，无需重启 Gateway。账号连接使事件类型可发现，只有确认订阅才开始持续采集。账号已连接、资源可读、上游监听有效是三个分别验证的条件。

当前版本的 [P7 试点](./event-conversation-p6-p7-acceptance.md)仍依赖 `XOPC_EVENT_FOLLOWUPS`。本文描述替换路径。P9 覆盖收件、补读、后台判断和站内草稿。连接账号不会自动启用 [P8 外发](./event-conversation-p8-acceptance.md)，也不会打开学习、历史自动续接或其他会话的权限。

## 1. 用户从一句话开始

> “以后支付组频道里有人 @我看 acme/payments 的 PR，就接着上次的对话复审。这个 PR 的新提交和评审评论也一起跟进，有问题先给我草稿。”

1. 会话工具按当前用户和 Agent 枚举可用账号。若只有一个已授权的 Slack 工作区和一个匹配的 GitHub 账号，直接在预览中显示。两个工作区都有同名频道时，先让用户选择。缺少连接时打开已有连接卡片，完成后回到原会话继续预览。
2. 预览列出频道、本人身份、仓库边界、可接收的变化、实际读取范围、延迟、是否查找旧会话和允许动作。若只授权 Slack，明确展示“只能收到请求，不能读取代码或跟踪 PR”。不自动接入 Gmail。
3. 用户在「对话信息 → 事件订阅」确认。Gateway 建立监听并验证起点。只有确认成功的事件类型才显示“监听中”。关闭聊天窗口仍可处理。用户可在原会话中暂停、移除单个来源、补授权或取消。
4. 收到指向 #418 的消息后，宿主核对链接、仓库 ID、账号和范围。若授权包含跟进匹配 PR，可为 #418 建立具体监听。若只同意这一次读取，则不持续监听。#419 使用另一资源和批次。
5. 用户另说“只关注这个 Gmail 会话的后续回复”时，直接用邮箱账号和邮件线程 ID 创建独立订阅。只有明确要求与 #418 联合处理且映射可核实时，才合并到该规则。邮件主题相似不建立关联。

**首版先交付精确范围。** 单个 Slack 频道或消息串、单个 GitHub PR、单个 Gmail 线程可以独立使用。由频道内的新链接派生任意 PR 监听需要第 6 节的范围授权、数量限制与停止条件，能力未就绪时仅提供单个 PR 的确认入口。

## 2. 现有代码从哪里接入

| 现有模块 | 已具备的能力 | P9 修改点 |
| --- | --- | --- |
| [连接器策略](../../../src/connectors/integration-strategy.ts)、[安装和账号模型](../../../src/connectors/types.ts)、[账号仓库](../../../src/storage/sqlite/connector-account-repository.ts) | Slack、GitHub、Gmail 都已有 Composio 路径。账号与当前连接分离，支持不同后端 | 用稳定账号标识保存用户选择，执行时重新解析当前连接。事件中心不另建 OAuth 或凭据库 |
| [账号选择](../../../src/connectors/account-selection.ts)、[权限过滤](../../../src/connectors/account-access.ts)、[连接恢复](../../../src/connectors/connection-recovery-service.ts) | 可筛选安装、Agent、选中账号和活动连接，可回到聊天补授权 | 抽出无写入的候选计算。现有 `selectConnectorAccount` 会调用 `bindObjectiveAccount`，不能直接用于目录枚举或预览 |
| [动作契约](../../../src/connectors/composio-actions.ts)、[执行策略](../../../src/connectors/policy.ts)、[会话适配器](../../../src/connectors/composio-sessions.ts) | `executeWithPolicy` 固定账号执行，支持 `beforeExecute`、策略判断与审计 | 只允许适配器声明并经宿主核验的动作。复用 [已有采集代码](../../../src/connectors/connected-source-ingestion.ts) 的账号校验方式，事件内容不流入知识同步 |
| [托管客户端](../../../src/connectors/composio-managed-client.ts)、[事件轮询](../../../src/connectors/composio-managed-events.ts)、[Webhook](../../../src/gateway/hono/routes/public-gateway.ts) | 已有托管事件读取、验签和重复投递认领。托管轮询游标目前在内存中，后续进入归档、学习与 Automation | 在通用消费前识别私有监听。保留账号、触发器和后端身份并持久化进度。当前 [触发器路由](../../../src/gateway/hono/routes/connectors.ts) 的 POST 只写归档，不能充当远端创建监听的接口 |
| [来源注册](../../../src/event-center/registry.ts)、[监听协调](../../../src/event-center/sources.ts)、[匹配](../../../src/event-center/routing.ts) | SDK 支持 `watch/read`、固定资源、动态别名、按授权去重。当前每个注册项只有一份 grant 和游标，资源精确匹配 | 保留现有 SDK，新增由宿主授权的实例和按范围共享的监听。将来源范围与会话关联目标拆开 |
| [Gateway 生命周期](../../../src/gateway/service.ts)、[试点适配器](../../../src/event-center/followups.ts)、[复审](../../../src/event-center/review.ts)、[交付](../../../src/event-center/delivery.ts) | 启动时从环境变量装配监听。复审和发信资格依赖 `extension:followups:` 前缀，交付层识别部分 Slack/Gmail 类型 | 支持连接变化后动态装配。改用已授权的资源读取能力和处理器，去除交付层对来源名、事件名的判断 |

## 3. 通用事件源契约

沿用[主方案四种生命周期](./event-conversation-pipeline.md#event-source-lifecycles)。连接器是获得来源实例的一种途径。内建 Outbox、目录、设备、定时器和普通 SDK 来源不要求存在连接器账号。

```mermaid
flowchart TD
    A[连接器账号与安装策略] --> B[按当前会话生成来源目录]
    N[内建来源与扩展定义] --> B
    B --> C[预览范围和能力]
    C --> D[用户确认订阅]
    D --> E[宿主校验授权并持久化监听需求]
    E --> F[监听协调器]
    F --> G[托管触发器或原生推送]
    F --> H[授权增量读取或快照]
    G --> I[验证来源身份并规范化]
    H --> I
    I --> J[私有收件事务与匹配]
    J --> K[当前会话或获准的历史会话]
    K --> L[技术汇聚与静默 Agent]
    L --> M[回执或站内结果]
    D -->|暂停或取消| F
```

### 3.1 按职责扩展

| 扩展点 | 输入和输出 | 主要实现位置，以下为拟新增文件 |
| --- | --- | --- |
| 来源定义 | 稳定定义 ID、事件类型、版本、严格 schema、过滤字段、资源种类、最小能力、原生标识与顺序语义 | `src/event-center/definitions.ts`，从 `registry.ts` 注册。每个事件类型单独版本化 |
| 授权解析 | 宿主授权引用与会话上下文 → 可用实例、账号标签、授权代次、可执行的最小能力 | `src/connectors/eventAccess.ts`。内建与扩展各用自己的授权解析器 |
| 传输 | 监听范围 → 受验收件、游标、远端句柄、续租及释放 | `src/connectors/eventTransport.ts`。托管、BYOK、Slack 原生渠道可提供不同传输 |
| 来源适配器 | 资源定位、范围校验、过滤、原生动作到规范事实的映射 | `src/connectors/eventSources/`。Slack、GitHub、Gmail 分模块，其余来源按相同接口注册 |
| 资源与处理能力 | 规范资源引用 → 已核实的别名、只读状态、版本或变化集 | `src/event-center/resourceReaders.ts`。复审任务消费 `review.snapshot` 和 `review.changes`，不关心账号由谁连接 |

在 [SDK 草案](./event-conversation-pipeline.md#event-source-sdk) 上增加下列宿主侧接口。类型为设计示意。`HostedAccess` 是受限调用句柄，只能执行已核准的操作，不能读出凭据、选择另一个账号或访问任意 URL。

```ts
type AccessRef =
  | { kind: 'connector'; installationId: string; accountId: string; backendId: string }
  | { kind: 'channel'; channel: string; accountId: string }
  | { kind: 'extension'; extensionId: string; instanceId: string }
  | { kind: 'internal'; instanceId: string }

interface EventSourceAdapter {
  definition: EventDefinition
  probe(access: HostedAccess, signal: AbortSignal): Promise<Coverage>
  resolve(input: ResourceLocator, access: HostedAccess): Promise<VerifiedResource>
  plan(scope: VerifiedScope, coverage: Coverage): WatchPlan
  normalize(input: VerifiedReceipt, plan: WatchPlan): FactDraft[]
}

interface EventTransport {
  ensure(plan: WatchPlan, key: string, signal: AbortSignal): Promise<WatchHandle>
  readPage?(handle: WatchHandle, cursor: string | undefined, signal: AbortSignal): Promise<Page>
  renew?(handle: WatchHandle, signal: AbortSignal): Promise<WatchHandle>
  close(handle: WatchHandle, signal: AbortSignal): Promise<void>
}
```

- `Coverage` 给出可用传输、实际覆盖、是否支持补偿、是否有序、最小轮询间隔、配置版本及缺失能力。`WatchPlan` 固定上游实际读取范围、事件过滤条件、允许的补读动作、分区和成本上限。不可验证时返回具体原因。
- `FactDraft` 只允许原生变化 ID、来源分区、事件类型与版本、发生时间、资源引用和经 schema 验证的内容或受控引用。宿主从监听记录生成来源、授权、信任、收件时间和目标。来源不能填写 owner、Agent、会话、授权或是否已处理。
- 将现有 `EventSource` 包为单类型适配器。`canRead(resource)` 保留作本地快速检查，联网探测在事务外完成。连接器使用支持会话和 Agent 的授权检查，全局可读的一个布尔值无法代替逐订阅授权。
- 通用处理器只认识 `complete / partial / withdrawn` 等经过适配器验证的事实状态。撤回必须引用同来源、同授权域的原事实。对不完整内容要求补读或提示。复审处理器按资源能力提供只读上下文和草稿校验，业务判断交给 Agent。普通扩展即便自称 `github.pull.changed` 也拿不到复审或外发能力。

### 3.2 注册、版本与能力探测

- 保留现有 `registerEventSource` 对旧扩展的命名规则。新定义按 `(definitionId, type, version)` 注册，宿主为授权实例分配独立的 `source`，通过 [事件目录](../../../src/automations/events/event-catalog.ts) 注册相应的严格 schema。`sourceGrant`、`readable` 和路由校验改为按实例和事件类型查表，不能继续仅读 `sources.get(source).spec`。重启后先恢复定义、实例与授权，再接收事件。未知版本停止处理并提示升级，不能按旧结构猜测。
- [连接能力映射](../../../src/connectors/connection-capabilities.ts)目前只为 Slack 声明搜索，为 Gmail 声明搜索与读取，未列出 GitHub 复审能力。此表用于发现候选。适配器还需核实当前后端的动作 ID、输入 schema、资源访问、分页、身份字段与返回协议。同一能力可由多个等效动作中的一个提供。一项监听要求的各项能力必须全部满足。只支持搜索或拥有任意工具不能视为可持续订阅。
- 以 PR 为例，`pull_request.changed` 的 head 跟进需要定向读取和稳定版本，评论跟进还需要分页读取评论及修订。增量复审另需读取比较结果与评论上下文。若仅能观察 head，预览只提供“提交变化提醒”。用户选择后重新生成计划，不能默认接受缩水的订阅。
- 新来源交付一份注册模块、一组脱敏的合法、越界、重复、乱序、撤权、升级样例和能力测试。通用目录由定义提供本地化名称、结构化范围字段、允许的操作符和示例。Web 与工具用相同 schema 展示并校验，禁止来源注入脚本或任意查询。

**如何检验通用性。** 新接入 CI 时，仅注册 `ci.build.finished@1`、项目及分支选择器、凭证解析和推送或补拉实现。更换 CI 服务商只替换传输与实体映射。设备离线事件可直接绑定内部设备实例。两者复用同一套创建、历史关联、取消和回执测试，不能要求在 `routing.ts`、`delivery.ts` 或面板中增加产品名分支。

## 4. 从连接到用户确认

### 4.1 在会话内解析账号

1. 对所有入口调用 [target](../../../src/event-center/subscriptions.ts) 校验已保存、当前 transcript、可见、非临时、非项目且非子会话的私有 Web 对话，再用 [connectorPrincipalForSession](../../../src/connectors/principal.ts) 获取主体。服务端读取会话的 Agent 与工作目录。路由参数、模型输出和外部消息均不能指定主体。
2. 用 [preflightConnectorRequirements](../../../src/connectors/requirements-preflight.ts) 检查安装与最低权限。按 `principalId + connectorId` 列出连接，过滤禁用账号、非活动连接和不在 Agent 授权范围内的账号。对连接器后端，用 `account.currentConnectionId` 核实活动连接确属该账号及后端。发现不一致先刷新状态，禁止回落到另一个活动连接。
3. 本次明确选择优先，但须符合会话已有的账号约束。无明确选择时采用唯一的会话绑定，其次是唯一合格账号。其余情况请用户选择。预览返回显示名、可辨识的组织和短期 `accountRef`。引用绑定主体、Agent、会话、transcript 和目录版本。模型不接收 `providerConnectionId`、访问令牌或可重用的授权凭据。
4. 缺账号、权限不足或需要重连时，复用 [ConnectionRecoveryService](../../../src/connectors/connection-recovery-service.ts) 和[聊天连接卡片](../../../web/src/features/chat/connections/use-connection-wait.ts)。保存原始订阅意图和过期时间。授权完成后重新解析和预览，原对话已重置或提案已过期时丢弃续接请求。连接成功不会替用户点击激活。
5. 解析器仅调用批准的只读探测，核对真实登录身份、组织和资源可读性。探测也遵守确认策略。已连接但缺少某项读能力时，给出具体缺口，允许用户选用更窄方案。禁止把模糊搜索的结果直接作为长期监听依据。

### 4.2 工具、接口与面板

复用 [Gateway 契约](../../../packages/gateway-contract/src/event-subscriptions.ts)、[路由](../../../src/gateway/hono/routes/event-subscriptions.ts)、[聊天工具](../../../src/event-center/tools.ts)、[MCP](../../../src/mcp/event-subscription-tools.ts) 和 [Context 面板](../../../web/src/features/chat/context/event-subscriptions.tsx)。新建 `SubscriptionPlanner` 负责异步探测，`subscriptions.ts` 保留同步本地事务。

| 入口 | P9 行为 |
| --- | --- |
| `GET /api/event-sources` | 只列出公开定义。账号、资源和可用能力由 `GET /api/sessions/:key/event-subscriptions` 的 `sources` 返回。`event_sources` 和 `event_describe` 使用相同的会话级目录，避免全局实例泄露 |
| `POST …/event-subscriptions/preview` | 校验输入并返回解析后的资源、账号、覆盖、权限差异、补偿策略、成本提示和 `planDigest`。不建立持久订阅或远端监听 |
| `event_subscribe`、MCP `xopc.events.propose`、`POST …/event-subscriptions` 的 `propose` | 调用同一规划器重验计划，生成现有 15 分钟草稿。确认页展示最终计划。MCP 仅能提案和查询 |
| `PATCH …/event-subscriptions/:id` 与现有面板动作 | owner 确认时提交 `revision + planDigest`，重新检查账号、策略和资源。范围或权限改变返回 409 并展示新差异。重复确认返回同一结果。只在提交后调度远端工作 |
| `event_update`、`event_unsubscribe`、`DELETE …/:id` | 聊天发起变更提案，面板可直接管理。按已确认的目标和修订执行，支持移除单一来源、暂停、恢复、取消。已断连的订阅也可本地取消 |

新输入用带判别字段的联合类型兼容原 `{resource, selectors:[{source,type}]}`。以下为 P9.5 请求示例，替换账号引用后可提交。同一订阅中两种来源的配置里，`accountRef` 仅在服务端解析。`type` 是 xopc 的规范事件类型，传输端 trigger slug 由适配器选择。不得放宽原有严格字段检查。

```json
{
  "version": 2,
  "purpose": "增量复审并起草回复",
  "target": { "kind": "pull_request", "url": "https://github.com/acme/payments/pull/418" },
  "selectors": [
    {
      "definition": "slack.channel",
      "accountRef": "choice_s",
      "type": "message.created",
      "scope": { "channelId": "C12345678" }
    },
    {
      "definition": "github.pull",
      "accountRef": "choice_g",
      "type": "pull_request.changed",
      "scope": { "url": "https://github.com/acme/payments/pull/418", "changes": ["head", "review_comment"] }
    }
  ],
  "mode": "collect",
  "notification": "on_change"
}
```

`planDigest` 覆盖规范化范围、目标、账号、授权代次、定义版本、读取与监听能力、传输方式、实际覆盖、历史关联策略和到期条件，不包含会轮换的临时令牌。草稿持久化服务端解析后的规范计划与摘要，不能只保存短期 `accountRef`。只有新契约需要摘要。旧客户端可以查看简化摘要、暂停和取消，不能跳过新确认项。无新增路由前缀时仍复测懒加载及带鉴权的真实路径。

### 4.3 授权如何延续和失效

- 持久绑定引用 `principalId、installationId、accountId、backendId`，同时记录已核实的远端身份指纹、租户、`connectionId` 和授权代次。`accountId` 表示用户选择，`connectionId` 表示某次连接。令牌正常刷新且身份、连接与有效权限均未变化时，不重置游标。账号别名变化不影响订阅。
- 连接过期、卸载、换后端、换账号、Agent 权限缩小或重新授权产生新连接时，立即使旧句柄失效，停止新采集和旧批次提交。只有原账号身份可验证、用户重新确认且上游支持连续补偿时，才可受控接续原游标。换主体必须用新授权和新基线。禁止使用默认账号补位。
- 分别保存账号的上游授权代次和订阅修订。仅某个 Agent 被移除时，撤掉它的监听需求、历史读取和在途结果，不影响其他仍有权限的会话。整条规则依赖多个来源时，首版暂停受影响的整条规则，用户显式移除缺权来源并确认新范围后继续。断连不妨碍本地取消。
- 在枚举、确认、领取监听、补读、入库、历史选择、模型执行前、工具调用、结果提交及发送前复核。慢速网络调用前取快照，返回后在写事务内比对授权代次、修订、transcript 与租约。既有 `validSelectors`、`current`、`history` 以及历史候选查询共用该检查。
- 后台读取经 `executeWithPolicy`，`beforeExecute` 再校验。只允许经过验证的只读动作和固定参数结构。若策略要求每次读取都确认，禁止后台以 `confirmed: true` 绕过。提示用户改用获准的接收方式或停在“需授权”。创建或删除上游触发器属于单独的监听管理权限，不能用业务写权限或一次聊天确认代替连接器策略。

## 5. 传输选择与可靠收件

### 5.1 用户无需额外配置环境变量的路径

[Composio 触发器](https://docs.composio.dev/docs/triggers)区分触发器类型和绑定账号的实例。[创建实例](https://docs.composio.dev/docs/setting-up-triggers/creating-triggers)时需要核对账号、配置和版本，[接收事件](https://docs.composio.dev/docs/setting-up-triggers/subscribing-to-events)还需要可用的投递通道。上游采用轮询与本机 Gateway 拉取中转事件是两个不同环节。

| 路径 | 适用条件 | 宿主行为 |
| --- | --- | --- |
| 已有渠道或服务推送 | 已配置且已核实同一账号、租户、范围，能满足所需事件 | 复用已有连接和验签。只增加分发需求，取消时移除本地引用，不关闭共享渠道 |
| 托管触发器与云端中转 | 已有托管账号，后端明确支持触发器生命周期、隔离投递和断点读取 | XOPC Cloud 管理接收端、签名密钥和上游实例。Gateway 用现有登录态读取事件，不要求用户开放公网端口 |
| 连接器只读拉取 | 已连接的托管或自有后端能按账号执行已核实动作，并满足范围与策略 | 直接走现有连接器执行路径。优先原生增量游标，其次有界快照。显示实际延迟和可能漏掉的中间态 |
| 无合格路径 | 授权不足、缺少稳定身份、上游只支持过宽范围或动作契约不满足 | 显示具体缺口、连接或重授权入口，保留未激活草稿。不能静默改用另一个账号或索要 Token |

**建议先用授权拉取交付首个可用版本。** 同等覆盖下优先已有可信推送，再选可管理的托管触发器。缺少托管接口不阻塞已有只读动作覆盖的场景。传输切换若扩大范围、改变数据经过的服务或丢失补偿能力，必须重新预览。没有专用事件凭据时不依赖 `COMPOSIO_WEBHOOK_SECRET`，既有自建 Webhook 可继续独立使用。

### 5.2 托管端私有信号协议 v1

[ManagedComposioClient](../../../src/connectors/composio-managed-client.ts) 复用 XOPC Cloud 登录。配套 `xopc-platform/apps/model-gateway` 对 `/connectors/composio/private-signals` 校验 `connectors:read`，对 `/connectors/composio/private-triggers` 校验 `connectors:manage`。均使用 POST。只在选择器指定 `transport: managed` 时请求管理上游监听。

- `describe` 仅返回经云端核对的 Slack 频道能力。`ensure` 按用户、账号、频道及当代随机监听键幂等注册，返回上游 ID 与租期。`inspect / renew / release` 支持超时核对和按代解除。仅释放本服务创建且无人使用的实例。
- `read` 按已校验身份读取该监听的 `sequence、delivery` 与 `nextCursor、gap`。信号仅唤醒范围内的授权拉取。正文不进入中转流。上游断开或错过信号时仍走相同拉取与技术去重路径。
- [托管轮询器](../../../src/connectors/composio-managed-events.ts)与[验签入口](../../../src/gateway/hono/routes/public-gateway.ts)共用分类器。保留原始事件 ID，另记投递 ID。按后端、受信主体、触发器 ID 和连接映射本地监听，复核事件类型与授权代次。V3 使用经过验证的 `metadata.trigger_id / connected_account_id / user_id`，仅凭 toolkit、消息中的账号名或资源 URL 不能确定归属。
- **在归档、学习、Automation 之前分流。** 私有触发器只进入私有收件，不调用通用归档和学习逻辑。其他已有消费者保留原路径。不能确认归属的私有投递只留脱敏异常记录。旧触发器 ID 在解绑后保留拒收记录至重放期结束。不能证明流量隔离时，禁止共用上游触发器。连接过期或删除等生命周期事件单独按主体和后端处理。

### 5.3 入库、去重与恢复

1. 用户确认后，在同一 SQLite 事务写规则修订、监听计划和消费者关系。远端调用在提交后进行。按监听键竞争租约，保存递增的运行代次。超时先按幂等键核对远端，不能直接再次创建。若上游只能提供不可查的非幂等创建，标为待核对。只有成功响应并落库的实例 ID 能证明本服务拥有该实例。配置、频道和时间相同仍可能属于其他应用。归属未决时保留范围占用，继续本地拉取，等待上游核实。不得重复创建、接管或删除可疑实例。释放回执带回已知 ID，便于本机在创建响应丢失后拦截迟到副本。
2. 首次拉取建立基线，已有邮件或评论不触发 Agent。以可验证的起点开始监听。支持回放的来源先取水位，再注册、补齐交接区间并去重。快照来源无法证明无缺口时显示“自首次核对成功起”，记录开始时间。注册中的早到事件暂存至已验证的私有入口，绑定失败不投递。
3. 直接读取时沿用 [admitPage](../../../src/event-center/sources.ts) 的事务边界，校验页面、有效消费者、授权、原生 ID、schema 和内容大小，再提交收件、事实、匹配与游标。托管共用流先将每条事件按独立消费者可靠入队，再推进流游标。页面部分失败不得跳过未持久化的成员。需要网络补读时只保存最小受控引用，租约到期可重领。
4. `deliveryId` 解决同一通道重投，`(source, grant, nativePartition, nativeId)` 解决原生变化重投。沿用现有表主键时，`nativeId` 必须包含规范事件类型、原生变更标识和稳定子项 ID，避免同一收件产生多个事实时冲突。相同变化经推送与补拉到达时，使用同一逻辑来源和规范化内容。只有平台能证明同一原生版本时才合并。相同键不同摘要隔离并核对。无法核实的不同通知保留。跨来源的邮件和评论永远是独立事实。
5. 规范事实经 [事件仓库](../../../src/automations/events/event-repository.ts) 的 `subscriptionOnly` 路径进入匹配。按用户确认的范围过滤后才保留必要内容。未命中不保存正文。原始信封、密钥和含私有信息的 URL 不进入通用日志。失败记录仅含脱敏标识、状态、重试时间和原因码。
6. 断线重启后按持久需求恢复，增量游标失效时先按授权做有界补查。无法补齐则记录缺口并从新基线继续，禁止把整个邮箱或仓库历史重放成新事件。按后端和账号限流，遵守上游退避，长时间失败显示最近成功核对时间。

## 6. 怎样从监听范围找到目标会话

### 6.1 三种资源各自负责什么

| 字段 | #418 示例 | 用途 |
| --- | --- | --- |
| `scope` | Slack 工作区 T1、频道 C1 中提及 U1 的消息 | 决定允许从何处接收、补读和过滤。U1 从登录身份解析，不能由消息声明 |
| `subject` | T1/C1 下的一条具体消息，附一个待核实链接 | 表示发生变化的原生对象。原生分区 `nativePartition` 用于收件去重 |
| `target` | GitHub 服务实例、仓库 ID 81、PR 418 | 表示用户希望持续处理的对象，决定资源索引查询、历史选择和合批分区 |

同一账号收到一条消息可命中多个订阅。反过来，同一规则的多个选择器即使都命中该消息，也只安排一次投递。只有一个邮件线程时，目标可直接取已验证的原生线程。没有资源目标的内部事件可由宿主生成仅供直接路由使用的实例范围键，满足现有非空资源约束。这类键不参与资源索引和历史查找。

1. **先限定输入。** [admitPage](../../../src/event-center/sources.ts) 当前按规则资源过滤，P9 对新规则改为按实例、授权、监听范围、事件类型和生效水位找候选。执行白名单谓词。上游只能整频道读取时明确展示，用户只授权单线程则不能读取整频道再过滤。
2. **再核实关联。** 对已命中的消息只解析允许的资源格式。经授权的目标读取器核实服务域、组织、仓库和 PR 编号，解析为已有资源索引接受的规范键。保留原始范围、事实 ID、目标键、证据及核实时间。未经核实的链接不进入历史匹配，也不能指示 Agent 访问任意地址。异步补读完成后恢复待办，不能二次收件。
3. **按规则选择会话。** [routeFact](../../../src/event-center/routing.ts) 用目标分区填入 `subscription_batches.partition_id`，保留 `event_receipts` 的原生分区。直接订阅投当前会话。只有显式授权查历史的规则才进 [discovery](../../../src/event-center/discovery.ts)。复用已有直订阅前核对主体、实例授权、选择器覆盖、目标、Agent、工作目录和用途。同一个 PR 的旧会话 C17 须仍符合 `eligible` 和 `current` 检查。索引不齐、多人选或证据不足时等待用户决定。仅有 `allowCreate` 且确认无合格历史时可新建。
4. **限制派生。** 动态规则必须预先确认允许的仓库、变化种类、同时跟进上限和关闭或到期条件。每个已核实目标先生成一条精确发现规则，以 `(originSubscriptionId, target, purpose)` 唯一约束去重，再由 P6 完成一次处理或长期绑定。用独立的来源关系记录派生，保留 `parent_id` 表示 P6 的发现规则与目标订阅关系。这样同一消息提到两个 PR 时各有独立的 `(parent_id, event_id)` 选择，拒绝其中一个不会排除整个频道。派生记录只保存范围与授权关系，原始监听不重复投递。超上限仅提示，取消后保留目标排除记录，禁止下条消息自动重建。
5. **持续检查权限。** `bind` 除复制选择器外还要验证目标会话可使用同一账号，复制授权范围并建立监听引用。只处理一次的选择不保留长期监听。父规则取消或失权时同步阻断依赖它的子规则。与其授权独立的直订阅继续工作。旧会话里的索引、链接或回执本身不授予读取权。

### 6.2 三个来源如何落地

| 适配器 | 最小可交付能力与事实身份 | 必须明确的边界 |
| --- | --- | --- |
| Slack | 核实工作区、本人和频道身份。按用户授权读取频道增量或指定消息串。以工作区、频道、消息 ts、变化种类及原生修订标识事实 | 已配置的 [渠道生命周期](../../../src/channels/lifecycle-supervisor.ts) 与 [Slack 分发](../../../extensions/slack/src/transport/event-dispatcher.ts) 可提供已验证输入。机器人和用户账号不能默认互换。纯连接器用户无需再配渠道。搜索结果不能承诺完整增量 |
| GitHub | 按账号核实服务域、仓库 ID 及 PR。以 head 变化记录或评论 ID 与修订标识事实。读取当前 base/head、提交关系、文件差异和目标评论串 | 只有快照时报告“观测到的变化”，用持久化的状态转换序号区分 A→B→A。强推、分页未齐、无法比较或评论不可见时标为不完整，不能将其解释为无变化 |
| Gmail | 核实邮箱身份、线程与消息归属。以邮箱、稳定 message ID 和变化种类定位新增来信。线程内分页并按授权取详情 | 现有 `GMAIL_FETCH_EMAILS`、`GMAIL_GET_EMAIL` 仅是待验证的动作候选。无法限制到已批准范围时停在预览。禁止为一个线程自动扫描收件箱或根据主题绑定 PR |

**一次跨来源处理。** U1 在 T1/C1 被请求复审 #418，核实后续接 C17。GitHub 账号 aG 随后观测到新 head 和评论，已授权的同一目标订阅将窗口内事实合为一批。读取器按账号取当前状态和上次有证据的复审版本。Agent 在隔离运行中读取受限历史与处理回执，决定静默、提问或起草回复。半小时后，另经确认的 Gmail 线程送来通知，产生新批次。Agent 核查先前结论与新要求，仅重复通知可静默，有新增问题则交付。事件中心不按 PR、提交 SHA 或邮件标题跨来源删除事实。静默只更新处理记录，不增加原会话消息或未读。

**读写分离。** 将 [review](../../../src/event-center/review.ts) 的读取资格从来源前缀迁到宿主授予的读取能力。[githubReplies](../../../src/event-center/githubReplies.ts) 仍须独立的写入授权。P9 新接入的规则只交付站内草稿，不能借用旧试点的写账号。今后接入连接器写动作时，须另外冻结目标、写账号、正文和版本，经过 P8 单次审批、连接器策略与发送对账。


## 7. 存储、协调和迁移

**v320 授权和恢复**　[升级 SQL](../../../src/storage/sqlite/upgrades/320_event_grants.sql)新增 `event_connection_epochs`，授权中断时持久化新代次。未中断的旧连接沿用原摘要。撤权后即便以原 ID 重连，也须重新提案，不接收旧代次的在途结果。`subscription_watch_bindings.started_at` 记录每个会话范围建立基线的时间。升级前没有起点的记录暂不显示日期。`subscription_restore_baselines` 按订阅、来源和修订隔离回退时的首轮拉取。

**v319 对照**　[升级 SQL](../../../src/storage/sqlite/upgrades/319_private_triggers.sql)把 v318 的绑定改为按 `subscription_id、source` 唯一，保留旧计划、摘要与水位。`event_trigger_leases` 保存本机监听代次、上游 ID、私有游标与租期，`event_trigger_retired` 拦截旧副本。`subscription_match_candidates` 持久化待核实链接，`subscription_origins` 记录受限派生，`subscription_migrations` 保存新旧关系。处理回执仍由既有事件表管理。后续逻辑模型不要求每项单独建表。

### 7.1 在现有 SQLite 契约上增量扩展

[当前表结构](../../../src/storage/sqlite/schema.sql)中 `conversation_subscriptions` 仍持有用户意图，`resource` 对应目标。`subscription_selectors.source` 指向稳定的逻辑实例，`grant_id` 对应授权代次。实例与所用传输解耦。原有 `subscription_deliveries(subscription_id,event_id)` 防止同一事实在同一条规则内重复投递。建议新增下列数据，不复制 OAuth 材料。

| 拟新增表 | 核心字段与约束 |
| --- | --- |
| `event_source_instances` | 不透明实例 ID。定义、主体、后端、安装、账号、远端身份指纹和租户构成逻辑身份。保存当前授权引用、授权代次和能力版本。非连接器实例按各自的 `AccessRef` 解析 |
| `event_watches` | 监听键唯一。保存实际范围、传输、运行代次、远端句柄与归属、租约、游标或快照、最近成功时间、缺口与错误码。一个实例可有多个监听 |
| `subscription_watch_bindings` | 用 `(subscription_id, source, event_type)` 外键指向原选择器，增加范围摘要与角色后唯一。保存规范范围、目标关联条件、修订、授权代次、生效水位、已确认计划摘要。监听角色指向 watch，仅读取角色无监听且不匹配事件 |
| `event_stream_cursors`、`event_ingress` | 前者按中转流及消费者保存持久游标。后者按流、消费者、投递 ID 去重，记录受控引用、处理状态、租约与过期时间。直读事务能完整提交时无需中转队列 |
| `subscription_match_candidates` | 以事实 ID、订阅 ID、修订和待核实目标摘要唯一。保存原生范围证据、授权代次、受控补读引用、状态与重试期限。核实后将结果和投递或发现选择同事务提交 |
| `subscription_origins` | 从动态规则到精确发现规则的关系，按来源规则、目标和用途唯一。记录拒绝、解除与失效，避免自动重建。固定范围无需此表 |

仅靠 `event_receipts` 的唯一约束不能证明所有订阅都已匹配。首次接纳在同一事务为当时生效且通过原生范围检查的全部候选创建投递或待核实记录，不能只处理收到回调的那个监听。重投不新增候选，失败重试从待办继续。跨来源关联只写入对应订阅的证据，不能改写共享事实或泄露另一个会话补读的内容。

同一来源、同一事件类型的两个频道可以在选择器下保存两条范围绑定。监听键使用版本化的规范编码计算摘要，覆盖实例、授权代次、事件类型与版本、上游实际范围、传输配置和隐私域。排除临时令牌、会话 ID、用户提示词和合批窗口。只有同一授权和隔离域内完全等价的范围共享监听。每个消费者独立检查生效水位与修订，新加入的会话不能读到其他会话的积压。无法划定起点时先独立建立基线。快照 `latest` 模式仍限具有严格递增原生序号的单一选择器，不能覆盖多来源事实。

### 7.2 监听协调器

- 用户意图沿用 `draft / active / paused / cancelled`。实际状态按来源记录 `pending / live / degraded / needs_auth / unsupported / stopping / stopped`。面板并列显示账号、资源、事件种类、实际模式、开始时间、最后收件与核对时间、缺口、关联策略、可用操作。没有新消息也可通过核对时间确认监听健康。
- Gateway 启动、配置变化、账号更新、订阅变更、会话重置和删除时唤醒协调器，定期从数据库重新计算有效需求。按监听键和代次幂等执行创建、核实、续租、补拉与释放。运行中关闭事件中心时停止领取、拒绝新投递、释放自有远端监听，保留订阅意图。重启后显式标记中断区间。
- 暂停、取消或移除来源在本地事务内先修改状态、递增修订、撤销待处理选择和旧批次，再中止旧调用。取消立即生效，远端清理可重试。最后一个消费者离开才释放自有监听。创建响应晚于取消时，按原代次回收孤立句柄。恢复默认从新水位开始，补查历史须另行确认。组合规则允许用户移除辅助来源，必须保留目标核验能力和至少一个有效触发类型。移除后整条规则暂停，恢复前按新摘要重新校验。手动取消派生 PR 或其长期历史绑定时保留拒绝记录，暂停再恢复父规则不会重新提出该目标。
- 监听共享只共享采集成本。每次投递、上下文读取和提交按消费者复核。旧授权或断连期间的输入不能在恢复后自动放行。对每账号限制并发、页数与读取量，对每规则限制派生数、积压量与运行频率。超限时暂停扩张并展示缺口，不能无声丢弃后推进游标。

### 7.3 升级与回退

1. 同步更新新库 schema 与 [升级链](../../../src/storage/sqlite/upgrades/)，合并时使用下一个可用版本。覆盖从 v202 到当前基线的全部受支持起点，包含 v217 和 v317。验证停写、WAL 一致备份、事务升级、外键与完整性、失败回滚以及 Node 和 Electron 的迁移资源。
2. 旧 SDK 和环境变量试点保留原选择器及 `event_source_cursors`。在旧规则上提供“改用已连接账号”，只读预览身份、权限、范围和覆盖差异。确认后以规则新修订切换，旧路径停止投递。只有身份、范围和游标协议均等价时承接进度，否则建立新基线并展示可能缺口。禁止两个路径同时激活同一规则。同一旧修订、相同摘要的有效预览复用同一草稿。切换前核对原规则及历史绑定上的未结外发审批。原历史会话的长期授权不会迁移，需要重新确认。
3. 回退时按适配器停用新监听、保留处理记录，旧内建来源继续运行。恢复旧拉取来源时，以第一次成功读完的快照作为该订阅的新起点。提交共享游标和解除该修订的屏蔽在同一事务完成。其他订阅正常收件。切换和回退期间可能漏收，界面在确认前提示。不得自动把订阅改绑到环境变量、其他连接或公用渠道。新能力通过来源目录按实际覆盖发布，用户无需设置额外开关。

## 8. 如何证明方案成立

以[实施计划 P9](./event-conversation-implementation.md#p9)的验收项为准。每次运行按计划摘要、规则修订、监听代次、收件 ID、事实 ID、批次和回执串联记录。监测确认至生效用时、活跃规则与实际监听数、轮询成本、游标滞后、补偿缺口、撤权拒绝和待清理句柄。日志和指标不含账号明文、消息正文、令牌或私有资源 URL。

验收分为适配器契约、隔离 Gateway、真实托管服务与受控测试账号四层。测试环境移除 `XOPC_EVENT_FOLLOWUPS`、自建 webhook 密钥和旧试点写凭据，从现有登录态开始。逐来源记录已测事件类型、实际权限、上游范围、延迟和缺口。离线样例只能证明实现逻辑，缺少可用测试账号时保留平台验收待办。
