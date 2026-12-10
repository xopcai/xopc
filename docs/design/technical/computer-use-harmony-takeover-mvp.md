# 鸿蒙通过 xopc Link 接管 Electron Computer Use

2026-12-09 · MVP 技术方案

媒体性能取舍和真机测量口径见 [低延迟远程桌面调研](./low-latency-remote-desktop-research.md)。

## 1. 用户流程与验收边界

鸿蒙手机和桌面已通过 xopc Link 配对。Agent 正在执行 Computer Use，用户在同一聊天中点击「接管当前窗口」，等待 Agent 停在可确认的动作边界。Electron 释放 Agent 的输入权限后，手机看到这个窗口的实时画面，可以点击、滚动、拖动和输入文字。用户点击「交还并继续」，手机立即交出输入权限，Electron 确认释放，Agent 重新观察同一个窗口并继续原任务。

首轮以 **鸿蒙真机 + 签名的 macOS Electron + Electron 所用本地 Gateway** 为交付矩阵。一台手机、一个任务、一个原生窗口。使用文本编辑器或业务表单夹具验证完整闭环。首版支持任务期间的人工协助，控制范围限于已批准的窗口。整屏、跨窗口操作、远程解锁、剪贴板同步、文件传输、音频和后台无人值守接管留给后续版本。

**本机授权**采用一次性批准。用户可在发起后于 Electron 批准，也可在离开电脑前，从当前 Computer Use 卡片为一台已配对手机开启「允许接管本次任务」。预授权绑定当次任务和窗口、有效 10 分钟并只能消费一次。Electron 保持当前 Computer Use 对本机可见、未锁屏的约束。窗口变化、聊天重置、退出或撤销设备会使预授权失效。

## 2. 可复用的现有能力

| 模块 | 仓库现状与复用方式 |
| --- | --- |
| 鸿蒙接入 | [GatewaySession](../../../apps/mobile-harmony/entry/src/main/ets/service/gatewaySession.ets)、[xopc Link N-API](../../../apps/mobile-harmony/entry/src/main/ets/service/xopcLinkNative.ets) 和 [RealtimeClient](../../../apps/mobile-harmony/entry/src/main/ets/service/realtimeClient.ets) 已处理配对、签名请求、本地代理和实时连接。沿用这条连接传状态与定向信令。 |
| 鸿蒙播放 | [BrowserLiveWebSurface](../../../apps/mobile-harmony/entry/src/main/ets/view/BrowserLiveWebSurface.ets) 已用 ArkWeb 本地资源与 WebMessagePort 对接 [WebRTC 播放脚本](../../../apps/mobile-harmony/entry/src/main/resources/rawfile/managed-browser-rtc.js)。复用播放器的 SDP/ICE、H.264 优先和统计采集，接管使用独立的权限与 UI 状态。 |
| Electron 采集 | [DesktopHost](../../../electron/computer/desktop-host.ts) 组合了 Broker、原生驱动和预览。[preview-capture](../../../electron/computer/preview-capture.ts) 已按原生窗口 ID 精确选源、隔离采集和定期验证。复用源选择、权限和私有 renderer 生命周期。在 renderer 内把视频轨交给 WebRTC。现有本地 JPEG 预览继续服务聊天卡片。 |
| 原生输入 | [NativeHcuDriver](../../../electron/computer/native-hcu-driver.ts) 和 [macOS 驱动](../../../native/xopc-desktop-driver/crates/driver-macos/src/imp.rs) 已实现目标进程核验、焦点、坐标、键鼠和释放。增加受窗口和人工会话约束的入口，复用既有平台输入实现。 |
| Agent 挂起和续跑 | [Computer Runtime](../../../src/computer/runtime.ts) 与 [Agent turn 清理](../../../src/computer/agent-context.ts) 会在旧 run 退出时关闭驱动会话并清除旧观察。[浏览器协助](../../../src/browser/assistance.ts) 已提供持久化等待、去重入队和任务恢复范式。Computer Use 增加自己的等待原因和恢复校验。 |
| 媒体中继 | [现有 ICE/TURN 凭据](../../../src/realtime/browser-preview-ice.ts) 可抽取共用签发逻辑。[浏览器串流验收](../browser-live-view-phase-one-delivery-plan.md) 已覆盖本地 coturn 强制中继，鸿蒙远控需要单独做真机验收。 |

