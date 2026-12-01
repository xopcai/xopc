# Spaces（自定义空间）：移动端与 WebUI 产品与技术设计方案

> 状态：已对齐定稿（Proposed） · 2026-12-01  
> 命名修订说明（2026-12-01）：为避免与仓库内既有的「项目（长期事项空间）」与「资料库 / 文件空间」发生中文术语冲突，**全端面向用户的产品命名统一对齐为「应用 / 应用工坊（Apps / App Studio）」**（Web 主路由 `/local-apps`，保留 `/spaces` 兼容别名；手机侧栏分组为「我的应用 / 全部应用与新建」）。底层数据表（`space_layout_settings`）、API 路径（`/api/spaces/layout`）及内部模块命名维持向后兼容。  
> 适用范围：Gateway、`packages/gateway-contract`、`packages/extension-ui-sdk`、`src/local-apps/`、`web/`、`apps/mobile-{ios,android,harmony}`  
> 相关基线：[Local Apps PRD](./local-apps-prd.md) · [移动端底部 Tab 与路由架构设计](./mobile-bottom-tab-routing-design.md) · [Space 成果库设计](./space-product-technical-design.md) · [Space 工作簿](./space-workbooks.md)

---

## 1. 背景与外部调研结论

### 1.1 Meta Muse Spaces 与同类产品启示

围绕「让用户通过自然语言构建可长期使用的专属空间 / 个人微应用」，2025–2026 年行业形成四类代表范式：

- **Meta Muse Spaces**：核心突破在于将易逝的线性对话沉淀为常驻空间，支持直接点按交互 + 对话改造、Pin 到主导航/侧栏、**按星期/时段自动调度显隐**，以及借助后台 Connectors 静默更新状态。但在社区真实反馈中也暴露出五类典型陷阱：**假按钮（Dummy Button，界面按钮未绑定真实动作）**、创建伪入口摩擦、深度编辑天花板、权限不透明与空间泛滥。
- **Wabi**：聚焦移动端拇指热区体验，把聊天疲劳（type-type-type）转为触控微应用（tap-tap-tap），并强调轻量化模板 Remix。
- **Google GenTabs (Disco) & A2UI**：强调「基于现有上下文一键升格」而非空白提示词冷启动，并用声明式协议兼顾安全与原生性能。
- **Claude Artifacts / MCP Apps & Notion**：前者提供无限交互表现力（沙盒 Web 微应用），后者以「结构化数据表 + 多视图 + Agent 同源读写」根治假按钮与数据孤岛问题。

### 1.2 结合 xopc 现有资产的切入策略

xopc 已具备显著的底座优势，但存在跨端断层：

1. **已有强底座**：
   - `src/local-apps/` 已完整实现沙盒构建、隔离预览 Worker、能力契约校验（[`src/local-apps/capabilities/contracts.ts`](../../src/local-apps/capabilities/contracts.ts)）、外部连接器租约与审批（[`src/local-apps/p1-services.ts`](../../src/local-apps/p1-services.ts)）、受控 AI 委托（[`src/local-apps/capabilities/delegate.ts`](../../src/local-apps/capabilities/delegate.ts)）、自动化提案审批（[`src/local-apps/automation-proposals.ts`](../../src/local-apps/automation-proposals.ts)）以及执行权威与费用上限护栏（[`src/local-apps/execution-authority.ts`](../../src/local-apps/execution-authority.ts)）。
   - 三端移动端导航引擎均已预埋 `pinnedSpace` 动态 Tab 架构（[`MobileTabNavigation.swift`](../../apps/mobile-ios/XopcMobile/App/MobileTabNavigation.swift)、[`MobileTabNavigation.kt`](../../apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/MobileTabNavigation.kt)、[`mobileTabNavigation.ets`](../../apps/mobile-harmony/entry/src/main/ets/common/mobileTabNavigation.ets)）。
   - WebUI 与移动端均已将原 `src/space/` 成果库统一展示为「资料库 / Library」。
2. **核心断层**：移动端尚无 Local Apps 运行容器与 JSBridge；`client.storage` 仅为孤立无 Schema KV，Ada 与定时自动化无法直接结构化读写；缺乏移动端视觉与视口验收门禁；缺少电脑休眠时的离线读写机制与跨端调度编排。

---

## 2. 已对齐的核心产品与架构决策

