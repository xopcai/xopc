# 从查询到连接，再回到原问题

2027-01-01 · Web Chat 中文版 · Chromium、临时 Gateway、独立 SQLite。下方保留修复前的观测，供回归对照。

## 修复后用户会看到什么

- [工具发现](../../src/agent/external-tools/discovery.ts)按明确的服务名查找商店候选，找不到时保留原查询回退。Slack 扩展无可用账号或缺少搜索所需的用户令牌时，不再向模型提供不可用的搜索入口。没有修改系统提示词。卡片依然依赖模型调用连接工具，抽查结果不能换算成触发概率。
- [邮箱选择](../../src/connectors/connection-discovery.ts)依据用户原话和现有账号判断。在用户泛问邮件、没有可用邮箱且 Gmail 和 Outlook 都可选时，选择一个就可以继续。明确指定应用、指定账号和跨应用需求保留原流程。
- 未安装时显示安装按钮，已安装时显示账号连接按钮。两处共用[连接服务设置](../../web/src/features/connectors/components/connector-service-setup.tsx)。缺少服务配置时可以直接登录 XOPC Cloud 或配置自己的 Composio 项目。配置完成回到原任务，由用户点击连接进入应用授权。其他类型按安装包要求显示相应的凭据表单。
- [恢复服务](../../src/connectors/connection-recovery-service.ts)对商店安装的 Composio 应用校验包身份、账号和工具状态。授权中刷新仍能回到等待状态。工具暂不可用时可以重试。验证通过后恢复原问题，聊天中不再插入首次连接引导。
- 跳过后按未授权继续，取消后停止目标。两者都不会因为等待记录消失而提示连接成功。

## 浏览器回归

| 场景参数 | 验证终点 |
| --- | --- |
| fresh、slack、drive | 从真实商店发现 Gmail、Slack、Google Drive，点击安装进入连接服务设置 |
| calendar | Google Calendar 进入当前商店包的 Token / API Key 表单 |
| choice | 泛问未读邮件，刷新后仍能单选 Gmail 或 Outlook，点击 Gmail 进入安装弹窗 |
| blocked、skip、cancel | 登录受阻后跳过、直接跳过、取消。前两项只有一次 skipped 恢复，取消没有恢复，均无活跃账号和成功提示 |
| install、success、setup、tools | 分别从真实商店安装、授权中刷新、自有项目配置、工具暂不可用后手动重试。均校验原会话只恢复一次，随后追问复用同一账号 |
| drive-read、calendar-read、slack-read | 从商店卡片进入 OAuth，等待原问题自动恢复一次，在原页面连续追问两次。校验三次查询参数与账号，在模型输入、SQLite 会话和页面检查隐私标记 |

Gmail 成功路径在 SDK 边界校验两次调用。首次使用 is:unread 且上限 3，追问使用 has:attachment 且上限 1。浏览器校验返回的测试主题，SQLite 校验目标、账号和恢复记录。用例不依赖生产凭据。

另用 XOPC Cloud auto 在线模型抽查了 Slack 提及、未指定邮箱和 Gmail 从商店安装到追问三个场景。前两项分别进入安装和单选，第三项读取两次测试邮件。在线抽查通过临时代理转发对话请求，保留工具目录，标题和模型显示名由测试环境指定。下面的可复现脚本使用固定模型决策。

## 复测

需要 Playwright Chromium 和可访问的公开商店。构建完成后执行各场景。[脚本](../../scripts/verify-connector-browser.mts)将截图和 facts.json 写入系统临时目录的 xopc-connector-browser 各场景子目录。单次运行可用 XOPC_CONNECTOR_EVIDENCE 指定输出目录。

```sh
pnpm run build:node && pnpm run build:web
for mode in fresh slack drive calendar choice blocked skip cancel install success setup tools drive-read calendar-read slack-read
do
  pnpm exec tsx scripts/verify-connector-browser.mts "--$mode" || exit 1
done
```

## 真实 Google 账号验证

单独使用隔离的 Gateway、真实商店、XOPC Cloud auto 和 Composio。初始本地没有 Gmail 连接，云端已有历史连接。首轮浏览器在两分钟时退出等待，服务端授权尝试在十分钟后过期。同步后核对本次授权的连接 ID 与活跃账号，在原对话选择该账号后只恢复一次，没有重发问题。这一次包含人工选账号，不能算作全自动恢复。