## 3. 连接与职责

```mermaid
flowchart LR
    Phone["鸿蒙 ArkUI · 接管与交还"]
    View["鸿蒙 ArkWeb · 播放与 DataChannel"]
    GW["本地 Gateway · 身份与续跑队列"]
    Agent["Computer Runtime · Agent 动作边界"]
    Host["Electron 主进程 · 窗口与控制权"]
    Media["私有 renderer · 窗口视频轨"]
    Driver["现有原生驱动 · 校验与输入"]

    Phone <-->|"现有 Realtime 经 xopc Link"| GW
    Phone <-->|"WebMessagePort"| View
    GW <-->|"已认证桌面端连接"| Host
    GW <-->|"挂起与内部续跑"| Agent
    Host <-->|"窄 IPC"| Media
    Host <-->|"本地驱动 RPC"| Driver
    Media <-->|"WebRTC 直连或 TURN"| View
```

- **Link**承载设备身份、接管请求、状态、续租、交还及 SDP/ICE。鸿蒙的控制面固定走已认证的 Link 路由。Link 自身仍可在 Iroh 直连和 Iroh 中继之间迁移。
- **WebRTC**承载视频与人工窗口操作。WebRTC 独立使用 ICE，能直连时直连，需要中继时走 TURN。Iroh relay 与 TURN 是两个不同的服务。公网可用性的发布验收包括强制 TURN。
- **Electron 主进程**是输入权限的最终裁决者。它独占目标窗口身份、控制权、代次和驱动释放状态。两个控制者均通过该进程的准入检查。**Gateway**是等待状态、任务续跑和权限关联的权威。手机显示 Gateway 状态，并在本地先停止发送已经失效的输入。

### 身份与权限

现有 HTTP 能从专用 Link ingress 取得经过验证的 Iroh peer ID，现有 WebSocket upgrade 将 P2P 和 FRP 都标为远程入口。接管上线前在 [Gateway server](../../../src/gateway/server.ts) 与 [Realtime runtime](../../../src/realtime/runtime.ts) 补独立的受信 P2P 标记。为接管能力的 Realtime 连接，在取票及 upgrade 时核对真实 ingress、同一个 Iroh peer ID 和设备的当前 peer 绑定。复用设备签名、一次性 ticket 和设备撤销。来自普通监听器的同名头视为无效，配对窗口中的临时 peer 无法申请接管。鸿蒙身份由登记设备和已认证连接推导，不能由帧内自报。

接管请求需命中原任务的会话访问权限、实际在执行的 Computer Use endpoint、桌面主进程本次授权，以及一个当前授权窗口。Gateway 将请求投递给该 endpoint 已验证的连接。MVP 的桌面端只开放 Electron 本地 Gateway 已注册且签名的 endpoint，桌面主进程命令经原有受信通道发出。SDP、ICE 只在绑定的两条连接之间转发，校验方向、长度、速率和状态。设备撤销、权限修订或连接代次变化令旧会话不可输入。

## 4. 控制权转移与 Agent 续跑

### 4.1 状态与不变量

Gateway 的一次接管生命周期为：

```text
requested → quiescing → suspended → connecting → controlling
          → releasing → resume_queued → resuming → completed

早期拒绝或过期 → declined / expired
挂起后的中断 → paused（等待用户显式继续或停止）
用户取消、会话重置 → cancelled
```

- 本机输入所有者只有 `agent`、`human` 或 `none`。切换经过 `none`，在同一个宿主输入队列串行提交。旧代次的输入以及已经排入队列但失效的输入，在原生注入前再次丢弃。
- 目标以桌面连接代次、应用 ID、进程身份和原生窗口 ID 固定，整套 native 标识只留在 Electron 内存。Gateway 持久记录不透明的目标证明引用。手机只得到显示名和几何版本。窗口关闭、进程重启、授权改变或窗口身份无法验证时关闭共享。
- 控制权交给手机前，旧 Agent run 必须进入 `suspended` 并结束其清理，原生释放必须确认。交还后，人工输入必须先封住、清空队列并确认驱动释放，然后才提交最多一次续跑。

### 4.2 成功路径

