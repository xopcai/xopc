# xopc Rich UI（A2UI v1.0 + MCP Apps）产品与技术设计方案（双轨并行版）

> **关联 ADR**：[ADR 0005: Rich Interactive UI Platform](../adr/0005-rich-ui-platform.md) · [ADR 0002: Local App Platform](../adr/0002-local-app-platform.md)  
> **实施 Worktree**：`feat/rich-ui-a2ui-mcp`（基于 `origin/main` + PR #51 A2UI 四端基线）  
> **并行策略**：**共享底座（M0）收口后，Track A（L1 A2UI v1.0 通用化与按需出 UI）与 Track B（L2 MCP Apps `@modelcontextprotocol/ext-apps` 接入）双轨并行推进。**

---

## 一、背景与调研结论

### 1. PR #51（`feat/a2ui`）基线资产与局限
PR #51 已验证四端（Web / iOS / Android / HarmonyOS）A2UI 渲染链路，但存在四个必须演进的瓶颈：
1. **单场景硬编码**：`projectComparison` 顶层字段、`/api/project-comparison/action`、`inspectProject` 动作与 `/project_[0-3]/status` 路径无法复用于通用场景。
2. **状态仅存内存**：四端 `patchesBySurface` 刷新或跨端即丢。
3. **无 LLM 认知闭环**：用户在 UI 点击或提交操作未通过统一隐藏上下文反馈给下一轮 Agent 推理。
4. **Web 端依赖约束**：`@a2ui/react@0.17.0` / `@a2ui/web_core@0.17.0` 仍强依赖 `zod@^3.25.76` 与 `lit`，触发生产依赖审计拦截（commit `86311ea6a7`）。

### 2. 核心技术选型决策
- **L1 协议 100% 遵循 Google A2UI v1.0**（兼容 v0.9 投影服务于 Android/HarmonyOS 过渡期）：
  - 移动端：延续 iOS 官方 `A2UISwiftUI`（v1.0）、Android 官方 `androidx.a2ui`（Compose）、HarmonyOS `@arkui-genius/genui`；
  - Web 端：新建 `packages/a2ui-react`（纯 Zod 4 + React 19 + `packages/design-tokens`），零 Zod 3 / Lit 污染，通过官方 A2UI v1.0 fixtures 保证 100% 协议一致。
- **L2 外部生态微应用直接采用 `@modelcontextprotocol/ext-apps@2.0.4`**：
  - 原生兼容 `zod@^4.2.0` + React 19；
  - `@earendil-works/pi-mcp` 已原生保留 `Tool._meta`、`CallToolResult._meta`、`structuredContent` 与 `client.readResource(uri)`。

---

## 二、产品设计方案（克制的渐进式富交互）

### 1. 四级渐进体验梯队（L0 – L3）

| 层级 | 表达形态 | 何时触发（必要性判据） | 宿主容器 |
| :--- | :--- | :--- | :--- |
| **L0** | Markdown + 代码/数学/Mermaid/`chart` | 日常问答、线性阅读、只读趋势图（默认态） | 对话流内 |
| **L1** | **A2UI v1.0 声明式交互卡片** | ≥ 2 个实体对比、≥ 2 字段结构化收集表单、高风险操作确认卡、多步长任务原地看板 | `inline` / `sidepane` / `modal` |
| **L2** | **MCP Apps (`ui://`) + `chat_preview`** | MCP 工具自带 `_meta.ui.resourceUri`，或用户要求自由画布/交互式模拟器/原型工具 | `inline` / `sidepane` / `modal`（沙箱 iframe） |
| **L3** | **Local App（ADR 0002）** | 用户将 L2 工具显式 **Promote** 为个人常驻应用，或直接构建带持久化/自动化的本地应用 | 侧栏常驻 + `inline_app` |

### 2. 体验约束与防过度渲染护栏
- **单轮主卡片上限 = 1**：避免一次回复连刷多张大卡片打断阅读。
- **正文零复述**：产出 L1/L2 时，正文区仅写 1–3 句结论引导，不把卡片数据用 Markdown 再复述一遍。
- **提交即回执，绝不吐原始 JSON**：表单/确认提交后卡片原地更新为已提交状态徽章，对话流保持干净。
- **桌面双栏 Canvas 体验**：复杂表单、宽表与 MCP App 均支持右上角一键推入右侧 `right-workspace`（`sidepane`），实现「左侧继续对话 + 右侧实时操作」。
- **强制 `fallbackMarkdown`**：TUI、Telegram/Weixin、全文搜索与只读 Share 分享页永远有可读摘要。

---

## 三、统一共享底座设计（M0：Track A 与 Track B 的公共契约）

为确保 Track A（A2UI）和 Track B（MCP Apps）无冲突并行开发，先锁定 4 份共享基础契约：

