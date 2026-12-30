# xopc 移动端（iOS / Android / HarmonyOS）AIGC 内容标识与合规技术设计

> **状态**：设计草案（含交互原型） · **日期**：2026-12-30  
> **对标基线**：Gateway & Web 已落地的 Compliance Profile 层与 GB 45438—2025 / TC260 2026-12 能力（Commit `5a9d2eaa5`）  
> **配套交互原型**：[mobile-aigc-compliance-prototype.html](./mobile-aigc-compliance-prototype.html)

---

## 1. 设计目标与核心原则

1. **四端体验与策略 100% 一致**：iOS、Android、HarmonyOS 与 Web 共享同一份 Gateway 侧策略真源（`GET /api/config` → `config.compliance.effective`），并通过现有的 `gateway / config.reload` 实时事件热同步，**三端绝不硬编码地区或合规策略**。
2. **克制的 Calm Intelligence 视觉**：严格遵循 [ui-design-system.md](../ui-design-system.md) 与 Web 端 [aigc-disclosure.tsx](../../../web/src/features/compliance/aigc-disclosure.tsx) 的视觉语言——`minimal` 下柔和低噪，`cn-gb45438` 下清晰可辨（对比度 ≥ 4.5:1），`off` 下完全隐藏。
3. **补齐移动端独有高风险链路**：
   - 修复 iOS 图片分享/保存经 `UIImage` 重编码洗掉 GB 45438 隐式元数据的隐蔽缺陷；
   - 补齐移动端独有的**实时语音 / 摄像头视觉通话**、**锁屏/切后台纯语音 800Hz `"AI"` 摩尔斯提示音**、**智能通话摘要卡片**、**折叠屏/分屏窗格绑定**；
   - 补齐面向 **App Store 中国区** 与 **华为应用市场（HarmonyOS NEXT）** 审核所需的设置页合规面板、标识说明与举报反馈入口。

---

## 2. 统一数据契约（单一事实源）

### 2.1 复用现有 Gateway API（无需新建端点）

三端通过现有接口读写合规配置，与 Web [compliance-api.ts](../../../web/src/features/compliance/compliance-api.ts) 字段完全对齐：

- **读取**：`GET /api/config` → `payload.config.compliance`
- **更新**：`PATCH /api/config` → `{ compliance: { profile?, identity?, overrides? } }`（`locked === true` 时前端置灰只读）
- **热同步**：监听三端已接入的 Realtime 事件 `topic = "gateway", event = "config.reload"`，触发重新拉取并刷新本地缓存。

```json
{
  "profile": "auto",
  "locked": false,
  "source": "platform_region",
  "identity": {
    "contentProducer": "xopc",
    "contentPropagator": "xopc-share"
  },
  "effective": {
    "configuredProfile": "auto",
    "profile": "cn-gb45438",
    "source": "platform_region",
    "locked": false,
    "media": {
      "explicitPreviewBadge": true,
      "distinguishSynthesisFromGeneration": true,
      "embedImplicitMetadata": "all"
    },
    "chat": {
      "persistentNotice": "prominent",
      "backgroundNotificationTag": true,
      "preserveOnCancelled": true
    },
    "office": {
      "fullGenerationBadge": true,
      "partialAssistIndicator": true,
      "exemptMechanicalActions": true
    },
    "voice": {
      "screenBadge": true,
      "audioOnlyCue": "morse-ai",
      "audioCueFrequencyHz": 800,
      "audioCueUnitMs": 120,
      "audioCueRelativeDb": -1.5
    },
    "share": {
      "explicitBanner": true,
      "propagatorMetadataOnDownload": true
    },
    "inbound": {
      "inspectAigcMetadata": true,
      "surfaceProvenanceHint": true
    }
  }
}
```

### 2.2 离线 / 冷启动兜底策略

- 连接成功时将最近一次 `ComplianceConfigState` 持久化到本地（iOS `UserDefaults`、Android `SharedPreferences`、HarmonyOS `Preferences`，按 `gatewayProfileId` 隔离）。
- 未拿到服务端快照前使用与 Web 一致的 `DEFAULT_COMPLIANCE_POLICY`（`minimal` 语义）；**若为国内商店发行包（通过编译宏 / Flavor 标记），首次离线冷启动兜底值可设为 `cn-gb45438` 视觉默认，连上 Gateway 后立即以服务端 `effective` 为准**，避免审核员未登录或弱网态截屏时漏标。

---

## 3. Gateway 侧轻量增量（2 处）

