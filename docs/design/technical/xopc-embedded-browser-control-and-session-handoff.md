# xopc Electron 内置浏览器控制与登录态迁移设计

2026-12-03 · 技术方案，待实现

## 1. 目标与交付范围

让用户在 Electron 右侧打开网页、完成登录，再把**同一个内置标签页**交给当前会话的 Agent。用户可以随时接管，网站登录态在授权结束后继续保存在本地浏览器配置里。这个闭环无需 Chrome 扩展。

| 阶段 | 用户获得的能力 | 首次登录 |
| --- | --- | --- |
| 一 · 内置标签控制 | 授权当前标签给本轮 Agent，查看过程，随时接管或停止 | 用户在右侧登录（含主流 OAuth 弹窗与扫码登录兼容），后续复用有效会话 |
| 二 · 登录态迁移 | 从已登录的外部浏览器确认，在右侧进入同一站点和账号 | 一方、合作站点或企业 IdP 可免重复输入密码，重新验证由站点决定 |
| 通用迁移评估 | 从来源浏览器的配置迁移多个站点 | 需要确认可授权的浏览器厂商或系统迁移能力，按系统、浏览器版本和站点验收 |

阶段一首版覆盖**桌面应用所启动的本地内置 Gateway、可见主窗口、普通对话（含首次提交前通过 `materialize` 落库的新对话）及其一个可见内置标签**。复用外部已运行本地 Gateway（`startupMode === 'reuse'`）不纳入首版，界面明确说明需切换回桌面内置 Gateway 后可用。先验证 xopc 自带 Agent。Sidechat、远程 Gateway、手机发起的桌面执行、后台和定时任务在对应的身份和授权机制验收后再开放。

全局 Browser 驱动设置继续用于没有显式内置标签目标的任务。Chrome 扩展用于用户选择在 Chrome 中操作的页面。直接使用内置标签的入口先落在右侧工具栏，阶段一通过验收后再调整桌面首次使用引导。

## 2. 现状与复用边界

| 已有实现 | 本次接入 |
| --- | --- |
| [Electron 浏览器 Host](../../../electron/browser/browser-host.ts) 管理原生 `WebContentsView`、标签生命周期和独立持久分区 | 将 Host 从私有 IPC `WeakMap` 提升为主进程受管服务，接入 `DesktopEndpointHost`、Gateway 切换/重启与锁屏撤销；在同一个 Host 上执行受控动作，并补齐 OAuth 弹窗（保留 `window.opener`）与 UA 兼容 |
| [DesktopEndpointHost](../../../electron/computer/desktop-host.ts) 注册原生设备身份并维护已认证的 Realtime 连接 | 增加本地内置标签专用的能力声明和调用，连接断开、Gateway 切换或子进程重启时撤销授权 |
| [Browser Use 工具](../../../src/agent/tools/browser/tool/browser-use-tool.ts)、[BrowserRuntime](../../../src/browser/runtime/browser-runtime.ts) 和[动作合约](../../../packages/browser-control-contract/src/index.ts) | 复用工具入口与结构化动作；参照 [RemoteDeviceBrowserRuntime](../../../src/browser/remote/device-runtime.ts) 按运行隔离实例化专用 `EmbeddedTabBrowserRuntime`，并将 DOM 观察与脱敏脚本抽到共享契约包 |
| [Chrome 标签绑定](../../../src/gateway/hono/routes/browser.ts) 依赖 Chrome 设备身份及数字 tab/window ID | 内置标签使用独立的运行时授权记录，点对点绑定 Electron 主进程生成的标签 ID |
| [远程桌面 Browser 驱动](../../../src/browser/remote/device-driver.ts) 面向配对设备的独立执行授权 | 首版沿用 endpoint 基础设施，保留这条远程执行链路的既有授权和路由，不混用远程 `executionAuthority` |
| [浏览器人工接管](../../../src/browser/assistance.ts) 已支持任务等待和恢复，并会生成续跑输入 | 统一 Agent `request_user` 与用户主动点击「我来操作」的暂停态；恢复时走独立的签名授权续跑入口，创建新工具会话并强制重新观察，不再向续跑提示词硬编码旧 `sessionId` |

## 3. 用户体验与目标选择