```mermaid
sequenceDiagram
    participant H as 鸿蒙
    participant G as Gateway
    participant A as Agent / Computer Runtime
    participant E as Electron / 原生驱动

    H->>G: request · 当前窗口
    G->>E: 请求本机批准或消费预授权
    E-->>G: 固定窗口，批准
    G->>A: 请求在动作边界挂起
    A->>E: 完成已发动作并确认回执，释放 Agent
    E-->>G: Agent 输入已释放
    A-->>G: 旧 run suspended，完成清理
    G->>E: 启动人工会话
    H->>G: SDP offer / ICE candidates
    G->>E: 转发给绑定的 Electron
    E->>G: SDP answer / ICE candidates
    G->>H: 转发给绑定的鸿蒙
    E-->>H: 视频首帧 + 就绪几何
    H->>G: 首帧已呈现，申请启用输入
    G->>E: 启用人工输入
    H->>E: DataChannel 窗口操作
    H->>G: return_and_resume
    G->>E: 关闭人工输入并释放
    E-->>G: 停止确认
    G->>A: 去重排入同一任务的续跑
    A->>E: 新控制代次，重新绑定原窗口并 observe
    A-->>H: 在原聊天继续原任务
```

**动作边界。** 请求获批时同时关闭 Agent 的新操作准入，在 Computer Runtime 的 `step`、`run`、`exec` 和 AX/原生调用路径检查挂起意图。尚未发送的提案丢弃。已经发出的动作或有界原生批次等明确回执后退出，记录已执行结果。执行中的程序结束于 RPC 安全点，保留已确认的收据摘要，丢弃旧程序和 checkpoint 指针。挂起检查还接入 [Agent 的工具前后钩子与 turn 结束](../../../src/agent/embedded/run-turn.ts)，阻止同一轮继续调用其他工具或生成任务已完成的结果。使用独立的 `computer_assistance_required` 停止原因，并在 Gateway 计入 `suspended`。普通「停止」仍走取消语义。

**驱动交接。** Electron 预先保留对原窗口的内存引用。Agent 的驱动会话完整退出后，人工会话用相同驱动二进制打开新的授权代次，严格重绑该引用，通过现有焦点与窗口命中校验。旧 turn 的 `close` 只处理旧会话；人工会话启动须等旧 turn cleanup 完成，避免晚到的 stop 关闭接管。超时或回执未知时进入明确的阻塞状态，待本机确认释放和目标后才允许下一次操作。

**续跑。** 同一 `conversationId`、`transcriptId` 和原始目标。任务型会话沿用原 `taskRunId`，历史保留旧 run，续跑用新的 `runId`。用户归还时先持久化返回意图，收到匹配释放回执后，在同一 SQLite 事务更新等待状态和插入内部输入。用 `computer-assistance:<handoffId>` 作幂等键，沿用 [SessionInputCoordinator](../../../src/gateway/service/session-input-coordinator.ts) 的系统内部输入方式，校验内部来源、等待记录、原目标与 transcript，保留原任务路由与上下文。复用现有 `session_inputs` 的 `message` 类型和 `DurableState` 命名空间 `computer.assistance`，因此 MVP 无需扩大 SQLite 枚举或迁移。隐藏内部续跑输入的聊天气泡，展示可读的接管状态。

输入队列在 claim 时读取等待状态。等待期间后续普通消息保留在队列中。归还后优先 claim 记录中的指定续跑输入，且在启动前再次核对任务修订、停止状态和 transcript。公开输入端点拒绝客户端使用内部续跑 ID 前缀，消费端还须复核内部来源及实际输入 ID。MVP 只对已纳入此队列、可查到原始输入的内嵌 Agent run 开放接管。

续跑内部输入带有经宿主验证的恢复绑定。在首个允许工具输入的阶段，先用新代次重新核验并打开原窗口，构建新的观察 ID 和原生几何，给 Agent 返回新观察。Agent 的下一步依据原目标和当前窗口状态决定。Broker 对绑定了交还恢复的会话强制观察门槛。无法重开同一窗口或观察失败时，把任务留在等待并显示原因。旧截图、元素引用、模型提案、程序步骤和人工输入字节均无需写入恢复记录。

## 5. v1 接口与客户端

### 5.1 Realtime 契约

