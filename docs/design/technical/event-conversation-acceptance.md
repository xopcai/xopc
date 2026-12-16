# 会话事件订阅 P0–P5 验收记录

2026-12-16 · [实施计划](./event-conversation-implementation.md) · [技术方案](./event-conversation-pipeline.md) · [产品场景](../event-triggered-conversations.md) · [P0–P8 复核与修复](./event-conversation-p0-p8-review.md)

本文保留 P0–P5 阶段的验收快照。2026-12-17 复核已补齐 P0-1 的联合回放。v317 起，同一可信安装可跨重启沿用授权，面板改用打开时重读、实时变化与重连刷新。后续新增能力和当前配置见 [P6–P7 验收](./event-conversation-p6-p7-acceptance.md)。

## 试用范围

首条可复现链路使用本地非项目任务 `T42`。在已保存的独立私有 Web 对话里要求「任务 T42 有变化时帮我看看，只在需要我决定时提醒我」。助手用 `event_subscribe` 提议，用户在「对话信息 → 事件订阅」确认后生效。这里可以看来源、事件类型、资源、目的、通知策略、状态和最近处理，也可以暂停、恢复、移除类型或取消。任务 ID 必须实际存在。关闭页面后 Gateway 仍需运行。

| 启动方式 | 行为 |
| --- | --- |
| `XOPC_EVENT_CENTER=0 pnpm run dev -- gateway` | 关闭来源监听、订阅工具和队列处理，保留已有订阅和处理记录。数据库仍按正常流程升级 |
| `XOPC_EVENT_CENTER=shadow pnpm run dev -- gateway` | 采集和匹配，保留影子批次。切换到正式模式后不会执行这些批次 |
| 默认 `pnpm run dev -- gateway` 或显式 `XOPC_EVENT_CENTER=1` | 开放事件订阅和 Context 面板。已确认且授权仍有效的订阅可后台执行。不会自动创建订阅或开启 GitHub 外发 |

更改开关后重启 Gateway 生效。未设置时默认开启，空值和其他未识别值均按关闭处理。

试点限本机 owner，排除项目、子会话、隐藏会话、归档会话和外部聊天渠道。内建可订阅来源是 `tasks / task.changed.v2`。扩展来源通过 manifest 声明、SDK 注册并经用户确认。`build.finished@1` 仅用于测试。未接入 Slack、GitHub、Gmail，未开放 P6 历史发现、P7 重型复审和 P8 对外发送。

## 实际落点与设计取舍

- [来源注册](../../../src/event-center/registry.ts)和[采集](../../../src/event-center/sources.ts)以来源实例共享监听。扩展每次注册产生新授权，重载或进程重启后旧授权失效，须取消并重新订阅。游标按授权隔离。任务来源使用稳定授权。原生 ID 在实例和分区内去重，冲突页整页回滚，保留原收件和游标。
- [路由](../../../src/event-center/routing.ts)在现有 `automation_events` 写事务内完成直接匹配与入队，收件到匹配间无需异步任务表。订阅资源精确匹配，当前没有任意表达式筛选。`collect` 默认静默间隔 15 秒、最长 90 秒。`latest` 限带原生序号的快照，`digest` 使用本地时区与每日时刻。不同来源的事实都保留。
- [订阅服务](../../../src/event-center/subscriptions.ts)、[Gateway](../../../src/gateway/hono/routes/event-subscriptions.ts)、[会话工具](../../../src/event-center/tools.ts)、[MCP](../../../src/mcp/event-subscription-tools.ts)与[面板](../../../web/src/features/chat/context/event-subscriptions.tsx)共用授权。草稿 15 分钟内有效。MCP 提供 inspect 和 propose 两个能力。确认交给 owner，修改目的或通知偏好需取消重建。面板打开时每 5 秒刷新，操作后立即更新。
- [后台执行](../../../src/agent/service.ts)在 `runEventTurn → runEphemeralTurn` 中复制当前模型可见历史，使用独立运行 ID 和内存 transcript，唯一工具为 `event_history`。最近 5 条同订阅、同版本、同分区回执按序列化长度裁剪至 800 字符，工具最多读取 20 条，查询范围 30 天。普通会话需主动查询。后台单次尝试最多 3 次模型调用，默认费用预算 `XOPC_EVENT_BUDGET_MICROUSD=5000000`，未知价格拒绝运行，本地模型不扣外部费用预算。
- [调度及发布](../../../src/event-center/delivery.ts)每秒扫描，单进程串行领取，90 秒租约、65 秒执行信号，失败最多自动尝试 3 次。批次 ID 同时标识一次逻辑评估，重试换租约，手动重评创建引用原批次的新 ID。[决策校验](../../../src/event-center/decision.ts)要求逐成员覆盖。静默只存处理记录，公开结果用带 `event_subscription_result` 元数据的标准 assistant 消息和资源前缀。问题关联同一 transcript 的下一条可见对话消息，仅用户发言算作答复，跳过内部上下文和隐藏消息，暂未做跨多条插话的语义归属。广播可重试，客户端按稳定条目 ID 读取。
- [升级脚本](../../../src/storage/sqlite/upgrades/314_event_subscriptions.sql)与新库 schema 同步。覆盖 v202–v313 升级、回滚和完整性测试，校验 Node 与 Electron 共用的 `copySqliteAssets` 复制出相同 schema 和 v314 SQL。本轮未构建完整安装包。

