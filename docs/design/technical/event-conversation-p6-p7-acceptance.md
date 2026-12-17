# P6–P7 历史发现与跨来源复审验收

2026-12-17 · [实施计划](./event-conversation-implementation.md#p6) · [技术方案](./event-conversation-pipeline.md) · [P0–P5 基线](./event-conversation-acceptance.md)

**结论**　事件中心默认开启，跨来源跟进按配置启用。隔离 Gateway 已从签名 Slack 事件走到旧会话内的 T7 评论草稿，浏览器实测完成用户选择。GitHub 响应和整链模型输出由本地样例提供。真实模型另测两种邮件判断。尚无专用账号，不能据此认定三平台实网联调通过。没有发评论、发送邮件、回 Slack 或添加表情。

下列配置仅对应现有试点。[P9 已连接账号订阅方案](./event-conversation-connectors.md)已为精确资源接入连接器授权，参见[独立验收](./event-conversation-p9-acceptance.md)。

## 1. 试用范围和配置

沿用本机 owner、非临时独立 Web 对话和常驻 Gateway。事件中心无需额外开启。启动前将下列 JSON 作为 `XOPC_EVENT_FOLLOWUPS` 的值。示例 ID 仅作示意。`token` 是独立环境变量名，凭据值只传给 Gateway，使用只读授权。Slack 复用已启用的同名渠道账号。重启 Gateway 生效。

```json
[
  {
    "id": "payments",
    "github": {
      "account": "my-login", "owner": "acme", "repo": "payments",
      "repositoryId": 81, "number": 418, "token": "XOPC_EVENT_GITHUB_TOKEN", "watch": true
    },
    "slack": {"account": "default", "team": "T1", "channel": "C1", "owner": "U1"},
    "gmail": {"account": "work", "thread": "thread1", "address": "reviewer@example.org", "token": "XOPC_EVENT_GMAIL_TOKEN"}
  }
]
```

1. 每项明确指定一个 PR 或一个独立邮件线程。上例把指定邮件线程映射到该 PR。未声明的仓库、频道、线程不参与自动推断。不要把同一线程绑定到无关 PR。令 `watch=false` 可仅核实 PR 而不监听更新。独立邮件试点只保留 `id` 和 `gmail`。
2. 用户在私有会话发起订阅，Agent 用 `event_sources` 确认可用来源，向 `event_subscribe` 提交如下草案。用户在「对话信息 → 事件订阅」核对并激活。选择多来源时放入同一订阅才能合批。仅需当前会话时省略 `discovery`。
3. 有历史候选时在面板选择「仅本次」「后续跟进」「独立订阅」，也能改在当前对话跟进或拒绝。开启自动续接、无候选时新建分别需要授权。取消父规则会终止依赖其授权的跟进。独立订阅需在目标会话单独取消。

```json
{
  "resource": "github:my-login:81:418",
  "purpose": "审查变更，有新问题时起草回复",
  "selectors": [
    {"source": "extension:followups:payments.slack", "type": "slack.review.request"},
    {"source": "extension:followups:payments.github", "type": "github.pull.changed"},
    {"source": "extension:followups:payments.gmail", "type": "gmail.thread.message"}
  ],
  "discovery": {"autoResume": false, "allowCreate": false},
  "mode": "collect",
  "notification": "on_change"
}
```

## 2. 从证据到草稿

- [SQLite v315](../../../src/storage/sqlite/upgrades/315_event_discovery.sql) 与[资源投影](../../../src/event-center/resources.ts)按活动 transcript 记录扫描版本、高水位和游标。开启发现后按页回填，写入事务中的触发器标脏，编辑和删除同步撤销旧证据。提及来自用户正文，过滤引用与代码，手动链接需有对应 transcript。原来只有文字描述的评审不能凭空恢复为完整回执。
- [发现](../../../src/event-center/discovery.ts)优先直接订阅。按 Agent、工作目录、会话可见性、召回策略和遗忘记录筛选。索引提供定位线索，来源负责把别名映射到账号和稳定资源 ID。相同资源和目的下唯一的已处理回执才可按授权自动续接。确认时重查候选摘要、授权、transcript 和直接订阅。扫描不全不自动采用，证据变化后旧确认失效。选择沿用已鉴权的会话订阅接口。
- [来源接入](../../../src/event-center/sources.ts)处理来源、分区与原生身份去重，同 ID 异载荷报冲突。不同来源保留两个事件。`collect` 静默窗口 15 秒，最长 90 秒。延迟邮件另开批次。是否已处理、是否扩大审查范围由 Agent 根据当前快照和历史回执判断。没有 Work 或事件中心 PR 进度表。
- [复审](../../../src/event-center/review.ts)通过 `TaskApplicationService` 捕获临时任务，按批次、head、base 和范围幂等。`waiting_task` 由后续调度轮次消费，走只读的内存 Agent 轮次，隔离普通 Task 通知、主会话更新和结果分发。仅同范围、同 base、合并基点不变且 A 是 H 祖先时采用 A..H，并提供当前 PR 完整差异供核对。改写提交或换范围退回全量。仅完整文件集合、补丁和覆盖核验通过且版本复查一致才记录处理证据。文件覆盖声明不能证明模型发现了所有缺陷。
- [结算与发布](../../../src/event-center/delivery.ts)逐项验证事件和引用。静默仅保留回执。草稿按 head、讨论 ID 和对方最新评论版本复核，已解决、已直接答复或版本变化时失效。已发布的聊天文字保留为历史记录，失效状态写入草稿表。此阶段未开放发送。后续单目标授权与对账见 [P8 验收](./event-conversation-p8-acceptance.md)。

## 3. 适配器能力

| 账号与授权边界 | 变化、时延和重放 | 当前限制 |
| --- | --- | --- |
| Slack 渠道账号、团队、频道、人类 owner，渠道需有该频道消息读取权限 | [HTTP / Socket 分派](../../../extensions/slack/src/transport/event-dispatcher.ts)，按消息时间、动作和版本处理新建、编辑及撤回 | 仅人类被提及并带指定 PR 链接。机器人指令保留原渠道。实测签名 HTTP 回放，未连真实 Socket，离线期间依赖来源重投 |
| GitHub 登录名、仓库 ID、仓库名、PR 号，需读 PR、讨论与代码 | [适配器](../../../src/event-center/followups.ts)读取 head、base、开闭状态、讨论和回复。首次建立基线，此后约 15 秒轮询，快照变化递增序号 | 轮询可能略过中间态。最多 50 条讨论、每条 50 条评论，分页未尽拒绝采用。每条取最近一条他人评论。最多取 100 个文件，缺补丁、重命名等不计完整覆盖，超过 6 万字符的复审输入拒绝执行 |
| Gmail 地址、账号别名和线程 ID，需读取账号与该线程 | 首次建立消息 ID 集合，约 15 秒轮询，跳过本人发送、草稿、垃圾箱和垃圾邮件。独立键 `gmail:work:thread1` | 仅解析纯文本 MIME 正文，最多 4000 字符。只有摘要、截断或解码异常时禁止静默，要求澄清。未实现附件审查、令牌自动刷新 |
| [Composio 触发器](../../../src/connectors/composio-triggers.ts)、[托管事件](../../../src/connectors/composio-managed-events.ts)、[公开入口](../../../src/gateway/hono/routes/public-gateway.ts) | 已核对通用接收与归档路径 | 尚未逐账号证明上述身份、线程版本、覆盖、重放与延迟，未向订阅目录开放这些托管类型 |

接口核对依据包括 [Slack Events API](https://docs.slack.dev/apis/events-api/)、[GitHub PR](https://docs.github.com/en/rest/pulls/pulls)、[提交比较](https://docs.github.com/en/rest/commits/commits)、[GitHub GraphQL](https://docs.github.com/en/graphql/reference/objects) 和 [Gmail 线程读取](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get)。表中上限与节奏是本试点的实现选择。

## 4. 逐项验收

序号对应[实施计划](./event-conversation-implementation.md#p6)每阶段的四条验收标准。「通过」指试点范围内可复跑的验证。证据主要来自[历史发现测试](../../../src/event-center/__tests__/discovery.test.ts)、[多来源测试](../../../src/event-center/__tests__/followups.test.ts)、[Slack 入口测试](../../../extensions/slack/src/__tests__/slack-capabilities.test.ts)与[隔离网关](../../../experiments/event-followup/gateway.mts)。

| 项目 | 结果 | 操作与观察 |
| --- | --- | --- |
| P6 第 1 条 | 通过 | 用户贴多条链接，分页中断、追加再重启，续扫与全量重建结果一致，批次为 0。来源别名、上下文链接和工具回执定位同一 PR，其他仓库同号不合并。 |
| P6 第 2 条 | 通过 | C17 有回执，C90 提及，C56 不同仓库，C82 不同项目。仅前两者可见，C17 在前。另测跨目录、临时会话、缺证据、单强证据未授权、直接命中零历史扫描。 |
| P6 第 3 条 | 通过 | 仅本次后下一条仍待选择，两次到达只建一个获准目标。取消父规则后独立绑定保留，拒绝后不重绑。51 条待选能继续扫描并改投当前会话。 |
| P6 第 4 条 | 通过 | 删除锚点模拟证据丢失，旧确认被拒。删除链接、遗忘、重置、删除目标及收窄历史权限后不再采用原证据，不向备选自动转投。 |
| P7 第 1 条 | 回放通过 | 签名 Slack 请求 → 浏览器选择历史会话 → 私有跟进。机器人路径保留，错误团队不接入，双 PR 分流，编辑及撤回使旧版本失效。仅选 Slack 时面板提示未监听 GitHub。 |
| P7 第 2 条 | 回放及模型对照通过 | GitHub R9 重投加邮件 G1 进入同一批，两个成员一次初评。约半小时后 G2 另行评估，引用已处理证据后静默，无新增通知。G3 追加并发要求后产生新的范围。缺回执不能用已处理理由静默。 |
| P7 第 3 条 | 通过 | 超时后复用原任务，部分覆盖不写完成回执，已有基线后强推退回全量。等待中取消不再执行。核对普通任务发件箱、通知和原对话无额外进度，回归普通 Task 交付。 |
| P7 第 4 条 | 部分通过 | 本人答复后旧草稿失效，已解决的讨论拒绝起草。独立 Gmail 线程验证账号、解析、处理、历史及取消。外部业务写入为 0。真实账号三平台联合验证待补。 |

### 分层验证与复跑

- **回归**　15 个相关测试文件共 469 项通过，包含 v202–v314 升级到 v315、Task、会话召回、Slack、Gateway 路由与面板。最终调整后重跑事件中心 40 项通过。检查共享打包脚本复制的新建库结构和升级文件，未执行完整 Electron 打包。
- **本地整链**　真实 Gateway、鉴权、SQLite、Web 面板和 Agent 执行入口，使用签名测试消息、[模拟 GitHub 接口](../../../experiments/event-followup/followup-fixture.mjs)和可重复的模型响应。先全量评审 A，再更新至 H，复审明确引用 A，最终只生成一条 T7 站内草稿。另跑 P5 静默 → 重启 → 召回 → 单次发布 → 取消。
- **真实模型**　[独立对照](../../../experiments/event-followup/model-check.mts)只发送合成输入给 DeepSeek V4 Flash。相同 H 与已完成回执下，重复通知选择静默，新增并发要求请求复审。此次是两例行为核对，未测真实仓库评审质量，未发生人工纠正。
- **平台只读抽查**　通过 GitHub 连接读取公开 [xopcai/xopc #83](https://github.com/xopcai/xopc/pull/83)，观察到 head `2400e9230`、base `28e27b6d4`、1 个变更文件和 0 条评审讨论。未通过本机原生凭据验证轮询、非空讨论及评论变化。Slack 连接需重新认证，未提供测试账号或指定邮件线程。没有访问私人收件箱。
- **实网待验**　待有专用样本后，分别记录 Slack HTTP 和 Socket 的原生身份与重放、GitHub 真实更新与回复后的失效、Gmail 迟到及新增要求、Agent 判断与用户纠正。仅执行只读核实，逐项检查目标会话、成员数、任务数、草稿状态和外部写入数。

```sh
pnpm exec vitest run src/event-center/__tests__ extensions/slack/src/__tests__/slack-capabilities.test.ts src/storage/sqlite/__tests__/schema-upgrade.test.ts
pnpm exec tsx experiments/event-followup/gateway.mts
XOPC_EVENT_REVIEW_TEST=1 pnpm exec tsx experiments/event-followup/gateway.mts

# Optional browser pass with a local Chrome installation
ui_root="$(mktemp -d)"
pnpm --dir web exec vite build --outDir "$ui_root"
XOPC_UI_STATIC_ROOT="$ui_root" XOPC_EVENT_REVIEW_TEST=1 pnpm exec tsx experiments/event-followup/gateway.mts

# Optional live model comparison with DEEPSEEK_API_KEY
XOPC_EVENT_MODEL_TEST=1 pnpm exec tsx experiments/event-followup/model-check.mts
```