在 [共享 Realtime 协议](../../../packages/realtime-protocol/src/index.ts) 加能力 `computer.takeover.v1` 和定向帧 `computer.takeover`。鸿蒙和 Electron 都完成能力协商时才展示入口。现有 Realtime 取票和 WS 足以承载首版。状态重连用同一连接上的 `status` 快照恢复。版本不同的客户端继续按现有能力协商工作。

| 消息 | 发送者 | 关键字段和行为 |
| --- | --- | --- |
| `status` / `request` | 鸿蒙 | `conversationId, requestId`，申请另带 `targetRevision`。状态响应仅面向有权读取这个聊天的设备。重复申请返回已有状态，不重复授权或挂起。 |
| `authorize` / `release_ack` / `target_invalid` | 已绑定 Electron | 内部帧含 `handoffId, hostEpoch, targetEpoch, operationId`。释放回执另含释放对象 `agent` 或 `human`、已撤销的 `controlEpoch` 和释放结论。挂起落库由 Agent runner 确认。 |
| `signal` | 已绑定双方 | `handoffId, mediaEpoch, signal`。当前阶段只允许鸿蒙发 offer、Electron 发 answer、双方发 candidate。上一代协商帧作废。 |
| `ready` / `renew` | 鸿蒙 | `handoffId, mediaEpoch`。`ready` 要求实际呈现首帧、几何有效且 DataChannel 已打开。`renew` 定期上报视频、应用前台和连接健康，Gateway 校验绑定后投递给宿主。开始接管须等待宿主确认。 |
| `return_and_resume` / `cancel` | 鸿蒙或受信 Electron UI | `handoffId, expectedVersion, requestId`。交还触发续跑，取消接管释放输入并保留等待。停止整个任务沿用现有停止入口。重复交还先查最近结果，返回同一 `resumeInputId`。 |
| `state` | Gateway 定向发送 | `handoffId, state, version, reasonCode?, expiresAt?, resumeInputId?`。设备和窗口展示信息按授权阶段最小化。迟到版本只用于诊断。 |

活跃能力令牌、SDP、TURN 临时凭据、媒体、原生句柄和键鼠内容仅在活动会话中存在。持久化 `handoffId`、任务身份、来源设备、目标引用、状态版本、释放结论和续跑输入 ID。使用 `controlEpoch` 废止输入，`mediaEpoch` 废止上一轮协商，`geometryRevision` 废止旧坐标。它们各自随对应状态变化推进。

### 5.2 人工输入与窗口几何

首版用一个可靠、有序的 `control` DataChannel。操作集合为点击、滚动、有界单次拖动、基本导航键和提交文本。手指拖动过程中由鸿蒙即时画本地手势反馈，松手后发送一次范围内的原生拖动。鸿蒙聚合连续滚动并限制发送缓冲。Electron 逐条产生已接受或已拒绝回执，确认仅表示该原生操作的分发结论。队列超预算或回执丢失时，提示用户看当前窗口状态，再决定下一步。首版避免跨网络维持按下状态。

输入包含 `handoffId, controlEpoch, geometryRevision, seq, action`。主进程检查当前租约、目标稳定性、递增序号、频率、队列上限、字段范围和焦点。原生入口复用平台校验并保证操作只落在已批准窗口。支持中文 IME 的已提交文本，通过现有文本输入能力提交给当前可编辑控件。首版允许普通应用内导航键，窗口焦点变化时先暂停输入。系统全局快捷键、口令控件、受保护系统 UI 和窗口外坐标沿用现有保护或明确拒绝。

几何映射由桌面负责生成，覆盖采集边界、窗口内容边界、Retina/DPI 和驱动坐标转换。鸿蒙按视频实际呈现矩形去除黑边后传归一化坐标。Electron 校验当前几何后才转换为原生点。窗口移动、缩放、DPI 变化时废止旧版本，等新画面和几何同步后接受点击。首版若无法可靠关联新几何和已呈现画面，暂停输入并重新建立这一代视频。窗口切换、弹出独立原生对话框和失焦的行为用真实夹具验证，仍只操作原授权对象。

### 5.3 Electron 与鸿蒙分工

