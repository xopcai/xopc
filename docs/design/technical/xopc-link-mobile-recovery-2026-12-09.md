# xopc Link 移动端连接恢复调查

2026-12-09 · 代码基线 `4b8375755`

## 建议

保留 Iroh 作为 xopc Link 主传输。让同一 QUIC 会话在直连和加密中继之间迁移。同时让移动端在网络变化、前台恢复或请求失去进展时，能快速使用另一条已配置、已验明身份的到同一网关的路径。两者分别解决传输路径丢失和整个传输连接失效的问题。

优先交付两项用户可感知的改进。第一，打开应用立即显示缓存，第一条可用路径负责交互，短暂恢复时保持内容和输入状态。第二，已经建立的聊天流和客户端订阅在连接替换后按游标继续。不要用直连率衡量这两项体验。对可用性而言，中继成功和直连成功都算成功。

如果桌面进程停止、机器休眠或家里断网，两种中继都无法完成实时请求。缓存、草稿和出站队列可以降低影响。若产品要求这时也能在线处理任务，需要具备任务执行能力的常驻网关。

## 当前行为与故障放大点

| 环节 | 代码事实 | 对体验的影响 |
|---|---|---|
| Iroh 传输 | Cargo 锁定 Iroh 与 noq 1.6.0。Iroh 支持直连与中继之间迁移。Rust 为每台网关保留一个 loopback 代理及 QUIC 连接，冷启动 `ensure_peer_proxy` 先等远端握手，再绑定代理。 | 冷启动路由解析包含远端握手。进入首页时多项功能可能一起等待建连。 |
| 旧连接复用 | Rust 只根据 `close_reason()` 复用缓存连接。在同一网关上，重拨持有连接锁并等待拨号。单次拨号和 `open_bi` 各有 10 秒上限，`open_bi` 成功只表示流已分配。 | 切网后，旧连接可能仍被视为打开，但远端收不到应用数据。失败后排队的请求可能各自继续尝试。外层请求的实际等待还取决于自己的超时和回退路径。 |
| 系统切网 | 三端 Link 都有约 350 毫秒去抖和之后约 1.5 秒的补探。Android 的 Link 回调只监听 `onAvailable` / `onLost`，鸿蒙的实时连接会跳过同 `netId` 的变更。应用层探活另有自己的计时器。 | 第一次探活与 Iroh 刷新可能竞争。同一个网络对象上的 IP、默认路由、VPN 或验证状态更新可能需要额外信号。 |
| HTTPS 回退 | iOS 的错峰竞速覆盖配对探测和凭据刷新，日常实时连接使用当前 `GatewayClient`。Android 普通 REST 按路由串行，非 GET 出错即抛出，实时连接也走这个入口。鸿蒙对 GET 和凭据刷新有竞速。三端现有竞速默认间隔 1.8 秒，并依赖 P2P 后面确实有备用路径。 | HTTPS 即使可用，请求也可能先等待 P2P 超时。实时连接经过健康检查、取票及 WebSocket `ready` 等多个阶段，各阶段如果独立选路，可能等到下一轮才恢复。 |
| 网关和基础设施 | Gateway 默认配置一个 xopc Relay。配对 v5 取 `relayUrls[0]` 作为唯一显式 relay hint，并允许纯 P2P 配置。进程 watchdog 检查 IPC，Rust watchdog 目前用端点地址是否包含 relay URL 推断中继连通。 | 添加第二个配置 URL 后，需要验证老客户端通过签名发现能否找到桌面的新 relay，并测试主站故障。IPC 正常或出现 relay URL 只能提供部分健康信息。 |