1. 用户在右侧浏览器打开目标页并登录（包括同分区受控 OAuth 弹窗登录与扫码登录）。
2. 点击工具栏「交给 Agent」，确认域名、当前对话和权限。默认选「允许操作」，用户可以改为「只读」。确认由桌面原生界面承载，显示来自主进程当前标签的真实域名。首版采取每轮任务显式确认的安全权衡，待试用稳定后再评估同对话同站点的多轮复用。
3. 聊天输入框出现「使用右侧标签」标记。若当前为未落库的新对话，先通过会话 `materialize` 获取真实会话标识后再完成授权。用户发送任务时提交这次授权，Agent 开始操作同一页。用户切到其他标签或折叠右侧面板时，本轮目标仍绑定原标签，并暂停访问；普通切到其他桌面应用（主窗口失焦但未最小化/隐藏）不中断运行。
4. 用户可点击「我来操作」挂起当前 Agent 运行，手动完成登录、验证码或提交，再点「继续交给 Agent」触发新的签名授权并续跑。如已跨站或切换账号，重新确认当前目标。点击「停止授权」立即撤销本轮访问，标签和页面保留。
5. 运行结束时释放权限。用户下次可以复用网站登录态，并按需重新授权 Agent。

未连接桌面端点、当前连接到外部复用的本地 Gateway（`reuse` 模式），或全局 `browser.enabled` / 当前 Agent 工具策略禁用 `browser_use` 时，工具栏直接说明具体不可用原因，避免授权后才失败。授权之后出现断线、失效或策略拒绝，运行返回具体原因，用户可以重连和重新授权。**本轮已有明确内置目标时，失败就停在该目标**。切换到 Chrome 由用户显式选择，避免 Agent 在另一个账号或页面上继续操作。

## 4. 阶段一 · 授权、路由和执行

### 4.1 一条可完成的调用链

```mermaid
sequenceDiagram
    actor U as 用户
    participant W as 桌面聊天界面
    participant E as Electron 主进程
    participant G as 本地 Gateway
    participant T as 右侧原生标签
    U->>W: 交给 Agent
    W->>E: 申请本标签的只读或操作权限
    E->>U: 原生确认站点、对话和权限
    E->>G: 发布签名授权并等待确认
    E-->>W: 返回不透明授权 ID
    U->>W: 发送任务
    W->>G: 提交输入及授权 ID
    G->>E: 发送与本轮运行绑定的结构化动作
    E->>T: 核验目标、权限和页面版本后执行
    E-->>G: 返回当前页面的受限观察或操作回执
    U->>E: 接管或停止
    E-->>G: 撤销控制并通知运行
```

### 4.2 原生授权与运行绑定

