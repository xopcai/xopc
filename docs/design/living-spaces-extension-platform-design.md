# 活空间（Living Spaces）：下一代个性化扩展平台产品与技术设计方案

> 2026-12-13 的历史提案。部分能力已经退役，当前接口以 `packages/extension-ui-sdk` 和 `packages/gateway-contract` 为准。
> 基线依赖：[Spaces（自定义空间）产品与技术设计](./spaces-customizable-mobile-and-web-design.md) · [应用商店与官方精品目录](./apps-store-and-official-catalog.md) · [Rich UI（A2UI v1.0 + MCP Apps）](./rich-ui-a2ui-mcp-apps.md) · [Local Apps P1](../local-app-p1.md) · [Local Apps 自动化](../local-app-automations.md)  
> 适用范围：`packages/gateway-contract`、`packages/extension-ui-sdk`、`src/local-apps/`、`src/proactive-hub/`、`src/connectors/`、`src/home-intelligence/`、`src/storage/sqlite/`、`src/gateway/hono/routes/`、`web/`、`apps/mobile-{ios,android,harmony}`、`browser-extension`、`extensions/*`

---

## 1. 背景、定位与设计原则

### 1.1 问题陈述

xopc 现网已建成一套安全治理严谨、跨端离线体验扎实的自定义扩展 / Local Apps 底座（`client.records`、`SpacesLayoutStore`、`CapabilityDispatcher`、`execution-authority`、iOS `SpaceWebView` 与 `SpaceRefineBar` / `SpaceVisualAnnotationOverlay`、`xopc-store type=app`）。但对照 Meta Muse Spaces、Wabi、Google Disco (GenTabs) / Opal、Claude (Artifacts / MCP Apps / Cowork)、Notion Custom Agents、ChatGPT Pulse 等 2025–2026 标杆产品，现网存在 **四大体验断层**：

1. **数据是死的**：`proactive-hub`（含 `web-watch`、`calendar-signals`、`local-signals`）、`connectors`（`connected-source-ingestion`）、`home-intelligence` 均已存在于主仓，但与 `src/local-apps/` 之间零连线，导致所有官方和用户自建应用停留在「纯本地手动打卡」。
2. **空间不能办事**：[`src/local-apps/capabilities/delegate.ts`](../../src/local-apps/capabilities/delegate.ts) 仅支持无工具/无联网/无记忆的纯文本推理，`automationsRun` 明确禁止 browser / MCP / connectors，用户无法在 Space 内触发「重新比价」「生成周度决策包」「合成定制播客」等真实高价值行动。
3. **创建仍是冷启动**：主要依赖空白提示词或 6 个基础模板，缺乏从 Chrome 多标签页（GenTabs 范式）、对话 L1/L2 卡片、工作簿或高频重复行为一键升格为带真实数据的 Space。
4. **触达与复用割裂**：`widget_projection_json` 尚未反哺 `HomePage` 和 OS 小组件；Chrome 扩展与 7 大 IM 渠道无法快捷剪藏或推送 Space 审批卡；纯手搓 HTML/JS 导致复杂改版易回归；缺乏脱敏模板分享与轻量多人协同。

### 1.2 产品目标：从「静态微应用」演进为「活空间（Living Spaces）」

让 **Spaces / Local Apps** 成为 xopc 全栈能力的**个性化前台组装层**，实现四个本质跃迁：

| 维度 | 现网基线（Local Apps v1） | 目标态（Living Spaces v2） |
| :--- | :--- | :--- |
| **数据来源** | 用户手工填表 / Ada 对话偶发写入 | **声明式活数据管道（Feeds）** 自动从邮件/日历/网页盯盘/IM/剪藏持续流入，带溯源与分级自治收件箱 |
| **行动能力** | 纯文本推理 + 单点连接器读写 | **宿主托管受控剧本（Action Recipes）** 驱动调研、盯价、简报合成，高敏动作沉淀为「决策草稿卡」一键审批 |
| **创建起点** | 空白输入框 / 6 个纯本地模板 | **上下文一键升格**（Chrome 多标签、对话 A2UI/MCP App、行为主动提议）+ 活数据场景套装 + 一键 Remix |
| **存在方式** | 藏在侧栏的独立页面 + 静态时段 Pin | **事件+时段双驱动动态浮现** + Home 首页 Glance 卡片 + Electron 独立小窗 + IM/Chrome 全触点直达 + 轻量协同分享 |

### 1.3 五条不可妥协的安全与架构铁律

1. **绝不牺牲 xopc 的本地信任护城河**：不引入云端全权 VM，不默认用用户数据训练模型，Gateway Token、模型密钥与连接器凭据永不进入 WebView / iframe。
2. **外部数据默认不可信，分级入库防幻觉与注入**：所有外部来源进入 `local_app_records` 必须携带 `sourceOrigin` 溯源信息；高风险来源默认进入 `review_state = 'pending'` 待确认收件箱，连续采纳 3 次后方可由用户显式晋升为自动静默入库（复用 `graduated-autonomy.ts`）。
3. **沙盒前端永不直控高敏工具**：Space 前端只能触发具名、预审批的宿主托管剧本 ID，绝不直接暴露 `shell`、`browser` 或任意 `MCP` 调用权；所有外部副作用强制经由宿主原生审批（Web Dialog / Mobile BottomSheet / IM 签名回调）。
4. **向后兼容与离线优先**：所有 SQLite 变更、Gateway 契约与 SDK 升级 100% 兼容既有 Local Apps 与 iOS 离线同步队列；电脑休眠/断连时，缓存数据、本地交互与离线写入保持 < 300ms 可用。
5. **不重复造轮子**：最大化复用现有 `CapabilityDispatcher`、`ExecutionAuthority`、`ProactiveHub`、`ConnectedSourceIngestion`、`HomeIntelligence`、`Share` 与 `Tunnel`。

### 1.4 明确非目标（Non-Goals）

- 不允许 Space 上传或运行任意非托管 Node.js 服务端代码。
- 不做隐身反爬或伪装人类指纹去绕过电商平台风控（所有网页抓取遵守 `url-safety.ts` 与公开页面规范）。
- 不做企业级多租户 RBAC 协同平台（协作仅面向个人主控下的只读实时分享与受控轻量填报）。

---

## 2. 总体系统架构与端到端闭环

### 2.1 分层架构图

