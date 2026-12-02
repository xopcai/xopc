# 移动端丝滑应用创作与微调交互 PRD

> **版本**：v1.0（Proposed） · **日期**：2026-12-02<br>
> **适用端**：iOS（M1 标杆：`apps/mobile-ios`）→ Android（`apps/mobile-android`）& HarmonyOS（`apps/mobile-harmony`）全端对齐<br>
> **上位基线**：[Spaces（自定义空间）产品与技术设计](./spaces-customizable-mobile-and-web-design.md) · [应用商店与官方精品应用目录设计](./apps-store-and-official-catalog.md) · [Local Apps PRD](./local-apps-prd.md) · [移动端三端统一设计与交互规范 v1.3](./mobile-design-system.md)

---

## 1. 背景、核心痛点与体验北极星

### 1.1 当前移动端现状诊断

当前移动端已完成底层容器（`WKURLSchemeHandler` + `SpaceNativeBridge` + `SpaceOfflineRecordsStore`）、商店直装、底栏拖拽 Pin 与基础悬浮微调条，但**“从想法到可用应用”的创作闭环**仍沿用桌面端对话流思路，存在 5 处明显体验断点：

| 断点 | 当前实现现状 | 用户真实体感 |
|---|---|---|
| **1. 伪入口跳转** | `SpacesHubView.swift` 顶部输入框实为按钮，点击即硬切至对话页并自动发送 `"帮我创建一个可安装的自定义应用，先问我想做什么。"` | 以为可以直接说需求，结果被强制跳转、被迫陷入多轮文字问答 |
| **2. 冷启动输入重** | 手机上打字描述 50 字规格成本高；灵感 Chip 与商店应用重叠，点击仍走从零对话生成 | 打字疲劳、且明明商店有类似应用却还要干等 60 秒重新造 |
| **3. 等待期焦虑失控** | 代码生成与 `390×844` 验收需 30–90s，用户在聊天流中面对工具日志干等，切走后无回拉 | 不知道卡死还是在做，切出 App 后忘了回来 |
| **4. 草稿/发布心智割裂** | 移动端用户偶遇“尚未发布可用版本”的草稿态卡片，需要理解 Draft / Release / Install | 手机端只关心“在做了”和“能用了”，中间态即故障感 |
| **5. 微调不直观且怕改坏** | `SpaceRefineBar.swift` 仅支持纯文字 + 3 个静态 Chip，改布局难描述，改坏无一键撤销 | 描述“左上角第二个按钮太小”极费劲，不敢随便继续改 |

### 1.2 核心设计原则（Mobile Creation Tenets）

1. **说一句 / 选一个，而不是写 PRD**：语音按住说、拍照/截屏参考、商店一键 Remix、对话上下文升格四路并进，输入步数压至 ≤ 1 步。
2. **先出 80 分活应用，再边用边调（Bias to Action）**：简单纯本地需求不反问，用聪明默认值直出成品；有分歧时仅用 **1 张原生结构化蓝图卡** 确认（0 打字）。
3. **手机端消灭「草稿」概念（Build = Ready）**：通过 `390×844` 自动验收且无新增高敏权限即自动发布并直开；首开预置 2–3 条示例数据，零空屏冷启动。
4. **建造绝不锁死用户（Async & Resumable）**：前 3 秒内即渲染图标/名称/结构预览，全程允许最小化或退后台，完成后通过通知/应用内横幅/灵动岛一键直达。
5. **改版零恐惧（Point, Speak & Instant Undo）**：支持「圈选画面 + 语音」精准微调、高频属性 0 延迟免 AI 直调、新版热切换后 10 秒内一键撤销回滚。

### 1.3 北极星与验收指标

| 指标 | 定义 | 目标值 |
|---|---|---|
| **起手到提交时长** | 点击创作入口 → 发出有效创作意图的中位耗时 | **≤ 8 秒**（语音 / 配方 ≤ 4 秒） |
| **首反馈时长（TTFF）** | 提交意图 → 看到应用标题/图标/蓝图雏形 | **≤ 2.5 秒** |
| **首次可用转化率** | 发起创作 → 成功打开可交互应用（含 Remix） | **≥ 85%**（自定义生成 ≥ 75%） |
| **假按钮 / 移动排版返工率** | 首版打开后 3 分钟内因布局溢出或按钮失效触发修复的比例 | **≤ 5%** |
| **创作留存转化（Pin 率）** | 新建并完成首次交互后 24h 内固定到底栏或次日复访率 | **≥ 40%** |

---

## 2. 端到端信息架构与四条创作路径