| 决策域 | 定稿决策 |
|---|---|
| **1. 品牌与 IA** | 统一合并为 **「Spaces（空间）」** 品牌，整合轻量日常自定义空间与原「应用工坊 / Local Apps」；源码、关联项目与验收用例下沉为「高级/开发者模式」。原 `src/space/` 成果库全端保持统一命名 **「资料库 / Library」**。 |
| **2. 技术路线** | **L3 受控 WebView 优先**：直接复用 `src/local-apps/` HTML/CSS/JS 沙盒与安全治理底座，首期补齐移动端受控 WebView + Native JSBridge，使同一份 Space 代码跨端运行于 Web / Electron / iOS / Android / HarmonyOS；L1 声明式原生渲染引擎留待后续按高频场景评估。 |
| **3. 移动端导航与 Pin** | 激活三端已预埋的 `pinnedSpace(id)` 槽位模型：底栏上限严格 ≤ 5 槽，`Ada` 永久锁定第 1 槽，最多 Pin **1–2 个**自定义 Space（被替换出的低频原生 Tab 自动升至侧栏顶部）；侧栏顶部设「我的空间」分组收纳全部 Spaces。 |
| **4. 创作与迭代分工** | 移动端支持**全流程轻量化创作 + Space 内底部悬浮微调条**（语音/文字叫 Ada 改版、热刷新、原生审批、一键 Pin）；WebUI 演进为 **Space Studio**（双视口预览、离线模拟、结构化数据表、自动化与费用检查、远程编排手机底栏、高级源码视图）。 |
| **5. 质感与「活数据」** | ① `packages/extension-ui-sdk` 内置 **Space Mobile UI Kit + Design Tokens** 并接入 `390×844` 移动视口自动验收；② 新增 **结构化数据表 API（`client.records`）**，让 HTML Space、Ada 对话与定时 Automations 共享读写同一套结构化数据。 |
| **6. 电脑休眠离线策略** | 按不可变 `releaseId` 缓存静态包 + `client.records` 快照；电脑休眠/断连时手机秒开 Space，支持离线读写（按 Gateway 隔离的本地变更队列 + `clientMutationId` 幂等回写，冲突保留双方副本）；依赖在线 AI / 连接器 / 自动化的按钮置灰提示「电脑离线」。 |
| **7. Native JSBridge 与审批** | 完整对齐 [`extension-message-router.ts`](../../web/src/features/extensions/extension-message-router.ts) 协议，权限授权 / 自动化提案 / 连接器调用全部走移动端原生 BottomSheet；额外开放低风险手机能力（`device.haptics`、`media.pickImage`、`ui.share`），Web 端优雅降级。 |
| **8. 调度与多端 Pin 同步** | 场景/时段调度规则（星期/时段 + 状态触发）全局共享；Pin 槽位按端型分离（Desktop 侧栏可多选 vs Mobile 底栏 1–2 槽），支持在 WebUI 远程预览与管理手机端 Pin 布局。 |
| **9. 交付节奏** | **M1**：Gateway + SDK + WebUI Space Studio + **iOS** 标杆闭环；**M2**：协议对齐落地 **Android** 与 **HarmonyOS** + 系统分享直入 Space + `.xopc-space.json` 脱敏模板导出/Remix；**M3**：基于 `client.records` 摘要投影的 OS 桌面小组件。 |

---

## 3. 总体系统架构

```mermaid
flowchart TB
  subgraph Clients["客户端运行时（同一套 Space Bundle 跨端运行）"]
    Web["WebUI / Electron：Space Studio + ExtensionIframeHost"]
    IOS["iOS（M1 标杆）：WKWebView + Native JSBridge + SQLite 离线库"]
    AndHar["Android / HarmonyOS（M2 对齐）：WebView / ArkWeb + 同构 JSBridge"]
  end

  subgraph SDK["@xopcai/extension-ui-sdk 升级层"]
    Transport["Unified Transport：自动探测 iframe postMessage 或 Native Bridge"]
    UIKit["Space Mobile UI Kit CSS + Host Theme / SafeArea / TabBar Inset Tokens"]
    RecordsSDK["client.records（结构化集合 + 离线感知） + client.device（haptics / photo / share）"]
  end

  subgraph Gateway["xopc Gateway（本地主机 / 常驻节点）"]
    SpaceSvc["Space / LocalApp Service（Release 打包、390x844 验收、Pin & Schedule）"]
    RecordsStore["SQLite：local_app_records + local_app_record_mutations（幂等合并 + 冲突副本）"]
    Gov["既有安全治理底座：CapabilityDispatcher · LocalAppResourceScopes · AutomationProposals · ExecutionAuthority"]
    AgentTools["Agent 读写工具：space_records_* + space-builder 技能"]
  end

  Web & IOS & AndHar <--> Transport
  Transport <--> SpaceSvc & RecordsStore & Gov
  AgentTools <--> RecordsStore & SpaceSvc
```