```mermaid
flowchart TB
  subgraph Entry["1. 多触点零摩擦入口"]
    Chrome["Chrome 扩展\n多标签一键升格 / 右键剪藏入 Space"]
    IM["7 大 IM 渠道\n转发链接与截图入库 / 决策卡审批"]
    ChatPromo["对话 L1 A2UI / L2 MCP App / 工作簿\nPromote to Space"]
    HomeSug["Home Intelligence\n重复行为检测 → 主动提议建 Space"]
  end

  subgraph Engine["2. 活数据与受控行动编排层（Gateway）"]
    FeedSvc["SpaceFeedIngestionService\nConnectors / WebWatch / Calendar / Local Signals"]
    AutoGrad["GraduatedAutonomy 适配\nPending 收件箱 ↔ 3 次采纳晋升自动入库"]
    RecipeSvc["SpaceRecipeExecutor\n托管剧本执行 + ExecutionAuthority 预算锁"]
    PromoSvc["SpacePromotionService\n上下文抽取 + Schema/Feed 推导 + 真数据灌入"]
    SurfEval["SpaceSurfacingEvaluator\n时段 + 状态/阈值双驱动浮现 + Home Glance 投影"]
  end

  subgraph Storage["3. 本地统一存储层（SQLite v308）"]
    RecTbl["local_app_records\n+ review_state / source_origin_json / feed_dedupe_key"]
    FeedTbl["local_app_feeds"]
    RecipeTbl["local_app_recipes & local_app_recipe_runs"]
    DecTbl["local_app_decision_packs"]
    ShareTbl["local_app_shares"]
  end

  subgraph SDK["4. @xopcai/extension-ui-sdk v2"]
    Blocks["Standard Data Blocks\n<xopc-inbox-banner> <xopc-data-table> <xopc-kanban>\n<xopc-calendar> <xopc-chart> <xopc-decision-card>"]
    ClientAPI["ExtensionClient v2\nrecords(含 inbox) / feeds / recipes / context.memorySlice"]
  end

  subgraph Surfaces["5. 多端呈现与轻量协同"]
    WebStudio["WebUI / Electron\nSpace Studio (Wiring Map + 视觉圈选) + 独立浮窗"]
    Mobile["iOS / Android / HarmonyOS\n动态底栏 + 离线同步 + 原生审批 + OS 小组件"]
    HomeUI["HomePage\n千人千面 Space Glance 卡片流"]
    Guest["Share / Tunnel\n只读实时看板 & 受控轻量协同收集"]
  end

  Entry --> PromoSvc & FeedSvc
  FeedSvc --> AutoGrad --> RecTbl
  FeedSvc --- FeedTbl
  RecipeSvc --> RecTbl & DecTbl
  RecipeSvc --- RecipeTbl
  RecTbl & DecTbl --> SurfEval --> HomeUI & Mobile & WebStudio
  RecTbl & DecTbl & FeedTbl <--> ClientAPI <--> Blocks
  Blocks --> WebStudio & Mobile
  RecTbl & ShareTbl --> Guest
```

### 2.2 标杆端到端主链路（以「东京 5 日自由行 Space」为例）

```mermaid
sequenceDiagram
  actor User as 用户
  participant Ext as Chrome 扩展 / IM
  participant GW as Gateway (Promo / Feed / Recipe)
  participant DB as SQLite (v308)
  participant Home as HomePage & Mobile 动态槽
  participant Space as Space UI (Web / iOS)

  User->>Ext: 选中 8 个东京攻略标签页，点「升格为 Space」
  Ext->>GW: POST /api/local-apps/promote (source: browser_tabs)
  GW->>DB: 创建 LocalApp + collections(itinerary, expenses, watches) + 灌入真实初始记录 + 绑定 Gmail/WebWatch Feed
  GW-->>Space: 打开已发布的「东京 5 日自由行」Space（非空壳）

  Note over GW: 次日后台收到航空公司确认邮件 & 机票页面降价 18%
  GW->>DB: Feed 管道写入 pending 记录（带 sourceOrigin + feedDedupeKey）
  GW->>DB: 触发 Recipe(price_drop_decision) 生成决策草稿卡（待审）
  GW-->>Home: 推送 space.surfacing.updated（出发前 7 天 + 有待审项）
  Home-->>User: HomePage Glance 亮起 & 手机动态底栏槽自动切为「东京旅行」

  User->>Space: 点开 Space，顶部 <xopc-inbox-banner> 展示 2 条带原文链接的新发现
  User->>Space: 点击「收入行程」+ 在决策卡点「审批执行：收藏降价航班并写日历」
  Space->>GW: records.review(accept) + decisionPacks.review(approve)
  GW->>DB: 原子更新状态、记录采纳连胜（第 3 次提议以后同类自动入库）、幂等执行日历写入
  GW-->>Space: Realtime delta 刷新视图
```

---

## 3. 核心模块一：活数据管道（`Source-to-Records Feeds`）与分级自治收件箱

### 3.1 设计目标

打通 xopc 既有的 `connected-source-ingestion`、`web-watch`、`calendar-signals`、`local-signals` 与 `local_app_records`，让 Space 具备**持续自动保鲜**能力，同时用「溯源 + 待确认收件箱 + 分级自治」根治 AI 幻觉与数据污染。

### 3.2 Manifest 声明规范（`xopc.extension.json` 扩展 `ui.feeds`）

```json
{
  "ui": {
    "collections": [
      {
        "name": "expenses",
        "title": "支出与账单",
        "fields": [
          { "key": "merchant", "type": "string", "required": true },
          { "key": "amount", "type": "number", "required": true },
          { "key": "currency", "type": "string", "default": "CNY" },
          { "key": "category", "type": "enum", "values": ["餐饮", "交通", "订阅", "购物", "其他"] },
          { "key": "date", "type": "date" }
        ]
      }
    ],
    "feeds": [
      {
        "id": "gmail-receipts",
        "title": "邮件账单与电子小票",
        "sourceKind": "connector_ingestion",
        "connectorToolkit": "gmail",
        "targetCollection": "expenses",
        "matchHint": "subject OR snippet contains receipt, invoice, 账单, 扣款, 行程单",
        "extractionPrompt": "Extract merchant, amount, currency, category, date from the email. Never invent amounts.",
        "defaultMode": "inbox",
        "dedupeFields": ["merchant", "amount", "date"],
        "maxItemsPerDay": 30
      },
      {
        "id": "flight-price-watch",
        "title": "机票网页价格追踪",
        "sourceKind": "web_watch",
        "targetCollection": "watches",
        "defaultIntervalMinutes": 360,
        "defaultMode": "inbox"
      }
    ]
  }
}
```

### 3.3 四类原生 Feed 源适配矩阵

| `sourceKind` | 复用的 xopc 现有模块 | 触发机制 | 安全与限流边界 |
| :--- | :--- | :--- | :--- |
| `connector_ingestion` | [`src/connectors/connected-source-ingestion.ts`](../../src/connectors/connected-source-ingestion.ts) + [`src/proactive-hub/repository.ts`](../../src/proactive-hub/repository.ts) | 订阅增量拉取事件（Gmail / Google Calendar / GitHub / Linear / Drive 等已授权账号），经关键词/谓词预过滤后再做结构化抽取 | 必须在主机侧显式绑定具体 `accountId` + `connectionId`；单 Feed 每日上限默认 30 条；仅读不写 |
| `web_watch` | [`src/proactive-hub/web-watch.ts`](../../src/proactive-hub/web-watch.ts) | 创建/复用托管 `WebWatchRecord`（最小间隔 15 分钟），正文 diff 变化触发结构化字段抽取 | 继承 `url-safety.ts` SSRF/黑名单校验与 `MAX_ACTIVE_WEB_WATCHES` 配额 |
| `local_signal` | [`src/proactive-hub/calendar-signals.ts`](../../src/proactive-hub/calendar-signals.ts) + [`local-signals.ts`](../../src/proactive-hub/local-signals.ts) | 监听本机日历变更、指定项目/任务里程碑变更或指定本地文件夹新增文件 | 仅允许在已授权资源范围内监听，不暴露绝对宿主路径 |
| `quick_capture` | Chrome 扩展 + 7 大 IM 渠道 + 手机系统分享 | 用户显式转发消息/截图/网页链接并路由至该 Space | 由用户主动触发，可配置为默认 `auto` 直接入库或 `inbox` 确认 |