## 按计划逐项核对

共 19 项，试点范围内 16 项通过、3 项部分通过。编号按每阶段「验收」原始顺序。主要证据是[事件管线测试](../../../src/event-center/__tests__/pipeline.test.ts)、[真实 Gateway 脚本](../../../experiments/event-followup/gateway.mts)、[路由映射](../../../src/gateway/hono/routes/__tests__/lazy-bundles.test.ts)、[面板测试](../../../web/src/features/chat/context/__tests__/session-context-panel.test.tsx)和 [iOS UI 测试](../../../apps/mobile-ios/XopcMobileUITests/ParityAcceptanceUITests.swift)。脚本使用临时 HOME、真实 SQLite 和本机脚本化模型响应，验证运行路径与副作用，无法据此估计真实模型的判断质量。

| 项 | 状态 | 实验与观察 |
| --- | --- | --- |
| P0-1 | 部分 | 推送重投、跨源同号、同批重试、手动重评和伪造 owner 均有断言。发布后再扫描不自触发。外发回声对账需 P8 发送凭据 |
| P0-2 | 通过 | 关闭开关后任务变更无批次。普通轮次、Side Chat、Automation、ChatSchedule 回归通过。日历契约已转成回归测试 |
| P1-1 | 通过 | SDK 实际注册并推送、分页拉取，拒绝未声明实例、重复注册、错类型、错版本、额外字段。卸载中止监听，重注册不能使用原授权或读取旧游标 |
| P1-2 | 通过 | 推送和补拉只入账一次。冲突页前半段写入与游标同时撤回，不同实例同号保留。提交后通过持久批次恢复 |
| P1-3 | 通过 | [日历失败重扫](../../../src/proactive-hub/__tests__/calendar-signals.test.ts)与目录删除游标回滚通过。定向 Automation 不入队，影子批次切换开关后仍无模型调用 |
| P2-1 | 通过 | 启动带鉴权 Gateway，逐个访问来源、订阅、试跑、详情、历史、修改、取消路由。未认证返回 401，错会话不可读写，重复确认只生效一次，旧版本返回 409。另验相邻路径匹配 |
| P2-2 | 通过 | Chrome 普通聊天提出草稿，面板确认和取消。工具列表、部分移除、重复取消、取消快照与后来新增订阅隔离有断言 |
| P2-3 | 通过 | 两会话只启动一次监听。先取消一条仍可收件，移除最后一条后中止。数据库取消提交先于监听释放，旧回调重新检查授权。临时 ID 无法取得持久会话 |
| P3-1 | 通过 | 可控时钟在 0、3、6 秒投递 A、重投 A、投递 B，首批两成员在 21 秒截止。持续变化在 90 秒切批，边界归下一批 |
| P3-2 | 通过 | 同资源同文不同 ID 都保留。分区、目的、账号、版本隔离，投递主键防止同订阅同事实重复入批。晚到的另一来源重新评估，由 Agent 引用前次结果决定静默 |
| P3-3 | 通过 | 忙闲门控、两 worker、过期租约、重启、取消和重置均有断言。语音占用复用 Gateway 的 `getChatBusySkipReason`，以忙状态替身覆盖，未拨打真实语音 |

