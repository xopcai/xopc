# P9.1–P9.3 已连接账号订阅验收

2026-12-17 · [实施计划](./event-conversation-implementation.md#p9) · [详细设计](./event-conversation-connectors.md) · SQLite v318 · [后续 P9.4–P9.5 验收](./event-conversation-p94-p95-acceptance.md)

**结论**　私有 Web 会话已接入现有 Composio 账号，支持精确资源的只读拉取。已通过隔离 Gateway、浏览器和适配器回放。没有授权的真实平台样本，三平台在线权限、返回格式与延迟仍待实测。未测试写操作。P9.4–P9.5 后续已完成隔离联调，当前版本的复核结果见 [P9 全阶段验收](./event-conversation-p94-p95-acceptance.md#全阶段复核)。

## 如何使用

先在现有连接器中连接账号。在已保存的私有聊天中，提供能唯一确定的资源，例如“关注 https://github.com/acme/payments/pull/418 的新提交和行内评审评论”。也可以指定 Slack 频道 ID、消息串或 Gmail 线程 ID。多个可用账号时明确选择。打开「对话信息 → 事件订阅」核对账号、范围和事件，点击确认。首次读取成功后才显示监听中，已有消息不会逐条触发。可以暂停、恢复或取消。

不要求设置 `XOPC_EVENT_FOLLOWUPS`、`COMPOSIO_WEBHOOK_SECRET`、额外平台 Token 或写入凭据。沿用已配置的托管登录或自管连接器后端。Gateway 需要运行，账号应允许后台读，用户仍需有可工作的 Agent 模型。已连接但缺少动作时不会改为搜索整个邮箱或切换账号。

| 来源 | 本次可订阅范围 | 核对方式和限制 |
| --- | --- | --- |
| [Slack](../../../src/connectors/eventSources/slack.ts) | 单频道新增消息，或指定 thread 的新增回复 | 使用频道 ID 和可选的根消息 ts。按 ts 增量分页。频道历史不保证包含全部串内回复。用户批准的读取范围是所选频道或消息串，按关键词或 @ 的判断由 Agent 处理 |
| [GitHub](../../../src/connectors/eventSources/github.ts) | github.com 上单个 PR 的 head 变化、行内评审评论新增与更新，可单选 | 核实仓库 ID、PR 编号和评论归属。head 是观测快照，可能漏掉区间内的中间提交。这里没有订阅普通 issue 讨论，也没有自动获取完整 diff 或对外发送 |
| [Gmail](../../../src/connectors/eventSources/gmail.ts) | 单个线程新增消息 | 只读指定线程，核对每条消息归属，过滤带 SENT 或 DRAFT 标签的消息。只把摘要作为不完整内容传入 Agent。无整箱搜索降级 |

动作名称参考 [Slack 工具目录](https://docs.composio.dev/toolkits/slack)、[GitHub 工具目录](https://docs.composio.dev/toolkits/github)、[Gmail 工具目录](https://docs.composio.dev/toolkits/gmail)。运行时按所选账号检查具体工具和输入字段，不能由公开目录推断租户授权。

## 对照实施计划

| 验收项 | 已验证 | 边界 |
| --- | --- | --- |
| P9.1 通用来源 | [原 SDK 的 CI 用例](../../../src/event-center/__tests__/pipeline.test.ts)与[设备、连接器用例](../../../src/event-center/__tests__/connected.test.ts)复用收件、投递和取消。新定义集中注册，无平台名称路由分支。预览只枚举授权候选、探测动作元数据，不写当前任务绑定或开始监听 | 扩展 SDK 保持原有方式。新增连接器拉取定义需要宿主代码注册 |
| P9.2 会话与确认 | 清除试点变量。真实 Gateway 认证、懒加载与相邻路径，Chrome 普通发言调用 `event_subscribe`，展示账号与范围，激活与取消。跨会话引用、旧摘要、过期草稿、重置和原始内部来源 ID 均拒绝。MCP 只能提案，幂等重放不重复探测 | 模型由本机脚本响应。多账号、策略变化和连接恢复用隔离数据验证。未在真实账号上完成 OAuth 跳转 |
| P9.3 精确资源 | 三个适配器使用受控响应。Slack 验证分页、缺页和串归属。GitHub 验证 A→B→A、评论独立变化及仓库替换。Gmail 验证跨线程拒收、首次基线和晚加入者隔离。出错不推进游标 | 尚缺真实平台验证，尤其是不同后端的动作 schema、访问权限、限流、返回字段和端到端延迟 |
| 共享、撤销与恢复 | 两会话共享同一监听，取消一个保留另一个。重开 SQLite 延续进度。撤权、取消、停止后拒收旧结果。静默回执可查询且原会话不新增消息。批量输入按上限拆分 | 上游触发器创建、远端续租与销毁属于 P9.4。本次只管理本地读取需求 |

## 落地契约

- [工具](../../../src/event-center/tools.ts)、[HTTP](../../../src/gateway/hono/routes/event-subscriptions.ts)和 [MCP](../../../src/mcp/event-subscription-tools.ts)共用会话级目录和版本 2 输入。`event_sources` 返回每项的 `source`、`type`、`example` 和候选账号。将 `source` 填为 `definition`。`accountRef` 有效期 15 分钟，限定会话、transcript、Agent 和授权。MCP 必须显式选择。缺授权时由聊天工具使用既有 `tool_search` 和 `xopc_require_connection` 流程，恢复后重新预览。
- [授权](../../../src/connectors/eventAccess.ts)复核安装、后端、稳定账号、当前连接、身份与 Agent 权限。[读取](../../../src/connectors/eventTransport.ts)按账号检查严格动作，通过 `executeWithPolicy` 执行。账号或授权变化不自动改绑。失效规则可在本地取消，重新连接后用新提案确认。
- [存储](../../../src/storage/sqlite/upgrades/318_connector_event_watches.sql)按首版单选范围收敛为 `event_watches` 和 `subscription_watch_bindings`。授权摘要与规范计划保存在绑定中。每条规则一个选择器。多个范围可创建多条规则。相同 Agent、授权、版本、动作与范围共享收件，传输内部 ID 不接受为旧版提案输入。
- [协调器](../../../src/event-center/watchCoordinator.ts)约每分钟核对，正常轮询间隔从上次成功完成时起算。租约 90 秒，单轮等待上限 75 秒。失败最长退避 32 分钟。并行最多四个监听，同一授权串行。单次快照最多 500 项，超限保留原游标。汇聚模式每批最多 12 项。新增消费者从首次核对后开始接收，恢复期间不回放暂停前积压。
- 私有事实通过 `admitPage` 和 `subscriptionOnly` 入库，复用原批次与隔离执行。监听游标、收件及匹配在同一个写事务提交。P8 写入开关和旧试点授权独立。

下例为单资源提案中的 `spec`。占位引用需换成当前会话目录返回的值。

```json
{
  "version": 2,
  "purpose": "跟进新提交和评审评论",
  "selectors": [{
    "definition": "github.pull",
    "type": "pull_request.changed",
    "accountRef": "<accountRef>",
    "scope": {
      "url": "https://github.com/acme/payments/pull/418",
      "changes": ["head", "review_comment"]
    }
  }]
}
```

## 复验

本次定向回归 10 个测试文件、424 项全部通过，含 12 项连接器订阅测试。升级测试覆盖支持的历史版本、v217 合并基线、v317 升级、失败恢复和备份。Node、Electron、测试及 Web 类型检查、Web 生产构建通过。隔离 Gateway 的脚本执行了普通聊天、真实 HTTP 鉴权、确认、核对、静默回执与取消。另独立运行无浏览器脚本，经过完整的下一次轮询周期。未重新制作 Electron 安装包。


```bash
pnpm vitest run src/event-center/ src/connectors/__tests__/connection-recovery.test.ts src/gateway/hono/routes/__tests__/lazy-bundles.test.ts web/src/features/chat/context/__tests__/session-context-panel.test.tsx src/storage/sqlite/__tests__/schema.test.ts src/storage/sqlite/__tests__/schema-upgrade.test.ts
pnpm run typecheck
pnpm -C web run type-check
pnpm exec tsx experiments/event-followup/gateway.mts --connected
ui_dir="$(mktemp -d)"
pnpm -C web exec vite build --outDir "$ui_dir"
XOPC_UI_STATIC_ROOT="$ui_dir" pnpm exec tsx experiments/event-followup/gateway.mts --connected
```

`XOPC_UI_STATIC_ROOT` 仅用于浏览器测试加载临时构建。脚本使用临时 HOME、本机模型服务与[隔离连接器](../../../experiments/event-followup/connected-fixture.mjs)。真实平台验收需分别在限定测试资源上观察基线、单次新变化、重复读取、断连与恢复，核对授权审计、回执与延迟。不得将回放计作在线验证。
