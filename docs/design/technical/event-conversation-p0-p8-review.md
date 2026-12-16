# 事件中心 P0–P8 复核与修复

2026-12-17 · [实施计划](./event-conversation-implementation.md) · [技术方案](./event-conversation-pipeline.md) · [P0–P5](./event-conversation-acceptance.md) · [P6–P7](./event-conversation-p6-p7-acceptance.md) · [P8](./event-conversation-p8-acceptance.md)

按实施计划各阶段的验收顺序编号。共 30 项，私有会话试点范围内 26 项通过，4 项部分通过。P0-1 补齐同一条联合回放。保留 P4-2、P5-4、P7-4、P8-1 的未勾选状态。事件中心默认开启，已有且授权仍有效的订阅会继续运行。新订阅须确认，GitHub 外发仍默认关闭。下文记录当前实现，旧验收文档保留当时的快照。

## 修复后的行为

### 事件源与收件

[注册器](../../../src/event-center/registry.ts)按扩展 ID 和来源 ID 隔离实例。每个实例声明一个类型和版本，支持推送、分页补拉或两者共用。下面以 CI 为例，扩展在 manifest 的 `contracts.eventSources` 声明 `builds`，`ci` 由扩展提供。

```ts
api.registerEventSource?.({
  id: 'builds',
  type: 'build.finished',
  version: 1,
  schema: z.object({ ok: z.boolean() }),
  canRead: resource => ci.permittedProjects.has(resource),
  aliasesFor: resource => [ci.projectUrl(resource)],
  watch: (push, signal) => ci.subscribe(change => {
    push({
      nativeId: change.executionId,
      resource: change.projectId,
      partition: change.accountId,
      occurredAtMs: change.finishedAt,
      payload: { ok: change.ok },
    });
  }, signal),
  read: (cursor, signal) => ci.page(cursor, signal),
});
```

- `read` 返回 `{ cursor, items }`。同次变化的 push 和 pull 必须使用相同的原生 ID、分区、资源和规范化内容。可变快照每次变化都要有自己的原生 ID。当前实例只有一个游标，多分区需由来源在游标中记录各自进度。资源键必填，设备或流可使用稳定实例键。账号应隔离到不同来源实例，分区只负责区分成员和历史范围。
- [收件](../../../src/event-center/sources.ts)拒绝未声明的信封字段，宿主决定来源、授权、目标和信任级别。技术去重键为 `(source, grant, partition, nativeId)`。内容冲突或整页失败会回滚。[事件仓库](../../../src/automations/events/event-repository.ts)在同一事务标记私有投影已完成，并从普通 Automation 列表排除私有收件，阻止另一条后台投影把正文交给主动提醒或调查流程。未注册的内部领域不会兜底成为 tasks。事件中心保留跨来源独立事实，业务重复由 Agent 判断。
- [扩展授权](../../../src/extensions/event-source-grant.ts)核对安装目录、锁文件安装时间、完整性、配置与来源契约标识。正常重启可以沿用同一可信安装的授权。重装、配置变化或无法核验时必须重新确认。旧回调和迟到的读取结果还需通过注册对象身份检查。固定资源可用 `aliases`，多资源用 `aliasesFor(resource)`，`canRead` 必须同步返回 true 才允许使用。省略时依赖已授权的来源实例，动态权限由扩展维护。
- [v317](../../../src/storage/sqlite/upgrades/317_event_authority.sql)从原投递或待选规则恢复旧收件授权和 Slack 编辑版本，关闭遗留私有事件的通用投影待办。无法确定归属的旧记录留在空授权域。切到临时会话时暂停活动规则、取消草稿并使旧修订失效。切回后需显式恢复。已取消的规则不会复活。

### 历史会话与静默处理