### 3.4 数据摄取管道、幂等去重与分级自治

1. **四步管道（`SpaceFeedIngestionService`）**：
   - **Step 1 · 确定性预检（零模型开销）**：按 `connectorToolkit` / `matchHint` / `web_watch` 哈希变化过滤无关噪声，使用 `feed_dedupe_key = sha256(feedId + externalItemId + canonicalDedupeFields)` 幂等拦截重复条目。
   - **Step 2 · 受限结构化抽取**：将清洗后的不可信外部内容（复用 `sanitizeConnectedSourceValue`）与目标 `SpaceCollectionSchema` 交给轻量模型，强制输出符合 Schema 的 JSON + 置信度 `confidence (0..1)`；**禁止编造缺失必填字段**（缺失则标记 `needsManualFill: true`）。
   - **Step 3 · 写入 `local_app_records` 并附带 `sourceOrigin`**：
     ```ts
     export interface SpaceRecordSourceOrigin {
       sourceKind: 'connector_ingestion' | 'web_watch' | 'local_signal' | 'quick_capture' | 'recipe' | 'promotion';
       feedId?: string;
       recipeId?: string;
       externalId?: string;
       title?: string;
       url?: string;
       excerpt?: string;       // <= 240 chars 原文摘录，供用户一眼验真
       confidence?: number;    // 0..1
       capturedAtMs: number;
     }
     ```
   - **Step 4 · 分级自治（复用 [`src/proactive-hub/graduated-autonomy.ts`](../../src/proactive-hub/graduated-autonomy.ts)）**：
     - 新建 Feed 默认 `mode = 'inbox'`，写入记录的 `review_state = 'pending'`，不会污染正常业务视图，而是出现在 Space 顶部的「待确认新发现」收件箱条。
     - 用户在收件箱点击「采纳」时，更新 `review_state = 'accepted'` 并调用 `recordProactiveApprovalForAutonomy({ kind: 'space_feed', projectId: app.id, title: feed.title, risk: 'external_read' })`。
     - 连续 3 次采纳无误后，收件箱温和提示：「你已连续 3 次采纳「邮件账单」同步，是否升级为自动静默入库？（随时可改回手动确认）」。用户确认后 `local_app_feeds.auto_accept = 1`；用户点「拒绝/修正」则清零连胜计数。

### 3.5 与移动端离线同步的兼容性

- `records.list` 默认 `reviewState = 'accepted'`（不破坏任何老 Space 与老版 iOS 客户端）；新增可选参数 `reviewState?: 'accepted' | 'pending' | 'all'`。
- 新增 `client.records.review(collection, recordId, decision: 'accept' | 'dismiss', patchData?)`，底层走常规乐观锁与 `clientMutationId` 幂等队列，电脑休眠时手机也能先离线审完收件箱，唤醒后自动同步。

---

## 4. 核心模块二：受控行动剧本（`Bounded Action Recipes`）与决策草稿卡

### 4.1 架构定位：为什么独立于 `delegate.ts`？

现网 [`delegate.ts`](../../src/local-apps/capabilities/delegate.ts) 定位为「高隔离纯文本子推理」（无工具、24KB 上下文），应继续保留服务于轻量表单分类/润色。而要解锁 Muse Space 的「比价盯盘、营销决策包、定制晨间播客、聚会对比调研」等高价值场景，需要引入 **宿主托管的受控行动剧本（Action Recipes）**：

- **核心安全不变式**：Space 前端只能请求执行 `manifest` 中预先声明、经用户审批启用的 `recipeId`（配以严格 Zod 校验的输入参数）；真正的多步执行完全在宿主后端 `SpaceRecipeExecutor` 中运行，且**外部写操作永远不得在剧本中直接执行**，只能生成「决策草稿卡（Decision Pack）」等待用户显式确认。

### 4.2 首批 5 种宿主托管剧本原语（`recipeKind`）

| `recipeKind` | 允许的宿主内部能力 | 禁止的能力 | 输出形态 | 典型解锁案例 |
| :--- | :--- | :--- | :--- | :--- |
| `web_research_sync` | `web_search` + `fetch_text`（遵循 `url-safety`） | 任意 shell、写文件、外发消息 | 结构化写入 `client.records`（带 `sourceOrigin` URL 溯源） | 旅行 Space 点「刷新比价」、聚会餐厅氛围对比、竞品动态更新 |
| `records_analysis` | 读取本 Space 指定 `collections` + 可选已授权笔记/任务摘要 | 一切外部网络写操作 | 写入分析结果记录或刷新 `widget_projection` | 月度账单异常分析、阅读清单周报总结、习惯断签原因复盘 |
| `decision_pack_draft` | 读取本 Space `records` + 已授权只读 Connectors | 直接执行任何外部写操作 | 生成 **`local_app_decision_packs`**（含结论、依据摘要、以及 1..N 个预组装的待审外部动作） | 小微企业每周营销/投放决策包、发现降价后起草客服价保邮件、会议后批量起草日历/任务 |
| `media_briefing` | 读取本 Space `records` / Feeds + 调用 [`tts-tool.ts`](../../src/agent/tools/tts-tool.ts) | 任意 shell、外部写操作 | 生成托管音频附件存入媒体库并写入 `records`（附 `mediaId`），Space 内原生播放器直接收听 | 夜间自动抓取关注垂类新闻，生成晨间通勤音频播客 |
| `browser_read_recipe` | **仅限用户显式开启的高级剧本**：受限只读页面提取（复用 `src/browser/`，严禁密码页/支付页与表单提交） | 自动下单、提交表单、读取 Cookie/密码 | 结构化快照写入 `records` 或生成决策草稿卡 | 查询需登录态的本地球场空档、快递/订单状态更新 |

### 4.3 决策草稿卡（Decision Pack）审批闭环

1. **Manifest 声明示例**：
   ```json
   {
     "ui": {
       "recipes": [
         {
           "id": "draft-price-match",
           "title": "起草降价保价申诉",
           "kind": "decision_pack_draft",
           "trigger": ["manual", "on_feed_threshold"],
           "inputSchema": {
             "recordId": { "type": "string", "required": true }
           },
           "targetCollection": "watches",
           "allowedWriteActions": ["cli:gmail.send_draft", "composio:GOOGLECALENDAR_CREATE_EVENT"],
           "maxCostMicroUsd": 150000
         }
       ]
     }
   }
   ```
2. **宿主执行与预算控制**：
   - `SpaceRecipeExecutor` 每次运行前必须通过 [`execution-authority.ts`](../../src/local-apps/execution-authority.ts) 校验：授权未过期、未超过单小时触发上限（默认 10 次/小时/App）、微美元预算预留成功。
   - 运行状态通过既有 Realtime 通道 `local_app.recipe.run` 实时流式推送给 Space UI 与 Web Studio。
3. **决策草稿卡审批（复用既有原子回执）**：
   - 剧本生成的每个外部动作，在 `local_app_decision_packs` 中固化完整 `actionSpec` + `digest` + 解释文案（为什么建议这么做、引用了哪几条 `records`）。
   - 用户在 Space（`<xopc-decision-card>`）、HomePage 或 IM 渠道点击「查看并批准」→ 弹出宿主原生审批框（复用 `p1-services.ts` `propose_write` 的原子抢占与幂等回执机制），批准后执行并把回执状态写回 `local_app_decision_packs` 与对应 `record`。
   - **关闭审批弹窗或超时（默认 24 小时）绝不执行任何外部操作**。

