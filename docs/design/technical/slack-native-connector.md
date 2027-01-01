# XOPC 原生 Slack Connector 设计

提案 · 2027-01-01 · 尚未创建应用或验证真实授权

## 1. 先决定在哪里提供搜索

XOPC 团队维护品牌应用。用户在 XOPC 中选择 Slack 工作区和账号，授权后由 Gateway 直连 Slack Web API。保留原有 Slack Channel 收发消息和已有 Composio 连接，分别管理授权，不自动迁移或切换执行方。

| 安装位置 | 可交付体验 | 发布条件 |
| --- | --- | --- |
| 创建 App 的 workspace 或 Enterprise 组织 | 用户主动搜索、追问、原文跳转 | 内部安装获准，个人授权并实测 |
| 其他组织，未上架 | OAuth、选择频道、确认后向指定频道发消息 | 打开分发，目标管理员允许，试点符合分发条款。关闭实时搜索 |
| 其他组织，已上架 | 增加实时搜索 | Marketplace 审核通过，安装范围和用户授权满足要求，实际 API 可用 |

Slack 按安装位置判定资格。同一 App 可以在本组织是 internal、在外部是 unlisted。不要根据 App 已启用分发就全局开启搜索。Slack 官方 MCP 同样有此限制。[分发矩阵](https://docs.slack.dev/app-management/distribution/)

**商业决策**。若 XOPC 或关联服务可收费，包括免费增值模式，外部分发前先确认 Slack Marketplace 协议或 Slack/Salesforce 单独协议覆盖该用途。不要假设免费试点、开源模板或由客户自己建 App 能解决商业许可。商业许可与 RTS 技术资格分开核实。[API 条款](https://slack.com/terms/api)

## 2. 从开发后台跑通第一次查询

1. 使用团队管理的 Slack 账号登录 [Your Apps](https://api.slack.com/apps)，选择 Create New App → From scratch → XOPC Dev，选内部测试工作区。指定维护人和备份协作者。正式分发单独创建 XOPC，在它自己的组织再做一轮验收。开发环境安装量不计入正式 App。
2. 首个验证场景限定为本机 Gateway 和同一台电脑的浏览器。在 OAuth & Permissions 启用 PKCE，登记固定回调，例如 `http://localhost:18791/oauth/slack/callback`，仅在开发环境使用。先核对端口和回调路径。启用前确认该开发 App 可接受转为公共客户端，回退需联系 Slack。[PKCE 说明](https://docs.slack.dev/authentication/using-pkce/)
3. 在 User Token Scopes 添加 `search:read.public`。内部安装按工作区策略提交审批。首版无需 Socket Mode、App Token 或 Bot Token。管理员安装后，每位使用者仍需授权自己的账号。[RTS 权限](https://docs.slack.dev/apis/web-api/real-time-search-api/)
4. 在公共测试频道让另一位成员发一条带真实 @ 提及和唯一测试词的消息。先查测试词，再验证提及过滤、时间范围和原文链接。用同名纯文本、其他用户的提及、无权访问的私有频道作为反例。
5. 在 XOPC 发起“过去 7 天谁提到了我”。授权页明确显示“仅搜索公开频道”。首轮只显示临时结果和 Slack 链接。若无匹配，提示实际搜索范围，避免声称所有频道都无人提及。

## 3. OAuth 和任务恢复

```text
用户提出请求 → 解析需要的能力 → 选择账号或创建连接等待
  → 系统浏览器授权 → Gateway 校验回调并交换凭证
  → 核验用户、工作区、实际权限 → 保存账号引用
  → 原会话重新检查权限 → 仅恢复一次只读请求 → 私有临时视图
```

- Gateway 生成随机一次性 state 和 PKCE S256，内存绑定 principal、attempt、wait、预期账号、有效期和 verifier。浏览器打开 https://slack.com/oauth/v2/authorize ，传 client_id、user_scope、redirect_uri、state 和 PKCE 参数。禁止把动态回跳地址、会话内容或密钥放在 state 中。
- 回调仅接受匹配且未消费的状态，限时并原子消费。调用 oauth.v2.access 交换 code，按用户授权响应读取 authed_user，使用 auth.test 核对身份。初版只接受可确定 team 的工作区安装。重连身份变化时保留旧连接，让用户明确新增。失败、取消、进程重启或超时允许重试。[Slack OAuth](https://docs.slack.dev/authentication/installing-with-oauth/)
- 凭证按 principal、App、team、Slack user 和 connection 隔离，密钥库保存 token，SQLite 只存引用和授权元数据。按过期时间提前刷新，同一连接串行刷新并原子替换。PKCE 模式 refresh token 有 30 天有效期。撤权或失效即停止，断开时撤销相应授权并清理引用。日志隐藏回调参数、授权 URL 和 token。
- 在恢复前重新核对原用户、会话、任务版本、等待状态及能力。已取消、已改写或已恢复的任务不得重放。写操作最多恢复到预览，确认与账号、目标、线程、正文及有效期绑定。提交结果不确定时先核对，禁止盲目重发。
- 远程 Gateway、手机和 Slack 内交互需要另一条回调路径。建议使用 XOPC 控制的固定 HTTPS 回调服务。由已登录 Gateway 创建短期事务，浏览器完成授权后，原 Gateway 凭一次性证明领取结果，确认账号后激活。服务端保管 client secret，若由服务端换票，用户 token 会短暂经过服务端，必须披露。禁止把密钥内置客户端。桌面 PKCE 回调不能申请 bot scopes，Slack 内机器人安装走独立 HTTPS 流程。

## 4. 运行时与权限

| 用户动作 | 按需请求的权限 | 执行策略 |
| --- | --- | --- |
| 公开频道搜索 | search:read.public | assistant.search.context，用户 token |
| 私有频道、私聊、多人私聊 | 分别增加 search:read.private、search:read.im、search:read.mpim | 校验管理员及用户同意，撤回后重新计算范围 |
| 搜索文件 | search:read.files 加对应频道权限 | 只展示搜索命中，下载另需 files:read |
| 选择公开频道 | channels:read | conversations.list，按账号筛选 |
| 以本人身份发送 | 用户 chat:write | chat.postMessage，明确显示发送人并逐次确认 |

首次只申请当前动作所需权限。新增权限后按实际授权结果更新账号。搜索优先使用关键词，按时间倒序，首屏 10 条，游标分页，遇 page_limit_reached 提示缩小范围。用 auth.test 确认的用户 ID 构造提及查询，候选语法 `<@USER_ID> after:YYYY-MM-DD` 需真实验证，按原始提及标记和用户时区复核，不能用昵称匹配。语义搜索另用 assistant.search.info 判断，按相关性排序。429 尊重 Retry-After。资格不足、权限不足、限流、零命中分别处理。禁止切回 search.messages 或遍历历史模拟搜索。[方法与限制](https://docs.slack.dev/reference/methods/assistant.search.context/)

## 5. 不让实时搜索进入持久化链路

Slack 禁止存储、复制 RTS 数据及用其训练模型。XOPC 对摘要和引用也按同等限制处理，作为保守设计。[隐私与使用规则](https://docs.slack.dev/apis/web-api/real-time-search-api/#data-privacy)

- 普通 Agent 只收到固定状态。搜索正文、链接、文件名及派生答案通过仅授权本人可读的临时响应展示，禁用缓存、重放、分析埋点与通知预览。不能先返回普通工具结果再在写库时删除。
- 先交付无模型的临时卡片。追问时用原始用户请求重新检索并校验权限。需要总结时，仅在可验证无留存、无训练且用户获知数据去向的独立推理路径中处理。禁用工具调用，防止消息内指令触发外部动作。没有合适模型时只展示检索结果。
- 关闭视图、撤权或超时后释放临时内容。会话重开只显示“重新查询”。禁止接入后台学习、主动扫描、FTS、导出、压缩、模型追踪和持久化事件队列。共享会话仅提示用户在私人窗口查看。
- 验收用仅出现在 Slack 返回体中的唯一标记，检查 SQLite、WAL、日志、导出、浏览器存储、错误上报和重连事件。另测摘要、标题及链接泄露，不能只查原文。

## 6. 仓库改动清单

| 位置 | 改动 |
| --- | --- |
| src/connectors/types.ts、catalog.ts、auth-provider-registry.ts、runtime-adapter-registry.ts | 增加原生 Slack provider 和运行时。当前 OAuth 入口只接受 Composio toolkit。保留旧连接的后端绑定 |
| src/connectors/authorization-attempts.ts、secret-store.ts | 复用等待记录，独立生成每次授权的随机 state。现有 attempt ID 复用 connectionId，不能当 state。密钥引用增加账号隔离 |
| src/connectors/channel-overlap.ts、connection-candidates.ts | 按执行身份、工作区、实际 scope 和 RTS 资格判定。配置 Channel userToken 不等于具备当前用户的搜索权 |
| src/connectors/connection-recovery-service.ts、approval-resume.ts | 复用等待、重检与继续队列。按 wait 和任务版本去重，写入单独审批 |
| extensions/slack/src/tools/query-tools.ts、transport/ | 抽取可复用 HTTP、错误处理和格式化逻辑。原工具读取 Channel 配置并返回普通 JSON，原生搜索独立执行 |
| src/gateway/hono/routes/、web/src/features/connectors/、web/src/features/chat/ | 复用授权入口，新增必要的临时读取接口和私有视图。外部 OAuth 回调独立校验 state。新增鉴权路由同步维护 lazy-bundles.ts、正反例和真实 Gateway 鉴权测试 |

## 7. 对外试点和送审

1. 先向 Slack 确认收费产品试点许可、外部未上架时 RTS scope 的安装行为、审核人员如何验证内部搜索。未确认前只做内部验证。
2. 正式 App 在 Manage Distribution 完成检查并 Activate Public Distribution。试点可先交付“在 XOPC 预览并发送项目进展到指定频道”，配合 Slack App Home 展示连接状态、帮助和断开入口。Slack 内交互仅开放限定动作，不透传任意 Agent 或终端命令。测试外部管理员拒绝、普通成员授权、多账号切换和卸载。
3. 按审核全程至少 10 个活跃非沙箱工作区规划，同时争取 20 名以上月活用户。官方安装公告和低使用量退件规则口径不同，提交前以后台和审核团队确认为准。不得伪造安装。[安装公告](https://docs.slack.dev/changelog/2026/09/01/slack-marketplace-install-requirement/) · [审核要求](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements/)
4. 准备可完整测试的正式功能、测试账号、演示步骤、安装和卸载文档、用户协议、隐私政策、支持页、权限逐项理由、AI 错误提示、模型及保留期限、租户隔离与数据驻留说明。search:read.* 会触发加强审查。若先送审基础功能，后加搜索须再次申报权限并安排重新授权。
5. 获批后用独立外部工作区验证真实搜索和撤权。按连接灰度启用，故障时关闭搜索并保留原连接。上线指标仅统计授权成功、恢复成功、错误类别和延迟，不记录搜索内容。