- [资源索引](../../../src/event-center/resources.ts)保留可复核的原始证据。先核对 Agent、工作目录、可召回范围、当前 transcript、遗忘记录与来源授权，再按处理、读取、固定链接、提及排序。已完成评审需有真实覆盖结果和有效规则。单独的 URL 不构成自动续接授权。
- [历史发现](../../../src/event-center/discovery.ts)只让同一工作目录内匹配的直接订阅优先。新建的独立规则不能接收建立前的待选事件，用户可明确选择仅本次。由同一父规则绑定的目标可以承接其余积压。选择时重算候选签名，失效时拒绝提交。
- [后台执行](../../../src/agent/service.ts)从父会话经 LLM 过滤的历史里[复制最近完整轮次](../../../src/event-center/parentHistory.ts)，最多 48 条、64 KiB。当前轮次单独使用内存 transcript 和只读 `event_history`。原地编辑、删除、重置、取消、授权变化及用户抢先发言会使旧判断失效。运行状态和结果交付分开，只有通过校验的公开结果才写回。
- [处理历史](../../../src/event-center/subscriptions.ts)保留最近 30 天内最多 20 条可见回执，后台按订阅及分区收窄。默认摘要最多 5 条，序列化后上限 800 个 JS 字符单元。详情包含事件、来源、时间、决策、证据引用和已发布结果条目 ID。手动重评不能用本批成员证明已处理。普通聊天只按需调用工具。
- [复审基线](../../../src/event-center/review.ts)限同订阅修订和分区的已完成结果。新复审已有实质结果时禁止静默吞掉。草稿发布前重读远端失败时延后核验，保留已计算结果。只有内建适配器解释撤回和不完整邮件标记。
- [Context 面板](../../../web/src/features/chat/context/event-subscriptions.tsx)打开时重新读取，面板打开期间按会话变更、草稿过期和重连刷新。修复了关闭期间错过更新、两秒内重开仍显示旧缓存的问题。订阅元数据更新仅通知有权限的控制台刷新，不包含事件正文或模型输出。

## 逐项验收

| 编号 | 结果 | 观察 |
| --- | --- | --- |
| P0-1 | 通过 | [联合回放](../../../src/event-center/__tests__/githubReplies.test.ts)中两来源同号只入两条，一次失败重试仍为原批，手动重评另建一批，发送回声只对账。伪造目标和权限被拒绝 |
| P0-2 | 通过 | 关闭功能无新批次，普通任务、Side Chat、Automation、ChatSchedule 和日历回归通过 |
| P1-1 | 通过 | SDK 声明、严格版本、注册冲突、卸载、旧回调、完整性变化和普通重启均有断言 |
| P1-2 | 通过 | 重投、同号跨授权、分区和游标回滚通过。旧库有收件数据时升级后保留授权和编辑版本 |
| P1-3 | 通过 | 日历失败重扫、目录删除、定向 Automation、私有事件对通用列表与后台投影不可见、影子批次切换后不执行 |
| P2-1 | 通过 | 带鉴权 Gateway 和懒加载映射覆盖 401、错会话、过期修订、重复确认和邻近路径 |
| P2-2 | 通过 | 普通聊天创建、面板快速重开、确认和取消。部分移除、重复取消和批量快照隔离 |
| P2-3 | 通过 | 共享监听只在最后一条有效规则离开后释放。临时模式中断监听，恢复需确认 |
| P3-1 | 通过 | 0、3、6 秒输入在第 21 秒收束，持续新增最长 90 秒，边界另开批次 |
| P3-2 | 通过 | 同号异源及不同评论保留，不同订阅、意图、账号和分区隔离 |
| P3-3 | 通过 | 忙状态替身、双 worker、租约过期、冻结后重启和重置。未接通真实语音 |
| P4-1 | 通过 | 重启后摘要与只读工具可见先前决策，普通聊天不自动注入，撤权及重置后不可读 |
| P4-2 | 部分 | 两轮静默跨重启比较父会话、transcript、输入、检查点、FTS、记忆、学习队列和未读，均无变化。未覆盖多端和真实渠道同时在线抓取 |
| P4-3 | 通过 | 伪造及自引用证据、漏项、空输出、工具失败、超时、预算不足、编辑、取消和重置均无错误静默提交 |
| P4-4 | 通过 | 失效租约不结算，已落库结果恢复发布无需再调用模型，Side Chat 和持久轮次回归通过 |
| P5-1 | 通过 | 无聊天窗口时先静默再提问，Chrome 用户答复仅触发一次正常回复，随后取消 |
| P5-2 | 通过 | 按需通知、始终通知、仅历史和必达委托分开校验，需要选择的仅历史结果进入 Inbox |
| P5-3 | 通过 | 写入异常、广播异常、重连恢复和用户抢答不重复发布，未读只增一次 |
| P5-4 | 部分 | 本轮 Chrome 通过，前次 iOS 模拟器有记录。Android、HarmonyOS、旧客户端和真实渠道待测 |
| P6-1 | 通过 | 链接、固定项、工具证据、动态别名、跨仓同号、重启回填和并发增量。回填不触发 Agent |
| P6-2 | 通过 | C17 等候选按证据排序，弱匹配需确认，其他工作目录的直接规则不会抢占 |
| P6-3 | 通过 | 一次性确认、改投、并发首次建聊、独立规则保留、父规则取消及拒绝后排除 |
| P6-4 | 通过 | 重置、删除、遗忘、权限收窄和选择时撤权均阻断旧证据。缺少可验证覆盖不能证明完成 |
| P7-1 | 通过 | 签名 Slack 测试请求绑定旧会话。编辑、撤销、机器人、跨账号、多 PR 和仅监听 Slack 有测试 |
| P7-2 | 通过 | GitHub 与 Gmail 两条独立输入合批，晚到邮件单独评估，新增要求触发补查，无事件中心业务检查点 |
| P7-3 | 通过 | 初评、A 到 H 增量、部分覆盖、强推、任务重试和取消，普通 Task 通知和进度隔离 |
| P7-4 | 部分 | 本人答复、问题解决、独立 Gmail 线程均在隔离环境验证。缺少真实三平台联调样本 |
| P8-1 | 部分 | 预览、双击、并发审批、过期、目标变化、撤权和重启已隔离验证。缺少授权测试仓库实发 |
| P8-2 | 通过 | 响应丢失和远端成功后进程崩溃两条链路均只向本地服务 POST 一次，精确回声恢复回执，未知状态不报成功 |
| P8-3 | 通过 | 关闭外发仍可收件、静默判断、查询历史和发布站内草稿 |