### 1. SQLite 持久化表（单次升级迁移，同时服务 L1 & L2）
- **`conversation_ui_surfaces`**：
  - 字段：`surface_id`, `conversation_id`, `transcript_id`, `message_id`, `kind` (`'a2ui_surface' | 'mcp_app'`), `protocol_version`, `catalog_or_server`, `title`, `preferred_display_mode`, `status` (`'active' | 'submitted' | 'closed'`), `spec_json`, `data_patches_json`, `ui_meta_json`, `action_bindings_json`, `fallback_markdown`, `revision`, `created_at`, `updated_at`
- **`conversation_hidden_contexts`**：
  - 字段：`id`, `conversation_id`, `transcript_id`, `source_surface_id`, `source_kind` (`'a2ui_action' | 'mcp_app_context' | 'clarification'`), `summary_text`, `payload_json`, `consumed_by_run_id`, `created_at`
  - 组装下一轮 LLM prompt 时自动附带未消费的隐藏上下文，UI 渲染层永不将其展示为用户聊天气泡。

### 2. `packages/gateway-contract` 共享契约
- `ClientUiCapabilitiesSchema`：`platform`, `channelType?`, `a2uiVersion` (`'1.0' | 'v0.9' | null`), `a2uiCatalogs`, `supportsMcpApps`, `supportsSandboxedIframe`, `maxDisplayMode`, `interactionLevel`。
- `ProductDeliveryPresentationSchema` 同步新增两个平级分支：
  - `kind: 'a2ui_surface'`（承载 `surfaceId`, `protocolVersion`, `catalogId`, `title`, `preferredDisplayMode`, `status`, `messagesV1`, `messagesV09?`, `fallbackMarkdown`）
  - `kind: 'mcp_app'`（承载 `surfaceId`, `serverName`, `toolName`, `resourceUri`, `title`, `preferredDisplayMode`, `preferredHeight`, `fallbackMarkdown`）
- `HostEffectSpecSchema`：`setDisplayMode('inline' | 'sidepane' | 'modal')`、`openProduct(ProductReferenceLocator)`、`fillComposer(text)`、`toast`。
- `agent-stream.ts` 新增：`ui_surface_event`（支持 L1 增量 `updateComponents`/`updateDataModel` 与 L2 状态刷新）及 `client_effect`。

### 3. 前端统一宿主调度器（`web/src/features/chat/ui-surface/`）
- **`HostEffectDispatcher`**：统一承接 L1 A2UI、L2 MCP App、`chat_preview`、`inline_app` 推入右侧 `right-workspace`（`sidepane`）或打开固定尺寸 `modal`。
- **`useInlinePreviewLease`**：继续作为所有内联重型渲染器（`Local App`、`Chat Preview`、`MCP App`、内嵌图表）的统一资源租约调度器。

---

## 四、双轨并行技术方案与任务拆解

```mermaid
flowchart LR
  M0["M0: 共享底座\nSQLite 迁移 + Contract\n+ HostEffectDispatcher"]

  subgraph TrackA["Track A: L1 A2UI v1.0"]
    A1["A1: 通用 Action 网关\n+ v1→v0.9 投影 + 重构项目对比"]
    A2["A2: packages/a2ui-react\n(Basic + Xopc Catalog)"]
    A3["A3: emit/update_a2ui_surface\n+ rich-ui Skill"]
    A4["A4: 多模型验收矩阵\n+ Mobile 三端通用化"]
    A1 --> A3 --> A4
    A2 --> A3
  end

  subgraph TrackB["Track B: L2 MCP Apps (与 Track A 并行)"]
    B1["B1: pi-mcp _meta.ui 捕获\n+ 三层状态分离"]
    B2["B2: Gateway ui:// CSP 代理\n+ tools/call 审批路由"]
    B3["B3: SandboxedFrameHost\n+ ext-apps AppBridge"]
    B4["B4: Chat Preview → Local App\nPromote + E2E 验收"]
    B1 --> B2 --> B4
    B1 --> B3 --> B4
  end

  M3["M3: 全端收口\nIM 渠道降级 + Share 只读渲染"]

  M0 --> A1
  M0 --> A2
  M0 --> B1
  A4 --> M3
  B4 --> M3
```

### Track A：L1 A2UI v1.0 通用化与按需出 UI

1. **A1 · Gateway 通用 A2UI 引擎与安全路由**
   - 通用路由 `POST /api/ui-surfaces/:surfaceId/actions`（同步注册 `lazy-bundles.ts` 与测试）。
   - 服务端白名单 Action 路由（查 `conversation_ui_surfaces.action_bindings_json`，按绑定分发 `direct_capability` / `agent_turn` / `host_effect`），写能力自动对接 `main` 已合入的统一会话审批机制。
   - 实现通用 `projectA2uiV1ToV09()` 转换器，避免业务层维护双份组件树。
   - 将 PR #51 的 `projectComparison` 迁移为通用 `a2ui_surface` 首个样板（保持历史消息向下兼容）。