- **Electron**在私有 sandboxed renderer 中建立视频发送端。沿用原有精确 `window:ID:0` 选源、能力专用 session 和上下文隔离。worker 只收本次媒体参数，像素不经过主进程。输入通过窄 MessagePort 进入主进程白名单，主进程和驱动各自按当前窗口能力做检查。关闭时清轨、清端口、清 ICE 连接和待输入。锁屏、休眠、授权失效和退出复用现有宿主取消信号。
- **鸿蒙**从当前聊天进入接管页。ArkUI 管按钮、状态、触控映射和文字输入，ArkWeb 只播放和承载 RTC 数据通道。沿用本地资源与 MessagePort。接管页校验实际页面身份，限制到打包资源并关闭外部导航。原生层保留 Link 认证和续租，后台、离开页面或切换网关时立即关闭本地输入。界面显示「等 Agent 暂停」「连接画面」「你正在操作」「已交还，Agent 正在重新观察」和可读失败原因。
- **媒体档位**先验证长边约 1600 像素、最高 30 fps，弱网时降至约 1280 像素、最高 15 fps。H.264 优先，按实际协商和真机基准确认能力。使用 RTC 统计记录实际 fps、RTT、丢帧、冻结和候选类型。优先保留小字可读。计划支持一次有界 ICE 重启，恢复期间暂停操作。链路持续不可用时显示失败并释放会话。