| P4-1 | 通过 | 真实 Gateway 进程间重启后第二次收到 `observed`。嵌入轮次调用 `event_history`，普通工具查询能解释静默原因。原文、其他会话、分区、订阅和重置前记录隔离，普通输入未注入决策 JSON |
| P4-2 | 部分 | 静默前后会话行、transcript、输入、FTS 行、记忆文档、学习队列与未读快照一致，无父会话更新或通知回调。并发用户写入使旧结果失效。尚缺多端同时在线抓取全部流式和渠道事件的实测 |
| P4-3 | 通过 | 拒绝虚假证据、错成员、空结果、`NO_REPLY`、要求送达时静默。模拟工具失败、超时、取消、重置和真实预算拒绝。技能与文件语法不展开 |
| P4-4 | 通过 | 失效租约不能提交，重领仅结算一次。已写入待发布记录时重启无需推理。Side Chat 与持久轮次回归通过 |
| P5-1 | 通过 | 无客户端时触发静默和问题，查询历史只有一个 assistant 条目。Chrome 真实提交用户答复返回 202，历史为问题、用户答复、正常助手回复共三条，状态变为 `answered`。回归测试确认跳过隐藏行，重复取消后再发事件无新运行 |
| P5-2 | 通过 | `on_change` 支持静默，`always` 缺正文失败并重试。`history_only` 普通结果仅存记录，问题写入本地 owner 的 Inbox，取消后失效。必达委托只允许 `always` |
| P5-3 | 通过 | 插入消息前注入 SQLite 错误，提交后模拟广播失败，重新打开库和重读 API。每个发布键一条，未读一次，补发布不重跑。用户抢先发言、取消、重置的陈旧结果不发布 |
| P5-4 | 部分 | Chrome 与 iPhone 17 Pro 模拟器验证最终文本。iOS 26.4 的 `EventSubscriptionDeliveryUITests/testPublishedResultInPrivateConversation` 从侧栏进入目标会话，`Review T42` 只出现一次，未出现 `evidenceRefs`，XCTest 保留截图。Android、HarmonyOS、旧版客户端和真实渠道尚未实测，不能据此开放全平台 |

## 复现

使用仓库指定的 Node 和 pnpm。Gateway 脚本会创建独立临时数据目录并在结束后清理，测试用模型监听本机回环地址。运行无界面版本不需要外部账号。Chrome 版本增加普通聊天发起订阅和面板确认、取消。

```sh
pnpm exec vitest run src/event-center/__tests__/pipeline.test.ts \
  src/storage/sqlite/__tests__/schema-upgrade.test.ts \
  src/gateway/hono/routes/__tests__/lazy-bundles.test.ts \
  web/src/features/chat/context/__tests__/session-context-panel.test.tsx
pnpm exec tsx experiments/event-followup/gateway.mts
ui_dir=$(mktemp -d)
pnpm --dir web exec vite build --outDir "$ui_dir"
XOPC_UI_STATIC_ROOT="$ui_dir" pnpm exec tsx experiments/event-followup/gateway.mts
```

iOS 在独立模拟器构建 UI 测试后，设置 `XOPC_EVENT_TEST_SIMULATOR` 为模拟器 UDID，`XOPC_EVENT_TEST_RUN` 为生成的 `.xctestrun` 绝对路径，再执行 Gateway 脚本。只在该测试注入临时网关地址、令牌和会话 ID，未使用个人设备或真实邮件、评论。

分批验证共 17 个测试文件、359 个用例通过。其中 16 个文件 228 例覆盖事件管线、日历、主动感知、Automation、ChatSchedule、扩展、MCP、Side Chat、临时执行、未读、Context 摘要等，另有 131 例 SQLite 升级测试。独立离线实验、服务端与测试类型检查、Web 类型检查及 Web 构建也已通过。完整发布前仍需补充上述部分项的实测、真实模型费用和时延观测、旧客户端降级与安装包验证。