真实收件箱查询返回 3 封。第一次追问带附件的邮件，执行 in:inbox has:attachment，返回 2 封。第二次追问最近三封未读邮件，与首次结果按 ID 比对，重合 3 封。三次读取使用同一账号。工具仅执行搜索、连接请求及 GMAIL_FETCH_EMAILS。返回字段可能包含正文或预览，即使对话只展示统计信息，也不能据此声称工具仅读取了元数据。

安装、应用管理和首次引导现在跟随 Gateway 授权有效期，确认授权后单独等待账号同步。回归可执行以下命令，测试弹窗实际等待 130 秒后才批准模拟授权。实测原任务自动恢复一次，追问使用同一账号。

```sh
XOPC_TEST_SLOW_AUTH=1 pnpm exec tsx scripts/verify-connector-browser.mts --install
```

## 修复后的真实自动恢复和隐私验证

第二轮从空的本地 Gmail 安装状态开始，由用户在系统浏览器完成真实 Google 授权。等待超过三分钟，原任务一直保持 suspended，授权尝试进入 succeeded，连接进入 active，原会话只增加一次 connection_resume，状态为 completed。没有人工选择账号或发送继续。首查 2 封，追问 1 封，执行审计记录与新授权的连接 ID 一致。该轮关闭详细返回后，服务商仍返回了 preview。

[搜索结果过滤](../../src/connectors/gmail-search.ts)随后在 [Composio 执行层](../../src/connectors/composio-sessions.ts)启用。普通 GMAIL_FETCH_EMAILS 搜索强制关闭 verbose 和 include_payload，仅保留指定元数据，包括邮件 ID、主题、发件人、收件人、日期、标签、链接和分页信息。即使服务商返回正文、预览、原始 MIME 或嵌套附件内容，也不将这些字段送入聊天。独立的单封邮件阅读和用户另行启用的连接数据学习流程不属于本次搜索过滤范围。

使用已授权的真实账号重启隔离 Gateway，在新会话选择同一账号进行验证。首查 3 封，追问带附件的邮件返回 2 封，再追问最近未读邮件返回 3 封，ID 与首查重合 3 封。模型对附件条件搜索了两次，第二次请求 verbose=true，四次实际读取均命中本次授权的连接，各次工具记录均无正文或预览字段。没有发送、修改、删除或下载附件。

再次重启 Gateway 后，在同一会话查询最近一封邮件并与上一轮未读列表首封按 ID 比对，结果相同，仍命中同一授权连接。整个会话只产生一次连接恢复。

历史工具结果在 [模型上下文](../../src/session/session-context-for-llm.ts) 和 [会话恢复](../../src/session/stored-rows-to-file-entries.ts) 时重新过滤。用两个真实测试会话的 7 条 Gmail 搜索记录（过滤前 2 条、过滤后 5 条）回放，保留全部消息 ID，两条路径均无正文与预览。此处理不重写历史数据库，也不会删除此前已生成的摘要或历史回答中已经引用的文字。自动化脚本还在模拟服务中加入了正文、预览和 MIME 测试标记，并检查模型请求、SQLite 会话和界面不包含它们。

## 验证边界

[测试 SDK](../../scripts/connector-browser-fixture.mjs)替代 Composio 授权和数据读取。这组可重复的模拟用例与上述真实 Google 账号测试分开执行。未覆盖令牌更新、撤销后重连、其他应用的数据读取、原生移动端或 Electron。

## Drive、Calendar、Slack 真实账号复测

2027-01-01，三个临时 Gateway 均从本地无连接开始，使用真实商店、XOPC Cloud auto 与托管 Composio。云端已有其他连接。以下记录不含账号、文件名、会议详情、消息或授权地址。

| 应用 | 实际观察 | 未验证 |
| --- | --- | --- |
| Google Drive | 显示安装卡片，授权成功。手动选择本次授权账号并重试后产生一条恢复输入。GOOGLEDRIVE_FIND_FILE 命中本次连接，返回 HTTP 429 | 无干预恢复、真实文件结果、连续追问 |
| Slack | 显示安装卡片，授权成功。手动选择本次授权账号并重试后产生一条恢复输入。SLACK_SEARCH_MESSAGES 和 SLACK_SEARCH_ALL 均命中本次连接，返回 HTTP 429 | 无干预恢复、真实消息结果、连续追问 |
| Google Calendar | 商店的 MCP 包要求手填令牌。保留原入口，新增独立的 Composio OAuth 选项，首次等待到期未收到成功回调，原任务保留。点击「连接其他账号」后重新进入授权等待 | 授权成功、恢复、真实日程、连续追问 |