## 复现与边界

本轮大范围回归 25 个文件共 565 项通过。之后针对历史发现、面板快速重开和闲置状态补跑 3 个文件共 33 项，Gateway 实时连接测试 10 项，均通过。最后一次隔离修复后，重跑事件中心、Automation、数据库升级和 Task 交付共 7 个文件 275 项，全部通过，并复跑了进程崩溃后的自动对账。各轮有重复用例，数量不累加。主工程、测试与 Web 类型检查通过，事件中心和相关改动的定向 ESLint 通过。数据库测试覆盖 v202 至 v316，包括 v217 基线、备份、回滚及带 Slack 收件和临时会话的升级。共享打包脚本复制后的 schema 和 v317 升级文件与源文件逐字节一致，未构建完整安装包。

[管线用例](../../../src/event-center/__tests__/pipeline.test.ts) · [授权](../../../src/extensions/__tests__/event-source-grant.test.ts) · [历史关联](../../../src/event-center/__tests__/discovery.test.ts) · [跨来源](../../../src/event-center/__tests__/followups.test.ts) · [审批及对账](../../../src/event-center/__tests__/githubReplies.test.ts) · [真实网关脚本](../../../experiments/event-followup/gateway.mts)

```sh
pnpm exec vitest run src/event-center/__tests__ src/extensions/__tests__/event-source-grant.test.ts \
  src/storage/sqlite/__tests__/schema-upgrade.test.ts src/automations/events/__tests__ \
  src/gateway/hono/routes/__tests__/lazy-bundles.test.ts \
  web/src/features/chat/context/__tests__/session-context-panel.test.tsx \
  web/src/features/chat/__tests__/chat-idle-panels.test.tsx
pnpm exec tsx experiments/event-followup/verify.mts
pnpm exec tsx experiments/event-followup/aggregate.mts
pnpm exec vitest run --config experiments/event-followup/vitest.config.mts

ui_root="$(mktemp -d)"
pnpm --dir web exec vite build --outDir "$ui_root"
XOPC_UI_STATIC_ROOT="$ui_root" pnpm exec tsx experiments/event-followup/gateway.mts
XOPC_UI_STATIC_ROOT="$ui_root" XOPC_EVENT_REVIEW_TEST=1 XOPC_EVENT_REPLY_TEST=lost pnpm exec tsx experiments/event-followup/gateway.mts
XOPC_EVENT_REVIEW_TEST=1 XOPC_EVENT_REPLY_TEST=crash pnpm exec tsx experiments/event-followup/gateway.mts
```

这些脚本运行本机 Gateway、SQLite、Agent 执行入口和 Chrome，模型响应由本地脚本提供。Slack 签名消息、Gmail 线程和 GitHub 端点使用合成或隔离数据。外部业务写入为零。验证结果只说明这些样例中的执行和恢复行为，不能推断实际模型判断质量、生产 P95、真实平台权限或任意远端条件下的精确一次发送。结果未知时保留审批与发送证据，只查证，不自动重发。

放行前需补齐多端同时在线的静默观测、旧客户端与真实渠道的兼容矩阵、专用账号只读联调和获批测试 PR 的实发对账。已验证范围外继续保持开关关闭。回滚先关闭外发，核对未决远端结果，再关闭事件中心。保留数据库和审批记录，避免降库或重放旧授权。
