# P9.4–P9.5 托管信号、历史会话关联与迁移验收

2026-12-17 · SQLite v320 · [实施计划](./event-conversation-implementation.md#p9) · [契约](./event-conversation-connectors.md) · [P9.1–P9.3](./event-conversation-p9-acceptance.md)

**结论**　两端代码在隔离环境通过联调。现有授权拉取默认可用。云端服务尚未部署，本轮没有受控 Slack、GitHub、Gmail 账号，未验证真实 OAuth、触发器实例和时延，也没有对外发送。保留实施计划中相应的两项待验收。

## P9.4　上游信号只唤醒核对

配套服务在 `xopc-platform/apps/model-gateway/src`。`composio-routes.ts` 在现有 XOPC Cloud 鉴权后区分读取与管理权限。`composio-service.ts` 从登录主体校验连接及上游身份，`private-triggers.ts` 管理租约和私有流。客户端无需专用令牌、环境变量或公网端口。服务端仍须具备原有 Composio 服务凭据、验签密钥及可用回调。先发布配套服务，再在目标账号上核对能力。若不支持，使用默认 `poll` 方案，显式申请 `managed` 的预览会被拒绝。

| 验收项 | 实现与证据 | 结果 |
| --- | --- | --- |
| 注册、重连、续租与释放 | [监听协调](../../../src/event-center/managed.ts)在确认并建立基线后按监听键生成 UUID。重复 ensure 复用同一代，服务端先排查已有实例，创建超时后只认本服务已持久化的上游 ID。没有确证时保留待核实状态，不按时间或相同配置接管、重建或删除实例。租期 15 分钟，余 4 分钟内续租。最后一个消费者退出后释放，云端定期清理过期租约 | 隔离通过 |
| 归属与隐私 | 云端测试用签名回调校验主体、账号、频道和实例，错误用户或频道不能交付。私有流只存投递标识与序号。[旧入口分流](../../../src/connectors/privateSignal.ts)在归档、学习及普通自动化前过滤已知副本，退役 ID 在本机保留 30 天 | 隔离通过 |
| 断点、重放、双通道 | 约每 10 秒读信号。把游标与唤醒计数一起入库，在途轮询不能吞掉新信号。断点过期标记缺口并安排核对。信号和约每分钟的补偿共用同一读取及原生事实去重路径。重开数据库后重复快照只产生一条收件 | 隔离通过 |
| 真实触发器与即时性 | [Slack 目录](https://docs.composio.dev/toolkits/slack)中的 `SLACK_CHANNEL_MESSAGE_RECEIVED` 仅在运行时配置支持精确频道且实际授权足够时使用。DM、单消息串、GitHub 单 PR 和 Gmail 单线程仍按明确授权拉取。补查无法保证重建两个快照间已消失的变化 | 待真实账号及云端部署 |

云端测试覆盖 Hono 的权限分区、创建超时、租约过期、重放与保留期缺口。另用[跨仓脚本](../../../experiments/event-followup/managed.mts)把实际客户端直接连到配套 Hono 路由和内存 SQLite。脚本替换鉴权中间件与上游客户端，独立测试验签，不模拟线上部署成功。

## P9.5　历史续接与站内交付

**动态规则示例**　从 `event_sources` 取得当前会话账号引用。将下面的 `expires` 替换为未来 90 天内的 Unix 毫秒值，示例授权最多同时跟进两个 PR。只有用户明确同意历史发现才传 `discovery`。若要使用托管加速，在支持的 Slack 选择器中增加 `"transport": "managed"`，重新预览并确认。

```json
{
  "version": 2,
  "purpose": "复核支付模块的评审请求并起草回复",
  "mode": "collect",
  "discovery": { "autoResume": false, "allowCreate": false },
  "selectors": [
    { "definition": "slack.channel", "type": "message.created", "accountRef": "choice_s", "scope": { "channelId": "C12345678" } }
  ],
  "follow": {
    "accountRef": "choice_g", "repository": "acme/payments",
    "changes": ["head", "review_comment"], "maxTargets": 2, "expires": 1798761600000
  }
}
```

1. [关联逻辑](../../../src/event-center/associations.ts)先用已授权的 [GitHub 读取动作](https://docs.composio.dev/toolkits/github)核实仓库 ID，再按本人提及和规范 PR 链接筛选。频道历史读取会接触频道消息，未匹配的信息不会因该规则写入收件。候选异步核对仓库和 PR，超限或持续核实失败在面板提示。未授权仓库不派生。
2. 同一消息中的 #418、#419 分别形成精确发现规则和历史选择。索引、工作目录、Agent、会话版本及目的继续使用 P6。候选和确认都核对目标会话能否使用整组账号。仅有链接不能自动续接。拒绝会保留排除记录，仅本次不启动持续 PR 拉取，选“后续跟进”才由目标会话持有持续监听。父级取消、过期或失权阻断依赖规则。
3. 多来源固定规则使用[第 4 节的 target 与 selectors](./event-conversation-connectors.md)。可显式加 `gmail.thread`、`message.received` 和指定 `threadId`，只处理用户选择的线程。不会从邮件标题猜测 PR，也不会为动态发现的 PR 扫描邮箱。多个来源保留原生收件分区，以同一目标合批。
4. [后台处理](../../../src/event-center/delivery.ts)在隔离回合按规则和目标读取历史回执。测试将回执时间前移半小时，晚到邮件仍单独入批。模拟 Agent 引用已执行回执后静默，不追加原会话消息。新增问题交付 `local_draft`，交付前复核所读 PR 快照。只展示已观测版本和评论摘要，不能证明完整差异覆盖或评论串已解决。完整差异复审与发送继续走原 P7、P8 的独立授权。新订阅不生成发送审批。
5. [迁移](../../../src/event-center/migration.ts)限当前会话中仍有效的旧试点原始规则。点击“改用已连接账号 · 预览”，按需选择账号。核对工作区和本人、邮箱、GitHub 登录名及仓库 ID。旧规则只监听 Slack 时保留 PR 按需核对，不追加持续监听。账号不符、旧修订已变、未结外发审批或摘要失效时拒绝切换。原 SDK 及其他来源仍可继续使用。

**切换与回退**　沿用已鉴权的 `POST /api/sessions/:key/event-subscriptions`。`migrate` 携带 `id、revision` 及可选 `accounts` 产生待确认草稿，旧规则继续运行。`activate` 带新草稿的修订及摘要，在同一事务暂停旧修订、启用替代规则并记录关联。`rollbackMigration` 携带替代规则的 ID 与修订，事务内取消替代规则并恢复旧规则。旧授权失效时事务回滚。不会静默回退到环境变量或把旧游标当成连接器进度。切换到新基线期间可能漏收，旧的处理记录和游标保留。功能回退无需降级数据库。

## 全阶段复核

本轮按实施计划逐项复测。表中通过均指隔离环境。线上账号和云端部署仍由实施计划的两项未勾选检查跟踪。

| 阶段 | 复核发现与修复 | 验收结果 |
| --- | --- | --- |
| P9.1 连接器授权 | [账号解析](../../../src/connectors/eventAccess.ts)要求实际后端、当前连接和已核实的账号身份相符。原 ID 被撤销后重新启用会更换授权代次 | 通过。改别名不影响监听，撤销再启用后拒收旧请求，预览不改变任务绑定。设备和模拟 CI 沿用通用 SDK |
| P9.2 生命周期 | [面板](../../../web/src/features/chat/context/event-subscriptions.tsx)逐来源展示起点、最近收件与需核对的账号。允许移除辅助来源，暂停并重新确认缩小的范围。错误日志保留分类和批次标识，避免输出模型返回的私有正文 | 通过。多个消费者独立起算，移除后旧摘要不能恢复。缺少单一 `watch` 字段时仍正确展示多来源，取消确认不提交。预算耗尽进入重试，静默处理无原会话写入 |
| P9.3 精确读取 | [适配器](../../../src/connectors/eventSources/)复核 Slack 频道分页与消息串归属、GitHub 仓库 ID 与版本、Gmail 线程边界。确认和执行时重查只读能力 | 隔离通过。部分页、越界响应、身份变更不推进水位。真实账号的权限、返回结构及延迟待测 |
| P9.4 私有托管 | 注册期间撤权或取消时回收已知句柄。云端拒绝仅凭时间和配置认领未知实例。释放回执补回本机遗漏的 ID | 隔离通过。重复注册、断点、错误主体、创建中撤权、取消后迟到和停用清理均已覆盖。上游若已创建但从未返回 ID，需人工核实归属，拉取继续运行 |
| P9.5 历史关联 | 过滤引用和代码中的提及，显式取消派生目标或长期绑定后保留拒绝 | 通过。两个 PR 可分别选择，父规则暂停恢复后不再询问已拒绝的 PR，其他新目标仍可进入候选。迟到邮件保留独立回执，由 Agent 决定静默或交付 |
| P9.5 迁移和回退 | 同一有效预览重试只返回一份草稿。不得移除唯一触发源并仅留下按需核验。切换前检查历史绑定中未结的发送审批 | 通过。历史绑定的外发结果未知时拒绝切换，对账后允许确认。原规则与替代规则互斥。回退后只对恢复的拉取订阅屏蔽首次成功快照，另一订阅正常收件，下一次变更双方都收到。恢复期间的变化可能漏收，历史会话需重新关联 |
| SQLite 升级 | [v320](../../../src/storage/sqlite/upgrades/320_event_grants.sql)兼容不中断的既有授权，保留监听摘要、就绪状态和游标 | [升级用例](../../../src/storage/sqlite/__tests__/schema-upgrade.test.ts)单独装载 v318 和 v319 含数据的监听，验证升级后授权、消费者和托管进度 |

## 验收证据

- [连接器订阅用例](../../../src/event-center/__tests__/connected.test.ts)覆盖两条 PR 独立选择、错误提及、拒绝、取消、跨来源合批、延迟回执、撤权、迁移与回退。另有[面板测试](../../../web/src/features/chat/context/__tests__/session-context-panel.test.tsx)核对各范围、信号缺口和迁移预览。
- 本地定向回归 38 个文件 592 项通过，含 v202–v319 升级、v217 合并基线、备份及失败恢复。补充历史会话存在待对账外发时阻止迁移的断言后，单独复跑连接器订阅 20 项通过，不重复计数。配套服务 2 个文件 25 项通过。两端类型检查、主仓相关模块 ESLint 和 Web 生产构建通过。未重新制作 Electron 安装包。
- 真实鉴权 Gateway、Chrome 与临时数据库跑通普通聊天提案、预览、确认、静默回执与取消。同一网关拒绝其他会话发起旧规则迁移，确认后仅替代规则生效，手动回退后仅旧规则生效。模型和第三方账号均为隔离替身。P7–P8 重放覆盖完整和增量复审，模拟发送丢失回执后经对账恢复，仅一次本地 POST。

```sh
pnpm vitest run src/event-center/ src/connectors/__tests__/ src/gateway/hono/routes/__tests__/lazy-bundles.test.ts web/src/features/chat/context/__tests__/session-context-panel.test.tsx src/storage/sqlite/__tests__/schema.test.ts src/storage/sqlite/__tests__/schema-upgrade.test.ts
pnpm run typecheck
pnpm -C web run type-check
pnpm exec tsx experiments/event-followup/managed.mts
ui_dir="$(mktemp -d)"
pnpm -C web exec vite build --outDir "$ui_dir"
XOPC_UI_STATIC_ROOT="$ui_dir" pnpm exec tsx experiments/event-followup/gateway.mts --connected --migrate
XOPC_EVENT_REVIEW_TEST=1 XOPC_EVENT_REPLY_TEST=lost pnpm exec tsx experiments/event-followup/gateway.mts
```

配套仓库在 `apps/model-gateway` 使用与该工作区原生 SQLite 模块匹配的 Node 版本运行 `pnpm run typecheck` 以及 `pnpm vitest run src/__tests__/composio-service.test.ts src/__tests__/composio-routes.test.ts`。