---

## 5. 核心模块三：零摩擦上下文升格（`Context-to-Space Promotion`）与多触点采集

### 5.1 统一升格服务（`SpacePromotionService`）

所有「非空白冷启动」入口统一汇聚到 `POST /api/local-apps/promote`：

```ts
export const SpacePromoteRequestSchema = z.strictObject({
  sourceKind: z.enum([
    'browser_tabs',        // Chrome 扩展多标签页 (GenTabs)
    'ui_surface',          // 对话内 L1 A2UI / L2 MCP App
    'workbook',            // 资料库工作簿 (src/space/workbook-engine.ts)
    'conversation',        // 普通长对话主题沉淀
    'home_suggestion',     // Home Intelligence 重复行为主动提议
  ]),
  title: z.string().trim().min(1).max(60).optional(),
  userGoal: z.string().trim().max(2000).optional(),
  payload: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('browser_tabs'),
      tabs: z.array(z.strictObject({
        url: z.string().url().max(2000),
        title: z.string().max(300),
        excerpt: z.string().max(4000).optional(),
      })).min(1).max(20),
    }),
    z.strictObject({
      kind: z.literal('ui_surface'),
      conversationId: z.string().min(1),
      surfaceId: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal('workbook'),
      spaceItemId: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal('conversation'),
      conversationId: z.string().min(1),
      messageIds: z.array(z.string().min(1)).max(30).optional(),
    }),
    z.strictObject({
      kind: z.literal('home_suggestion'),
      suggestionId: z.string().min(1),
    }),
  ]),
  autoPinDesktop: z.boolean().default(true),
});
```

**升格执行流程（4 步出可用真数据 Space）**：
1. **上下文归一化与蓝图合成**：抽取实体结构 → 自动生成 `collections` Schema + 推荐的 `ui.feeds`（如检测到多商品/机票链接，自动建议绑定 `web_watch`）+ 初始真实 `seedRecords[]`（严格仅提取自输入上下文，附 `sourceOrigin: { sourceKind: 'promotion', url }`，**禁止编造**）。
2. **智能匹配或快速合成**：复用 [`MobileAppBuildCoordinator`](../../src/local-apps/mobile-build-coordinator.ts) 的商店匹配逻辑——若官方目录已有高匹配度的「场景套装」（如旅行/阅读/订阅），优先一键安装该稳定套装并直接灌入 `seedRecords`（**5 秒秒开**）；否则用 Coder Agent + SDK Standard Data Blocks 合成专属 Space 并通过 `390×844` + `acceptance.json` 验收。
3. **原子落盘并立即发布**：写入初始真实数据、注册预置 Feed（默认处于「待一键启用」态，不未经授权私自联网）并自动打开 Space。

### 5.2 四大触点改造清单

1. **Chrome 扩展（[`docs/browser-extension.md`](../browser-extension.md)）**：
   - **多标签一键升格**：侧边栏顶部 `+` 菜单新增「将当前窗口 / 选中标签页升格为 Space」，支持勾选 2–20 个标签页，直接调用 `/api/local-apps/promote`。
   - **一键剪藏到指定 Space**：网页右键菜单与侧边栏增加「保存到 Space → 选择目标 Space（阅读清单 / 选题库 / 比价单）」，后台自动按该 Space 的 `collections` Schema 抽取标题/链接/价格/摘要并调用 `records_upsert` 写入（带原页 URL 溯源）。
2. **主对话 L1/L2 富交互卡片（[`docs/design/rich-ui-a2ui-mcp-apps.md`](./rich-ui-a2ui-mcp-apps.md)）**：
   - `HostEffectSpecSchema` 新增 `{ type: 'promote_to_space', surfaceId: string, suggestedTitle?: string }`。
   - 所有 L1 A2UI 对比/追踪卡、L2 MCP App 与 Space 工作簿右上角增加「转为常驻空间」按钮，一键携带当前 `dataModel` 升格。
3. **7 大 IM 渠道（Telegram / 微信 / 飞书 / 钉钉 / Slack / Discord / 企微）**：
   - **快捷采集路由（`SpaceCaptureRouter`）**：用户在 IM 对机器人发送带意图前缀或直接转发的链接/小票截图/语音（如「记到我的记账 Space：午饭 48 元」或转发公众号文章），Ada 通过既有 `xopc_use` `local_app.records_upsert` 写入目标 Space 并回复确认回执（含撤回/修改入口）。
   - **双向审批通知**：当 Space 产生高优 `decision_pack` 或阈值告警时，按用户偏好通道推送结构化卡片（复用渠道原生按钮/Fallback 文本指令），在 IM 内确认即可完成授权或入库。
4. **Home Intelligence 主动提议（[`src/home-intelligence/observation.ts`](../../src/home-intelligence/observation.ts)）**：
   - 增加轻量检测器 `SpaceOpportunityDetector`：周期性扫描近 14 天内重复出现 ≥ 3 次的同主题任务/对话/网页检索（且尚无同类已装 Space），产出克制的「建议升级为专属 Space」卡片；用户点「暂不需要」后同类 30 天内静默。

---

## 6. 核心模块四：可组合 SDK 积木与 Space Studio 可视化连线

### 6.1 `@xopcai/extension-ui-sdk` v2 升级

#### A. 新增 Client API（[`packages/extension-ui-sdk/src/client.ts`](../../packages/extension-ui-sdk/src/client.ts)）

```ts
// 1. records 扩展：支持收件箱筛选与审阅
client.records.list(collection, {
  reviewState?: 'accepted' | 'pending' | 'all',
  sinceMs?: number,
  limit?: number,
  offset?: number,
});
client.records.review(collection, recordId, {
  decision: 'accept' | 'dismiss',
  patchData?: Record<string, unknown>,
  clientMutationId?: string,
});

// 2. feeds：只读查询本 Space 数据源状态 & 触发手动刷新（限流）
client.feeds.list(): Promise<SpaceFeedStatus[]>;
client.feeds.syncNow(feedId: string): Promise<{ queued: boolean; nextAllowedAtMs?: number }>;
client.feeds.openSettings(feedId?: string): Promise<void>; // 打开宿主原生配置/授权面板

// 3. recipes & decision packs：触发受控剧本与拉起宿主审批
client.recipes.list(): Promise<SpaceRecipeSummary[]>;
client.recipes.run(recipeId: string, input?: Record<string, unknown>): Promise<{ runId: string }>;
client.recipes.watchRun(runId: string, handler: (snap: SpaceRecipeRunSnapshot) => void): Promise<() => void>;
client.decisions.list(status?: 'pending' | 'all'): Promise<SpaceDecisionPack[]>;
client.decisions.review(packId: string): Promise<void>; // 强制唤起宿主原生审批

// 4. context：受控读取用户记忆切片（需显式权限 grant）
client.context.getMemorySlice(
  slices: Array<'profile.locale_city' | 'preferences.diet' | 'preferences.schedule' | 'finance.currency' | 'interests.topics'>
): Promise<Record<string, unknown>>;
```

#### B. 内置无依赖 Standard Data Blocks（`packages/extension-ui-sdk/src/blocks/`）

