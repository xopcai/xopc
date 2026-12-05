# Ada 鸿蒙手表应用｜竞品研究、产品与技术方案

**研究日期** 2026-12-05 · **目标市场** 中国大陆 · **状态** 设计提案，待穿戴真机验证

[打开圆表交互原型](./ada-harmony-watch-preview.html) · [移动端设计规范](./mobile-design-system.md) · [现有实时语音协议](./realtime-voice-websocket-protocol.md)

## 1. 产品决策

首版做一个有独立入口的 **Ada 手表应用**。在腕上问一句、看一眼、再追问一句；长回复、附件和需要处理的操作可在手机的 Ada 原对话打开。用户第一次用已连接同一 Gateway 的 xopc 手机端授权，之后手表在可达的网络下可以直接访问 Gateway。离开手机后能否使用，取决于手表的 WLAN／eSIM 和该 Gateway 的网络可达性。

- **首发候选** WATCH 5 与 WATCH 6 Pro。用 WATCH 5 验证基准固件，用 WATCH 6 Pro 验证当前硬件和另一组固件。Ultimate 2、WATCH 6 其他尺寸和十周年款按实测加入支持清单。
- **P0 主链路** 点「说话」→ 讲一句 → 点「发送」→ 腕上读短回复或手动播放 → 「继续问」。优先覆盖临时捕捉想法、查询简短信息、承接手机对话这三个场景。
- **同一个 Ada** 使用当前 Gateway 已启用的主助手、已有会话及记忆。手表首次接入沿用手机完成的 Ada 初始化，手表追问沿用同一 `conversationId`，手机上就能接着聊。
- **首版边界** 手机承担首次设置、模型与账号配置、完整历史、附件、复杂表单和敏感操作。P1 在真机过门后评估表盘／服务卡入口、结果通知和全双工通话。GT／FIT／D 属轻量穿戴，单独评估快捷入口与手机协同。
- **P0 体验原则** 操作后立刻反馈，抬腕放下也能回来查看，默认静音。网络异常时明确区分「没发出去」「发送结果待确认」「Ada 已收到」。

## 2. 竞品调研

以下为官方产品说明、开发者文档及 App Store 开发者发布记录的案头研究。竞品对话传输、同步服务和后台架构若未公开，方案采用平台文档支持的实现路径。