---

## 4. 共享底座与后端契约设计（Gateway & SDK）

### 4.1 结构化数据表：`client.records`

在现有无 Schema KV（`client.storage`）之上增加托管结构化集合，使 Space 成为可被人类与 Agent 协同读写的活系统：

1. **Manifest 声明（`xopc.extension.json` 扩展 `ui.collections`）**：
   ```json
   {
     "ui": {
       "collections": [
         {
           "name": "expenses",
           "title": "支出记录",
           "fields": [
             { "key": "title", "type": "string", "required": true },
             { "key": "amount", "type": "number", "required": true },
             { "key": "category", "type": "enum", "values": ["餐饮", "交通", "住宿", "购物"] },
             { "key": "paid", "type": "boolean", "default": false },
             { "key": "date", "type": "date" }
           ]
         }
       ]
     }
   }
   ```
2. **SQLite 新增表（接入既有 `src/storage/sqlite/upgrades/` 升级链与升级前 WAL 备份）**：
   - `local_app_records`：`extension_id`、`collection`、`record_id`、`data_json`、`version`（自增整数乐观锁）、`updated_at_ms`、`updated_by`（`user` \| `agent` \| `automation`）、`deleted_at_ms`。
   - `local_app_record_mutations`：`extension_id`、`client_mutation_id`（客户端幂等键）、`record_id`、`applied_version`、`created_at_ms`。
   - `local_app_presentation`：`extension_id`、`desktop_pin_order`、`mobile_pin_slot`（`null` \| `0` \| `1`）、`schedule_json`（星期/时段/状态浮现规则）、`replaced_mobile_tabs_json`、`widget_projection_json`（M3 预留）。
3. **Agent 与自动化同源工具**：
   - 新增工具 `space_records_list`、`space_records_upsert`、`space_records_delete`，遵循既有权限范围与 `execution-authority.ts` 约束。
   - 对话中或后台定时任务写入记录后，通过 Gateway Realtime WebSocket 推送 `local_app.records.delta`，各端局部热刷新。

### 4.2 `@xopcai/extension-ui-sdk` 跨端升级

1. **Unified Transport（[`packages/extension-ui-sdk/src/transport.ts`](../../packages/extension-ui-sdk/src/transport.ts)）**：
   - Web iframe 环境保持既有 `window.parent.postMessage` 行为不变。
   - 移动端 WebView 由宿主在 `documentStart` 注入 `window.__XOPC_NATIVE_BRIDGE__`（iOS `WKUserScript` / Android `JavascriptInterface` / Harmony `javaScriptProxy`），Transport 自动探测并复用完全相同的 `ExtensionRequest` / `HostResponse` / `HostEvent` JSON 信封，现有 Space 业务代码零改动即可三端运行。
2. **Space Mobile UI Kit & Host Tokens**：
   - 随 [`scaffoldLocalApp`](../../src/local-apps/scaffold.ts) 默认提供轻量无依赖 CSS Kit，自动消费宿主注入的实时变量：
     - 主题色与排版（对齐 [`standalone-html-tokens.ts`](../../src/shared/standalone-html-tokens.ts) 及移动端暖中性色 `#F7F7F5` / 深色层级）；
     - 安全区与底栏避让：`--xopc-safe-top`、`--xopc-safe-bottom`、`--xopc-tabbar-inset`（作为 L0 底栏 Tab 运行时自动预留 Floating Pill 高度）；
     - 环境属性：`data-xopc-platform`（`ios|android|harmony|web`）、`data-xopc-surface`（`tab|fullscreen|preview`）、`data-xopc-connectivity`（`online|offline`）。
   - 内置常用原生感样式原语（卡片、分段状态过滤、最小 `44px` 触控按钮、底部吸底操作条、离线自动置灰 `[data-requires-online]`）。