为解决 AI 纯手搓 HTML 带来的「假按钮、样式漂移、暗黑模式错乱、移动端溢出、二次修改易回归」五大顽疾，SDK 打包一套轻量零框架依赖的 Custom Elements（随 `xopc app pack` 树摇打包，单组件 < 4KB）：

| 组件标签 | 绑定数据源 | 核心内置能力 |
| :--- | :--- | :--- |
| `<xopc-inbox-banner>` | `collection` (`reviewState=pending`) | 展示待确认新发现条数、展开来源摘录/原链、单条采纳/忽略、一键全部收入、展示「3 次采纳晋升自动入库」提示 |
| `<xopc-kpi-strip>` | `collection` + 聚合表达式 | 顶部状态指标条（今日数、预算进度条、倒计时），自动适配宽屏 4 列 / 手机 2×2 |
| `<xopc-data-table>` | `collection` | 搜索、按 enum/boolean 筛选、排序、行内编辑/删除、CSV 导出（经 `propose_export`）、窄屏自动折为卡片列表 |
| `<xopc-kanban>` | `collection` + `groupByField` | 按状态列分组、点击或拖拽流转状态（自动调 `records.upsert` 乐观锁）、移动端子标签切换防横滚冲突 |
| `<xopc-calendar>` | `collection` + `dateField` | 月历/周历切换、日期圆点标记、点选查看当日事项并快捷新增 |
| `<xopc-decision-card>` | `client.decisions` | 展示剧本产出的待审决策包（摘要 + 依据 + 预估动作影响），点击主按钮唤起宿主原生审批 |
| `<xopc-chart>` | `collection` + 维度/指标 | 轻量响应式 SVG 柱状图/折线图/环形进度条，自动跟随宿主浅/深色 Token |

> **关键约束**：Coder Agent 脚手架与 `space-builder` 技能默认优先组合 `<xopc-*>` 积木处理标准数据展示与增删改查，仅在独特创意布局/小游戏/专用可视化时编写自定义 DOM，大幅提高首次生成成功率并把平均迭代耗时压低一半以上。

### 6.2 WebUI Space Studio 升级：可视化连线面板（Wiring Canvas）与视觉圈选

1. **右侧检查器升级为 5 个清晰标签（默认折叠不打扰使用）**：
   - **连接与流向（Wiring）**[新增]：以横向 4 段可视化拓扑清晰展示当前 Space 的完整运转链路：
     `[数据来源 Feeds] ──▶ [行动剧本 Recipes] ──▶ [数据表 Records] ──▶ [浮现与推送 Surfacing]`
     - 每个节点支持一键启停、绑定/更换已授权连接器账号、切换 `收件箱确认 / 自动入库`、点击「立即同步一次」、查看最近 10 次运行日志与费用消耗。
   - **数据表（Records）**[增强]：新增「待确认收件箱」筛选 tab，可查看每条记录的 `sourceOrigin` 原文与置信度。
   - **布局与浮现（Layout & Surfacing）**[增强]：在既有星期/时段矩阵下方新增「状态/阈值浮现规则」配置器（使用 `PopoverSelect` 组件，严禁原生 `<select>`）。
   - **分享与模板（Share & Remix）**[新增]：一键导出脱敏 `.xopc-space.json` 蓝图、管理只读/轻量协同分享链接。
   - **权限与源码（Advanced）**[保留]：复用现有 `local-app-resource-fields.tsx`、验收报告与 Project 源码入口。
2. **Web/Electron 端复刻视觉圈选微调**：复用 iOS 已落地的 `SpaceMobileRefineRequestSchema.annotatedImage` + `selectionHint` 契约，在 Web 预览画布右上角提供「圈选改版」工具，用户框选界面区域并输入修改意见，直接发给 Coder Agent 精准局部改版。

---

## 7. 核心模块五：事件驱动浮现、Home 首页融合与多端桌面形态

### 7.1 事件 + 时段双驱动动态浮现

扩展 [`packages/gateway-contract/src/space-layout.ts`](../../packages/gateway-contract/src/space-layout.ts) 中的 `SpaceVisibilityScheduleSchema`（完全向后兼容，新增字段均可选）：

```ts
export const SpaceSurfacingConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pending_inbox_gte'),
    minCount: z.number().int().min(1).max(100).default(1),
  }),
  z.strictObject({
    kind: z.literal('pending_decisions_gte'),
    minCount: z.number().int().min(1).max(50).default(1),
  }),
  z.strictObject({
    kind: z.literal('date_within_days'),
    collection: SpaceCollectionNameSchema,
    dateField: z.string().min(1).max(64),
    withinDays: z.number().int().min(0).max(90),
    excludeDoneField: z.string().min(1).max(64).optional(),
  }),
  z.strictObject({
    kind: z.literal('field_threshold'),
    collection: SpaceCollectionNameSchema,
    field: z.string().min(1).max(64),
    operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']),
    value: z.union([z.number(), z.string(), z.boolean()]),
  }),
]);
```

**浮现优先级评分规则（`SpaceSurfacingEvaluator`）**：
1. 命中 `pending_decisions_gte`（有待审批决策包）：最高优先级（+100）；
2. 命中 `date_within_days` 或 `field_threshold`（如出发前 7 天、3 天内续费、目标商品降价）：高优先级（+70）；
3. 命中 `pending_inbox_gte`（有新采集的待确认数据）：中高优先级（+40）；
4. 命中当前星期/时段 `weekdays + startMinute..endMinute`：常规时段优先级（+20）。
5. **防打扰铁律**：移动端底栏动态槽与桌面侧栏顺序仅在「应用冷启 / 从后台切回前台 / 返回主屏」时平滑切换，绝不在用户正在操作某 Space 时突然跳走。

### 7.2 激活 `widget_projection_json`：HomePage Glance 卡片 & OS 小组件

1. 扩展 `SpaceWidgetProjectionSchema`：
   ```ts
   export const SpaceWidgetProjectionSchema = z.strictObject({
     collection: z.string().min(1).max(64),
     variant: z.enum(['checklist', 'kpi', 'countdown', 'inbox_summary']).default('checklist'),
     titleField: z.string().min(1).max(64),
     doneField: z.string().min(1).max(64).optional(),
     metricField: z.string().min(1).max(64).optional(),
     dateField: z.string().min(1).max(64).optional(),
     metricLabel: z.string().max(40).optional(),
     maxItems: z.number().int().min(1).max(5).default(3),
     showOnHome: z.boolean().default(true),
     quickAction: z.strictObject({
       label: z.string().min(1).max(24),
       kind: z.enum(['open_space', 'quick_add', 'run_recipe']),
       recipeId: z.string().min(1).max(64).optional(),
     }).optional(),
   });
   ```
2. **接入 `HomePage`（[`packages/gateway-contract/src/home.ts`](../../packages/gateway-contract/src/home.ts) & [`src/home-intelligence/snapshot.ts`](../../src/home-intelligence/snapshot.ts)）**：
   - `HomeSnapshotSchema` 新增可选字段 `spaceGlances: z.array(HomeSpaceGlanceSchema).max(6).default([])` 与 `spaceSuggestions: z.array(HomeSpaceSuggestionSchema).max(2).default([])`。
   - 每张 `HomeSpaceGlance` 携带：`appId`、`extensionId`、`title`、`icon`、`reasonBadge`（如「3 天内续费」「2 条待确认」「今日重点」）、`metricText`、`previewItems[]`、`pendingInboxCount`、`pendingDecisionCount`、`href`。
   - 遵循 `AGENTS.md` 设计规范：采用克制的 slate 表面卡片 + 骨架屏加载，蓝色仅用于角标提醒与主操作按钮，点击卡片直达对应 Space，也可在卡片上直接勾选 1 条待办或点「去审批」。
   - 三端移动端（iOS WidgetKit / Android Glance / HarmonyOS FormExtension）直接复用同一 `GET /api/spaces/glances` 数据投影接口，一份配置四端生效。