```mermaid
flowchart LR
  subgraph Entry["4 条低摩擦入口"]
    E1["我的应用顶部真创作卡\n语音 / 输入 / 拍照"]
    E2["商店应用详情 / 卡片\n先试用 -> 按我习惯改版"]
    E3["对话 / 笔记 / 任务\n一键升格为应用"]
    E4["灵感微配方 Chip\n2秒单手选项组合"]
  end

  subgraph Sheet["原生创作器 BottomSheet"]
    Match{"命中官方商店\n高匹配应用?"}
    RemixChoice["双路径推荐卡\n3秒改版现成 vs 从零定制"]
    Decide{"需求是否明确\n且低风险?"}
    Blueprint["原生蓝图确认卡\n0打字 · 开关+一键生成"]
  end

  subgraph Build["异步建造与自动发布"]
    Stage["建造舞台 / 可最小化\n结构 -> 绘制 -> 390x844自检"]
    AutoRel["自动发布 Release\n+ 预置示例数据"]
  end

  subgraph Run["成品与边用边调"]
    Open["全屏直开体验\n示例数据条 + 首用Pin引导"]
    Refine["圈选画面 + 语音微调\n热切换 + 10秒一键撤销"]
    Quick["原生0延迟直调\n改名/图标/配色/提醒/Pin"]
  end

  E1 & E3 & E4 --> Match
  E2 --> Stage
  Match -- "是" --> RemixChoice
  RemixChoice -- "用现成改版" --> Stage
  RemixChoice -- "从零定制" --> Decide
  Match -- "否" --> Decide
  Decide -- "明确" --> Stage
  Decide -- "需确认" --> Blueprint --> Stage
  Stage --> AutoRel --> Open
  Open --> Refine
  Open --> Quick
```

---

## 3. 完整状态机规范

### 3.1 创作与建造主状态机（Creation Session）

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Composing : 点击创作卡 / + / 上下文升格 / 配方
  Composing --> Idle : 下滑关闭或放弃草稿
  Composing --> MatchingStore : 提交意图（语音/文本/图片/配方）

  MatchingStore --> StoreSuggest : 命中官方高匹配应用（≤600ms）
  MatchingStore --> Analyzing : 未命中或匹配超时

  StoreSuggest --> InstallingRemix : 选择「用现成应用直接改版」
  StoreSuggest --> Analyzing : 选择「从零定制」
  InstallingRemix --> ReadyToOpen : 商店瞬装成功（未改需求直接开）
  InstallingRemix --> BuildingUI : 商店瞬装完成并附带用户定制诉求

  Analyzing --> BlueprintConfirm : 存在关键路径分歧或涉及外部能力权限
  Analyzing --> BuildingStructure : 简单纯本地需求（跳过追问）

  BlueprintConfirm --> BuildingStructure : 点击「立即生成」
  BlueprintConfirm --> Analyzing : 语音/文字补充修订
  BlueprintConfirm --> Idle : 取消创建

  BuildingStructure --> BuildingUI : 产出应用名/图标/主题/Collections
  BuildingUI --> MobileSelfCheck : 生成前端静态包
  MobileSelfCheck --> AutoRepairing : 390x844溢出/假按钮/JS报错
  AutoRepairing --> MobileSelfCheck : Coder自修复完成（最多自动2轮）
  AutoRepairing --> BuildFailed : 自修复超限或构建硬错

  MobileSelfCheck --> PermissionGate : 验收通过但含新增高敏权限
  MobileSelfCheck --> AutoPublishing : 验收通过且为Tier0纯本地

  PermissionGate --> AutoPublishing : 用户同意授权
  PermissionGate --> Idle : 拒绝并放弃

  AutoPublishing --> ReadyToOpen : 生成Release+写入SeedData+推送通知
  BuildFailed --> BuildingUI : 用户点「简化方案重试」
  BuildFailed --> Idle : 放弃并清理空壳

  ReadyToOpen --> OpenedFirstRun : 前台自动打开 / 用户点通知或横幅
  OpenedFirstRun --> [*]