2. **A2 · Web 端 `@xopcai/a2ui-react`（零 Zod 3 / 零 Lit）**
   - `SurfaceProcessor`：Zod 4 严格校验、邻接表环检测、RFC 6901 `@path` / `path` 数据绑定与增量补丁。
   - 完整 Basic Catalog v1（映射 `web/src/components/ui/*`，`PopoverSelect`、`Skeleton`、`Button` 等 + `packages/design-tokens`）。
   - `xopc` Custom Catalog v1：`XopcChart`（复用 `@xopcai/chart-spec`）、`XopcResourceChip`、`XopcDiffView`。
   - 对齐官方 A2UI v1.0 test fixtures 的单元测试套件。
3. **A3 · Agent 工具与 `rich-ui` 按需 Skill**
   - 新增 `emit_a2ui_surface` / `update_a2ui_surface` 工具，支持流式增量推送及 `lockOnSubmit` 表单提交写入 `conversation_hidden_contexts`。
   - 新增 `skills/rich-ui/SKILL.md`（按需加载，定义 L0/L1/L2 决策准则、单卡护栏及高频场景模板）。
4. **A4 · 验收矩阵与移动端通用化**
   - 建立类似 `verify-chat-charts-matrix.mjs` 的多模型实测矩阵。
   - 将 iOS / Android / HarmonyOS 的 `ProjectComparisonPanel` 提炼为通用 `A2UISurfacePanel`，接入持久化补丁回放。

### Track B：L2 MCP Apps（`@modelcontextprotocol/ext-apps@2.0.4`）接入（与 Track A 并行）

1. **B1 · MCP 工具发现与 `_meta.ui` 捕获**
   - 扩展 `src/agent/mcp/tool-catalog.ts` 与 `tool-execution-enhancer.ts`：识别 `_meta.ui.resourceUri`（`ui://`），在工具执行后执行三层数据分离——精简 `content` 给 LLM，完整 `structuredContent` + `_meta` 存 `conversation_ui_surfaces.ui_meta_json` 并产出 `kind: 'mcp_app'` delivery。
2. **B2 · Gateway 安全代理与直调通道**
   - 新增 `src/gateway/hono/routes/mcp-apps.ts`（同步注册 `lazy-bundles.ts` 与测试）：
     - `GET /api/mcp-apps/:surfaceId/resource`：校验会话归属与资源白名单，通过 `pi-mcp` `readResource(uri)` 获取资源并施加严格 CSP（默认无外链 `connect-src`，绝不泄露 Gateway Token）。
     - `POST /api/mcp-apps/:surfaceId/tools/call`：仅限同一 MCP Server 下的工具直调；根据 `annotations.readOnlyHint` 与会话审批策略，读操作直通、写操作走统一审批。
     - `POST /api/mcp-apps/:surfaceId/context`：承接 `ui/update-model-context`（写 `conversation_hidden_contexts`）与 `ui/message`（触发新一轮 Agent 输入）。
3. **B3 · 统一 `SandboxedFrameHost` 与官方 `AppBridge`**
   - 依赖引入 `@modelcontextprotocol/ext-apps@2.0.4`（验证依赖审计 100% 绿灯）。
   - 在 Web 端统一 `InlineLocalApp`、`InlineChatPreview` 与 `InlineMcpApp` 为 `SandboxedFrameHost`，共用 `useInlinePreviewLease`、主题 token 注入和 `inline` ↔ `sidepane` ↔ `modal` 容器切换。
   - `InlineMcpApp` 直接挂载 `@modelcontextprotocol/ext-apps` 官方 `AppBridge` 处理标准 JSON-RPC `postMessage` 协议。
4. **B4 · E2E 验证与 L2 → L3 Promote**
   - 编写无外网依赖的本地测试 MCP App Server + 真实 Gateway 认证 E2E 测试（覆盖资源加载、CSP 隔离、只读直调、写操作审批、隐藏上下文续聊、刷新恢复）。
   - 在 `InlineChatPreview` 增加「保存为本地应用（Promote to Local App）」操作，衔接 ADR 0002。

---

## 五、安全与合规红线（Fail-Closed）

1. **依赖审计零回归**：绝不引入 `zod@3`；新增 `@modelcontextprotocol/ext-apps` 必须通过生产依赖安全审计。
2. **Action 绝不信任前端**：L1 Action 只能触发服务端预注册在 `action_bindings_json` 中的 `action.name`；L2 `tools/call` 严格限定在原 MCP Server 范围内并经过统一审批闸门。
3. **跨源与凭证隔离**：MCP App iframe 永远无法读取 Gateway Bearer Token、Host Cookie 或非授权本地文件。
4. **认证路由必配懒加载**：所有新增 `/api/ui-surfaces/*`、`/api/mcp-apps/*` 必须同步注册到 `src/gateway/hono/routes/lazy-bundles.ts` 并补齐正反用例，且通过真实认证 Gateway 冒烟测试。
5. **数据库升级链完整**：SQLite 迁移必须通过从 v202（含 v217 基准）到最新版本的全链条自动化测试，并同步打包至 Node 与 Electron 发行包。
