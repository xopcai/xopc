# Browser Use 交互 Playbook

基于 2026-12-19 的 xopc 工作树。供设计走查、QA 回归和问题定位使用。用同一套场景检查用户能否识别正在操作的浏览器、知道谁持有控制权，并在任务结束后拿到可验证的结果。

[打开 React 交互演示](browser-use-react-playbook.html)，直接操作聊天卡和浏览器工作台。[场景与实测记录](browser-use-interaction-playbook.html)

更新本文后运行 `node scripts/render-browser-use-playbook.mjs` 重新生成记录页面。修改 React 演示源代码后运行 `node scripts/render-browser-use-react-playbook.mjs` 重新生成演示页面。

- [浏览器与入口](#浏览器与入口)
- [状态和操作](#状态和操作)
- [场景卡](#场景卡)
- [排查与回归](#排查与回归)
- [本轮验证与待补场景](#本轮验证与待补场景)

## 浏览器与入口

| 目标 | 用户在哪里开始 | 页面与登录态 | 观看及接管 |
| --- | --- | --- | --- |
| Electron 原生托管页面 | 在桌面对话明确说「用内置浏览器」，或由自动路由选中桌面托管 | 右侧工作区原生标签，使用 Electron 的浏览器会话 | 从聊天活动卡定位原标签。同机操作原生页面，其他已获授权的客户端按 live 状态观看 |
| Electron 用户已有标签 | 在右侧浏览器打开页面，选择「只读」或「允许操作」，点「交给 Agent」，然后发送本轮请求 | 绑定用户当前打开的标签，权限按回合及目标页面核验 | 用户可「我来操作」「继续交给 Agent」「停止授权」。跨站时可选择「切换站点并授权」或「仅手动打开」 |
| Gateway 托管 Chromium | Web 或桌面对话选择内置浏览器，运行时按部署条件路由 | Gateway 独立浏览器。设置支持复用登录态、临时浏览、独立配置 | 聊天活动卡进入托管预览。WebRTC 优先，可退到快照。取得控制后操作页面 |
| Chrome 扩展 | Chrome 侧边栏聊天、发起明确的标签绑定，或在 xopc 对话指定 Chrome | 源设备上的 Chrome 标签和 Profile。连接状态、标签权限、网页权限各自核验 | 其他端可以看任务画面，也可请求定位原标签。常规 Chrome 人工等待可以回原设备操作并交还。Web 的托管接管按钮受当前实际 live 能力约束 |
| CDP / 云浏览器 | 设置 → 浏览器，选择 CDP 或远程浏览器。云端服务支持 Browserbase 与 Browser Use | 登录态留在所选 CDP 实例或云浏览器环境，取决于相应配置 | 聊天来源分别显示「已连接的浏览器」和「云浏览器」。画面、控制和文件能力以实际驱动为准 |
| 另一台设备上的浏览器 | 从已配对设备发起，或在会话选定具备浏览器能力的设备 | 跟随已选 endpoint 与该会话的在用目标 | 依据端点能力呈现。设备离线或要换设备时先处理原会话，再重新选择 |

自动模式下，配置为内置浏览器时也可能优先使用已连接的 Chrome 扩展。显式指定「内置」或「Chrome」时，保留该选择。遇到目标不可用或已有不同目标的活动会话时，先说明原因，再由用户决定是否切换。简单网页读取可直接执行。复杂交互由同一个 Browser Subagent 持续处理时，交还沿用原委托及 `resumeId`。

Chrome 侧边栏的「当前页面」「选中的文本」与页面截图是内容来源。对已有标签发起操作时，另看标签控制绑定及其有效性。Chrome 的「使用此标签页」直接建立控制绑定。Electron 的「交给 Agent」提供「只读 / 允许操作」选择。

依据 [浏览器路由与会话选择](../../src/agent/tools/factory.ts)、[Agent 路由指引](../../src/agent/prompt/browser-routing.ts)、[设置页](../../web/src/features/settings/browser/browser-settings-page.tsx)、[Electron 标签入口](../../web/src/features/browser/browser-tab.tsx)、[Chrome 扩展使用文档](../browser-extension.md)。

## 状态和操作

### 从启动到交还

```mermaid
flowchart LR
  A["请求操作网页"] --> B{"目标已就绪"}
  B -->|否| C["修复连接或确认更换目标"]
  C --> B
  B -->|是| D["Agent 操作 · 可观看"]
  D -->|策略要求确认| E["等待安全确认"]
  E -->|同意且目标仍匹配| D
  E -->|拒绝或授权失效| I["报告已完成部分和阻塞"]
  D -->|网站需要人工操作| F["等待用户"]
  D -->|用户主动接管| G["交接控制权"]
  F -->|接管| G
  G -->|取得控制| H["用户操作 · Agent 暂停"]
  H -->|明确交还| J["排队续跑 · 重新观察"]
  H -->|退出或租约过期| F
  F -->|扫码已完成且允许直接继续| J
  J --> D
  D -->|完成或失败| I
  D -->|停止任务| K["已停止 · 保留已有结果"]
  F -->|停止任务| K
  H -->|控制者停止任务| K
```

图中接管和交还走托管浏览器路径。外部 Chrome 的人工操作和交还见 [S09](#s09-chrome-人工介入和源设备)。关闭观看面板、释放输入租约、交还并续跑、停止任务和撤销标签授权分别作用于观看、临时输入权、任务续跑、任务本身和页面权限。Web 在页面隐藏或视图卸载时可能释放托管输入租约。重新打开时读取当前状态后再选择接管或交还。

### 看到什么、下一步做什么

| 用户看到 | 触发与状态来源 | 可执行的动作 |
| --- | --- | --- |
| 无活动浏览器 | 当前对话没有可用的 live 目标，也没有待处理的用户等待 | 描述要做的网页任务。若要基于一个现有标签执行，先确认页面来源或授权该标签 |
| 未启用 / 正在应用配置 / 需要处理 / 已就绪 | 设置状态、自动保存与驱动诊断。常见问题有 Chromium 缺失、扩展未连接、CDP 不通、云服务缺少 API key | 打开「安装与连接详情」，按原因处理，待保存后点「测试连接」 |
| 正在打开 / 读取 / 填写 / 上传 | 运行中 `running`。有安全的动作标签时，聊天卡及工作台显示当前动作与站点；托管预览由 WebRTC DataChannel 推送归一化矢量叠层（蓝框、幽灵光标与点击波纹） | 打开标签页或查看 Chrome；托管预览中单击画面（位移 ≤ 12px）可直接接管，1 秒内双击 `Esc` 急停，全屏时通过画面底部悬浮条操作。浏览执行期间可留在原聊天继续编辑草稿 |
| 等待你的安全确认 | `approvalPending`。策略要求对当前受约束的动作作决定；托管预览同时在目标控件旁弹出锚定审批胶囊（带 350ms 武装防误触与琥珀高亮框） | 在聊天确认卡或画面内锚定审批胶囊点击「允许一次 / 拒绝」。等待时暂停管理面板的接管、单击画面接管、直接继续等冲突操作 |
| 需要你完成登录 / 安全验证 / 二次验证 / 确认支付 / 确认操作 | `needs_user` 加协助分类。普通聊天的通知指向原对话里的这次等待 | 在正确的浏览器完成指定步骤。托管等待符合条件时可扫码后「已完成，继续」。输入或手动提交时先接管 |
| 正在交接控制权 | `takeoverPending`。等 Agent 在途动作让出控制 | 等待页面显示自己持有控制后再输入 |
| 你正在接管 | `human`。托管输入需要有效租约、当前控制代次和对应页面。其他观看端进入隐私暂停 | 输入、滚动、使用工作台导航和标签，完成后「交还给助手」。部分入口使用「完成并交还」 |
| 已暂停画面 | 托管其他客户端持有控制，或填写中的 Vault 表单仍受保护 | 到控制端完成或交还。等待期间清除其他端的实时画面和缩略图 |
| 正在继续任务 | 协助状态 `queued` / `resuming` | 等原任务从原标签重新观察并验证。重复点击交还应收敛到一次续跑 |
| 正在连接 / 弱网 / 快照 / 预览不可用 | 预览媒体的独立状态，同一个浏览器活动可以继续运行 | 等首帧，按可用项恢复视频、重试或前往源设备。先核对任务状态，避免因画面卡住而重发任务 |
| 已停止 / 已完成 / 部分完成 / 未完成 | `ended`，结合运行结果、站点回执和可取回文件判断 | 打开已交付结果。结果待核实时，先查页面或回执再决定是否重试 |

不同入口的文案以实际客户端为准。登录、验证码和支付类别来自页面线索及 Agent 请求，页面不同语言、动态渲染或站点自定义控件需要单独覆盖。浏览器活动卡、顶部浮条、面板和通知同时出现时，先核对它们是否指向同一个会话、运行、页面目标和等待记录。

依据 [活动文案与状态优先级](../../web/src/features/browser-preview/browser-activity-presentation.ts)、[托管控制与文案](../../web/src/features/browser-preview/managed-browser-control.ts)、[托管浏览器租约](../../src/browser/managed-live-runtime.ts)、[人工屏障识别](../../src/browser/takeover-detection.ts)、[协助通知](../../src/notifications/browser-assistance.ts)。

## 场景卡

每个场景从新的测试会话开始，使用本地 fixture、测试 Profile 和模拟账号。已经发生外部副作用的场景记录站点请求数或回执，界面验收同时观察聊天、浏览器工作台及必要时的第二个客户端。

### S01 初次配置与连接修复

1. 分别准备浏览器开关关闭、Chromium 缺失、扩展断连、无效 CDP 连接及云服务缺少 key 的环境。用同一个网页读取请求触发。
2. 从聊天的「浏览器设置」或设置导航定位错误。确认 Agent 浏览器工具权限与运行连接分别可诊断。依提示安装、连接或修正配置，等自动保存后测试连接。
3. 从「AI 配置」发起 Chrome 配置时，走批准计划 → 准备 → 加载扩展 → 选 endpoint → 独立测试页 → 释放。观察读取、点击、样本文字输入和释放的检查项。用取消、配置变化和测试过期复测可恢复路径。
4. 本机 Chrome 测试加载解压后的扩展与本地自动发现。跨设备用「设备访问 → 连接浏览器扩展」，测试邀请、确认码、所有者批准及断开重连。扩展文件更新后，复测 Chrome 中重新加载扩展与刷新已有页面。

**验收**　连接就绪后再次运行请求，活动来源与实际驱动一致。已准备文件、已配对设备、页面可操作以及安全验收完成各自有可辨认反馈。设置缺失时原请求或聊天上下文仍可找回。依据 [诊断状态组件](../../web/src/features/settings/browser/browser-status-panel.tsx)、[驱动就绪检测](../../src/browser/readiness.ts)、[对话式配置服务](../../src/browser/setup/service.ts)。

### S02 只读浏览和显式目标

1. 请求「用内置浏览器打开测试页，告诉我当前价格和来源」，另外用「Chrome 原标签，只读取」复测。在 Chrome 侧边栏单独试一次附加选中文字。
2. 有两个可用浏览器时，从活动卡点开来源。输入草稿后触发浏览，再滚动让活动卡离开视口，检查浮条和恢复入口。

**验收**　活动卡和浮条指向正确页面。卡片在可见区域时由卡片承载入口。运行过程保留聊天草稿和焦点。阅读回复有值和来源，Chrome 来源附件按用户选择呈现。显式 Chrome 失联时给出重连或确认换目标的路径。依据 [活动卡](../../web/src/features/chat/messages/browser-activity-card.tsx)、[聊天浮条](../../web/src/features/browser-preview/chat-floating-browser-bar.tsx)。

### S03 托管页面的普通表单与等待

1. 让 Agent 打开测试表单、填写普通字段并停在用户需完成的步骤。观察活动描述和页面原先已输入的内容。
2. 通过聊天卡打开工作台，检查进入接管前的等待提示。输入中文、用 IME 组合确认、滚动和切标签，再交还。

**验收**　等待理由讲清站点与需要用户做的事。交接前页面输入未派发。接管期间 Agent 暂停。交还后沿原任务重新观察，保留已有字段，续跑只触发一次。依据 [Web 接管输入回归](../../web/src/features/browser-preview/__tests__/muse-browser-takeover-input.test.tsx)、[协助续跑](../../src/browser/assistance.ts)。

### S04 QR、账号密码、验证码与支付

| 人工步骤 | 用户操作 | 验收 |
| --- | --- | --- |
| QR 登录 | 扫描画面里的 QR，在手机上完成登录，托管等待开放时点「已完成，继续」 | 回到同一浏览器验证已登录。提前点继续、二维码过期或登录失败时能重新进入等待 |
| 手输账号密码 / MFA / CAPTCHA | 接管原标签，在站点输入或确认，完成后交还 | 输入就绪、原生键盘和 IME 可用。第二观看端暂停画面。聊天、通知和历史仅保留任务所需的安全摘要 |
| 网页支付 / 站点人工确认 | 用户在站点核对对象、金额或提交内容，按站点要求操作后交还 | 交还本身只触发续跑。Agent 依据站点回执报告支付或提交状态 |

普通聊天首次进入人工等待时检查「浏览器需要你操作」通知回到原对话。已经续跑、取消或过期的等待应失去原有可行动性。依据 [协助分类与提示](../../web/src/features/browser-preview/managed-browser-control.ts)、[通知可行动性](../../src/notifications/browser-assistance.ts)。

### S05 安全确认、拒绝与目标变化

1. 在测试环境启用跨域导航「操作前确认」，从已观察的站点导航到第二测试站点。用普通表单提交和文件上传分别复测。核对聊天确认卡与托管预览内**目标旁锚定审批胶囊**展示的站点、动作、影响摘要及目标高亮框。
2. 验证锚定审批胶囊弹出前 **350ms 武装期**内按钮禁用（防误双击）；分别选择同意、拒绝。再在等待期间改表单字段、切换标签或改文档，之后同意旧请求。
3. 针对视觉/坐标点击（`click_visual` / `click_at`），验证落点真实 DOM 风险接地（如模型自称普通按钮但实际落点为删除或敏感输入框时被拦截）与 Checked Click 语义错位首拦机制。

**验收**　待确认时目标站点收到零次导航或写入请求，审批期间禁用单击画面接管。合法同意只消费一次并执行对应动作。拒绝保留已完成部分。标签、文档、目标或提交内容改变后，重新观察并发起新确认或人工操作。视觉点击命中错误控件或真实风险高于声称时不会盲目派发；支付仍走站点人工流程。依据 [运行时审批分支](../../src/browser/runtime/browser-runtime.ts)、[落点校验与风险接地](../../src/browser/drivers/point-guard.ts)、[审批参数](../../src/agent/tools/browser/tool/navigation-approval.ts)、[目标锚定审批叠层](../../web/src/features/browser-preview/managed-browser-overlay.tsx)、[Playwright 执行时目标复核](../../src/browser/drivers/playwright-driver.ts)。

### S06 主动接管、退出与双端竞态

1. Agent 正在操作时分别测试通过顶栏「我来操作」、**单击托管实时画面（位移 ≤ 12px）**及**全屏模式底部悬浮条**主动接管；验证拖拽（> 12px）或审批挂起时不误触发接管。另一客户端同时观察并尝试接管。第一客户端分别测试交还、切到后台、断开连接和关闭面板。
2. 回到原会话刷新，等待状态收敛。对同一等待并发发送两次交还。准备旧标签目标、旧控制代次和过期输入测试。

**验收**　同一目标只有一个输入持有者，另一端看见隐私暂停且清空矢量叠层。单击接管后直接进入可控态并聚焦远程 IME；全屏查看时仍能通过画面内悬浮条接管、交还、停止或退出全屏。退出或租约过期后能在原页面重新接管；存在协助等待时保留等待，直到明确交还。其他端的旧输入不能落到页面。交还前若仍有输入正在应用，提示核对后重试。依据 [托管真实 Gateway 集成回归](../../src/gateway/hono/routes/__tests__/browser-managed.integration.test.ts)、[P0 预览交互回归](../../web/src/features/browser-preview/__tests__/managed-browser-p0-interactions.test.tsx)、[控制与 WebRTC 回归](../../src/browser/__tests__/managed-live-runtime.test.ts)。

### S07 Browser Vault 与站点登录态

1. 在托管页的测试站点创建或选择对应凭据。分别测凭据库不可用、可用但为空、有匹配账号、有 2FA、跳到另一 origin、交还过程中仍在填入。移动端测试生物识别成功、取消和失败。
2. 对照「现有登录状态」「临时浏览」「独立配置」。分别复查第二次运行及重启后的登录体验。在空闲的测试 Profile 上通过设置清除一个站点，再验证其他站点。

**验收**　凭据填入与当前站点及接管租约匹配。已保存账号和动态码仅进入对应页面，审计记录动作结果。Vault 填写后即使接管端短暂断开，也按当前私密所有者控制画面。配置切换按各自的 Profile 生效。清除操作展示影响范围并经确认，活动 Profile 冲突时给出可重试反馈。依据 [接管内 Vault 菜单](../../web/src/features/browser-preview/managed-browser-vault-menu.tsx)、[Vault 真实 Gateway 回归](../../src/gateway/hono/routes/__tests__/browser-vault.integration.test.ts)、[登录态清除路由](../../src/gateway/hono/routes/browser.ts)。

### S08 Electron 既有标签授权与登录交接

1. 在普通标签点击「交给 Agent」。先用「只读」验证提取，再用「允许操作」验证允许范围内的交互。分别测发送前取消、Agent 执行中「我来操作」、继续、停止授权及跨站。
2. 若站点显示「使用已有登录」，在系统浏览器确认账号，回到右侧原标签验证。对同账号、不同账号冲突、保留原账号、取消和超时分别走查。

**验收**　授权绑定原回合和标签。切换站点按用户选择进入重新授权或手动浏览。停止授权后用户仍可操作自己的页面。登录交接显示等待、验证和明确结果，账号冲突由用户决定。依据 [Electron 标签交互](../../web/src/features/browser/browser-tab.tsx)、[Electron 授权与登录交接](technical/xopc-embedded-browser-control-and-session-handoff.md)。

### S09 Chrome 人工介入和源设备

1. 用已配对的 Chrome 运行测试任务，从第二客户端看任务画面。让 Agent 请求登录协助，在源 Chrome 侧边栏点「打开原标签」，操作后回到原站点并点「交还给 Agent」。
2. 复测远端面板的「跳转到 Chrome」和「我已完成，交还给 Agent」，以及原标签关闭、仍停在跨站 SSO 页面、Chrome 离线或控制已暂停时的反馈。
3. 在同一 Profile 开 A、B 两个任务，分别执行关 A、在 A 暂停、扩展恢复及 Chrome 原生取消。记录每个任务的实际受影响范围。

**验收**　按钮定位匹配的源设备和原标签，继续前恢复并核对原目标。A 标签关闭时 B 保持原有页面控制。活动卡依实际连接状态更新，Chrome 暂停或原生取消后先在源扩展恢复控制。依据 [Chrome 侧栏交还](../../packages/browser-ext/src/sidepanel/browser-handoff.tsx)、[跨端预览与交还面板](../../web/src/features/browser-preview/browser-preview-panel.tsx)、[Chrome 隔离回归脚本](../../scripts/verify-chrome-browser-isolation.mts)。

### S10 视频、快照与隐私

1. 分别测托管和 Chrome，打开实时画面、切同会话其他标签、收起再展开、断开信令、限速、恢复网络。记录首帧、低画质、快照和视频恢复。再测两个观看端、切换站点和关闭源标签。
2. 托管测试人工接管及 Vault 输入时其他端清屏。Chrome 使用模拟登录和结算页，观察自动开播及站点切换后画面的变化。

**验收**　视频出首帧前显示等待反馈。托管预览开启 screencast 时自动抑制页内 Shadow DOM 重复叠层，改为通过 WebRTC DataChannel 驱动客户端 60fps 矢量叠层（清晰光标、目标蓝框、点击波纹，零截屏污染）。进入快照后可识别画质分支，恢复视频时避免空白闪动。托管隐私暂停清掉上一帧、清空叠层并抑制输入。Chrome 的当前任务页可自动发布，登录或结算页面依然会播放。测试期间用模拟字段确认这一行为。依据 [Chrome 当前采集](../../packages/browser-ext/src/browser-preview.ts)、[客户端矢量叠层](../../web/src/features/browser-preview/managed-browser-overlay.tsx)、[Web 预览恢复回归](../../web/src/features/browser-preview/__tests__/browser-preview-panel.test.tsx)、[托管预览媒体](../../web/src/features/browser-preview/use-managed-browser-media.ts)。

### S11 停止、关闭观看与撤销授权

| 操作 | 复测步骤 | 观察 |
| --- | --- | --- |
| 收起 / 关闭托管观看面板 | Agent 运行中关闭面板，然后从原聊天再次打开 | 原任务按自己的状态继续。正在接管时，观看端退出可释放输入租约，回到待操作状态 |
| 停止浏览器任务 | 分别在运行、人工等待、自己持有控制时停止（含顶栏停止、全屏悬浮条停止，以及 Agent 运行态 **1 秒内双击 `Esc` 急停**），在刷新和后续续跑尝试中复测 | 首次按 `Esc` 顶部出现固定宽度提示胶囊（80ms 防抖、按其他键自动解除、人工接管与输入框内不误触发），二次 `Esc` 立即停止。终态显示「已停止」，活动任务不再继续，之前已交付的回执或文件保留。另一客户端持有控制时，校验服务端拒绝冲突操作 |
| 停止授权 / 关闭目标标签 | 对 Electron 或 Chrome 的指定标签操作，另开一个任务对照 | 原绑定或目标失效，既有结果仍可查看。验证多会话的影响范围 |

用户也可能点聊天流的通用停止按钮。复现时记录按钮位置，分别确认当前回合、浏览器会话、打开页面和已持有的权限。依据 [停止按钮](../../web/src/features/browser-preview/browser-stop-button.tsx)、[托管停止与会话接口](../../src/gateway/hono/routes/browser.ts)。

### S12 结果、部分成功与副作用不确定

1. 在本地测试页依次跑只读、单文件下载、双文件下载、一个成功加一个中途断开、表单提交后响应超时。
2. 检查 chat 活动卡、文件入口和站点请求计数。刷新聊天并关闭原页面，再验证交付文件可读。打开历史卡时观察其是否错误指向另一轮活跃任务。

**验收**　下载数量按可取回的制品计算。部分成功分别显示已交付和未交付，文件内容与 fixture 一致。提交结果未核实时先检查原站点或回执，界面和回答避免宣称成功或盲目再次提交。终态历史可恢复，实时快照的可见性随匹配的运行与会话变化。依据 [聊天活动投影](../../packages/gateway-contract/src/browser-activity.ts)、[浏览器终态存储](../../src/browser/browser-outcome.ts)、[真实浏览器交互回归脚本](../../scripts/verify-browser-interaction-e2e.mts)。

### S13 站点报错、页面变化与设备失联

| 信号 | 用户先做什么 | 验收 |
| --- | --- | --- |
| SSO `invalid_request` / `redirect_uri` | 从原站点登录入口重新发起，必要时请站点管理员修复配置 | 卡片保留站点错误与恢复方向。历史摘要和证据排除 OAuth URL 参数与临时凭据 |
| `STALE_OBSERVATION` / `TARGET_NOT_FOUND` | 让 Agent 在原标签重新观察。若点击前检测到目标发生布局漂移（`≤ 120ms` 稳态校验）或被弹窗遮挡，先处理遮挡再观察；若标签已关闭，先确认新目标 | 行为跟随新页面观察，旧目标上的确认或动作需要重新核验；非敏感输入 `fill` 回读未确认或写入 `unconfirmed` 时不会宣称任务已完成 |
| `DRIVER_UNAVAILABLE` / `SESSION_NOT_FOUND` | 检查源设备、Chrome 扩展、Gateway 与原标签是否还在。恢复后看同一个任务是否仍可续跑 | 反馈指到失效的连接或页面。必要时提出明确的重新开始选项 |
| `BLOCKED_URL` / `UNSUPPORTED_PAGE` | 核对地址、站点规则或浏览器限制，改用受支持的入口 | 页面限制有清晰反馈。与一般超时及空白预览可区分 |

### S14 移动端、通知与跨端恢复

1. Android、iOS 和 HarmonyOS 分别从聊天、浮层/小窗或通知进入。走观看 → 接管 → 中文 IME → 2FA → 交还，然后切前后台与弱网复测。
2. 核对旋转、移动与桌面视口切换时点击与滚动的坐标准确。第二端同时查看，验证隐私暂停、返回当前会话以及关闭后恢复。Chrome 协助等待额外检查源设备提示。

**验收**　可用的观看模式、状态和 CTA 指向原会话。可见帧、站点、输入权和键盘状态一致。旧通知、已结束的对话或丢失的租约不能使用户进入可输入状态。依据 [Android Browser Preview](../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/BrowserPreview.kt)、[iOS Browser Live 状态](../../apps/mobile-ios/XopcMobile/Features/Browser/BrowserLiveState.swift)、[HarmonyOS Browser Live](../../apps/mobile-harmony/entry/src/main/ets/view/BrowserLiveHost.ets)。

## 排查与回归

1. **定位目标**　记录入口、客户端及版本、配置驱动、实际来源、站点 host、是否显式指定浏览器、是否已有标签绑定。遇到相似页面优先核对 `conversationId`、`runId`、`browserSessionId` 及标签或 endpoint。
2. **定位状态**　先看连接，再看任务、协助或审批，最后看媒体和输入。查看预览状态 `GET /api/browser/preview/:conversationId` 与实时 `browser.live.updated`。用 `assistanceId` 区分旧等待，核对控制代次和隐私状态。刷新、回前台及重连后复查状态和界面是否收敛。
3. **定位执行与交付**　记录首次出现提示、首帧、取得控制、交还提交、恢复后首次重新观察和结果呈现的时间点。测试写入以站点收到的请求数和回执为准，下载以能取回的文件和 fixture 摘要校验为准。诊断附件使用测试数据与脱敏站点标识。

| 复跑 | 命令 |
| --- | --- |
| Web 组件、状态及表单 | `pnpm run test:web web/src/features/browser-preview web/src/features/chat/messages/__tests__/browser-activity-card.test.ts web/src/features/settings/browser/__tests__/browser-settings-page.test.tsx` |
| Gateway 托管控制、配置、落点守卫和凭据 | `pnpm exec vitest run src/browser/__tests__/assistance.test.ts src/browser/__tests__/browser-point-guard-and-checked-click.test.ts src/browser/__tests__/managed-live-runtime.test.ts src/browser/drivers/__tests__/extension-driver.test.ts src/gateway/hono/routes/__tests__/browser-managed.integration.test.ts src/gateway/hono/routes/__tests__/browser-setup.integration.test.ts src/gateway/hono/routes/__tests__/browser-vault.integration.test.ts` |
| Electron 标签和执行器、Web 标签、驱动就绪及扩展预览 | `pnpm exec vitest run electron/browser/__tests__/embedded-browser-control.test.ts electron/browser/__tests__/managed-executor.test.ts web/src/features/browser/__tests__/browser-tab.test.tsx src/browser/__tests__/readiness.test.ts packages/browser-ext/src/browser-preview.test.ts` |
| HarmonyOS 接管状态与坐标 | `pnpm exec vitest run --config vitest.config.ts --root apps/mobile-harmony tests/browserLiveCoordinate.test.ts` |
| Web 全链路 | `pnpm run test:web:browser-use:e2e` |
| Electron 全链路 | `pnpm run test:electron:browser-use:e2e` |
| Chrome Profile 隔离与媒体 | `pnpm run test:chrome:browser-use:e2e` |

Web 全链路使用 Playwright 配套的 Chromium。首次运行可用 `pnpm exec playwright-core install chromium` 安装。生产构建完成后，Web 脚本可用 `pnpm exec tsx scripts/verify-browser-interaction-e2e.mts --snapshot-only` 验证快照，用 `--verify-video` 验证视频与 DataChannel。Electron 的 `--electron --verify-site-login` 额外覆盖测试站点的凭据保存和填入。命令细节见 [交互夹具](../../scripts/verify-browser-interaction-e2e.mts)。

## 本轮验证与待补场景

### Web 与 Electron 全链路

2026-12-19 在 macOS 上使用实际 Gateway、本地测试站点和脚本化模型，从聊天输入框发起任务。两个客户端都跑通了接管、交还、停止和结果交付。下表的计时来自各一次运行，适用于复测对照。

| 环境 | 预览方式 | 通过检查 | 协助提示就绪 | 交还至首个下载请求 |
| --- | --- | ---: | ---: | ---: |
| Web 默认 | JPEG 快照 | 26 | 369 ms | 618 ms |
| Web 视频验证 | WebRTC + DataChannel 输入 | 27 | 87 ms | 690 ms |
| Web 强制快照 | JPEG + HTTP 输入 | 27 | 87 ms | 591 ms |
| Electron | 原生 WebContentsView | 20 | 79 ms | 277 ms |

「协助提示就绪」从测试模型请求人工协助计到聊天接管按钮可用。「交还至首个下载请求」从点击交还计到站点收到第一个 CSV 请求。

| 检查 | 两端实际看到的结果 |
| --- | --- |
| 接管 | 聊天按钮进入原会话。另一观看端的画面请求进入隐私暂停，争抢控制被拒绝。Web 使用独立的 390 × 844 浏览器客户端输入中文。Electron 在原生页面验证 Vault 的账号、密码、2FA 填入和中文输入 |
| 交还 | 旧会话的交还请求被拒绝。有效交还续跑原任务。主动接管、释放再取得租约后，两个并行交还都返回同一等待记录，Agent 只续跑一次 |
| 停止 | 聊天「停止任务」结束运行。刷新后 Gateway 仍返回 `stopped`，页面活动已结束 |
| 结果交付 | 两个独立 CSV 在刷新后分别可取回，SHA-256 与测试源文件一致。中断第二份时，结果明确显示一份可用、一份失败 |
| 站点错误与确认 | 两端都能显示 OAuth 回调地址错误，历史只保留脱敏内容。Web 另验证跨域导航、表单与上传审批，包括拒绝零写入和目标变化后重新确认 |

### 已修复的阻塞

- 回归脚本仍请求已移除的 `PATCH /api/onboarding/work-discovery`，初始化收到 404。已移除这个前置动作，并将设置、聊天活动、接管、键盘和停止的测试入口对齐当前界面。
- Web 回归改用 Playwright 配套 Chromium，并先关闭测试 Gateway，再回收客户端和测试站点。默认、视频和快照三轮都正常退出。
- Electron 的端点响应携带 `tabs` 和 `screencastStarted`，旧响应 schema 将这些字段视为非法。已将两项加入严格契约，并测试非法字段类型仍会被拒绝。
- Electron DOM 观察曾穿透应用浮层，将自己的 Stop 按钮当成站点控件。该控件导致无交互控件的 OAuth 错误页跳过了错误探测。观察器现在排除应用浮层与元素拾取器，真实站点的开放 Shadow DOM 控件仍可观察。

### 其他覆盖和待验证

- 本次修复相关的契约、浮层隔离、Electron 驱动和 Gateway 集成测试共 52 项通过。
- Web 定向单测 7 个文件、28 项通过。涵盖活动卡与浮条、恢复按钮互斥、快照回退、接管 IME 及设置界面。
- 浏览器运行时、扩展驱动和带鉴权的 Gateway 定向测试 6 个文件、27 项通过。覆盖协助续跑、接管隐私、控制租约、配置和 Vault。
- Electron 标签和执行器、Web 标签、驱动就绪及扩展预览的 5 个测试文件共 42 项通过。HarmonyOS 接管状态与坐标的 10 项单测通过。
- Chrome 隔离 Profile 的实浏览器脚本通过。验证同 Profile 的多窗口隔离、关标签、暂停及恢复，还有登录页和结算页的 JPEG 与 WebRTC 预览。
- Web 定向单测新增 [managed-browser-p0-interactions.test.tsx](../../web/src/features/browser-preview/__tests__/managed-browser-p0-interactions.test.tsx)（5 项通过），合计 `web/src/features/browser-preview/__tests__/` 6 个文件 27 项全部通过；覆盖客户端矢量叠层、目标旁 350ms 武装审批胶囊、单击画面直接接管、双击 `Esc` 急停与全屏悬浮控制条。
- 后端新增 [browser-point-guard-and-checked-click.test.ts](../../src/browser/__tests__/browser-point-guard-and-checked-click.test.ts)（7 项通过），覆盖落点真实 DOM 风险接地、Checked Click 错位首拦与安全吸附、以及 WebRTC DataChannel 归一化叠层推送与接管清空。
- 移动端真机键盘、手势、生物识别与弱网，本轮依据代码走查和定向单测。生产 Chrome 跨设备交还、真实服务商 CDP 和云浏览器也需要在对应环境复测。

### 设计走查发现

| 发现 | 对走查和验收的影响 |
| --- | --- |
| 连接就绪说明配置可以连接。自动路由可能选择 Chrome 或内置浏览器，显式目标受活动绑定约束 | 同时检查设置、卡片来源和页面目标。在 Chrome 与内置浏览器同时可用时再走一次显式选择 |
| 「交还」可能出现在扫码、托管租约、Electron 原生标签和 Chrome 侧边栏 | 对每个按钮分别记录原目标、控制者和续跑次数。关闭页面与交还需要独立验收 |
| 早期预览设计包含来源端确认与敏感页暂停设想。当前 Chrome 实现会自动开播，测试覆盖模拟登录及结算页持续播放 | 以当前行为核对跨端画面，并把敏感站点是否自动可见作为独立的产品评审点 |
| 现行活动卡聚合工具记录和文件。托管终态缩略图依赖当前进程缓存与匹配的运行 | 结果长期可回看用文字、回执及制品验收。缩略图单独检查刷新及 Gateway 重启边界 |

关联基线方案见 [实时预览方案](browser-live-view-product-technical-design.md)、[移动端接管方案](mobile-browser-sota-webrtc-takeover.md)。