鸿蒙兼容性是实现前置验证项。针对仓库指定的 HarmonyOS 版本，在安装包及真实系统安全模式下确认 H.264 首帧、双向 DataChannel、直接路径、TURN 路径和首帧回调可用性。ArkWeb 安全盾模式会限制 DataChannel；发现受限时将入口标为不可用。若目标发行条件必须支持该模式，再评估 Link 上独立操作通道，保持相同授权和释放语义。 [华为 ArkWeb 安全盾说明](https://developer.huawei.com/consumer/en/doc/harmonyos-guides-V5/web-secure-shield-mode-V5) · [Electron 桌面采集](https://www.electronjs.org/docs/latest/api/desktop-capturer/) · [WebRTC ICE 重启](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/restartIce)

## 6. 异常、超时与恢复

初始参数按真机调整。桌面批准 30 秒。动作边界等待 10 秒，逾期拒绝新控制者，并区分未发出、已执行和回执未知。媒体连接预算 8 秒。活跃会话每 2 秒续租，宿主 6 秒内没收到有效续租就释放。人工会话最长 5 分钟，可显式提前归还。所有期限由宿主或 Gateway 时钟裁决。

| 事件 | 行为 |
| --- | --- |
| 用户取消、拒绝或超时 | 用等待记录版本裁决。申请撤销先于挂起提交时，撤销准入屏障，让原 run 继续。若挂起已提交或旧动作结果仍未知，则进入等待，用户可显式继续。 |
| 旧动作回执未知、释放超时、原窗口已变化 | 两端关闭输入，状态显示需要确认。无需重发输入。只有明确重新验证原窗口和释放结果后才能继续。 |
| 手机退后台、网络变化、画面冻结 | 手机立即停止发新动作。宿主在收到退出通知、视频停滞判定或租约到期时停止输入。Link 路径迁移期间可以尝试有界 ICE 恢复。若已丢失控制租约或连接代次改变，重新接管需要新的一次性授权。 |
| 电脑锁屏、休眠、窗口消失、设备撤销 | 本机立即停止视频和输入，清待执行动作，保留挂起状态。设备和会话仍有效时才可通过显式操作继续。 |
| 交还响应丢了 | 手机断开控件并查询状态。已经持久化的交还意图，在同代宿主确认释放后仍可完成。重复请求返回同一个续跑输入。 |
| Gateway 或 Electron 崩溃重启 | 启动时对账。人工许可、窗口引用、信令及 RTC 均随旧代次失效。已提交的续跑输入仍走正常去重和预检，原窗口无法验证时回到等待。仅有释放意图或释放结果未知时保持等待。 |
| 用户停止任务、重置聊天或更换目标 | 取消接管和续跑候选、撤销窗口访问，与原任务的停止/重置状态一起收敛。 |

异常掉线本身从不触发 Agent 自动续跑。自动续跑只来自明确的「交还并继续」或后续的显式继续，并要求宿主确认人工输入已经停止。若恢复旧 run 的动作结果不确定，新 run 只先观察并核对当前状态。

## 7. 实施顺序与发布验收

| 阶段 | 施工内容 | 完成所需证据 |
| --- | --- | --- |
| 0 · 双端传输探针 | 签名 Electron 精确采集夹具窗口。鸿蒙本地 ArkWeb 播放视频轨，通过现有 Link 信令验证直连、强制 TURN 和双向 DataChannel。 | 真实安装包和鸿蒙真机播放证据、候选对、首帧和冻结统计。 |
| 1 · 控制权与 Agent | 落地控制所有者和代次、动作边界挂起、原生释放、DurableState 等待、幂等续跑和 fresh observe 约束。先用本地确定性夹具验证。 | Agent 与人工从未同时注入。旧命令被拒绝，原任务继续一次，续跑首个动作前出现新观察。 |
| 2 · 鸿蒙接管 | 接入真实 Realtime 信令、当前聊天入口、接管页与基础触控/文字输入。绑定宿主一次性授权和媒体租约。 | 鸿蒙从 xopc Link 接管同一原生窗口，操作后交还。验证窗口变化、失焦、中文输入和挂起恢复。 |
| 3 · 真机与灰度 | 真实 Gateway 鉴权、带签名桌面安装包，分别测同 Wi‑Fi、蜂窝跨网和强制中继。默认关闭，按桌面与手机配对白名单启用。 | 通过下述功能、异常和性能验收。关闭开关立即撤销活动租约与预授权，已挂起任务保留显式继续入口。 |

### 功能与故障注入

- **真机主路径**：让 Agent 在真实任务中完成第一步，人工在鸿蒙填写夹具中需要的中文字段，交还后 Agent 读到新值，再执行剩余操作。通过原生可访问性或夹具状态独立验证结果。记录同一任务 ID、旧 run 的 `suspended`、人工动作、释放回执、唯一续跑输入和 fresh observe。补测用户提前在 Electron 授权后离开电脑的流程。
- **并发与身份**：在 `step`、`run`、`exec` 的已确认动作边界发起接管。覆盖重复 request/return、第二台手机争用、迟到输入、过期租约、失效几何、目标进程重启、同名替代窗口。打通实际 Gateway 的 Link ingress，验证从 FRP 或普通 HTTP 监听器进入的请求、伪造 peer ID、设备 A 的票用于设备 B、已撤销设备均无法获得会话。
- **异常恢复**：注入断网、丢释放回执、窗口失焦、宿主锁屏、应用退后台、Gateway 重启和用户停止任务。断线后从驱动侧确认无输入。对已持久化交还检查是否只产生一次续跑，未提交交还检查是否保留等待。
- **回归**：覆盖现有 Computer Use 原生观察、模型步进、聊天窗口 JPEG 预览、手动停止、Link 设备撤销及鸿蒙浏览器播放器。对接旧 Gateway、旧桌面和旧鸿蒙均按能力隐藏新入口。

### 性能与观测

| 指标 | 首轮验收目标，待实测 |
| --- | --- |
| 同 Wi‑Fi，宿主已释放到鸿蒙实际呈现首帧 | P95 ≤ 2 秒 |
| 同 Wi‑Fi，点击到画面呈现对应变化 | P95 ≤ 200 毫秒 |
| 蜂窝跨网，点击到画面反馈 | 直连和 TURN 分布分别报告。首轮直连 P95 ≤ 300 毫秒，TURN P95 ≤ 500 毫秒。 |
| 用户交还到宿主停止接受人工输入 | 在线路径 P95 ≤ 500 毫秒，完全断网由 6 秒租约兜底。 |
| 已释放确认至续跑开始 | Gateway 无阻塞时 P95 ≤ 1 秒。首个观察和后续模型耗时单列。 |

性能每种路径至少取 30 个样本，记录成功率、P50/P95、无画面时间和失败原因，区分 Link 选路与 WebRTC 候选对。用夹具视觉标记和高帧率录屏测点击到呈现，避免用跨设备未校时的时间戳直接相减。结构化日志使用 `handoffId` 关联授权、旧 run 释放、首帧、人工释放、续跑入队和新观察。记录原因码、计数和耗时，屏幕内容、文本、按键、令牌、SDP 和 ICE 地址无需进入日志。灰度阻断条件为任何双写、越权、重复续跑或旧动作重放，以及目标窗口和可操作画面无法可靠对齐。

### 2026-12-10 实施记录

- 已接通 `computer.takeover.v1`。鸿蒙设备的取票和 WebSocket 必须经过绑定到该设备的同一 xopc Link peer。macOS Electron 仅在本地注册桌面端上批准接管，锁定当前 `planner: "agent"` 的原生窗口。鸿蒙复用 ArkWeb 播放器，等待首帧呈现和 DataChannel 打开后，由桌面端激活输入。
- 当前输入范围为左键单击。桌面驱动核对应用、进程、原生窗口、几何、前台焦点和点位命中。手机每 2 秒续租，桌面输入租约 12 秒。交还先停止媒体和人工输入，经驱动确认后才插入唯一续跑输入。续跑绑定原窗口，强制进行一次新的原生观察。
- 真机上的固定 DoH 解析器无法解析 Link 发现服务，代理返回 502，配对界面显示 `NO_VERIFIED_ROUTE`。鸿蒙现在优先经系统解析器查找 Link 发现和中继主机。修复后，真机经 Link 访问隔离 Gateway 的 `/api/health` 返回 200，环回代理守卫和未配对的业务路由校验均返回 403，正式 App 随后完成配对并建立认证 WebSocket。
- 签名版以原生夹具窗口实测。鸿蒙 ArkWeb 的媒体直连选中 `host ↔ prflx`，强制 TURN 选中 `relay ↔ relay`。交还触发新一轮 Agent 执行，Agent 按原进程与窗口重新观察，读到了点击后更新的夹具状态。macOS 驱动用 PID 激活目标，窗口命中时识别系统光标绘制层，并通过辅助功能核实透明 Dock 区域的实际命中。桌面默认构建生成打包器优先选择的主机目标产物。
- 独立媒体探针记录了签名 Electron 到鸿蒙真机系统浏览器的 LAN 和强制 TURN 60 次样本。该测量使用测试窗口和 USB 转发信令。 [探针复测说明](../../../scripts/computer-takeover-media/README.md)

正式 App 产品链路验收使用 HBN-AL00、HarmonyOS API 26、Developer ID 签名的 Electron 45、软件 H.264 和同一局域网内的 coturn。信令经认证的 xopc Link。首帧与 DataChannel 从鸿蒙端开始 WebRTC 协商计时。点击延迟使用同一手机时钟，从可信点击进入 ArkWeb 到视频帧回调检测到夹具颜色变化。

| 媒体路径 | 首帧 | DataChannel | 点击成功 | 点击到画面变化 P50 | P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| LAN 直连 | 298.9 ms | 106.1 ms | 30/30 | 117.4 ms | 144.3 ms |
| 强制 TURN | 350.6 ms | 265.8 ms | 30/30 | 126.4 ms | 173.2 ms |

两轮分别以 320 × 252 和 480 × 378 像素呈现首帧。数据反映本次局域网运行，公网 TURN 和默认硬件编码的时延仍待测量。

### iOS 与 Android 接入

- 两端从当前聊天的「接管电脑窗口」进入。Gateway 对三端执行同一套校验，包括配对设备身份、实际 xopc Link 入口、会话读取及执行权限与前台状态。桌面仍需逐次批准，接管目标仍为 Computer Use 当前绑定的原生窗口。
- iOS 使用 WKWebView，Android 使用 WebView，两端复用同一份本地 WebRTC 播放器。实际呈现首帧、DataChannel 打开且 Electron 激活输入后，点击才会发往桌面。交还立即关闭手机输入，Electron 确认释放后由 Gateway 在原聊天中启动续跑，Agent 重新绑定并观察同一窗口。
- Android 调试包和单元测试、iOS 模拟器和设备架构构建、Gateway 与 Electron 接管回归均通过。两端模拟器已从 App 完成 xopc Link 配对。移动端接管媒体、点击和交还的端到端结果仍待验收。
- iOS 与 Android 真机验收待设备可用后执行。各端用签名 Electron 分别跑 WebRTC 直连和强制 TURN，从手机开始协商记录首帧及 DataChannel 就绪时间。按实际选中的 ICE 候选对分组，每组至少测 30 次可信点击到夹具画面变化的时间，记录成功率、P50 和 P95。每轮记录释放确认、唯一的续跑输入和 Agent 在同一窗口上的新观察。