代码入口：[Rust client](../../../native/xopc-link/crates/xopc-link-core/src/client.rs#L94)、[Rust transport config](../../../native/xopc-link/crates/xopc-link-core/src/config.rs#L205)、[Android GatewaySession](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/GatewaySession.kt#L304)、[Android RealtimeClient](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/RealtimeClient.kt#L693)、[iOS GatewayPairing](../../../apps/mobile-ios/XopcMobile/Core/Networking/GatewayPairing.swift#L583)、[iOS DeviceEndpointHost](../../../apps/mobile-ios/XopcMobile/Core/Networking/DeviceEndpointHost+Loops.swift#L69)、[HarmonyOS GatewaySession](../../../apps/mobile-harmony/entry/src/main/ets/service/gatewaySession.ets#L803)、[HarmonyOS network watch](../../../apps/mobile-harmony/entry/src/main/ets/service/realtimeClient.ets#L431)、[Gateway 配对](../../../src/gateway/hono/routes/devices.ts#L65)、[Rust watchdog](../../../native/xopc-link/crates/xopc-link-daemon/src/main.rs#L181)。

近期路线行为取自当前代码。配对后的备用路径以移动端实际持有的路由为准。网关配置新增 Secure Link 和已配对客户端看到新增路径是两个需要分别验收的动作。

## 本次验证

- 公网 HTTPS。`relay.xopc.ai` 的 `/ping`、`/generate_204` 和 `/` 分别返回 200、204、200。`discovery.xopc.ai` 的合成未知 Pkarr key 返回预期 404。这些请求检验服务入口和 HTTP 转发。
- 公共 DNS。Google Public DNS 查询显示两域名指向同一 IPv4，均无 AAAA。测试机系统 DNS 返回 `198.18.*`，因此用公共 DNS 的结果记录实际发布情况。Iroh 当前还配置了固定地址的双栈 DoH，需在 IPv6-only/DNS64、系统 VPN 和强制门户网络验证解析与连接行为。上线 AAAA 需要同时验证 relay TCP/443、地址发现 UDP/7842 和 discovery TCP/443 的 IPv6 可达性。
- 同机合成基准。用现有 `xopc-link-bench` 对公网 relay/discovery 配置启动合成对端，三个独立客户端的 peer 建连为 278–286 毫秒，首个 `/api/health` 为 305–308 毫秒，后续健康请求为 0–1 毫秒，首个健康响应时已选择直连。基准在开始记录建连前已等 `online()`，还需要单独测冷进程到首次可交互的总耗时。基准的 watch 当前只每秒采样路径，不能量化活动 WebSocket、语音或请求的中断时间。
- 强制中继。仓库外的 Iroh 1.6.0 合成程序在两端关闭直连 IP transport，沿用 xopc 的 DoH 配置，使用公网 `relay.xopc.ai`，未接入用户网关或发送业务数据。两轮分别在 1.34 和 1.40 秒完成两端的 relay 注册。注册完成后的六次 QUIC 握手为 427–462 毫秒，握手加一次小包回显为 699–744 毫秒。改用 Iroh 默认解析配置的两轮均未在 12 秒内完成注册，复测时两端的 home relay 状态仍为空。现有结果说明解析配置会影响这台机器的样本，无法据此归因用户手机的断线。
- 本地验证。`cargo test --locked -p xopc-link-core -p xopc-link-mobile-ffi` 共通过 25 项，覆盖 loopback、WebSocket 转发、受控 GET/HEAD 重放及 FFI 生命周期等。测试未覆盖本次用户遇到的具体手机、网关状态和运营商切网。

## 实施顺序

### P0 · 统一移动端的恢复路径

1. **统一每个网关的选路。** 在现有连接状态机下管理 `gatewayId`、网络代次、已验证路由、最近成功路径和交互截止时间。REST、实时 WebSocket、取票和媒体使用明确的选路结果。取票与建 WS 使用同一个不可变路由上下文。换路时重新签名，按路由签发或获取新票据，避免读取中途被其他请求改动的全局活动路由。
2. **先竞速可达性，再提交一次业务请求。** 冷启动和网络变化时并发或错峰探测活跃 Link 与已配置的 HTTPS 路径。可从 200–350 毫秒的错峰窗口开始灰度，若上次路径已明确失败或本次出现硬错误，立即尝试备用。使用能证明端到端可达的已认证探活或签名挑战。短期复用已验证结果，合并同一网关的并发请求。给这些控制操作设独立短预算，保留流式业务自己的读超时。竞速输家可用于单次后台预热，业务写请求只交给胜出的路径。
3. **系统事件唤醒恢复。** 前台激活、新网络可用和路径确实变化时立即启动一次有界恢复，合并重复事件。让 Iroh 先尝试迁移，并行验证备用路径。旧 socket 仍收到帧时保留它。Android 把默认网络、`onCapabilitiesChanged` 和 `onLinkPropertiesChanged` 转成同一恢复信号。iOS 把 `NWPathMonitor` 和前台事件与 supervisor 对齐。鸿蒙在 `netId` 外观察默认网络有效属性变化。离线时暂停持续主动拨号，但保留经验证可达的 LAN 路径。
4. **连接状态与内容状态分离。** 已有内容和草稿立即显示。短抖动保持聊天可交互并显示待发送状态；持续失败再展示恢复提示。使用现有会话提交标识和服务端回执去重。未收到回执的写入状态应标记待确认，只对明确支持幂等的命令用原 ID 查询或重试。吊销、签名失败、版本不兼容等结果进入明确状态。

### P1 · 让 Link 在链路退化时仍能服务

1. **让 loopback、QUIC 握手、可用网关分别报告。** 保持稳定代理地址，FFI 提供按 peer 共享且可取消的拨号和路径状态。准备状态可区分代理已启动、路径已验证、网关已响应。使用 `home_relay_status()`、实际选中路径和应用层首个响应记录恢复进度。暂时没响应的连接可继续服务尚存的流，同时探测新路径；只有代次当选且收到端到端证据时才让新请求走新连接。并发失败共享同一次结果和冷却时间。
2. **延续业务。** TCP/WebSocket 在同一 QUIC 连接内部成功迁移时保持原流。必须跨到 HTTPS 或重建 QUIC 时，旧连接保持到新连接的 `ready`，除非已确定失效。实时订阅复用 `afterSeq`，遇到 `realtime.gap` 通过已有快照或历史同步。活跃聊天以 run ID 和已应用游标继续。文件上传和低延迟语音单独检查其分块续传与重连协议，前台体验不能仅由 `/api/health` 验收。
3. **扩大公网可达性。** 先验证双栈和三家运营商到现有中继的延迟，再用真机结果决定地区。第二 relay 放在独立的故障域，并端到端验证桌面注册/切换、签名发现发布、客户端新 hint 获取和旧版兼容。一个域名多 IP 或桌面多配一个 URL 不能证明 peer 可经另一节点找到。对默认启用独立 HTTPS 路径需要明确产品授权，沿用现有网关认证和设备撤销语义。P2P-only 用户的高可用重点是 relay/discovery 的双栈与冗余。
4. **核对定时器和电量。** 现有 QUIC keep-alive 为 15 秒、最大 idle 为 90 秒。先用分阶段数据确认问题，保持前台及活跃流的恢复优先级。后台消息交给系统推送，避免依赖 iOS 挂起后或 Android Doze 中仍运行 keep-alive。缩短所有心跳或默认启用 0-RTT 都不能解决选路问题，写操作还需要防止重复执行。

实现入口：[Realtime 重放与缺口](../../../src/realtime/broker.ts#L174)、[会话命令幂等](../../../src/gateway/service/session-command-service.ts#L71)、[已有 Link 基准工具](../../../native/xopc-link/crates/xopc-link-bench/src/main.rs#L279)。

## 只有 xopc Link 时的实施顺序

手机只持有一条逻辑网关路由时，仍有 Iroh 直连与加密中继两种物理路径。两条路径使用同一个已配对的 Endpoint ID。网关无需另开 FRP 或公网 HTTP 入口。若用户同时禁用中继，跨网场景只能依赖存在可达的 IP 路径。遇到双方都无法接收入站流量且打洞失败时，仍可保留缓存和待发送内容，等可用路径回来后再同步。

| 场景 | 客户端和 Rust 应采取的动作 |
|---|---|
| 首次打开或冷进程回前台 | 显示缓存时并行启动当前网关的 Iroh runtime、注册 relay、尝试已知直连地址和 relay hint。loopback 监听先绑定，调用方等待的是已认证网关响应。任何可用候选先服务，直连可以随后升级。先量化 `online()` 和第一次业务响应间隔，再决定是否预热额外网关。 |
| 现有流切换 Wi-Fi 或 5G | 明确的新网络事件立即通知 Iroh，合并重复通知。允许同一 QUIC 连接迁移到 relay 或新直连，继续承载旧流。按最近 RTT 给端到端恢复一个短窗口。窗口内没有收到实际响应时，为该网关启动一个共享的新拨号，同时保留可能恢复的旧连接。 |
| 旧 QUIC 已经失效 | 新连接必须验证对端身份并取得网关响应。之后新请求走新连接。实时 WebSocket 等 `ready` 后按游标继续聊天和订阅。无回执写入通过原幂等标识查询结果。 |
| 主 relay 或发现服务失效 | 使用经过验证且带有效期的最后可用地址及 relay 提示，并行获取最新签名记录。部署两个独立故障域后，测量桌面切到备用 relay、发布新提示、移动端发现和恢复所需的总时间。 |

首个实现切面是 Rust 的按 peer 恢复协调。把 `ensure_peer_proxy()` 的本地监听、异步拨号和就绪状态拆开。维护每个网关一个活跃连接和至多一个候选拨号，按网络代次共享同一结果。使用 Iroh `home_relay_status()` 追踪真实注册，结合现有路径快照及已认证探活推进状态。`network_change()` 仅将通知交给 Iroh，返回成功表示通知已提交。先沿用 Iroh 自带的路径选择，观察真实切网数据后再评估自定义策略。

验收用连续发送的带序号事件测量用户看到的空窗，分别覆盖直连转中继、旧 QUIC 失效后仅能走中继、中继转回直连，以及主 relay 失效。记录 QUIC 连接 ID 是否变化、第一次恢复事件、重复写入数和流结束状态。Iroh 1.6 的默认实现选择一个首选 home relay，配置多个候选可作为重选基础。只有备用能在故障时实际承载端到端数据，并且老配对设备无需重扫即可找到它，才算完成冗余验收。

首批实现已把移动端 FFI 的 loopback 启动与拨号分开。切网时，Rust 给旧连接 450–1200 毫秒的迁移窗口，之后并行拨一条候选连接，以 `/api/health` 的响应决定哪条继续接收新请求。现有 WebSocket 不因这次选路被关闭。客户端针对 Link 将切网探活上限设为 3 秒。有独立的网关响应但旧 WebSocket 持续无帧时，最快在 1.2 秒后替换 WebSocket，并带着已有游标继续订阅。iOS 的发送响应中断时按原消息 ID 查回执。代理仅可重放空 GET/HEAD，不会自动重放已经转发的 POST 或 WebSocket 升级。

故障注入覆盖旧 QUIC 保持打开却不转发数据、并发请求共享一次重拨，以及健康 WebSocket 在收到切网通知后继续收发。移动端定向测试覆盖 Wi-Fi 与蜂窝网络状态的双向模拟、恢复时游标不回退、事件只应用一次，以及已提交消息的响应丢失后只查回执。模拟结果用于验证恢复逻辑，实际无线切换的时延仍需用真机采样。

## 2026-12-15 弱网与切网恢复

以下时间是客户端的判定条件。真机恢复时间还要算上系统网络就绪、鉴权、握手和订阅追平。

| 情况 | 恢复行为 |
|---|---|
| Wi-Fi 切蜂窝或切回 Wi-Fi | 新路径有独立的探测时间。旧探测的超时或 HTTP 结果不能终止新探测。实时连接仍在收帧时继续使用它。 |
| 网络标识未变化 | Android 与鸿蒙对比地址、默认网关、DNS、传输类型和联网验证状态，合并短时间内连续变化的通知。首次快照、带宽波动和地址列表重排不会触发探测。iOS 使用系统路径通知。 |
| 短暂掉线又恢复 | 在 400 毫秒离线确认期内回到同一网络时，三端都会检查已建立的连接，避免直接显示离线。 |
| 切网时正在握手 | Android 与 iOS 给进行中的握手最多 1.5 秒完成，已就绪的连接继续使用。Android 前台恢复可越过仍在等待旧路径的后台选路，过期结果不能覆盖新选择。 |
| 前台系统未通知切网 | 常规心跳发出至少 5 秒且连续至少 20 秒没有入站帧时，再发一次探测并检查网关。对远程连接，即使 HTTP 已成功，也给实时回包至少 2.5 秒。后台保留原有节奏。 |
| 缓存的 xopc Link 连接仍打开，健康请求无响应 | 空请求体的 `GET /api/health` 等待 1.2 秒后启动共享检查。先给旧路径 450–1200 毫秒迁移，再同时验证新连接。新路径胜出后健康请求最多重试一次。此机制不重放聊天提交、取票或已升级的流。 |
| 故障恢复时已配对 xopc Link 和备用 HTTPS | 在 Android 状态探测、iOS 故障选路刷新和鸿蒙恢复健康检查中，首选 P2P 持续无响应时，350 毫秒后启动备用线路验证。只配置一条线路时没有这条回退路径。 |

本地测试用两个 Iroh 对端模拟旧连接停止响应，分别覆盖收到和未收到系统网络通知。无通知场景要求三个并发健康检查共用一次重建，且全部在测试的 3 秒期限内返回。真机验收还应记录每百次切网中 ChatInput 要求手动重连的次数，以及新网络可用到首条聊天事件恢复的时间。

### 离线发消息和恢复回复

Android、iOS 和鸿蒙支持在普通聊天、本地新会话以及已打开且已取得会话 ID 和记录版本的任务聊天中离线发送。斜杠命令和实时语音不参与自动离线投递。聊天消息可携带附件和引用，仍沿用原消息提交协议。

- **新会话**。使用本地草稿的会话 ID 创建会话。首条消息用 `start` 提交，丢失回包时先查首条消息回执，后续消息依据回执中的 `transcriptId` 改用 `append`。当前没有可用的本地模型选择时，连上网关后再尝试获取默认模型。
- **任务会话**。队列保留任务 ID 和原会话 ID，提交到原有任务入口，带上 `X-Xopc-Expected-Session-Key` 和 `expectedTranscriptId`。网关对采用 `append` 格式的任务消息返回标准回执。若任务已改派，不向新执行者转发原内容。首次打开尚未建立的任务对话仍需联网。

- **离线发送**。按网关和设备身份隔离本地队列，存储成功后清空输入框。连续发送同样的文字会产生两个独立的 `clientMessageId`。同一会话顺序投递，失败消息会挡住该会话后续消息，其他会话仍可继续。
- **切网时丢失发送响应**。每条队列消息在发起提交前持久化尝试标志。再次投递先查 `input-receipts`，核对会话、记录版本和消息 ID。只有回执未找到时才允许用原 ID 再提交。回执查询超时会退避，不能当成消息未送达。提交携带 `expectedTranscriptId`，会话重置或网关明确拒绝后保留消息供用户放回草稿。
- **续接回复**。实时订阅沿用已处理的事件序号，遇到缺口时通过聊天记录和活动运行状态追平。若实时连接已恢复但聊天同步仍遇到网络错误，前台会自动重试，重试间隔最高 15 秒。保留立即重试入口。
- **应用生命周期**。进程退出后队列留在本机，恢复原账号、进入聊天并连上网关后继续。系统挂起或终止应用期间不保证投递。Android 单个网关设备队列的加密存储限制为 128 KiB，附件内容另存。网络恢复与本地存储失败要分别测试。

验收时在飞行模式下连续发送两条相同文字，重启应用后恢复网络，检查消息顺序与 ID。分别在提交后回包前、回复生成中、恢复后首次拉取历史时断网，检查回执与最终记录，确认没有重复执行、缺失回复或手动重连。离线期间重置会话，检查旧输入未进入新记录。

### 文件空间上传断点续传

先更新网关，再更新移动客户端。原有 `POST /api/files/spaces/:id/upload` 继续接受旧版 multipart 请求。三端通过同一路径发送带签名的 JSON 分块，单块原始数据最多 256 KiB，单文件上限仍为 32 MiB。

1. 客户端固定上传 ID、目标路径、总字节数和 SHA-256。网关按已认证身份、文件空间、目标、大小与摘要隔离进度，返回下一块的起始偏移。请求超时后可以按原偏移重试，重复分块必须与已收内容一致。最后一块的响应丢失时，原上传 ID 可复用完成回执。
2. 三端每块遇到临时故障最多自动重试 10 次，退避从 0.5 秒增至 8 秒。Android 和鸿蒙允许在已验证的备用线路上重试上传分块，普通聊天写入仍通过回执核对。
3. 网关校验完整文件的 SHA-256 后创建文件，保留同名冲突保护。未完成分块缓存在网关内存中，最多 64 个上传、合计 128 MiB，空闲约 30 分钟后清理。应用退出后，在此期间重新选择相同文件上传到相同位置可以续接。网关重启或缓存过期后，客户端从头恢复。聊天内嵌附件、笔记媒体与语音流不走文件空间上传入口。

验收时在文件中间及最后一块分别模拟丢失响应，检查重试偏移与文件摘要。用不同设备和同名不同内容验证隔离，确认已存在的目标未被覆盖。

## 验收

用同一桌面网关、相同数据与同批手机，在相同网络上对比现版 Link、优化 Link 和现有 Secure Link/自有 HTTPS。记录触发、网络就绪、Rust 收到通知、relay 注册、QUIC 握手、认证探活、业务首个响应、WS `ready`、游标追平各自的时间。度量需区分平台、网络类型、连接触发、选路、错误阶段和是否启用备用路径。

| 场景 | 灰度目标，待实测 |
|---|---|
| 冷启动，桌面在线，新网络已有可用路径 | P95 首个可用远程交互 ≤ 1.5 秒。缓存页面可见时间单独计算。 |
| 回前台，至少一条路径可达 | P95 远程恢复 ≤ 1 秒。保留已有历史与草稿。 |
| 活动流中 Wi-Fi ⇄ 5G，切换后至少一条路径可达 | 从新网络可用到首个恢复事件，P95 ≤ 1 秒；记录完整用户可感知事件空窗，P95 ≤ 1.5 秒作为起点。 |
| 模拟第一路径持续无响应、独立 HTTPS 正常 | 95% 的前台请求在 1.5 秒内完成认证探测并拿到首个业务响应；一条业务写入最多执行一次。 |
| 两条路径都不可达或桌面未运行 | 交互保留缓存和草稿，重试受退避约束；链路一旦恢复，从系统事件唤醒，补齐会话事件。 |

冷进程且必须走远端 relay 的情况单列。根据本次样本，relay 注册加握手和回显约 2 秒，尚未计入网关鉴权及订阅同步。要缩短这段等待，需要提前建立中继、提供更近的可用节点，或让可达的 HTTPS 路径先承载交互。验收时把被延迟或直接失败的连接计入各自场景的成功率。

每端至少覆盖 Wi-Fi 和跨网的 IPv4/IPv6、移动数据、CGNAT、UDP 被阻断、强制门户、有无 VPN 与 IPv6-only/DNS64。故障注入覆盖 P2P 无响应但 FRP 正常、relay 握手正常但无法转发、discovery 超时、网关 daemon 重启、电脑休眠后唤醒、旧请求回包迟到，以及 foreground 状态下的语音/长上传。首轮每端每关键场景至少取 30 次报告分布，发布灰度用实际成功率和 P95/P99 收敛异常尾部，并比较中继流量、电量与写入重复数。

## 参考

- Iroh 已在上游实现多路径、切网重探测及中继降级，当前项目锁定版本已包含这些能力。[Iroh 多路径](https://www.iroh.computer/blog/iroh-on-QUIC-multipath) · [切网修复历史](https://www.iroh.computer/blog/iroh-0-98-0-getting-back-to-traversing-nats) · [Iroh 1.6.0](https://github.com/n0-computer/iroh/releases/tag/v1.6.0)
- QUIC 迁移取决于路径验证和可达性。200–350 毫秒是跨 xopc 路由的实验范围，参考 Happy Eyeballs 的地址族竞速思路。[RFC 9000](https://www.rfc-editor.org/rfc/rfc9000.html#section-9) · [RFC 8305](https://www.rfc-editor.org/rfc/rfc8305.html#section-5) · [RFC 9308](https://www.rfc-editor.org/rfc/rfc9308.html) · [RFC 9001](https://www.rfc-editor.org/rfc/rfc9001.html)
- 系统网络状态用于触发探测，真正的可用性由已验证的网关响应证明。[Android 默认网络](https://developer.android.com/develop/connectivity/network-ops/reading-network-state) · [Apple 路径监听](https://developer.apple.com/documentation/network/nwpathmonitor) · [鸿蒙网络连接管理](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/network-information-query-connection-management/)
- 公网同样受挂起和省电影响。双栈公网入口和 NAT64 测试是移动端兼容的必要条件。[Apple 后台执行](https://developer.apple.com/documentation/uikit/extending-your-app-s-background-execution-time) · [Apple IPv6-only](https://developer.apple.com/support/ipv6/) · [Android Doze](https://developer.android.com/training/monitoring-device-state/doze-standby)