- **主进程是真实标签和控制权限的来源。** 将 [EmbeddedBrowserHost](../../../electron/browser/browser-host.ts) 从私有 IPC `WeakMap` 提升为主进程受管服务，统一对接 `DesktopEndpointHost`、[Gateway 协调器](../../../electron/ipc/gateway-ipc.ts)、主窗口重载（`did-start-navigation` 触发 `dispose()`）及 `powerMonitor` 锁屏事件。复用 [可信主窗口及主 frame 校验](../../../electron/ipc/trusted-renderer.ts)。渲染层只能提交标签 ID、会话 ID 和请求模式。站点来源、窗口、浏览器配置、文档代次和选中 Gateway 从主进程读取。打开原生确认前和用户确认后各校验一次。若期间页面、窗口、会话或 Gateway 改变，丢弃这次授权。
- **Gateway 核验并镜像授权。** 复用 [桌面能力签名发布机制](../../../electron/computer/desktop-host.ts)，为内置浏览器发布声明、创建和撤销授权。在现有浏览器 route bundle 增加 `POST /api/browser/embedded/grants`、`DELETE /api/browser/embedded/grants/:grantId` 与续跑入口 `POST /api/browser/embedded/assistance/:conversationId/resume`，由已连接的 Electron 主进程发起。Gateway 校验本机启动绑定、已注册桌面公钥、签名、当前 Realtime 连接实例、有效期、对话权限，并前置校验全局 `browser.enabled` 与当前对话 Agent 的 `browser_use` 工具准入（被禁用时在创建授权即拒绝）。主进程在[启动本地 Gateway 子进程](../../../electron/gateway-process.ts)时建立本次启动专用的进程间凭据（不经命令行参数传递），用于把签名桌面端点绑定到这次启动；该凭据只在主进程和 Gateway 认证层使用。主进程同时核验当前选中的 Gateway 仍是该子进程。若处于 `startupMode === 'reuse'`（复用了外部已启动的本地 Gateway），首版按无启动凭据处理并 fail-closed 提示；若 [gateway-process.ts](../../../electron/gateway-process.ts) 的 `recoverGateway()` 自动拉起新子进程，必须同步轮换凭据、撤销旧授权并通知 `DesktopEndpointHost` 重连绑定。loopback 地址和普通 Gateway 登录态只参与基础认证。
- **待使用授权与当前运行。** 最小授权记录含 `grantId`、`gatewayId`、桌面 `principalId`、`endpointId`、`connectionInstanceId`、`conversationId`、`transcriptId`、原生标签 ID、起始文档代次、确切 `origin`、模式、`epoch`、到期时间。浏览器配置 ID 仅由主进程管理。若用户在新对话首轮授权，桌面端先通过 [sessionMaterializeCommandSchema](../../../packages/gateway-contract/src/session-input-command.ts)（扩展 `purpose: 'embedded_browser'`）落库会话并拿到真实 `conversationId` / `transcriptId`，再签发授权。Gateway 在主输入链路 [session-command-handler.ts](../../../src/gateway/hono/routes/session-command-handler.ts) / [session-command-service.ts](../../../src/gateway/service/session-command-service.ts)、兼容入口 [session-input-handler.ts](../../../src/gateway/hono/routes/session-input-handler.ts) 及 [统一输入合约](../../../packages/gateway-contract/src/session-input-command.ts) 接收可选 `browserGrantId`，并在统一提交层按入口身份、会话、活跃 transcript 及已确认授权校验。复用 Electron 聊天已有的[原生端点声明](../../../web/src/features/endpoint-tools/endpoint-tool-bridge.tsx)，确认输入来自同一桌面连接。界面里的 ID 只是查找引用。
- **输入与运行幂等。** 首次提交把授权预留给该 `clientMessageId`，相同输入重试读取同一个结果，其他输入无法抢占；真正开跑时再绑定唯一 `runId`。**显式拒绝在 `delivery: 'steer'`、历史轮次替换（`replaceLatestSessionTurn`）以及当前会话已有活跃运行（返回 409 busy）时携带 `browserGrantId`**，防止授权串入旧 run 或在队列中悬空继承。停止后重试、历史编辑、自动重试及应用重启均不能继承授权。授权保存在主进程与 Gateway 内存，持久队列最多记录「本输入要求内置标签」这一目标约束。内存状态丢失后，恢复的任务显示目标已失效。对无效授权返回可操作的错误，保留消息草稿。
- **运行时路由。** 在 [Agent 工具工厂](../../../src/agent/tools/factory.ts) 加入显式 `embedded_tab` 目标，参照 [RemoteDeviceBrowserRuntime](../../../src/browser/remote/device-runtime.ts) 按本轮运行独立实例化 `EmbeddedTabBrowserRuntime` 与 `EmbeddedTabBrowserDriver`，**不复用全局共享的 `this.browserRuntime` 单例**。存在此目标的运行固定使用该独立运行时，覆盖模型输入中的目标字段和默认会话解析；没有此目标时继续走现有选定设备或共享驱动。只为验证成功的本轮内置目标跳过 Chrome 扩展就绪检查和安装引导。
- **传输。** 在已认证的桌面连接上增加内置标签专用的私有工具描述及能力版本。Gateway 只通过 `browser_use` 的内置驱动访问，按现有模式同步登记到 [endpoint-tools 策略](../../../src/endpoint-tools/policy.ts)、工具关键字表，并在 [endpoint-provider.ts](../../../src/agent/external-tools/endpoint-provider.ts) 显式过滤，确保不暴露给通用 `device_use`；同时在 [invocation-service.ts](../../../src/endpoint-tools/invocation-service.ts) 与远程 `REMOTE_BROWSER_CONTROL_TOOL` 区分开，不复用远程 `executionAuthority` 校验。动作套封含本轮运行、授权、代次、动作 ID 和结构化参数。主进程在排队、派发前及接收结果后校验同一份目标和权限。签名授权和私有工具均按能力协商启用，旧 Gateway 的 UI 不展示入口。