| 编号 | 文件 | 改动内容 | 目的 |
|---|---|---|---|
| G-1 | `src/gateway/hono/routes/voice.ts` | `POST /api/voice/speech` 请求体新增可选字段 `audioOnlyContext?: boolean` 与 `chunkIndex?: number`；仅当 `audioOnlyContext === true && (chunkIndex ?? 0) === 0` 时透传给 `speak()` 的 `audioOnlyContext: true` | 解决移动端 `ChatReadAloud` / `assistantAudioAutoplay` 按句分块请求 TTS 时，锁屏态每句重复播报提示音或无法感知锁屏的问题 |
| G-2 | `src/gateway/hono/routes/media.ts` / 附件序列化 | 在生成媒体列表/消息附件元信息中透出 `aigcKind?: 'generate' \| 'synthesize'`（与下载响应头 `X-XOPC-AIGC-Kind` 保持一致） | 三端卡片渲染阶段即可直接区分「AI 生成」与「AI 合成」，无需额外 HEAD 请求 |

---

## 4. 三端完整改动清单（精确到文件）

### 4.1 公共基础层：合规状态订阅与本地缓存（M-P0）

| 平台 | 新增 / 修改文件 | 职责 |
|---|---|---|
| **iOS** | 新增 `Core/Models/CompliancePolicy.swift`<br>新增 `Core/Networking/GatewayClient+Compliance.swift`<br>新增 `Core/State/ComplianceStore.swift`<br>修改 `Core/Networking/RealtimeRunSocket.swift` | 定义 `ComplianceConfigState` / `CompliancePolicySnapshot`（`Codable`）；实现 `fetchComplianceConfig()` 与 `patchComplianceConfig()`；`@Observable` 单例/环境对象监听 `config.reload`（已在 L184 派发）并按 Gateway 缓存到 `UserDefaults`。 |
| **Android** | 新增 `gateway/CompliancePolicy.kt`<br>修改 `gateway/GatewaySession.kt`<br>修改 `ui/main/GatewayViewModel.kt`（L744 `config.reload` 分支） | 定义 `@Immutable data class CompliancePolicySnapshot`；在 `GatewaySession` 封装 `GET/PATCH /api/config`；在 `GatewayViewModel` 暴露 `complianceState: StateFlow<ComplianceConfigState>`，收到 `gateway / config.reload` 自动刷新并缓存至 `SharedPreferences`。 |
| **HarmonyOS** | 新增 `model/compliance.ets`<br>新增 `service/complianceStore.ets`<br>修改 `viewmodel/chatPaletteViewModel.ets` 或全局 Realtime 分发器 | 定义 `XopcComplianceConfigState` / `@ObservedV2 ComplianceStore`；复用 `gateway / config.reload` 事件热更新并缓存到 `Preferences`。 |

---

### 4.2 M-P0：隐式元数据防丢失 + 对话窗格常驻标识

#### 1. 修复 iOS 图片导出重编码丢失隐式元数据（高危缺陷）