3. **新增 SDK 接口**：
   - `client.records.list(collection, query?)` / `upsert(collection, record)` / `delete(collection, id)` / `onChange(collection, handler)`
   - `client.connectivity.getState()` / `onChange(handler)`
   - `client.device.haptics(style)`、`client.media.pickImage(opts)`、`client.ui.share(payload)`（Web 端自动降级为 no-op / 文件选择 / 复制或 Web Share）

### 4.3 移动端视口验收门禁（Mobile Readiness Gate）

扩展 [`src/local-apps/acceptance.ts`](../../src/local-apps/acceptance.ts) 与构建校验：除桌面视口外，发布与预览前自动在 **`390×844`（2x DPR，浅色 & 深色）** 下校验：
- 无横向滚动溢出（`scrollWidth <= innerWidth + 1`）；
- 主要可交互控件尺寸满足移动端触控热区要求，且未被 `--xopc-tabbar-inset` 遮挡；
- 关键业务按钮经 `acceptance.json` 验证确实触发了真实的数据写入、能力调用或自动化提案，而非无副作用的 Dummy Button；
- 无未捕获异常或越权外链请求。失败诊断自动回喂给 Coder Agent 修复。

### 4.4 Gateway API 契约（`packages/gateway-contract` & `lazy-bundles.ts`）

| 路由 | 用途 |
|---|---|
| `GET /api/local-apps/:id/bundle/:releaseId` | 按不可变 `releaseId` 下发静态资源包与 SHA-256 清单，支持 ETag / 条件缓存，供移动端本地持久化 |
| `GET / POST / PATCH / DELETE /api/local-apps/:id/records/:collection...` | 结构化记录在线查询与写入（支持 `sinceCursor` 增量拉取） |
| `POST /api/local-apps/:id/records/sync` | 移动端离线变更队列批量回写（按 `clientMutationId` 幂等去重，遇版本冲突返回 `conflicts[]`） |
| `GET / PATCH /api/spaces/layout` | 读写多端 Pin 布局（`desktopPins`、`mobilePins`、`replacedMobileTabs`）与全局调度规则（`schedules`） |
| `POST /api/local-apps/:id/mobile-refine` | 承接移动端悬浮微调条提交的迭代指令，自动附带当前视口与集合上下文并推送构建进度 |

> 所有新增认证路由同步更新 [`src/gateway/hono/routes/lazy-bundles.ts`](../../src/gateway/hono/routes/lazy-bundles.ts) 匹配器，在 [`lazy-bundles.test.ts`](../../src/gateway/hono/routes/__tests__/lazy-bundles.test.ts) 补充正反例断言，并通过运行态已认证 Gateway 验证。

---

## 5. 移动端深度设计方案（M1 iOS → M2 Android / HarmonyOS）

### 5.1 动态底栏（激活 `pinnedSpace(id)`）与侧栏架构

遵循 [移动端底部 Tab 与路由架构设计](./mobile-bottom-tab-routing-design.md) 的四级路由与显隐铁律：

1. **底栏最多 5 槽（触控热区底线）**：
   - `Ada` 永久锁定第 1 槽；用户最多将 **1–2 个**自定义 Space（或 1 个常驻 Space + 1 个「按时段自动调度槽」）Pin 到底栏。
   - Pin 到底栏时，由用户选择替换哪一个低频原生 Tab（如 `资料库` 或 `笔记`），被替换出的原生入口**自动置顶到左侧抽屉「工作入口」区**，保证 1 滑 1 点可达。
   - **L0 运行态（已 Pin 在底栏）**：显示底部 Floating Pill，并向 WebView 注入精确的 `--xopc-tabbar-inset`；顶部为宿主原生精简栏（左侧 `=` 侧栏按钮、Space 图标/名称与同步微状态、右侧 `✨ 微调` 与 `⋯ 更多`）；仅在左侧 `24–48pt` 边缘过渡带且 WebView 未消费横滑时响应拉出侧栏手势。
   - **L1 运行态（从未 Pin 入口打开）**：压入当前激活 Tab 的 L1 导航栈，自动隐藏底栏，顶栏左侧 `< 返回`，系统边缘右滑返回，WebView 全屏展示。
2. **侧栏（`ChatSidebar`）顶置「我的空间」分组**：
   - 紧接「搜索对话」下方，按「当前时段命中 > 已固定 > 最近使用」排序，支持左滑快速「固定到底栏 / 调度设置 / 归档」，标题栏右侧直接提供 `+ 新建`。
