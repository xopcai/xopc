# P8　GitHub 讨论回复与对账验收

2026-12-17 · [实施计划](./event-conversation-implementation.md#p8) · [前置的只读来源与草稿配置](./event-conversation-p6-p7-acceptance.md) · [技术方案](./event-conversation-pipeline.md)

**结论**　默认关闭外发。隔离环境已验证从签名 Slack 请求、历史绑定、GitHub 增量复审到用户确认、一次写入与回执。还没有授权测试仓库和指定评审讨论，实网写入验收保留为待办。本轮没有向 GitHub、Slack 或 Gmail 写入任何内容。

## 1. 用户操作和授权

事件中心默认开启。先按 P7 配置 `XOPC_EVENT_FOLLOWUPS`，只在有独立外发授权的 Gateway 上启用下列配置。例中 `payments` 必须对应 P7 配置项的 `id`。写凭据由运行环境提供，例子只含变量名。

```sh
export XOPC_EVENT_GITHUB_SEND=1
export XOPC_EVENT_GITHUB_WRITERS='{"payments":"XOPC_EVENT_PAYMENTS_WRITE_TOKEN"}'
```

- 每个实例固定 GitHub 登录名、仓库 ID、仓库路径和 PR 号。使用与只读凭据分开的同账号写凭据，限制到对应仓库，允许读取评审讨论并写入 Pull requests。写入只使用 [GitHub 评审评论回复接口](https://docs.github.com/en/rest/pulls/comments#create-a-reply-for-a-review-comment)。用 [PullRequestReviewComment](https://docs.github.com/en/graphql/reference/pulls#pullrequestreviewcomment) 的 `fullDatabaseId` 确认顶层评论。无法取得顶层 ID 或完整讨论时停止。
- 在产生草稿的旧会话打开「对话信息 → 事件订阅 → GitHub 评审回复」。仅已发布且仍有效的站内草稿可以发起预览。先编辑正文、点击「预览发送内容」，核实登录名、仓库与 PR、问题、讨论 ID、原评论、问题版本、head、完整正文和到期时间。正文末尾的 HTML 注释是公开可读的随机发送标记，预览包括该标记，无凭据或会话 ID。
- 点击「确认发送到 GitHub」并在最终确认框同意，才允许对一个讨论发起一次写入。预览 10 分钟后过期，取消、更换正文或 Gateway 重启后需重新预览。原站内草稿保留为历史。该操作不扩大订阅授权，不会同意、合并 PR、解决讨论或向其他平台发消息。
- 拿到可核实回执后，面板显示远端链接与评论 ID。丢失响应时显示「待核对」，可以查找回执，或查看原讨论并记录人工核对结果。备注只记录判断，不能冒充平台回执或触发重发。

## 2. 实现与约束

| 环节 | 机制与实现 |
| --- | --- |
| 入口 | [对话信息卡片](../../../web/src/features/chat/context/github-reply.tsx) 通过[既有 owner 路由](../../../src/gateway/hono/routes/event-subscriptions.ts)操作 `POST /api/sessions/:key/event-subscriptions`。`prepareReply` 只接受批次与正文。`sendReply`、`cancelReply`、`checkReply` 和 `noteReply` 使用发送键和摘要，备注额外带文本。Agent 没有发送工具，后台任务不能替用户确认。 |
| 绑定 | [发送服务](../../../src/event-center/githubReplies.ts) 冻结会话、transcript、来源、授权代次、订阅修订、草稿摘要、登录名、仓库 ID、PR、讨论、顶层评论、问题版本、head、正文、过期时间和随机发送键。客户端不能改投。用写凭据重新读取登录身份和讨论，校验关闭、解决、本人已答、问题内容与代码变化。网络返回后再次检查本地权限、父订阅与草稿。升级前缺少完整目标指纹的旧草稿需重新生成。 |
| 并发与恢复 | [SQLite v316](../../../src/storage/sqlite/upgrades/316_event_replies.sql) 在同一写事务内核销预览、登记 [Task Outbox](../../../src/tasks/task-outbox-service.ts) 和发送中状态。使用本批复审任务，未启动复审的轻量草稿使用临时捕获任务，批次 ID 标识订阅执行。匹配同一资源、讨论、问题版本的第二份审批也被阻断。提交后发起一次请求，禁用重定向。通用 [Outbox 领取与超时恢复](../../../src/tasks/task-outbox-repository.ts) 排除专用回复。 |
| 回执 | [回执服务](../../../src/event-center/replyReceipts.ts) 校验 201 响应中的评论 ID、登录名、目标 PR、父评论及正文。已核实结果与 Outbox 在同一事务落库。服务端回执按发送键关联本地审批、发送时间、目标、远端 ID、链接、核对时间与取得方式。 |
| 对账 | 12 秒超时、非预期响应、目标不符或进程中断后保守进入 `unknown`。重启时恢复未决项，常驻进程也会回收超时的发送。通用 Outbox 保留 `executing`，由专用台账表示待核对状态。启用 GitHub 监听时，后续快照会自动核对。同一讨论、同一顶层评论下须有唯一的本人回复，正文连同发送标记完全一致。只有相似文本时保持未知。未监听 GitHub 更新时可在有权读取的情况下手工查回执。 |
| 防回声 | [GitHub 适配器](../../../src/event-center/followups.ts) 只消除有回执证明且只改变本人已答状态的回声，游标仍前进。若 head、问题版本、解决状态或其他讨论同时变化，照常产生新事件。邮件等异源事件仍交 Agent 判断。 |

**回滚**　移除 `XOPC_EVENT_GITHUB_SEND` 和写凭据映射并重启 Gateway，保留 P7 的只读配置。取消订阅、暂停、撤权或重置会阻断新写入。已交给网络的请求无法撤回，待核对记录仍保留。关闭外发不删除回执，不回退数据库。发送批准至 GitHub 接收之间仍有远端竞态，遇到不确定结果不会自动重发。该策略也可能让实际未抵达的请求长期保持待核对。

## 3. 逐项验收

| 实施计划 | 状态 | 验证结果 |
| --- | --- | --- |
| P8 第 1 条，审批单次消费与失效 | 隔离验证通过，实网待验 | 双击并发确认得到一次成功、一次冲突。跨会话、错误摘要、改投、改正文、新预览、取消、过期、停用、撤权、身份变化、讨论被答复或解决、版本变化都会阻断。补测不同批次竞争同一问题，只有一个 Outbox 记录。没有专用测试账号，尚未在授权 GitHub 仓库执行。 |
| P8 第 2 条，丢响应与对账 | 通过 | 直接回执与丢响应分开回放。Chrome 编辑并确认后，丢响应先显示待核对，查找回执后显示评论 92。另在模拟远端记录写入后让 Gateway 子进程退出，重启自动补回执，写入日志仍只有一条。相似内容不算凭证，普通领取与重新确认均不能再次发送。回声不触发新一轮，同时发生的 head 变化仍可见。 |
| P8 第 3 条，独立关闭 | 通过 | 移除外发开关后，签名 Slack 请求、历史选择、首次审查、增量复审仍生成一条 T7 草稿，面板无发送操作。P7 自动化测试复验迟到通知静默、历史查询和取消。重新开启不恢复已核销的发送键。 |

**证据边界**　[网关回放](../../../experiments/event-followup/gateway.mts) 使用真实鉴权、Web、SQLite、任务服务与 Gateway 进程。[隔离适配器](../../../experiments/event-followup/followup-fixture.mjs) 在 fetch 边界截获 GitHub 请求并记录，禁止访问外部平台。模型响应是固定样例。P7 的独立真实模型对照不计入本阶段实网发送验证。未测生产延迟、真实 GitHub 通知或速率限制。真实平台放行前须以批准的测试账号和指定讨论核实身份、服务端响应、重读结果及唯一远端评论。

**回归记录**　18 个相关测试文件共 498 项通过，覆盖[单次审批与对账](../../../src/event-center/__tests__/githubReplies.test.ts)、既有 Outbox、Task 结果隔离、历史发现、Slack、Gateway 与会话面板。Node、测试和 Web 类型检查、定向 ESLint、Web 生产构建及 `git diff --check` 通过。[数据库升级测试](../../../src/storage/sqlite/__tests__/schema-upgrade.test.ts) 覆盖新库、v202–v315 各版本升级至 v316、v217 基线和升级失败恢复。共享资源复制脚本产出的 schema 和 v314–v316 SQL 已逐字节校验，未构建完整 Electron 安装包。

### 可复跑命令

```sh
pnpm exec vitest run src/event-center/__tests__ src/tasks/__tests__/task-outbox.test.ts src/tasks/__tests__/task-outbox-guard.test.ts src/storage/sqlite/__tests__/schema-upgrade.test.ts
XOPC_EVENT_REVIEW_TEST=1 pnpm exec tsx experiments/event-followup/gateway.mts
XOPC_EVENT_REVIEW_TEST=1 XOPC_EVENT_REPLY_TEST=success pnpm exec tsx experiments/event-followup/gateway.mts
XOPC_EVENT_REVIEW_TEST=1 XOPC_EVENT_REPLY_TEST=crash pnpm exec tsx experiments/event-followup/gateway.mts

ui_root="$(mktemp -d)"
pnpm --dir web exec vite build --outDir "$ui_root"
XOPC_UI_STATIC_ROOT="$ui_root" XOPC_EVENT_REVIEW_TEST=1 XOPC_EVENT_REPLY_TEST=lost pnpm exec tsx experiments/event-followup/gateway.mts
```