两条真实恢复输入最终均为 failed。云端返回 connector_quota_exceeded，表示过去 24 小时的托管执行额度耗尽。测试期间每个环境有 31 条身份查询时间记录，不能据此推断实际扣费次数。修复后，托管身份查询限定于待授权转为活跃的连接，授权状态同步限定于本次连接。轮询遇到临时服务故障可退避重试。执行明确返回额度耗尽时，不再触发二次同步和重新授权。

三个新增模拟场景都在真实浏览器、Gateway 和 SQLite 上执行，模型和第三方数据使用固定测试响应。列表搜索保留必要的 ID、时间、标题或文件名等元数据，剔除文件描述、权限、缩略图、会议描述、参会人、会议链接及 Slack 正文和上下文。历史记录在回放给模型时过滤，原始历史库未重写。显式详情读取和单独启用的来源摄取不在此列表策略内。真实返回格式及敏感字段仍需额度恢复后复核。

## 修复前的观测

2027-01-01 · Web Chat 中文版 · 基线 d844dbb31b，含工作区已有的连接器列表改动。测试时使用默认 main Agent、临时 Gateway、独立 SQLite 和 Chromium。以下均为单次或少量样本，不能换算成触发概率。

| 输入和起点 | 实际交互 | 验证终点 |
| --- | --- | --- |
| 帮我查一下 Gmail 最近三封未读邮件的主题，未安装 | 输入框上方出现「未连账号 · Gmail」「一键安装 Gmail」「跳过连接」「取消这个目标」。刷新后仍存在。 | 点击安装打开「连接 Gmail」弹窗，有 XOPC Cloud 授权、自有 Composio 项目、权限和可选的「连接后开始了解我」。此时尚未安装或授权。 |
| 同一问法，已安装但无 Cloud 登录或自备密钥 | 主按钮为「连接 Gmail」，点击收到 HTTP 400。中文页显示英文错误和「重试检查」，卡片未直接提供 Cloud 登录按钮。 | 没有进入 Gmail OAuth。重试检查本身不能完成 Cloud 登录。 |
| 同一问法，已安装，模拟可用的 Composio 项目 | 点击「连接 Gmail」，弹窗授权，原页显示「正在等待 Gmail 完成授权…」「重新打开授权页」「我已完成授权」。 | 在测试弹窗授权后，不用发「继续」，原对话恢复一次，返回三个测试主题。接着问带附件的邮件，复用了同一账号。 |
| 直接跳过，或上一步 400 后跳过 | 卡片消失，任务以 skipped 继续，随后出现「Gmail 已连接，我可以开始帮你干活了」。 | **失败**。两个路径均无连接记录。取消目标的对照组没有成功提示，也没有恢复运行。 |
| 帮我看看 Google Drive 里最近修改的三个文件 | 经工具搜索、MCP 发现后显示「一键安装 Google Drive」。 | 验证到卡片，未读取文件。 |
| 帮我看一下明天 Google Calendar 有哪些会议 | 模型多次搜索，最后使用 calendar，出现「一键安装 Google Calendar」。 | 验证到卡片，未读取日历。 |
| 帮我查一下 Slack 里最近提到我的消息 | 模型选用了 Slack 扩展的搜索工具，返回默认账号未配置或未启用。回答让用户去设置接入。 | 没有操作卡片，没有待恢复目标。未验证有账号时的搜索。 |
| 最近有哪些未读邮件需要我处理？ | 一次要求同时安装 Gmail 与 Outlook，另一次仅推荐 Outlook。第一次测试的代理拦截了钉钉 skill_view，第二次没有拦截。 | 两次都没先问用户要用哪个邮箱，不能据此推断稳定默认值。 |

基线中，商店长查询可能返回空结果，未配置的 Slack 工具仍可被发现。聊天页还把等待状态消失当成首次连接成功。跳过时中间的 queued 快照会清除跳过标记，导致误报。回归检查覆盖了这个中间状态后的最终界面和数据库结果。