```

### 3.2 应用内微调与热更新状态机（In-App Refine）

```mermaid
stateDiagram-v2
  [*] --> ViewingApp
  ViewingApp --> RefineComposing : 点击顶栏「微调」
  ViewingApp --> QuickTweaking : 点击顶栏「更多」-> 0延迟直调
  QuickTweaking --> ViewingApp : 即时生效

  RefineComposing --> VisualAnnotating : 点击「圈选画面」
  VisualAnnotating --> RefineComposing : 完成圈选回填标注图
  RefineComposing --> ViewingApp : 关闭

  RefineComposing --> RefiningInBackground : 提交文字 / 语音 / 标注图
  RefiningInBackground --> RefineFailed : 构建或自修失败（旧版不受影响）
  RefineFailed --> RefineComposing : 查看并重试
  RefineFailed --> ViewingApp : 忽略

  RefiningInBackground --> UpdateReady : 验收通过且未扩权
  RefiningInBackground --> RefinePermissionGate : 新增敏感权限
  RefinePermissionGate --> UpdateReady : 确认增量权限
  RefinePermissionGate --> ViewingApp : 拒绝

  UpdateReady --> SwappedWithUndo : 点击顶栏绿色胶囊「立即切换」
  SwappedWithUndo --> ViewingApp : 10秒结束保留新版 / 点击撤销立即rollback
```

---

## 4. 页面线框与交互规范（`390×844 pt`）

严格遵循 [mobile-design-system.md](./mobile-design-system.md)：
- 色彩层级：`canvas` → `panel` → `input`（无装饰硬描边与重阴影）；
- 栅格与热区：页面左右边距 `16pt`、Sheet 内边距 `20pt`、按钮最小热区 `44×44pt`、Sheet 遵循 `MobileSheetPreset` 4 档高度预设；
- 动效与触觉：复用 `MobileMotion`（`140 / 180 / 220 / 230 / 280 / 1200ms` + `reduceMotion` 守卫）与分级 `.sensoryFeedback`。

### 核心表面清单
1. **表面 A（`SpacesHubView` 顶部真创作卡 + 建造中进度卡）**：左侧相机选图、中间真输入入口拉起 `SpaceCreatorSheet`、右侧麦克风按住说话松手即创、下方微配方胶囊、列表顶部承接正在建造中的应用卡片。
2. **表面 B（`SpaceCreatorSheet`）**：自由创作态（文本 + 语音 + 参考图） / 微配方 0 打字单手态 / 商店高匹配双路径推荐卡（2 秒直装 / Remix / 从零定制）。
3. **表面 C（`BlueprintConfirm` 原生蓝图确认卡）**：应用图标名称头 + 3–4 个默认勾好的功能开关 + 一行人话隐私说明 + 「立即开始制作」。
4. **表面 D（建造舞台 + 后台异步横幅）**：前 3 秒实时展现图标/标题/数据结构雏形、4 阶段产品化进度条、随时「后台继续」，完成后 App 内顶部悬浮横幅 + 系统本地通知一键直达。
5. **表面 E（成品首开态）**：`seed-*` 示例数据提示条（一键清空示例数据，不动用户数据） + 首次真实交互后轻量浮出 1 次底栏 Pin 引导。
6. **表面 F（`SpaceRefineBar` + `SpaceVisualAnnotationOverlay`）**：截图涂抹圈选画布 + 语音输入 + 动态建议芯片 + 顶栏后台改版胶囊 + 切换后 10 秒 `MobileUndoBar` 一键回滚。
7. **表面 G（`SpaceQuickSettingsSheet` 0 延迟原生直调）**：改名、换 Emoji 图标、4 套主题强调色即时生效、底栏固定、历史版本列表与一键回滚、示例数据清理与卸载。

---

## 5. 后端增量契约与分阶段交付

- **Gateway 路由**（全部同步注册 `lazy-bundles.ts` 与 `gateway-scopes.ts`）：
  - `GET /api/local-apps/mobile-jobs`（`workspace.read`）
  - `POST /api/local-apps/mobile-create`（`workspace.write`）
  - `POST /api/local-apps/:appId/blueprint/confirm`（`workspace.write`）
  - `POST /api/local-apps/:appId/mobile-publish`（`workspace.write`）
  - `DELETE /api/local-apps/:appId/mobile-job`（`workspace.write`）
  - `PATCH /api/local-apps/:appId/quick-settings`（`workspace.write`）
  - `DELETE /api/local-apps/:appId/records/seed`（`workspace.write`）
  - `POST /api/local-apps/:appId/rollback`（`workspace.write`）
  - 增强 `POST /api/local-apps/:appId/mobile-refine`（支持 `annotatedImage`、`selectionHint`、`autoPublishIfSamePermissions`）
- **实时事件**：通过既有 `local_app.*` 通道广播 `local_app.build.stage`（同步写入 `sessions` realtime topic）。
- **交付节奏**：
  - **Phase 0**：Gateway 编排/自动发布/示例数据 + iOS 极速创作与后台回拉闭环；
  - **Phase 1**：蓝图确认卡 + iOS 圈选/语音微调/热切换撤销 + 0 延迟直调面板；
  - **Phase 2**：Android / HarmonyOS 全端对齐 + 对话/笔记一键升格 + Live Activity 灵动岛。