3. **场景/时段自动调度**：
   - 动态调度槽共享全局 `schedule_json`（星期/时段规则 + 状态优先规则，如「有待审批项或阈值触发时优先浮现」）。
   - 调度切换只在用户返回主屏或前台唤醒时生效，绝不在当前页面操作中途强制跳转。

### 5.2 受控 WebView + Native JSBridge + 离线同步闭环

```mermaid
sequenceDiagram
  participant App as Space WebView (ui/app.js)
  participant Bridge as Native JSBridge (Swift/Kotlin/ArkTS)
  participant LocalDB as Mobile SQLite Cache & Queue
  participant GW as xopc Gateway

  App->>Bridge: ui.connect
  Bridge->>App: host.init (theme, locale, safeArea, tabBarInset, connectivity)
  App->>Bridge: records.list("expenses")
  alt 在线
    Bridge->>GW: GET /api/local-apps/:id/records/expenses?sinceCursor=...
    GW-->>Bridge: records + cursor
    Bridge->>LocalDB: 更新本地快照
    Bridge-->>App: records
  else 电脑休眠 / 离线
    Bridge->>LocalDB: 读取本地快照 + 合并未同步本地队列
    Bridge-->>App: records (meta: { offline: true })
  end

  App->>Bridge: records.upsert("expenses", item)
  Bridge->>LocalDB: 立即写入本地快照 + 入队(clientMutationId)
  Bridge-->>App: 立即返回乐观结果
  opt 在线或重连后
    Bridge->>GW: POST /api/local-apps/:id/records/sync
    GW-->>Bridge: ack / conflicts
    Bridge->>App: event local_app.records.delta
  end

  App->>Bridge: capability.call / automation.reviewProposal
  Bridge->>Bridge: 原生 BottomSheet 展示权限与影响范围
  Bridge->>GW: 提交审批并执行
  GW-->>Bridge: 执行回执
  Bridge-->>App: response
```

#### 安全、隔离与性能护栏
- **自定义本地源加载**：
  - iOS：`WKURLSchemeHandler`（`xopc-space://<extensionId>/<releaseId>/ui/index.html`）从沙盒本地缓存加载并做 SHA-256 校验；
  - Android：`WebViewAssetLoader` 自定义 `PathHandler` 映射独立源 `https://<extensionId>.space.xopc.invalid/`；
  - HarmonyOS：ArkWeb `onInterceptRequest` 返回校验后的本地 `WebResourceResponse`。
- **零凭据泄漏**：Gateway Token 永不进入 WebView JS 环境；外链导航一律拦截交系统浏览器安全打开；所有权限、自动化提案、连接器调用审批强制走移动端原生 BottomSheet，WebView 无法伪造或绕过。
- **内存与保活**：仅对当前底栏 Pin 的 1–2 个 Space 做轻度 WebView 保活，超过上限或收到内存告警时释放最久未用实例，收到进程终止回调（如 `webViewWebContentProcessDidTerminate`）静默恢复。
- **离线冲突处理**：按 Gateway 隔离持久化待同步队列；若离线期间桌面端或定时任务改了同一条记录，不静默覆盖，保留双方版本并在顶栏提示「有 N 条离线冲突待确认」，点击弹出原生对比 Sheet 一键保留其一。

### 5.3 移动端轻量化创作与悬浮微调

- **三条创建入口**：① Ada 对话中自然提出（对话内展示实时阶段进度卡 → 点开全屏试用）；② 侧栏「我的空间」点 `+`（高频场景起手式 + 语音输入）；③ 项目 / 定时任务 / 工作簿详情菜单点「制作成专属空间」。
- **Space 内底部悬浮微调条（In-Space Refine Bar）**：点击顶栏 `✨` 升起语音/文字胶囊，提交后当前可用版本不受影响，后台构建并通过 `390×844` 验收后一键预览与热更新，新增权限自动触发增量审批 BottomSheet，支持随时回滚上一版。

---

## 6. WebUI 深度设计方案（Space Studio）