### 7.3 Electron 桌面端独立小窗与菜单栏模式

- 在已安装的 Space 顶栏菜单提供「在独立窗口打开（Pop-out）」与「置顶（Always on top）」：
  - Electron 主进程通过白名单 IPC 打开固定最小尺寸的轻量 BrowserWindow，直接加载 `/#/extensions/:extensionId?chrome=compact`（精简顶栏，无主侧栏干扰），复用同一本机 Gateway 鉴权会话与 `ExtensionIframeHost` 安全沙盒。
  - 关闭独立窗口不影响主进程，支持记忆窗口位置与大小（满足番茄钟、饮水、实时盯盘、今日聚焦等常驻桌面工具需求）。

---

## 8. 核心模块六：活数据场景套装、脱敏 Remix 与轻量多人协同

### 8.1 首批 5 个标杆「活数据场景套装（Scenario Packs）」

升级 `xopc-store` (`type=app`) 的 `appMeta` 元数据，新增 `recommendedFeeds[]`、`recommendedRecipes[]`、`hasSampleData: boolean`，并交付 5 个能完整展示 Living Spaces 威力的官方标杆套装：

| 套装 Slug | 核心场景 | 内置 Collections | 推荐接入的活数据 Feed / 剧本 | 浮现条件与 Home Glance |
| :--- | :--- | :--- | :--- | :--- |
| `life-finance-hub` | 全能生活、账单与订阅中枢 | `reminders`, `expenses`, `subscriptions`, `goals` | Gmail 账单邮件 Feed + `records_analysis` 月度复盘剧本 | 3 天内续费或月预算超 80% 自动浮现首页 |
| `travel-live-planner` | 动态旅行行程与机票盯价 | `itinerary`, `bookings`, `expenses`, `price_watches` | Gmail 机票/酒店确认单 Feed + `web_watch` 盯价 + `decision_pack_draft` | 出发前 7 天自动置顶手机动态底栏槽 |
| `creator-pipeline` | 自媒体跨平台选题与灵感库 | `ideas`, `drafts`, `publish_log` | Chrome 右键剪藏 + IM 转发入库 + `web_research_sync` 热点补充 | 工作日白天浮现，看板视图展示制作流转 |
| `daily-brief-podcast` | 每日聚焦 + 定制晨间播客 | `priorities`, `briefings`, `topics` | 日历信号 Feed + `web_watch` 关注领域 + `media_briefing` 音频播客剧本 | 每日 07:00–10:30 浮现，Home 卡片可直接播放音频 |
| `solo-biz-ops` | 自由职业 / 小团队客户与决策台 | `clients`, `deliverables`, `invoices` | Gmail/Linear/GitHub Feed + 每周 `decision_pack_draft` 经营决策包 | 有逾期款项或待审批决策包时置顶提醒 |

### 8.2 脱敏蓝图导出与一键 Remix（`.xopc-space.json`）

- **导出安全消毒规则（`exportSanitizedSpaceBlueprint`）**：
  - 保留：`manifest`（剥离本机 `extensionId` 改回通用 slug）、`ui/` 静态资源、`collections` Schema、抽象化的 `feeds` / `recipes` 声明（仅保留 `connectorToolkit` 与提示词模板）、`widget_projection`、脱敏示例数据（≤ 10 条）。
  - **强制剥离**：所有 `local_app_records` 真实用户数据、连接器 `accountId` / `connectionId`、任何 Secret 引用值、用户记忆切片内容、宿主绝对路径与历史发布 ID。
- **导入体验**：拖拽或打开 `.xopc-space.json` → 沙盒静态校验（复用 `verifyAppDirectory` 安全门禁）→ 3 秒带示例数据试玩 → 点击「安装为我的空间」或「按我的习惯 Remix」（直接带入当前蓝图进入对话改版）。

### 8.3 轻量多人 / 家庭协同分享（超越 Meta Muse 单人短板）

复用 [`src/share/`](../../src/share/) 与 [`src/tunnel/`](../../src/tunnel/)（或本地局域网/Tailscale），提供受控的单 Space 分享：

| 分享模式 | 访客可见范围 | 访客可操作范围 | 安全边界 |
| :--- | :--- | :--- | :--- |
| `readonly_live`（实时只读） | 仅限 Owner 勾选的 `collections` 与指定脱敏字段（支持隐藏金额/备注字段） | 仅浏览与前端筛选，零写权限 | 独立高熵 `shareToken`、支持过期时间与一键撤销；访客请求走独立只读投影 API，**绝不暴露 Gateway Token、源码、Feed、Recipe 或 Connectors** |
| `scoped_contribute`（受控协同） | 同上 + 展示协同表单/勾选/投票项 | 仅允许向白名单 `collection` 提交限定字段（如投票选项、勾选行李、添加采购项） | 速率限制（IP + Token 双限流）；写入强制标记 `updated_by = 'guest'`（附访客昵称），默认进入 `review_state = 'pending'` 或仅开放白名单列自动入库；严禁删除 Owner 既有记录 |

---

## 9. 数据库迁移、Gateway 契约与路由详细设计

### 9.1 SQLite 迁移方案（`src/storage/sqlite/upgrades/308_space_living_extensions.sql`）

> 严格遵守 `AGENTS.md` 数据库升级规范：当前最新升级版本为 `307_memory_markdown_index.sql`，本次新增 `308_space_living_extensions.sql` 并同步更新 `src/storage/sqlite/schema.sql` 与升级链版本常量；升级前自动执行 WAL 一致性备份，单事务执行并校验外键与完整性；不破坏 v202–v307 全历史起点的升级路径。