### 4.3 页面动作与数据边界

| 能力 | 首版处理 |
| --- | --- |
| 观察 | 将当前分散在扩展内的 DOM 观察与脱敏逻辑抽到 `packages/browser-control-contract` 作为单一来源，打包为固定脚本在指定主 frame 的隔离世界提取有限的可见语义节点（支持主 frame 与 open Shadow DOM）。限制节点数与文本长度，隐去密码、验证码、支付字段、隐藏字段，以及 `observation.url` 和每个 `node.href` 中的敏感查询/哈希参数。网页内容始终作为不可信数据处理。目标位于不支持的跨域 iframe 时返回 `UNSUPPORTED_PAGE` 并提示人工接管。 |
| 动作 | 采用**「隔离世界只读定位与可见性/遮挡校验（`elementFromPoint`、滚动入视口）+ 主进程 `webContents.sendInputEvent` / `webContents.insertText` 派发可信原生输入（`isTrusted: true`，含 DPI/Zoom 坐标换算）」**，在不挂载 `webContents.debugger`（CDP）的前提下兼容现代 SPA 与 `contenteditable` 编辑器。动作集合与 [BrowserUseSchema](../../../src/agent/tools/browser/tool/schemas.ts) 对齐：操作模式开放 `observe`、同源 `navigate`、`click`、`fill`、`select`、`press`、`scroll`、`wait`、`sequence`（逐步校验授权与代次）、`request_user`、`close`；**只读模式开放 `observe`、`scroll`（仅滚动不触发点击输入）、`wait`、`close`**，确保能阅读首屏以下内容；`tabs`（新建/切换/关闭）与 `upload` 在内置模式下禁用，`visual` 请求优雅降级为纯语义观察而不报错。 |
| 高影响动作 | 扩展 [browser-policy.ts](../../../src/browser/policy/browser-policy.ts) 的风险分类规则（补齐中英文提交/确认/下单/转账/审批/合并/回复/删除/发布及表单 `submit` 判定），由 Gateway 和主进程取更严格的限制并由内置驱动独立强制执行，即使共享 Browser 策略允许高影响动作。命中策略拦截时返回明确的引导错误（如 `POLICY_REQUIRES_USER`）提示模型调用 `request_user`，把支付、删除、发布、提交敏感信息等交给用户在当前页完成。页面行为的风险判断不构成网站侧事务保证。 |
| 传输 | 首版只做语义观察。使用当前原生标签展示过程，省去画面采集和转发。任意脚本、通用调试器（CDP）、认证 Cookie、浏览器存储、上传和受保护表单操作不进入动作合约。 |
| 结束 | `browser_use.close` 释放本轮授权。用户原生标签是否关闭由用户的标签操作决定。 |

观察只进入发起任务的工具结果，普通聊天的数据留存规则仍然适用，授权界面需说明 Agent 会看到所需的页面内容。由于内置标签使用独立的 `EmbeddedTabBrowserRuntime`，其事件发布天然与公共 [BrowserRuntime](../../../src/browser/runtime/browser-runtime.ts) 隔离：通用活动事件、预览索引、日志和诊断仅保留动作类型、状态、耗时及必要的非敏感站点标识，绝不随事件广播原始页面观察或节点文本。