1. **导航与品牌对齐**（[`product-navigation.ts`](../../web/src/navigation/product-navigation.ts)、[`sidebar-nav-items.tsx`](../../web/src/components/shell/sidebar-nav-items.tsx)）：
   - 一级域文案统一为 `工作 (Work)`、`资料库 (Library)`、`空间 (Spaces)`、`能力 (Capabilities)`。
   - 侧栏主区展示 `desktopPins` 中的 Spaces（沿用拖拽排序，增加「时段生效」标识与右键菜单：调度设置 / 在 Space Studio 编辑 / 固定到手机底栏）。
   - `/spaces`（兼容重定向原 `/local-apps`）升级为 **Spaces Hub**，按「全部空间 / 当前生效 / 草稿与待审 / 模板库（M2）」组织，原开发者扩展收纳于「高级扩展」二级标签。
2. **Space Studio 三栏工作台**：
   - **左栏（对话与版本）**：专属 Space 迭代对话 + 版本历史与回滚。
   - **中栏（实时画布 + 双视口模拟器）**：支持一键切换 **`桌面视口` / `手机视口 (390×844)`**（模拟真实安全区与底栏胶囊占位）、**`模拟电脑离线`** 开关以及「应用并发布 / 固定到手机底栏」主按钮。
   - **右栏（可折叠检查器，默认收起）**：
     - **数据表（Records）**：表格化浏览、搜索、手工编辑与 CSV 导入导出 `client.records` 数据；
     - **自动化与绑定（Wiring）**：透明展示所有关联定时任务、连接器、最近运行状态与 `execution-authority` 模型费用消耗；
     - **多端 Pin 与调度（Layout & Schedule）**：星期 × 时段调度矩阵 + **手机 5 槽底栏可视化远程编排器**（拖拽 Pin 到手机底栏并实时同步）；
     - **权限与源码（Advanced）**：复用 [`local-app-resource-fields.tsx`](../../web/src/features/extensions/local-app-resource-fields.tsx)、`390×844` 移动验收报告与关联 Project 源码入口。

---

## 7. 分阶段交付路线图与验收标准

### M1 · 标杆闭环（Gateway + SDK + WebUI Space Studio + iOS）
- **交付范围**：SQLite 迁移与 `client.records` / bundle / layout / mobile-refine 接口及 `lazy-bundles.ts` 测试；`@xopcai/extension-ui-sdk` 跨端 Transport + Space Mobile UI Kit + `390×844` 验收门禁；Agent `space_records_*` 工具与 `space-builder` 技能升级；WebUI Spaces Hub & Space Studio；iOS 激活 `pinnedSpace(id)`、`WKURLSchemeHandler` 静态包缓存、Native JSBridge、SQLite 离线队列、3 类原生审批 Sheet 与悬浮微调条。
- **硬性验收标准**：
  1. 在 iOS 通过语音让 Ada 创建一个「每日饮水与运动追踪」空间，通过 `390×844` 视口验收后可在手机实时预览、打卡并一键 Pin 到 iOS 底栏；
  2. 电脑休眠断开 Gateway 后，iOS 杀进程冷启点开底栏 Space **< 300ms** 渲染完成，离线新增/勾选 3 条记录不丢，电脑唤醒重连后自动同步至 WebUI 且无重复条目；
  3. 在 Ada 主对话中口头记账或更新打卡，iOS 与 WebUI 内的该 Space 实时出现新记录；
  4. 新增权限、定时任务提案或连接器调用均强制弹出 iOS 原生 BottomSheet 审批，WebView 无法绕过或伪造。

### M2 · 三端全面对齐 + 分享与模板生态
- **Android & HarmonyOS 对齐**：复刻 M1 固化的 JSBridge、离线同步协议与 `pinnedSpace` 导航，分别基于 Android `WebViewAssetLoader` + Room 与 Harmony ArkWeb + RDB 达到与 iOS 功能对等；
- **系统分享直入 Space**：三端分享扩展支持将网页、图片、文本发送到指定 Space，由 Agent 自动解析结构化字段写入 `client.records`；
- **脱敏模板导出与一键 Remix**：支持导出 `.xopc-space.json`（含 UI 包、集合 Schema、自动化模板草稿，彻底剥离个人数据与凭据）并一键导入二次定制。

### M3 · OS 原生延伸与 L1 演进评估
- **OS 桌面小组件**：Space 在 manifest 声明轻量 `widgetProjection`（指向某个 `client.records` 集合的 KPI 聚合或前 3 条记录及快捷勾选），投射至 iOS WidgetKit（支持桌面直接勾选）、Android Glance 与鸿蒙桌面卡片；
- 依据 M1/M2 真实高频场景数据，评估是否为头部场景引入纯原生 L1 声明式渲染加速层。