```sql
-- 308_space_living_extensions.sql

-- 1. 扩展 local_app_records：支持待确认收件箱、来源溯源与幂等去重
ALTER TABLE local_app_records
  ADD COLUMN review_state TEXT NOT NULL DEFAULT 'accepted'
    CHECK (review_state IN ('accepted', 'pending', 'dismissed'));
ALTER TABLE local_app_records
  ADD COLUMN source_origin_json TEXT;
ALTER TABLE local_app_records
  ADD COLUMN feed_dedupe_key TEXT;

-- 允许 guest 协同写入审计标记（SQLite 保留原 CHECK 兼容：通过新增表/触发器或重建策略；
-- 为避免重建大表，updated_by 维持 ('user','agent','automation')，访客身份记录在 source_origin_json.guestName 中）
CREATE INDEX idx_local_app_records_review
  ON local_app_records(extension_id, collection, review_state, updated_at_ms);
CREATE UNIQUE INDEX idx_local_app_records_feed_dedupe
  ON local_app_records(extension_id, collection, feed_dedupe_key)
  WHERE feed_dedupe_key IS NOT NULL;

-- 2. Space 活数据 Feed 绑定表
CREATE TABLE local_app_feeds (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('connector_ingestion', 'web_watch', 'local_signal', 'quick_capture')),
  target_collection TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  connector_account_id TEXT,
  web_watch_id TEXT,
  proactive_subscription_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  auto_accept INTEGER NOT NULL DEFAULT 0 CHECK (auto_accept IN (0, 1)),
  grant_revision TEXT,
  cursor_json TEXT,
  last_synced_at_ms INTEGER,
  last_status TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'ok', 'error', 'paused')),
  last_error TEXT,
  items_ingested_today INTEGER NOT NULL DEFAULT 0,
  day_bucket TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (extension_id, feed_id)
);
CREATE INDEX idx_local_app_feeds_app ON local_app_feeds(app_id, enabled);

-- 3. Space 受控行动剧本绑定与运行记录表
CREATE TABLE local_app_recipes (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  title TEXT NOT NULL,
  recipe_kind TEXT NOT NULL CHECK (recipe_kind IN (
    'web_research_sync', 'records_analysis', 'decision_pack_draft', 'media_briefing', 'browser_read_recipe'
  )),
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  grant_revision TEXT,
  max_cost_micro_usd INTEGER NOT NULL DEFAULT 200000 CHECK (max_cost_micro_usd > 0),
  expires_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (extension_id, recipe_id)
);

CREATE TABLE local_app_recipe_runs (
  run_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'schedule', 'feed_threshold', 'agent')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  input_json TEXT NOT NULL DEFAULT '{}',
  summary TEXT,
  affected_records_count INTEGER NOT NULL DEFAULT 0,
  decision_pack_id TEXT,
  reserved_micro_usd INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  started_at_ms INTEGER NOT NULL,
  finished_at_ms INTEGER
);
CREATE INDEX idx_local_app_recipe_runs_ext ON local_app_recipe_runs(extension_id, started_at_ms DESC);

-- 4. Space 决策草稿卡表（审批后才可触发外部副作用）
CREATE TABLE local_app_decision_packs (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  recipe_run_id TEXT REFERENCES local_app_recipe_runs(run_id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  proposed_actions_json TEXT NOT NULL DEFAULT '[]',
  digest TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'partial', 'expired')),
  resource_request_ids_json TEXT NOT NULL DEFAULT '[]',
  reviewer_principal_id TEXT,
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  resolved_at_ms INTEGER
);
CREATE INDEX idx_local_app_decision_packs_ext ON local_app_decision_packs(extension_id, status, created_at_ms DESC);

-- 5. Space 轻量分享链接表
CREATE TABLE local_app_shares (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES local_apps(app_id) ON DELETE CASCADE,
  extension_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('readonly_live', 'scoped_contribute')),
  title TEXT NOT NULL,
  allowed_collections_json TEXT NOT NULL DEFAULT '[]',
  field_redactions_json TEXT NOT NULL DEFAULT '{}',
  contribute_mode TEXT NOT NULL DEFAULT 'pending' CHECK (contribute_mode IN ('pending', 'direct')),
  expires_at_ms INTEGER,
  revoked_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_local_app_shares_app ON local_app_shares(app_id, revoked_at_ms);
```

### 9.2 `packages/gateway-contract` 契约增量清单

| 契约文件 | 变更内容 |
| :--- | :--- |
| `space-records.ts` | 新增 `SpaceRecordReviewStateSchema`、`SpaceRecordSourceOriginSchema`、`SpaceRecordReviewInputSchema`；向 `SpaceRecordSchema` 增加可选 `reviewState`、`sourceOrigin`、`feedDedupeKey` |
| `space-layout.ts` | 新增 `SpaceSurfacingConditionSchema`；扩展 `SpaceVisibilityScheduleSchema`（可选 `conditions[]`）与 `SpaceWidgetProjectionSchema`（`variant`、`metricField`、`dateField`、`showOnHome`、`quickAction`） |
| `space-living.ts`（新建） | 定义 `SpaceFeedSchema`、`SpaceFeedPatchSchema`、`SpaceRecipeSchema`、`SpaceRecipeRunSnapshotSchema`、`SpaceDecisionPackSchema`、`SpacePromoteRequestSchema`、`SpaceBlueprintExportSchema`、`SpaceShareSchema` |
| `home.ts` | `HomeSnapshotSchema` 增加可选 `spaceGlances[]` 与 `spaceSuggestions[]` |
| `ui-surface.ts` | `HostEffectSpecSchema` 增加 `promote_to_space` 分支 |
| `local-app-store.ts` | `StoreAppCatalogItemSchema` 增加可选 `recommendedFeeds[]`、`recommendedRecipes[]`、`hasSampleData` |

### 9.3 Gateway API 路由与 `lazy-bundles.ts` 匹配清单

> 严格遵守 `AGENTS.md` 规范：所有新增认证路由同步注册至 [`src/gateway/hono/routes/lazy-bundles.ts`](../../src/gateway/hono/routes/lazy-bundles.ts) 的 `local-app-spaces`（或更具体前置 matcher），并在 `lazy-bundles.test.ts` 补充正反例断言（确认不会与 `/api/spaces/items` 资料库或通用 `/api/local-apps/:id` 冲突），并在运行态已认证 Gateway 上端到端验证。

| 路由 | Method | Scope | 说明 |
| :--- | :--- | :--- | :--- |
| `/api/local-apps/promote` | `POST` | `workspace.write` | 从 Chrome 标签页 / A2UI / MCP App / 工作簿 / 对话 / 主动提议一键升格为 Space |
| `/api/local-apps/capture` | `POST` | `workspace.write` | Chrome 扩展右键剪藏 / IM 快捷入库统一写入入口 |
| `/api/spaces/glances` | `GET` | `workspace.read` | 获取已评估浮现优先级的 Home Glance 卡片与 OS 小组件投影数据 |
| `/api/local-apps/:appId/records/:collection/:recordId/review` | `POST` | `workspace.write` | 采纳/忽略待确认收件箱记录（同步触发 `graduated-autonomy` 连胜计数） |
| `/api/local-apps/:appId/feeds` | `GET` | `workspace.read` | 列出 Space 所有声明与已绑定的活数据 Feeds 及同步健康度 |
| `/api/local-apps/:appId/feeds/:feedId` | `PATCH` | `gateway.admin` | 启用/停用 Feed、绑定连接器账号、切换 `autoAccept` 或调整频率 |
| `/api/local-apps/:appId/feeds/:feedId/sync` | `POST` | `workspace.write` | 触发一次限流保护的立即同步 |
| `/api/local-apps/:appId/recipes` | `GET` | `workspace.read` | 列出 Space 声明的行动剧本及授权/预算状态 |
| `/api/local-apps/:appId/recipes/:recipeId` | `PATCH` | `gateway.admin` | 审批启用/停用剧本、设置微美元预算上限与有效期 |
| `/api/local-apps/:appId/recipes/:recipeId/runs` | `POST` | `workspace.write` | 触发受控剧本运行（返回 `runId`） |
| `/api/local-apps/:appId/decision-packs` | `GET` | `workspace.read` | 查询待审与历史决策草稿卡 |
| `/api/local-apps/:appId/decision-packs/:packId/review` | `POST` | `gateway.admin` | 宿主审批批准/拒绝决策草稿卡并幂等触发执行 |
| `/api/local-apps/:appId/blueprint/export` | `GET` | `workspace.read` | 导出严格脱敏的 `.xopc-space.json` 蓝图 |
| `/api/local-apps/blueprint/import` | `POST` | `workspace.write` | 导入校验 `.xopc-space.json` 并创建/试玩 Space |
| `/api/local-apps/:appId/shares` | `GET / POST` | `gateway.admin` | 列出/创建只读或受控协同分享链接 |
| `/api/local-apps/:appId/shares/:shareId` | `DELETE` | `gateway.admin` | 立即撤销分享链接 |
| `/api/public/space-shares/:token` | `GET / POST` | 无（Token 鉴权） | 外部访客读取脱敏只读投影或提交受控协同记录（独立限流与校验，不走宿主会话） |