- **现状缺陷**：[ChatImageGalleryView.swift](../../../apps/mobile-ios/XopcMobile/Features/Assistant/ChatImageGalleryView.swift#L131-L139) 使用 `ShareLink(item: Image(uiImage: activeImage), ...)`，SwiftUI 会将 `UIImage` 重编码，彻底剥离 Gateway 写入的 PNG `iTXt` / JPEG `XMP` GB 45438 元数据。
- **改动方案**：
  - 修改 `ChatImageGalleryView.swift`：保留图片对应的原始 `Data`（或通过 `GatewayClient.downloadGeneratedMedia` 落盘到临时目录），将「分享」改为 `FileShareSheet(url: rawTempFileURL)`，新增「保存到相册」直接调用 `PHAssetCreationRequest.forAsset().addResource(with: .photo, data: rawData, options: nil)`。
  - **验收标准**：从 iOS 相册取回保存的 AI 生成图片，执行 `inspectAigcMetadata` 能稳定读出完整的 `AIGC` JSON（含 `Label` / `ContentProducer` / `ProduceID`）。
- **Android / HarmonyOS 核查结论**：
  - Android [ChatMessageContent.kt](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/ChatMessageContent.kt#L1373-L1394) 已直写原始 `bytes`，仅需补齐「保存到相册（MediaStore 直写原始流，不经 `Bitmap.compress`）」并加单测防回归。
  - HarmonyOS [GeneratedMediaView.ets](../../../apps/mobile-harmony/entry/src/main/ets/view/GeneratedMediaView.ets#L228-L230) 视频已走原始流；图片预览保存需确认同样直写原始 `ArrayBuffer`（禁用 `image.createImagePacker()` 重打包）。

#### 2. 对话 & SideChat & 折叠屏分屏常驻提示条

与 Web [ChatComplianceNotice](../../../web/src/features/compliance/aigc-disclosure.tsx#L16-L59) 行为 100% 对齐：

- **渲染规则**：
  - `persistentNotice == 'off'`：不渲染；
  - `persistentNotice == 'subtle'`（`minimal`）：居中 11pt/sp 次要文字（对比度 ≥ 4.5:1），无边框；
  - `persistentNotice == 'prominent'`（`cn-gb45438`）：居中圆角胶囊（`surface-panel` + `1px border-edge` + `11.5pt/sp medium`）；
  - **窄窗格自适应（TC260《智能对话》7.1a 折叠屏/分屏/SideChat）**：当所在窗格可用宽度 `< 360pt/dp/vp` 时，自动切换为完整短文案 `"AI 生成"` / `"AI-generated"`，严禁截断成 `"内容由 AI 生..."`；
  - **绑定策略**：嵌入对话窗格 Composer 底部，流式生成、中断/取消、半屏/分屏/折叠展开切换时始终随窗格稳定展示。

| 平台 | 公共组件 | 接入位置 |
|---|---|---|
| **iOS** | 新增 `Features/Compliance/ChatComplianceNotice.swift` | 主对话 Composer 底部、`SideChatSheetView.swift` 底部、`ProjectAssistantChat.swift` / `AutomationSetupChat.swift` |
| **Android** | 新增 `ui/compliance/ChatComplianceNotice.kt` | `AssistantComposer.kt`（通过 `BoxWithConstraints` 读取 `maxWidth < 360.dp`）、`SideChatSheet.kt` |
| **HarmonyOS** | 新增 `view/ComplianceNotice.ets` | 主对话输入栏底部、`SideChatSheet` 底部（通过 `onAreaChange` 感知折叠屏/分屏窗格宽度 `< 360vp`） |

---

### 4.3 M-P1：全场景显式标识 + 设置页合规面板（与 Web 同构）

#### 1. 通用徽章组件 `AigcBadgePill`

统一 5 种变体（与 Web `AigcBadgePill` 一一对应）：

| Variant | 受控开关 | 默认文案（中文 / EN） | 视觉样式 |
|---|---|---|---|
| `media` | `media.explicitPreviewBadge` | `AI 生成` / `AI 合成`（受 `distinguishSynthesisFromGeneration` 控制） | 柔和中性胶囊（深色预览图上使用半透明深底白字高对比度胶囊） |
| `task` | `chat.backgroundNotificationTag` | `AI 生成` / `AI-generated` | 中性胶囊（`surface-panel` + `border-edge`） |
| `office-full` | `office.fullGenerationBadge` | `AI 生成` / `AI-generated` | 中性胶囊 |
| `office-partial` | `office.partialAssistIndicator` | `✦ AI` | 品牌蓝柔底胶囊（`accent-soft` + `accent-fg`） |
| `voice` | `voice.screenBadge` | `AI 实时语音 · 内容由 AI 生成`（或简版 `AI 生成`） | 中性/柔蓝胶囊 |

#### 2. 各业务场景落点

| 场景 | 规范条款 | iOS 改动点 | Android 改动点 | HarmonyOS 改动点 |
|---|---|---|---|---|
| **生成媒体（图/视频/音乐）** | GB 45438 /《终端智能助手》第 8 章 | [GeneratedMediaView.swift](../../../apps/mobile-ios/XopcMobile/Features/Assistant/GeneratedMediaView.swift)、`GeneratedVideoDrawer.swift`、`ChatImageGalleryView.swift`、`GeneratedMusicPlayback.swift` | [GeneratedMediaPanel.kt](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/GeneratedMediaPanel.kt)、`ChatMessageContent.kt`、`MusicPlaybackUi.kt` | [GeneratedMediaView.ets](../../../apps/mobile-harmony/entry/src/main/ets/view/GeneratedMediaView.ets)、`generatedMusicPlayback.ets` |
| **智能通话摘要卡片** | 《终端智能助手》第 9 章 | [VoiceCallSummaryCard.swift](../../../apps/mobile-ios/XopcMobile/Features/Assistant/VoiceCallSummaryCard.swift) 标题行右侧 + 导出操作提示 | [VoiceCallSummaryCard.kt](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/VoiceCallSummaryCard.kt) 标题行右侧 | [VoiceCallSummaryCard.ets](../../../apps/mobile-harmony/entry/src/main/ets/view/VoiceCallSummaryCard.ets) 标题行右侧 |
| **实时语音 & 摄像头视觉通话** | 《智能对话》8.1 / 8.3 | [RealtimeVoiceCallView.swift](../../../apps/mobile-ios/XopcMobile/Features/Assistant/RealtimeVoiceCallView.swift) 顶部状态区 + `RealtimeVoiceMiniBar.swift` | [RealtimeVoiceController.kt](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/RealtimeVoiceController.kt) 通话界面顶栏 & 相机画面角标 | [VoiceCallView.ets](../../../apps/mobile-harmony/entry/src/main/ets/view/VoiceCallView.ets) 顶部状态区 & 相机预览角标 |
| **后台任务卡片 / 笔记两级标识** | 《智能对话》7.2 /《辅助办公》第 6–7 章 | `ProgressView.swift`、`NoteDetailMedia.swift` / 笔记 AI 面板 | `TaskChatChrome.kt`、`NotesScreen.kt` | 进度/任务卡片、笔记编辑页 |
| **设置页「内容标识与合规」+ 商店审核入口** | 《标识办法》第 7 条 | [AppPreferencesView.swift](../../../apps/mobile-ios/XopcMobile/Features/Settings/AppPreferencesView.swift) 新增「内容标识与合规」二级页 + 「关于」页补齐标识说明与举报反馈入口 | [SettingsScreen.kt](../../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/SettingsScreen.kt) 新增合规二级页 + 「关于」页标识说明与举报入口 | [SettingsView.ets](../../../apps/mobile-harmony/entry/src/main/ets/view/SettingsView.ets) 新增合规二级页 + 「关于」页标识说明与举报入口 |

---

### 4.4 M-P2：锁屏/切后台纯语音提示音 & 入站元数据保真

#### 1. 锁屏 / 切后台纯语音 800Hz `"AI"` 摩尔斯提示音（TC260《智能对话》8.2b）

- **参数统一**（直接读取 `compliance.effective.voice`）：
  - 频率 `audioCueFrequencyHz`（默认 `800 Hz`，范围 `600–1000 Hz`）；
  - 短音基元 `audioCueUnitMs`（默认 `120 ms`，范围 `100–150 ms`）；
  - 节奏序列（国际摩尔斯 `"AI"`）：`·` (`1t`) · 间隔 `1t` · `—` (`3t`) · 字间 `3t` · `·` (`1t`) · 间隔 `1t` · `·` (`1t`)，每段起止加 10ms 余弦淡入淡出避免爆音；
  - 相对响度 `audioCueRelativeDb`（默认 `-1.5 dB`，随系统媒体音量同步调节）。
- **为什么推荐端侧轻量本地合成 + 服务端协同？**
  - 三端分别用 ~80 行纯 PCM 正弦波生成工具（iOS `AVAudioPCMBuffer`、Android `AudioTrack` / PCM 混入、HarmonyOS `oh_voice_audio.cpp`）即可零延迟触发，**同时覆盖两类场景**：
    1. **TTS 朗读（`ChatReadAloud` / `assistantAudioAutoplay`）**：当应用处于 `background` 或屏幕锁定态，在一条新助手回复的**第 1 个 chunk 播放前**触发一次；
    2. **实时语音通话（`RealtimeVoice`）**：当通话中 App 退到后台或锁屏，在 AI 首次开始说话（`assistant_speaking` 状态跃迁）前插入一次本地提示音，不增加 WebSocket 音频传输延迟。

#### 2. 入站图片压缩保留原始 `AIGC` 元数据

- 涉及文件：
  - iOS：`AttachmentPickerModifier.swift`、`DeviceDataTools+Content.swift`
  - Android：`ImageUploadOptimizer.kt`
  - HarmonyOS：`imageUploadOptimizer.ets`
- 策略：压缩前对原始字节执行轻量头部扫描（搜索 JPEG `APP1`/`XMP` 或 PNG `iTXt` 中的 `"AIGC"` 键），若命中则通过上传请求头 `X-XOPC-Inbound-AIGC`（或将提取出的最小 JSON 元信息回填进压缩后的 JPEG `APP1/COM`）透传给 Gateway，确保 `inspectInboundAigcMetadata` 不因客户端省流压缩而漏检。

---

## 5. 分阶段实施与验收矩阵

| 阶段 | 核心交付 | 验收要点 |
|---|---|---|
| **M-P0** | Gateway G-1/G-2 + 三端 `ComplianceStore` + iOS 图片导出元数据修复 + 三端对话/SideChat 常驻条 | 1) Web 改档位后三端在 1s 内自动刷新；<br>2) iOS 保存的 AI 图可被元工具读出 GB 45438 `AIGC` JSON；<br>3) 折叠屏/分屏/窄窗格不截断文字。 |
| **M-P1** | 生成媒体徽章（生成 vs 合成）+ 通话摘要卡标识 + 实时语音/相机通话标识 + 笔记两级标识 + 设置页合规面板 & 举报入口 | 1) `cn-gb45438` 下全场景显式标识完整，对比度 ≥ 4.5:1；<br>2) `minimal` 下视觉克制、无多余徽章噪音；<br>3) 满足华为应用市场与 App Store 中国区人工审屏项。 |
| **M-P2** | 锁屏/后台 800Hz `"AI"` 提示音 + 入站压缩 `AIGC` 元数据透传 | 1) 锁屏播报/后台通话首句前稳定响起 800Hz `"AI"` 节奏音，切回前台不误响；<br>2) 手机相册上传外部 AI 图经压缩后仍能触发 Gateway 入站来源识别。 |