人机交接期间冻结观察和动作，并丢弃迟到结果。主进程执行固定的脚本入口，只接收通过类型和大小校验的参数。Electron 的隔离执行与原生输入 API 是宿主实现细节，页面或模型均无调用入口。[Electron WebContents](https://www.electronjs.org/docs/latest/api/web-contents)

### 4.4 生命周期、导航与竞态

| 事件 | 结果 |
| --- | --- |
| 同源重新加载、导航或 SPA 路由变化 | 导航过程中暂停动作。提交后更新文档代次或页面修订号，旧引用失效，本轮先重新观察再继续。 |
| Agent 导航遇到跨源跳转或弹窗 | 暂停并交给用户。仅对主框架（`isMainFrame === true`）阻止代理控制的跨源跳转，避免子 iframe 广告/统计/SSO 重定向误杀；拦截后挂起并提示用户选择「切换目标并重新授权」或「手动操作」。新标签没有控制授权。 |
| 用户手动跨源导航或更换浏览器配置 | 旧授权失效。回到原站点也需要用户重新授权。 |
| 用户接管、窗口最小化/隐藏、标签不可见或屏幕锁定 | 停止新动作和读取（普通切换到其他桌面应用导致的主窗口失焦不中断运行；对右侧面板瞬态 0×0 布局重排做短防抖以避免误撤销）。主动接管转入统一人工接管等待态，恢复需按「继续交给 Agent」签发新授权并刷新观察。 |
| 标签关闭、崩溃、主窗口重载、会话重置、Gateway 切换/重启或失联 | 主进程立即禁止新操作，Gateway 停止当前目标。断联无法通知对端时由短租约兜底。 |
| 动作已发出，随后收到停止、超时或断线 | 区分未派发、已完成、结果待确认。结果待确认的写动作在回执中标记 `businessOutcome: 'unknown'` 并明确禁止模型自动重试，由用户先检查当前页或重新观察确认。 |

主进程在同一标签上一次只执行一个动作，显式接管按键在可信宿主界面处理，无需等 Gateway 回复。Gateway 同样取消待处理调用。授权有效期初值为待用 2 分钟、本轮上限 15 分钟，活跃租约每 3 秒经既有 Realtime 通道续期、10 秒失联兜底（不产生高频 HTTP 或落盘写入），作为试运行参数。撤销使 `epoch` 前进，旧连接和已排队消息无法恢复控制。主进程需要将这些入口接到标签生命周期、窗口可见性/最小化状态、选中 Gateway 变化、`recoverGateway` 重启、主窗口重载和 Realtime 断连，而不是仅依赖网页的导航事件。

同源是指协议、主机和端口均匹配。Gateway 浏览器 URL 策略继续生效，主进程也检查程序化导航入口、**主框架（`isMainFrame === true`）**发起的导航和重定向（同步补齐 [browser-host.ts](../../../electron/browser/browser-host.ts) 中 `will-redirect` 的主框架判断）。在同源、用户手动浏览和控制权撤销之间保持明确状态门槛。桌面端无法验证目标符合策略时，转人工操作。[Electron 导航事件](https://www.electronjs.org/docs/latest/api/web-contents#navigation-events)

同时需在阶段一补齐右侧内置浏览器的登录兼容性：在用户手动浏览阶段，对同分区受控弹窗（OAuth / SSO 登录流）保留 `window.opener` 并在登录完成后回收弹窗，同时清理默认 User-Agent 中的 `Electron` 标识，防止主流站点拦截首次登录。受控弹窗不继承任何 Agent 权限，Agent 运行期间触发的弹窗仍按上述跨源/弹窗规则暂停并转人工。

**统一 `request_user` 与用户主动「我来操作」的接管状态机**：两者均复用 [BrowserAssistance](../../../src/browser/assistance.ts) 的任务等待机制。当 Agent 调用 `request_user` 时（内置模式无 `liveHandle`，`url`/`title` 回退读取最近观察）或用户主动点击「我来操作」时，Gateway 挂起当前运行、释放旧运行权限并将等待态置为 `open`（保留原任务目标）。用户操作完毕点击「继续交给 Agent」后，经受信桌面原生确认签发新的 `browserGrantId`，通过专用入口 `POST /api/browser/embedded/assistance/:conversationId/resume` 将新授权绑定到续跑输入，而不是走现有托管浏览器的 `handback`。恢复时使用同一个真实标签和新的工具会话，续跑提示词不再硬编码旧 `sessionId`，而是指示模型直接调用无 `sessionId` 的 `observe` 读取最新状态。

## 5. 浏览器配置与登录态持久化

现在右侧浏览器已使用 `persist:` 分区，分区名由前端传入的 Gateway 身份派生。Electron 宿主的常规代理路径用上游凭据读取 Gateway 身份，通常归到稳定的 `${gatewayId}:gateway-owner`。其他 Gateway 登录路径可能返回带 `sessionId` 的身份，重新签发会改变分区键。阶段一要把**长期浏览器配置归属**从**短期认证和授权**中分离。[当前分区](../../../electron/browser/browser-host.ts) · [桌面代理](../../../electron/gateway/desktop-transport.ts) · [Gateway 浏览器身份](../../../src/gateway/hono/routes/browser-session.ts) · [Electron Session](https://www.electronjs.org/docs/latest/api/session)

- 主进程直接从已验证的本地 Gateway 兼容性接口（`/api/endpoint-tools/compatibility` 的 `gatewayId`）读取并缓存稳定身份，在该 OS 用户的应用数据目录维护浏览器配置映射，确保 Realtime 短暂重连时仍可正常打开标签。站点内容、渲染层或临时 Gateway 会话不能指定任意分区。
- 升级时，主进程依据本地已验证的 `gatewayId` 确定性推算历史本地分区名（`persist:xopc-browser-<sha256>`）并核对磁盘分区目录；能核验归属的情况下直接登记并沿用已有数据，来源不明确时创建独立配置、原地保留已有数据。避免混合不同 Gateway、系统用户或浏览器配置的数据。
- 网站退出、站点过期和用户清除数据会结束相应登录。Agent 控制权到期或撤销只释放任务权限。清除本地登录数据前，停止正在观察或操作该站点的 Agent，并取消相关迁移。
- 右侧新标签和应用重启应复用有效网站会话。阶段一发布前验证 Gateway 认证更新后的行为。远程 Gateway 的稳定账户归属单独验证后再开放。

## 6. 阶段二 · 复用外部浏览器登录

### 6.1 按站点会话交接（一方、合作站点与企业 IdP）

绝大多数第三方 SaaS 站点不提供跨浏览器建立第一方网页 Cookie 会话的外部接口，常规 OAuth 也仅签发 API 令牌。因此本能力明确定位为**一方站点、合作站点及支持受控交接的企业 IdP**；通用第三方站点的首次登录减摩擦，优先由阶段一的 OAuth 弹窗登录兼容、持久化分区以及后续系统密码/Passkey 能力覆盖。

在支持会话交接的站点工具栏显示「使用已有登录」。用户点击后，xopc 打开系统浏览器中的站点确认页。站点从外部浏览器的现有会话识别账号，用户在站点确认后，**由站点在右侧浏览器第一方页面建立一个新的网页会话**。最终以右侧页面确认的账号和登录状态作为成功依据。

- 交接以短时、一次性事务绑定目标网页、目标浏览器配置和本次会话。站点在消费时检查事务与目标，完成后回到原标签的干净页面。采用 OAuth 的集成走外部浏览器授权和 PKCE。通用 OAuth 访问授权本身不足以建立任意站点的网页会话。[RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)
- 主进程管理事务并限制最后落地的站点。取消、超时、账号不符或站点拒绝时，保留原网页和已有会话，按站点提示重试或正常登录。确认切换账号前，暂停同配置中受影响标签的控制权。
- 迁移期间暂停 Agent。迁移成功只意味着右侧站点已登录，下一轮操作仍由用户授权。登录事务不会出现在 Agent 上下文、聊天记录或 Gateway 广播里。

先用一方测试站点完成实测，再选一个有真实需求、能提供交接能力的一方或企业站点试点。以「用户无需再次输密码且仍在右侧」为试点体验目标，站点可以照常要求验证。

### 6.2 通用浏览器导入的发布条件

Codex 的安装包和产品设置证明 Electron 桌面应用可以额外提供浏览器数据迁移。xopc 目前未确认可接入的通用迁移组件。Chrome 文档所列的常规用户数据导出也不包含可用于本功能的活跃网站会话。[Codex 浏览器说明](https://learn.chatgpt.com/docs/browser) · [Chrome 数据导出](https://support.google.com/chrome/answer/10248834)

如果后续获得厂商或系统支持的迁移能力，接入点是上面同一个本地浏览器配置。来源选择、迁移范围与确认都在桌面端完成，集成返回范围和每个站点的结果。按站点处理冲突与部分成功。遇到已有账号时先确认，失败或取消的站点保留原有状态。用隔离的测试配置核对跨站覆盖率、现有账号冲突、设备绑定会话和安全策略限制，再决定是否对用户开放批量导入。阶段二的站点交接无需等通用导入评估结束。

## 7. 实施切分与发布门槛

| 工作包 | 交付物与门槛 |
| --- | --- |
| 1 · 同页能力与登录兼容验证 | 在真实 Electron 与测试站点上证明「隔离世界观察 + `sendInputEvent`/`insertText` 原生输入」作用于正在显示的 `WebContentsView`（含 `contenteditable` 与 open Shadow DOM）。抽取共享 DOM 观察与 URL/`href` 脱敏脚本到 `packages/browser-control-contract`。补齐同分区受控 OAuth 弹窗（保留 `window.opener`）与 UA 兼容，并实现基于 `gatewayId` 的确定性分区升级兼容。 |
| 2 · 授权、路由与统一接管 | 将 `EmbeddedBrowserHost` 提升为主进程受管服务；接入启动凭据、`reuse` fail-closed、`recoverGateway` 凭据轮换；在 `session-command-handler` 与 `session-input-handler` 接入授权绑定（支持新对话 `materialize`，拒绝 `steer`/替换/并发 busy）；实例化独立 `EmbeddedTabBrowserRuntime`、扩展高影响动作策略并完成私有工具过滤；打通统一 `BrowserAssistance` 挂起与签名续跑入口。 |
| 3 · 人机交接和桌面试用 | 上线工具栏确认、状态、观察提示、跨源确认提示、人工接管与继续。证明主窗口普通失焦不中断，而标签不可见、窗口最小化/隐藏或锁屏正确暂停。通过开发包及当前支持的桌面安装包验证，稳定后调整首次使用引导。 |
| 4 · 按站点交接试点 | 用已在外部浏览器登录的测试账号跑通一方/企业测试站点的首次打开右侧即登录、应用重启和账号冲突。一个真实站点通过后才对其显示入口。通用能力另按支持范围发布。 |

### 验收场景

1. **同页与登录。** 本地测试站点及典型 OAuth 弹窗登录流先在右侧完成登录。安装有扩展但断开连接时，用户在已有对话与未落库新对话中均可授权，Agent 通过只读模式滚动读取页面，并在操作模式下完成可逆点击、表单与 `contenteditable` 输入。服务端和原生 Host 均证明作用的是同一个标签、文档和站点会话。
2. **隔离与入口约束。** 另一个标签、窗口、会话、Agent、Gateway 或设备拿到同一引用时无法使用。请求经过远程代理、普通 Web 页面、外部复用本地 Gateway（`reuse` 模式）或不同 Realtime 连接时均无法建立授权。`steer`、历史替换、会话正忙时带 `browserGrantId` 均被拒绝；私有桌面工具不出现在通用 `device_use` 中；过期、重复、伪造、旧连接和旧代次消息均无动作。关闭本轮后用户能继续手动浏览。
3. **停止与边界。** 用户点「我来操作」或 Agent 调 `request_user` 后均无新动作或观察泄漏，且可通过新签名授权续跑；主窗口普通失焦不中断，标签隐藏、窗口最小化、锁屏、主窗口重载、子进程恢复与断线均正确停止；子 iframe 跨源重定向不误杀主框架授权；跨源主框架跳转和命中高影响策略时引导用户确认或接管；写动作结果待确认时标记 `unknown` 且模型不自动重试。试运行目标为正常连接时本地停止到阻止新动作 P95 ≤ 1 秒。
4. **兼容。** Chrome 扩展、Playwright、CDP、远程和配对设备的已有路线仍通过回归。新鉴权路由同步 [lazy matcher](../../../src/gateway/hono/routes/lazy-bundles.ts) 和对应正反例，在运行中的 Gateway 验证真实鉴权路径。复用 [Electron 浏览器测试](../../../electron/browser/__tests__/browser-host.test.ts)、[BrowserRuntime 测试](../../../src/browser/__tests__/browser-runtime.test.ts) 和 [Electron 浏览器 E2E 夹具](../../../scripts/browser-e2e-electron.mjs)。
5. **持久化与迁移。** 新标签、重启、Gateway 认证更新及已有本地分区升级后复用有效会话，其他 Gateway 配置保持隔离。阶段二用合成测试账号覆盖成功、取消、超时、重复确认、来源账号错误、已登录账号冲突和站点要求二次认证。
6. **结果与诊断。** 记录授权完成率、已授权动作延迟、撤销延迟、续跑成功率和按错误码的失败率。迁移单独统计「右侧确实已登录」的比例。诊断通过结构化事件核对没有凭据、表单值或页面原文泄漏。

阶段一可独立发布，判断条件是桌面用户无需连接扩展就能在右侧完成登录并授权、控制、接管同一个已登录标签页。阶段二以可验收的一方/合作站点覆盖范围滚动发布。