### 9.4 Realtime 事件清单

| 事件名 | 载荷摘要 | 消费端 |
| :--- | :--- | :--- |
| `local_app.records.delta`（既有增强） | 新增 `reviewState` 与 `pendingInboxCount` | Web / Mobile Space UI 实时局部刷新 + 收件箱角标 |
| `local_app.feed.status` | `appId`, `feedId`, `status`, `lastSyncedAtMs`, `newPendingCount`, `autonomyPromotion?` | Space Studio Wiring 面板 + Space 顶栏同步微状态 |
| `local_app.recipe.run` | `appId`, `recipeId`, `runId`, `status`, `progressText`, `decisionPackId?` | Space UI 进度反馈 + Studio 监控 |
| `local_app.decision_pack.updated` | `appId`, `packId`, `status` | Space UI + HomePage Glance + IM 通知桥 |
| `spaces.surfacing.updated` | `glances[]`, `recommendedMobileDynamicAppId`, `updatedAtMs` | HomePage 首页 + Mobile 动态底栏槽评估器 |

---

## 10. 分阶段交付计划、安全对抗与验收方案

### 10.1 三阶段里程碑拆解

#### M1 · 活数据与零摩擦升格闭环（约 4–5 周）
- **核心交付**：
  1. SQLite `308_space_living_extensions.sql` 迁移 + `schema.sql` 同步 + v202–v308 全升级链测试；
  2. `SpaceFeedIngestionService`（接通 `connected-source-ingestion`、`web-watch`、`calendar-signals`）+ 待确认收件箱 + `graduated-autonomy` 晋升闭环；
  3. `SpacePromotionService` + Chrome 扩展「多标签一键升格 / 右键剪藏」+ 对话 L1/L2「转为常驻空间」；
  4. IM 渠道 `SpaceCaptureRouter` 快捷写入 + `@xopcai/extension-ui-sdk` `<xopc-inbox-banner>` 与 `records.review`；
  5. 将官方 3 个核心套装升级为活数据示范版（`travel-live-planner`、`life-finance-hub`、`creator-pipeline`）。
- **硬性验收**：
  - 在 Chrome 选中 6 个旅行网页一键升格为 Space，30 秒内打开已填入真实攻略记录的非空 Space；
  - 模拟收到航班确认邮件或目标网页价格变动，Space 顶部自动出现带原文摘录的「待确认新发现」，采纳 3 次后触发「晋升自动入库」提议且支持一键撤销；
  - 微信/Telegram 发送一条带链接消息，自动写入对应 Space 并在 Web/iOS 实时可见。

#### M2 · 受控行动剧本、SDK 积木与 Home 首页融合（约 5–6 周）
- **核心交付**：
  1. `SpaceRecipeExecutor`（5 类宿主托管剧本）+ `local_app_decision_packs` + Web/iOS 原生审批流；
  2. `@xopcai/extension-ui-sdk` Standard Data Blocks（`table` / `kanban` / `calendar` / `chart` / `kpi-strip` / `decision-card`）+ `client.context.getMemorySlice`；
  3. WebUI Space Studio「Wiring 可视化数据流面板」+ Web 端视觉圈选微调；
  4. `SpaceSurfacingEvaluator`（事件+时段双驱动）+ `HomePage` Glance 卡片 + `home-intelligence` 重复行为主动建 Space 提议 + Electron 独立浮窗模式。
- **硬性验收**：
  - 在 Space 内点击「刷新比价并起草保价邮件」触发受控剧本，费用受 `execution-authority` 预算锁约束，仅生成待审决策草稿卡；关闭审批窗不执行任何外部操作，点击批准后幂等执行并回写结果；
  - 出发前 5 天或存在待审决策包时，HomePage Glance 自动置顶该 Space，手机切回主屏时动态底栏槽平滑切换；
  - 使用 Standard Data Blocks 生成的复杂多视图 Space 一次性通过 `390×844` 与 `acceptance.json` 零假按钮验收。

#### M3 · 场景套装生态、脱敏 Remix、轻量协同与全端对齐（约 4–5 周）
- **核心交付**：
  1. 5 个完整「活数据场景套装」上线 `xopc-store` (`type=app`)，含安装后 1 步连数据源向导；
  2. `.xopc-space.json` 脱敏蓝图导出/导入/一键 Remix；
  3. `local_app_shares` 只读实时分享与 `scoped_contribute` 轻量家庭/朋友协同链接；
  4. Android / HarmonyOS 全协议对齐 + 三端 OS 桌面小组件消费 `/api/spaces/glances`。
- **硬性验收**：
  - 导出的 `.xopc-space.json` 经自动化安全扫描确认 0 条真实用户记录、0 个账号 ID 与凭据泄露；另一台 xopc 导入后 3 秒试玩并可一键 Remix；
  - 外部访客通过 `scoped_contribute` 链接勾选旅行行李或投票餐厅，Owner 端实时收到带访客标记的待确认项，且访客请求无法越权读取未开放集合或调用任何宿主能力。

### 10.2 关键安全对抗与回归验证矩阵

| 风险场景 | 防护设计 | 自动化验证要求 |
| :--- | :--- | :--- |
| **外部邮件/网页携带 Prompt Injection**（试图诱导抽取器执行操作或覆盖关键记录） | Feed 抽取阶段模型零工具权限、强 Zod Schema 校验；默认进 `pending` 收件箱；绝不覆盖已有 `accepted` 记录 | 单测注入恶意邮件正文，断言仅产出受限待审记录或被拦截，零越权副作用 |
| **Feed 洪水 / 费用失控** | 单 Feed 每日条数上限（默认 30）+ 确定性预检 + `feed_dedupe_key` 去重；Recipe 强制微美元预算预留（失败不退款）与小时限流 | 集成测试高频重复事件与超预算剧本调用，验证限流返回与预算硬阻断 |
| **Space 前端伪造审批或盗取 Token** | 审批弹窗与决策执行完全由宿主独立路由与 `gateway.admin` 鉴权控制；WebView/iframe 内无 Gateway Token | 复用并扩展 `scripts/local-app-p1-browser-smoke.mts`，验证伪造 postMessage/Bridge 审批必败 |
| **新路由遗漏懒加载或路径劫持** | 所有新路由显式登记在 `lazy-bundles.ts` 并检查与 `/api/spaces/items`、`/api/local-apps/:id` 顺序 | `lazy-bundles.test.ts` 正反例全覆盖 + 真实已认证 Gateway HTTP 冒烟验证 |
| **离线队列与 `pending` 记录冲突** | 移动端离线仅同步 `accepted` 与显式 `review` 变更，`clientMutationId` 幂等，冲突保留双方副本 | iOS + Gateway 离线同步冲突单测与端到端回放验证 |