| 参考对象 | 腕上体验及与手机的关系 | 对 Ada 的启发 |
| --- | --- | --- |
| **Petey，Apple Watch + iPhone** | 腕上语音／手写输入、表冠滚动长回复、朗读、表盘快捷入口，可把答案送到手机。iPhone 管理完整同步历史、分享和链接，支持 Shortcuts。 | 最贴近 P0。把录入、简答和续问放在腕上，把完整结果与管理留给手机。 [Petey App Store](https://apps.apple.com/us/app/petey-ai-chat-for-watch/id6446047813) |
| **Muse from Meta，iPhone + Apple Watch** | App Store 记录显示先上线手机语音模式和头像，再上线 Watch companion，后续加入 Apple Watch 语音通话。iPhone 产品覆盖聊天和 Spaces。 | 语音通话值得验证，但和单轮问答是不同的交付；先验证用户是否在腕上连续追问，再投入流式音频、打断和音频路由。 [Muse 版本记录](https://apps.apple.com/gb/app/muse-from-meta/id6760173601?platform=watch) |
| **Apple Siri，Apple Watch + iPhone** | Apple 的手表指南展示腕上 Siri 对话入口。Siri AI beta 列出 watchOS 27、受支持表款、配对 iPhone 和语言要求。 | 参考随手开问和短反馈；系统级入口的优势无法直接套用到第三方应用，先用应用列表入口，后评估卡片和按键。 [Apple Watch Siri 指南](https://support.apple.com/guide/watch/use-the-siri-app-wzgenr1pwbwv/watchos) |
| **ChatGPT，官方 iPhone 客户端** | 美国区官方 App Store 条目列出 iPhone、iPad、iMessage，介绍历史同步和声波图标触发的实时语音。 | 参考手机上的语音入口和跨端历史。腕上产品类比使用 Petey 与 Muse。 [ChatGPT 官方 App Store](https://apps.apple.com/us/app/chatgpt/id6448311069) |
| **微信，华为智能手表** | 华为列出手表版微信依赖手机扫码登录，并给出部分表款和配对手机的版本、能力差异。应用市场同时区分独立应用、手机辅助型应用。 | 身份确认放到手机是用户可理解的路径。把华为运动健康的设备配对与 xopc 的账号／Gateway 授权分别呈现。 [华为手表应用市场](https://consumer.huawei.com/cn/support/content/zh-cn16053381/) · [WATCH 5 配套兼容性](https://consumer.huawei.com/cn/support/content/zh-cn16053052/) |
| **Gemini，Wear OS** | Google 指南列出腕上语音入口及设备、账号和配套条件。 | 可借鉴问一句就有答案的交互。快捷入口、默认助手资格和穿戴端实际能力依各平台验证。 [Gemini 手表指南](https://support.google.com/gemini/answer/16401122?hl=en-gb) |

**iPhone 与 Apple Watch 的实现规律。** Apple 的 watchOS 架构支持独立 Watch App、带 iPhone companion 的 Watch App。独立应用以自身网络请求或共享后端取数，系统可能经配对 iPhone、Wi‑Fi 或蜂窝转发；`WCSession.sendMessage` 仅适合对端可达时的即时通信，`transferUserInfo` 等适合延期交付。Apple 对 watchOS 低层网络还有额外约束，前台 WebSocket 的表现不能由 iPhone 或模拟器外推。Ada 采用 **共享后端负责同步、手机辅助首次授权、设备通信做体验增强** 的结构。未来新增 watchOS target 时可以复用会话、授权和恢复契约，网络与音频适配仍要独立验证。 [Apple 独立 Watch App](https://developer.apple.com/documentation/watchos-apps/creating-independent-watchos-apps) · [watchOS 网络更新](https://developer.apple.com/documentation/watchos-apps/keeping-your-watchos-app-s-content-up-to-date) · [Watch Connectivity](https://developer.apple.com/documentation/watchconnectivity/wcsession) · [watchOS 网络限制 TN3135](https://developer.apple.com/documentation/technotes/tn3135-low-level-networking-on-watchos)

## 3. 鸿蒙手表开发与选型

| 路线 | 能做什么 | 工程决策 |
| --- | --- | --- |
| **标准智能穿戴（Wearable）** | Stage + ArkTS/ArkUI，`module.json5` 声明 `deviceTypes: ["wearable"]`；独立 HAP，按型号检测系统能力。 | 首版路线。在现有 `apps/mobile-harmony/` 试加独立 `wearable` entry HAP 与 watch build product。Watch 入口、页面资源和权限独立维护；只提取经过穿戴 SDK 验证的媒体、签名请求和 DTO。若同工程无法同时满足手机与手表 SDK／分发约束，放到同仓独立工程，保留同一协议。 [华为智能手表最佳实践](https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-smartwatch/) |
| **轻量智能穿戴（Lite Wearable）** | 官方文档列举 GT、D、FIT 等系列，使用轻量 JS UI；有独立的设备与 API 支持表、签名和调测路径。 | 如需覆盖，在目标型号先验证应用入口、P2P、短结果呈现与输入方式。可能的版本是「查看结果／触发预设问题」，再按实测决定是否投入语音。 [轻量穿戴开发](https://developer.huawei.com/consumer/cn/doc/lite-wearable-guides/lite-wearable-bpta-guide/) · [华为调试 FAQ](https://developer.huawei.com/consumer/cn/doc/harmonyOS-faqs/app-debugging-faq-0005/) |
| **手机配套通信（Wear Engine）** | 华为提供查找已连接设备、P2P 消息等接口，需申请开通服务并检测 `SystemCapability.Health.WearEngine`。 | P0 可在手机「打开 Ada」做加速；没有 Wear Engine 时，直接在手机打开 Ada 依然进入同一对话。若考虑手机代理 Gateway，独立验证授权、手机进程存活、分包、超时和送达语义。 [Wear Engine 申请](https://developer.huawei.com/consumer/cn/doc/connectivity-guides/applying-wearengine-0000001050777982) · [手表互联示例](https://developer.huawei.com/consumer/cn/codelab/WearEngine/) |

**SDK 与签名。** 当前仓库手机 HAP 只声明 `phone/tablet`，`compatibleSdkVersion` 为 `6.1.0(23)`，`targetSdkVersion` 为 `26.0.0`。先用 DevEco Studio 的 Wearable 模板创建最小 Stage HAP，注册真机和调试 Profile，从设备读实际 API、型号、完整固件，分别安装并验证。再选表 HAP 的 SDK 下限，避免直接继承手机最低版本；相同应用、独立 HAP 与同 AppGallery Connect 项目下的分发组合要通过开发者控制台实际核验。标准表用无线调试／HDC；预览器主要校验布局。 [当前 build-profile](../../apps/mobile-harmony/build-profile.json5) · [手机 manifest](../../apps/mobile-harmony/entry/src/main/module.json5) · [华为智能手表发布](https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-smartwatch/)

**网络。** 华为列出配对手机蓝牙网络、WLAN、eSIM 三条路径，并注明 WATCH 3/4/5 和 Ultimate 2 配对 iPhone 时不支持借用 iPhone 的蓝牙网络。对 WATCH 6 Pro 以本机实测为准。P0 的「表直连」是手表应用直接发 HTTPS，请求可由系统选路。Gateway 默认监听 loopback；真机 PoC 使用已启用鉴权且表端能验证证书的 HTTPS 域名，覆盖家庭 WLAN 和蜂窝下的真实 DNS/TLS。自托管内网仅在手表实际可达、证书有效时可用。已有远程接入按实际部署验证，不能把手机上的 VPN/Tailnet 路由视作手表上的路由。 [华为手表联网说明](https://consumer.huawei.com/cn/support/content/zh-cn15818703/) · [WATCH 6 兼容性](https://consumer.huawei.com/cn/support/content/zh-cn16102219/) · [xopc 远程接入](../remote-access.md)

**录音、播放和组件。**

| 功能 | 候选 API 与验证点 |
| --- | --- |
| 录音 | HMS/HarmonyOS 的 Wearable V14 能力表列出 `SystemCapability.Multimedia.Media.AVRecorder` 和 `SystemCapability.Multimedia.Audio.Capturer`。优先验证 `media.createAVRecorder`、麦克风授权、AAC/M4A 单声道录制和文件生命周期。必要时用 `AudioCapturer` 采 PCM，明确封装 WAV 并验证服务端输入格式。通话占用、降腕、静音、蓝牙耳机均要实测。 [Wearable V14 能力表](https://developer.huawei.com/consumer/en/doc/harmonyos-references-V14/syscap-list-wearable-V14/) · [AVRecorder](https://developer.huawei.com/consumer/en/doc/harmonyos-references/arkts-apis-media-avrecorder/) |
| 转写 | P0 复用现有 Gateway STT。Core Speech Kit `speechRecognizer` 文档标注 Stage、API 11 起与 `SystemCapability.AI.SpeechRecognizer`；公开 Wearable V14 清单未找到该项。仅在目标固件检测与中文准确率对照通过后作为候选。 [Core Speech Kit](https://developer.huawei.com/consumer/en/doc/harmonyos-references/hms-ai-speechrecognizer/) |
| 读回复 | `AVPlayer` 播放 Gateway TTS，先确认扬声器、蓝牙耳机、静音和音频焦点。只有用户点「听回复」才请求或播放，手表锁定及离开页面时结束播放。语音播放不可用时保留文字。 [Wearable V14 能力表](https://developer.huawei.com/consumer/en/doc/harmonyos-references-V14/syscap-list-wearable-V14/) |
| 圆表界面 | 优先 `ArcButton`、`ArcList`，正文居中使用圆屏中部宽区，检测旋转表冠能力，保留触屏滚动。核实组件 API 起始版本与实际 SDK。 [华为圆屏布局](https://developer.huawei.com/consumer/en/doc/doccenter-multi-device/bpta-multi-device-screen-layout/) · [ArcButton](https://developer.huawei.com/consumer/en/doc/harmonyos-references/ohos-arkui-advanced-arcbutton/) · [ArcList](https://developer.huawei.com/consumer/en/doc/harmonyos-references/ts-container-arclist/) · [表冠事件](https://developer.huawei.com/consumer/en/doc/harmonyos-references/ts-universal-events-crown/) |

## 4. 交互规格

### 主路径

| 屏幕 | 内容与操作 | 状态处理 |
| --- | --- | --- |
| **绑定** | 表端显示「用手机连接 Ada」与短时二维码，提供同一邀请的手输码作为备选。手机 xopc「设备 → 连接手表」，选择当前 Gateway，核对表名与确认码后授权。 | 配对码到期可刷新；手机展示 Gateway 名称和可撤销入口。没有已启用的 Ada 时引导到手机完成设置。 |
| **首页** | 顶部 Ada 显示名，中部头像／最近一个短回复入口，底部主按钮「说话」。提供「打字」作为无麦克风场景的可见次操作，设备不支持输入时显示「去手机输入」。 | 前台显示近期未完成请求；只有离线、权限缺失、待处理才显示状态提示。 |
| **录音** | 点一下开始，轻触觉反馈。中部显示计时和有声指示，主操作「发送」，次操作「取消」。初始上限 20 秒，达到上限停录进入确认，用户再选择发送。 | 降腕、来电、离开界面时停止采集；已有位于前台发送流程的请求按收据恢复，纯录音中断时回到确认或提示重录，禁止无感发送。录音过短、空转写时给出重录。 |
| **转写／等待** | 先显示「正在识别」，收到 Gateway 持久化收据后切到「Ada 已收到」；较慢时提示「放下手腕，稍后回来查看」。识别阶段可取消。 | 发送结果不明确时先核对收据。放下手腕停止前台订阅或轮询，恢复后查最近一次提交，不用重新问。 |
| **回复** | 首屏给一至三行可读内容，可向下滚动或转动表冠。「继续问」保留当前对话；「听回复」「在手机看」为次操作。 | 摘要优先使用原回复的可读段落。确需进一步裁剪时保留原文出口并标记「查看完整回复」。避免把流式片段、代码、权限提示读成结论。 |
| **需手机处理** | 对澄清、权限确认、附件结果或复杂交互，显示「在手机继续」。手机回到同一 Ada 对话并定位对应消息；连接不可用时提示用户手动打开 Ada。 | 手表不代答澄清、不自动确认、不给外部动作额外权限。手机继续操作后表侧读取最新状态。 |

首次麦克风授权在点「说话」后触发。普通短问采用「说完 → 发送」确认意图，不加固定的转写确认页。涉及金额、地址或身份等误识别成本高的内容，依赖现有助手的澄清／确认策略，需要操作时移交手机；后续根据误识别反馈考虑可切换的「发送前查看文字」。P0 增加发送来源标签及大字、屏幕阅读、静音、减少动效验证。表冠仅辅助滚动，硬件键和系统返回维持原有职责。

**界面尺寸初值。** 华为最佳实践给出的 WATCH 5 圆屏逻辑尺寸为约 233 × 233 vp。按设备实际安全区校准，正文从 16–18 vp、状态从 12–14 vp、主按钮触控区从 44 vp 起调；居中阅读区按直径约 70–76% 起调，较大字号允许正文纵向扩展。继承移动端深色表面与蓝色动作语义，录音用状态、数字和少量颜色共同表达。原型提供录音、回复、网络失败和接力分支，用示例文案模拟状态。 [华为手表屏幕规格与布局](https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-smartwatch/)

## 5. 技术架构

```mermaid
flowchart LR
  W["手表 ArkTS HAP<br/>录音、对话状态、回复投影"] -->|"HTTPS，手表凭证"| G["xopc Gateway<br/>设备校验与腕上会话接口"]
  P["xopc 手机端<br/>连接授权、完整 Ada 对话"] -->|"现有手机认证"| G
  W -.->|"可选 Wear Engine，短消息唤起"| P
  G --> S["现有 Ada、STT／TTS、session input"]
  S --> D["SQLite 会话、收据和 transcript"]
```

### 已有代码可复用的部分

| 能力 | 仓库事实及复用点 |
| --- | --- |
| Ada 绑定 | `GET /api/assistant` 查询主助手。当前 `getAssistantOwnerId` 会把已登记的 harmonyos/ios/android 设备归到 `local-owner`，同系统名不能承担腕上最小权限隔离。 [助手路由](../../src/gateway/hono/routes/assistant.ts) · [Principal 映射](../../src/gateway/security/gateway-principal.ts) |
| 消息与恢复 | 手机 `chatRepository` 用 `POST /api/sessions/:conversationId/inputs` 提交 append，包含 `clientMessageId`、`expectedTranscriptId`、`configVersion`。超时查 `/input-receipts/:clientMessageId`，已有收据处理器可按 principal 关联该输入的 `runId` 和执行状态。手机用 `/history?view=compact` 和 `/run` 恢复页面。 [鸿蒙消息仓储](../../apps/mobile-harmony/entry/src/main/ets/repository/chatRepository.ets) · [Gateway 收据处理](../../src/gateway/hono/routes/session-command-handler.ts) |
| 短语音 | 鸿蒙手机用 `AVRecorder` 录 MPEG-4 AAC，签名 multipart 上传到 `POST /api/voice/transcriptions`，Gateway 另有 `POST /api/voice/speech`。表端复用经过设备验证的格式和协议。 [鸿蒙录音](../../apps/mobile-harmony/entry/src/main/ets/service/voiceCapture.ets) · [Gateway 语音路由](../../src/gateway/hono/routes/voice.ts) |
| 实时事件与通话 | 手机普通对话用 `/api/realtime/tickets` 和 `/api/realtime/v1/ws`，实时语音另有专用音频通道和生命周期。腕上 P0 默认前台短轮询；在受限票据及屏幕生命周期验证后才引入 WebSocket。 [鸿蒙 realtime 客户端](../../apps/mobile-harmony/entry/src/main/ets/service/realtimeClient.ets) · [实时语音协议](./realtime-voice-websocket-protocol.md) |
| 配对与导航 | 现有设备配对流程覆盖 setup、签名请求、审批和撤销；当前 setup 支持 mobile/browser。手机已有以 Gateway ID 和会话 ID 导航的入口。 [现有配对](../../src/gateway/hono/routes/devices.ts) · [鸿蒙通知导航](../../apps/mobile-harmony/entry/src/main/ets/common/notificationRoute.ets) |

### 推荐增量契约

1. **绑定与访问域。** 扩展设备配对为服务端可验证的 wearable 设备类型。优先评估独立设备角色字段或关联记录；如果改 SQLite 和协议枚举，沿用支持旧库的迁移链并覆盖已安装版本。第一步先让手表获得 Gateway HTTPS origin。优先验证手机 xopc 能否经已配对、可校验对端应用身份的 Wear Engine 把当前部署地址送到手表，表端显示域名让用户确认。技术验证可在表上显式输入可信域名。第二步，表端生成公钥并向该 Gateway 发起短时配对请求，以二维码或手输码传递一次性请求引用，已认证的手机 xopc 只向当前 Gateway 查阅并审批同一请求，表端以私钥证明身份后领取凭证。二维码与手输码均绑定公钥和 Gateway，验证成功后消费，限制猜测次数。正式版须确认扫码尺寸及缺少 Wear Engine 时的部署地址输入体验。表端在 HUKS 或目标固件支持的系统安全存储生成、保管签名私钥，复用请求签名、刷新与设备撤销。绑定后凭证只用于当前 Gateway 和 Ada 腕上路径。
2. **受限读写入口。** 建议在 Gateway 加 `/api/wearable/ada/*`：`GET /state`、`POST /transcriptions`、`POST /turns`、`GET /turns/:clientMessageId`、可选 `POST /speech`。路由内查找与设备授权绑定的 Ada 主会话，调用已有助手、STT/TTS、持久化输入及转录逻辑。禁止传任意 `conversationId`、音频 URL、模型 ID 或文件 ID；语音朗读按已授权会话的已持久化消息 ID 取文本。新角色默认拒绝通用 API、通用实时主题、配置、其他会话和设备工具；在 Gateway 路由及资源校验双层落实。公开路线与准入检查按现有配对架构扩展。
3. **发送与恢复。** 手表为一次明确发送生成 UUID `clientMessageId`。Gateway 将绑定设备、`conversationId`、`expectedTranscriptId`、`configVersion` 映射到已有持久化输入路径。腕上追加采用同一会话中当前回合进行时的「排队」语义，验证现有队列契约后落地，默认不打断手机上的回合。接收回执只是接受输入；完成必须来自与该输入或对应 run 关联的持久化结果。回复丢失先查同一设备下的收据，允许带原 ID 有界重放，禁止换 ID 盲发。生成过程中关闭页面后查该回合。手机重置导致 transcript 变更、配置变更或切换 Gateway 时，提示用户重新确认，避免旧草稿写入新上下文。
4. **显示和执行策略。** 表端 HTML、Markdown、工具事件以纯文本或经过服务端过滤的有限类型显示。腕上来源随输入持久化，并在实际执行入口检查动作策略。M0 要验证只读查询、候选写操作、任务委派、敏感数据和现有确认流程；带副作用的工具若无法按腕上来源强制确认，则 P0 对该来源禁用。表上的「在手机继续」只发送含 Gateway／会话和回合定位的有限导航信息；手机鉴权后自己读结果。无可靠唤起时提示手动打开，保留同一会话位置。
5. **连接、缓存与日志。** 轻量前台轮询从约 1 秒逐步退避至 4 秒，到 20 秒显示可离开提示；降腕结束轮询，恢复后立即查询。HTTPS 超时区分不可达、收据未知和服务端失败。P0 只加密保存短期必要的命令／恢复 ID，可选加密保存当前已确认发送的转写以便有限重试；原音频在识别成功、用户取消、明确失败或过期时清理。进程重启可查已提交收据，未提交的语音在过期后提示重录。锁屏、手表离腕、通知或卡片默认隐藏内容；不记录原音频、问题、回复、凭证等到诊断日志。解绑、设备撤销和远端 401/403 更新本地访问状态并清理缓存。

表端回合接口建议只返回 UI 所需的身份和状态。提交体包含 `clientMessageId`、`expectedTranscriptId`、`expectedConfigVersion`、纯文本及输入方式。查询结果区分 `queued`、`running`、`ready`、`needsPhone`、`failed`，携带经授权的短正文或手机接力引用。澄清、模型输出的控制内容和普通回复使用互斥的呈现分支。收据尚未观测到时先显示「发送结果待确认」，避免把 404 或网络错误直接当作拒收。并发时按输入记录关联结果，避免读错手机上一条回复。

新增已认证 Gateway 路由时，更新 `lazy-bundles.ts`，加相邻路径的映射与非重叠断言，并以运行中的真实 Gateway 验证。身份及资源需在路由、签名请求、存储收据、实时订阅和客户端恢复链路贯通。

## 6. 里程碑与验收门槛

| 阶段 | 交付与退出条件 |
| --- | --- |
| **M0 可行性，估计 3–5 工程日** | 两款标准表各跑最小签名 HAP，记录型号／固件／API／权限／`canIUse`；验证麦克风、AAC→STT、播放、安全签名、HTTPS、QR 扫描。运行连接/断开手机的 WLAN、蓝牙借网、有效 eSIM；测 10 次降腕→恢复。至少一款稳定通过「表上录音→测试 Gateway→腕上结果」，且配对、鉴权、源策略可规划落地。若直连仅部分网络可用，先定清发布范围；若全部失败，再启动 Wear Engine 代理可行性。 |
| **M1 内测，估计 2–3 工程周** | 交付手表 HAP、手机授权和接力、受限 Gateway 端点及状态恢复。完成两端同会话、跨设备并发、发送结果未知、权限撤销、Gateway 切换与重置。两款真机回归后锁定首发支持清单。 |
| **M2 发布候选，估计 1–2 工程周** | 用矩阵签名调试／发布包，完成 AppGallery Connect 分发验证、隐私与录音交互、字号／屏幕阅读、前后台、电池与网络切换验收。发布范围只列过线固件和场景。 |
| **M3 体验扩展** | 根据腕上完成率、追问比例和回访反馈选择卡片／通知或实时语音。实时语音专项验证扬声器回采、AEC、蓝牙路由、打断、降腕与来电、重新连接和功耗。GT/FIT 独立立项，按型号选择入口和输入。 |

**真机矩阵。** 首轮选中国大陆 WATCH 5、WATCH 6 Pro，覆盖至少一种较小表径。与 HarmonyOS 手机配对验证蓝牙、WLAN、eSIM 和断网，另测 iPhone 配对下的 WLAN／eSIM 与绑定可达性，按结果决定是否列入首发支持。对每款记录 API 号、地区、配对手机系统、运营商、证书与路由。对同一问题验证表→手机、手机→表、跨设备并发、手机重置、毫无收据、已入队但断网、已完成但未展示、手机不在场时的网络路径。麦克风拒绝、来电、锁屏、卸载重装、设备撤销也各跑一次完整回归。

**首版量化目标，待真机校准。** 说明：下表为验收目标，样本建议每组至少 30 个已授权且当前网络可达的正常短问答，按表款和网络分别统计，不以混合平均值替代。

| 指标 | 初始目标 |
| --- | --- |
| 点击后的本地按压反馈 | P95 ≤ 150 ms；录音器真正启动后才显示「正在听」 |
| 录音请求至采集启动 | 已授权、资源空闲时 P95 ≤ 500 ms |
| 点发送至 Ada 首个可读回复 | 5–8 秒普通话、轻量问题、有稳定网络与已配置模型时，P50 ≤ 5 秒，P95 ≤ 12 秒；单记 STT、Gateway 接收、模型和表端渲染耗时 |
| 生命周期可靠性 | 锁屏／降腕／杀进程后已接受的请求可找回；注入丢包、重复点击和重复回执测试，持久化输入重复数为 0 |
| 接力 | 手机能打开同一 Gateway、同一对话与对应消息；无法自动打开时有清楚的手动入口 |
| 能耗 | 用同一硬件、网络、屏幕亮度做 20 轮短问答与空闲对照，记录每轮时延和电量差；发布前用 M0 基线制定可接受预算 |

**本次核实范围。** 检查了仓库现有手机代码、华为官方资料、Apple 平台文档与竞品公开页面。当前 HDC 连接的设备报告为 `phone / emulator / API 26`，因此这份方案没有穿戴真机的录音、网络、授权或上架实测。工期为规划估计，前置依赖为 WATCH 5、WATCH 6 Pro 真机及可达的已鉴权 Gateway。
