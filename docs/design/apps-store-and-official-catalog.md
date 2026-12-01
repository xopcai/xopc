# 应用商店（xopc-store `type=app`）与官方精品应用目录设计方案

> 状态：已对齐定稿（Proposed） · 2026-12-01  
> 适用范围：`xopc-store` 服务端契约、`catalog/apps/`、`packages/gateway-contract`、`src/local-apps/`、`src/gateway/`、`src/cli/`、`web/`、`apps/mobile-{ios,android,harmony}`  
> 前置基线：[Spaces（自定义空间）产品与技术设计](./spaces-customizable-mobile-and-web-design.md) · [Local Apps PRD](./local-apps-prd.md) · [插件生态兼容与安装](./plugin-ecosystem-compatibility-and-setup.md)

---

## 1. 背景与目标

当前全端（Web / iOS / Android / HarmonyOS）已提供 6 个「快速起手模板」，但它们本质上只是预填提示词并创建空壳草稿，仍存在三个体验断点：

1. **冷启动慢**：移动端点击创建后仅生成未发布草稿，点开提示「尚未发布可用版本」，无法立即可用；
2. **体验不稳定**：每次由模型从零生成，容易出现视觉不统一、移动端适配瑕疵或空按钮；
3. **生态复用断层**：官方打磨的高频微应用无法像 Skill / Connector / Plugin 那样通过 `xopc-store` 分发、校验、升级与一键安装。

本方案将应用生态升级为 **「商店一键安装（开箱即用） + 按需微调（Remix） + 一句话自建」** 三位一体：

- **`xopc-store` 新增一等公民包类型 `type=app`**，复用既有公开目录、版本管理、不可变 ZIP 与 SHA-256 校验链路；
- **首批 6 个官方精品应用源码直接维护在当前仓库 `catalog/apps/<slug>/`**（独立于 `pnpm-workspace.yaml` 的 `apps/*` 原生移动工程，避免 workspace 干扰），经本地校验与双视口验收后打包发布至 `xopc-store`；
- **安装后直接落入 `LocalAppService` 已发布态（`installed` + 有效 `activeReleaseId`）**：Web 与三端移动端安装完成即可直接打开、离线读写 `client.records`、一键固定到底栏，并可随时通过 `✨ 微调` 转入个性化改版。

---

## 2. 总体架构

```mermaid
flowchart TB
  subgraph Repo["xopc 主仓库"]
    Cat["catalog/apps/<slug>/\n首批 6 个官方应用源码"]
    CLI["CLI: xopc app verify / pack / publish\n(validate + 390x844 验收 + ZIP 打包)"]
    Cat --> CLI
  end

  subgraph Store["xopc-store (store.xopc.ai)"]
    API["/api/v1/packages?type=app\n目录 / 分类 / 详情 / 版本 / 不可变 ZIP + SHA-256"]
  end

  subgraph GW["xopc Gateway"]
    StoreClient["store-api-client.ts\nSSRF + SHA-256 校验"]
    Installer["LocalAppService\ninstallFromStore / upgradeFromStore"]
    SQLite["SQLite v293\nlocal_apps (source_kind, store_*, customized)\nlocal_app_releases + local_app_records"]
    Routes["/api/local-apps/store*\n/api/local-apps/:id/upgrade\n/api/local-apps/:id/bundle/:releaseId"]
    API --> StoreClient --> Installer --> SQLite --> Routes
  end

  subgraph Clients["全端客户端"]
    Web["WebUI (/local-apps)\n我的应用 | 应用商店 + 在线试玩"]
    Mobile["iOS / Android / HarmonyOS\n我的应用 + 商店精选一键安装 + 固定底栏"]
    Ada["Ada 对话\napps_store_search 推荐与直装"]
    Routes --> Web & Mobile & Ada
  end

  CLI -->|"CI / 人工发布"| API
```

---

## 3. `xopc-store` 服务端 `type=app` 契约（最小改动清单）

`xopc-store` 已经稳定承载 `skill`、`connector`、`plugin`、`extension` 四种包类型。增加 `type=app` **无需新建基础设施**，复用现有包目录、版本记录、对象存储与 SHA-256 校验，仅需 4 处轻量扩展：

### 3.1 包类型与分类枚举
- 包类型枚举增加 `'app'`；
- 分类列表（`GET /api/v1/packages/categories?type=app&locale=...`）支持应用分类：
  - `daily`（每日聚焦 / Daily）
  - `life`（生活健康 / Health & Life）
  - `productivity`（效率整理 / Productivity）
  - `finance`（财务订阅 / Finance）
  - `utility`（实用工具 / Utilities）

### 3.2 公开 REST 接口（沿用既有路径与结构）
1. `GET /api/v1/packages?type=app&q=&category=&sort=downloads|newest&page=1&pageSize=50`
   - 沿用 `SkillsStoreListResponse` 结构，条目中附带：
     - `name`（slug，如 `morning-brief`）
     - `type: "app"`
     - `description`、`localizations`（`en` / `zh-CN` 的 `displayName` + `description`）
     - `category`、`categories`、`tags`
     - `latestVersion`、`downloads`、`updatedAt`
     - `author`、`publisher: { verification: "verified" | "community", sourceRepository }`
     - `branding?: { iconUrl, iconSha256 }`
     - `appMeta?: { riskTier: "local-only" | "device" | "capabilities", permissions: string[], collections: string[], recommendedMobilePin?: boolean }`（可选扩展字段；客户端对缺省值做安全兜底）
2. `GET /api/v1/packages/:name`
   - 返回 `MarketplacePackageDetail`，`type: "app"`，`latestVersion` 必须包含：
     - `version`（SemVer，如 `1.0.0`）
     - `downloadUrl`（与 store 同源的 HTTPS 地址）
     - `sha256`（64 位小写十六进制不可变 ZIP 摘要）
     - `changelog`、`publishedAt`、`riskTier`
3. `GET /api/v1/packages/:name/versions/:version`
   - 返回指定版本的 `version`、`downloadUrl`、`sha256`。

### 3.3 服务端发布扫描门禁（上传 ZIP 时校验）
为保证商店应用天然符合 UI-Only 安全边界，发布 `type=app` 时校验：
1. 归档总大小 ≤ 5 MB、文件数 ≤ 100、禁止路径穿越与符号链接；
2. 根目录必须包含合法 `xopc.extension.json` 与 `ui/index.html`（声明的 `ui.main` 位于 `ui/` 下）；
3. **禁止携带任意宿主服务端代码**：忽略或拒绝非托管 `main` 文件（仅允许标准 UI-Only 声明，宿主安装时强制写入受信任 `LOCAL_APP_RUNTIME_ENTRY`）；
4. 禁止 `ui/index.html` 中出现内联 `<script>` 及 `http(s)://` 远程脚本/样式/iframe 引用；
5. 禁止包含 `.map`、`.env`、`node_modules` 或隐藏敏感文件。

---

## 4. 官方应用目录规范（当前仓库 `catalog/apps/`）

### 4.1 存放位置与构建规范
源码统一存放在仓库根目录 **`catalog/apps/<slug>/`**（不在 `pnpm-workspace.yaml` 的 `apps/*` 匹配范围内，避免与原生移动工程 `apps/mobile-{ios,android,harmony}` 混淆，且与根级 `skills/` 目录风格一致）：

```text
catalog/
└── apps/
    ├── morning-brief/
    ├── hydration-fitness/
    ├── reading-list/
    ├── subscription-tracker/
    ├── habit-streak/
    └── travel-budget/
```

单个官方应用目录结构：
```text
catalog/apps/morning-brief/
├── xopc.extension.json      # 标准 Local App 清单（通用 slug 作为 id；安装时改写为本机 local-<slug>-<hex>）
├── README.md                # 中英文功能说明与使用提示
├── .xopc/
│   ├── app.json             # schemaVersion: 1, capabilityLevel: "ui", entrypoint: "ui/index.html"
│   └── acceptance.json      # 自动化交互与 390x844 验收场景
└── ui/
    ├── index.html           # 严格无内联 script、无远程外链
    ├── styles.css           # 遵循 Space Mobile UI Kit 与 Host CSS Tokens
    └── app.js               # 自包含 ESM（或经 xopc app pack 使用 esbuild 打包内联 @xopcai/extension-ui-sdk）
```

> **离线单包 SDK 约束**：因隔离 iframe 与三端 WebView 在 opaque origin 下运行且禁止外链/无 npm 运行时解析，开发态源码可直接引用 `@xopcai/extension-ui-sdk` 与 `mobile-ui-kit.css`，由 `xopc app pack`（基于仓库内 `esbuild`）统一打包为自包含的 `ui/index.html` + `ui/styles.css` + `ui/app.js`（单包约 15–30KB），确保三端离线秒开。

### 4.2 首批 6 个官方精品应用规格

| Slug | 中文名 / 英文名 | 分类 | `ui.collections` 集合 | 权限等级 | 推荐底栏 Pin |
|---|---|---|---|---|---|
| `morning-brief` | 晨间简报 / Morning Brief | `daily` | `priorities` (`title`, `done`, `date`, `note`) | Tier 0（纯本地） | 是 |
| `hydration-fitness` | 饮水与运动打卡 / Hydration & Fitness | `life` | `hydration_logs` (`ml`, `date`), `workout_logs` (`minutes`, `kind`, `date`) | Tier 0（纯本地） | 是 |
| `reading-list` | 阅读清单与摘录 / Reading List | `productivity` | `articles` (`title`, `url`, `status`, `tags`, `note`) | Tier 0（纯本地） | 否 |
| `subscription-tracker` | 订阅与账单管家 / Subscriptions & Bills | `finance` | `subscriptions` (`name`, `amount`, `cycle`, `renewDate`, `category`, `active`) | Tier 0（纯本地） | 否 |
| `habit-streak` | 微习惯连续打卡 / Habit Streak | `life` | `habits` (`name`, `icon`, `targetPerWeek`), `checkins` (`habitId`, `date`) | Tier 0（纯本地） | 是 |
| `travel-budget` | 旅行行程与预算 / Travel & Budget | `life` | `itinerary` (`day`, `title`, `booked`, `note`), `expenses` (`title`, `amount`, `category`, `day`) | Tier 0（纯本地） | 否 |

所有首批官方应用必须满足统一品质基线：
- 同时适配桌面宽屏与 `390×844` 手机视口（无横向溢出、交互控件高度 ≥ 44px、正确消费 `--xopc-safe-top` / `--xopc-safe-bottom` / `--xopc-tabbar-inset`）；
- 完整支持浅色/深色主题变量，且全部数据读写走 `client.records`（支持电脑休眠离线读写、支持 Ada 通过 `space_records_*` 工具协同读写）；
- 无假按钮：每个主要操作都有 `.xopc/acceptance.json` 场景验证真实状态变化。

---

## 5. Gateway 与存储层设计

### 5.1 数据库升级（`293_local_apps_store_source.sql`）
遵循 `AGENTS.md` 数据库升级规范（通过 `src/storage/sqlite/upgrades/` 升级链并同步更新 `schema.sql` 与 `schema.ts`）：

- 在 `local_apps` 表新增列：
  - `source_kind TEXT NOT NULL DEFAULT 'authored' CHECK (source_kind IN ('authored', 'store'))`
  - `store_package_name TEXT`
  - `store_version TEXT`
  - `store_source_hash TEXT`
  - `customized INTEGER NOT NULL DEFAULT 0 CHECK (customized IN (0, 1))`
- 新增索引：`CREATE INDEX idx_local_apps_store_package ON local_apps(store_package_name);`
- **强外键与老客户端兼容**：保持 `local_apps.project_id` 为 `NOT NULL UNIQUE`（不重建 `local_apps` 表、保证 iOS 既有非空 `projectId: String` 完全兼容），安装商店应用时照常创建关联 `project`；同时在 `ProjectStore` 的列表与侧栏查询层默认过滤 `source_kind = 'store' AND customized = 0` 的内部关联项目，待用户首次发起微调（`customized = 1`）后再露出。

### 5.2 安装、升级与彻底卸载事务（`LocalAppService`）

新增方法：
1. **`installFromStore({ packageName, version?, verifiedOnly?, remix? })`**：
   - **单实例幂等**：当 `remix !== true` 且本机已安装同一 `store_package_name` 的未自定义实例时，直接返回已安装实例（避免重复安装同名应用）；
   - **来源解析与本地兜底**：优先从 `xopc-store`（`type=app`）校验下载（同源 HTTPS + `sha256`）；当配置 `XOPC_APP_STORE_LOCAL_DIR` 或商店不可达且存在本地 `catalog/apps/<slug>` 目录时，支持从本地官方目录打包兜底；
   - **安全信任边界（方案 A）**：移动端（非 `gateway.admin`）仅允许一键安装 `verified` 官方认证且不包含高敏外部能力（或外部能力默认未授权）的纯本地应用；社区未认证包需管理员权限或 Web 端确认；
   - 在临时目录安全解压 ZIP（限制文件数 ≤ 100、总大小 ≤ 5MB、拦截 `..` 与符号链接）；
   - 生成符合 `/^local-[\p{L}\p{N}-]+$/u` 规范的唯一 `extensionId`（`local-${slug}-${8位hex}`），同步改写清单 `id` 与 `ui.contributions.pages[0].path`；
   - **强制覆写受信任的 `LOCAL_APP_RUNTIME_ENTRY` (`index.mjs`)**，杜绝任意 Node 宿主代码；
   - 执行 `validateLocalAppPackage` 验证包结构、安全边界与 `ui.collections` 合法性；
   - 将源码落盘至 `workspaceRoot`，立即创建不可变 `release`（`status='installed'`, `installationState='installed'`, `enabled=true`, `activeReleaseId` 就绪）；
   - 若仅声明低风险权限（`theme` / `storage`），自动授予初始 UI Grant；若含 `capabilities` 绑定，保持 `granted=false` 等待用户显式审批；
   - 失败时完整回滚临时目录、扩展目录、配置与数据库记录；成功后发射 `local_app.created` 与 `local_app.installed` 事件。

2. **`upgradeFromStore(appId, { version? })`**：
   - 仅允许 `source_kind === 'store'` 且 `customized === 0` 的应用直接覆盖升级；
   - 下载校验新包 → 替换 `workspaceRoot` 中的 `ui/` 与清单（保留原 `extensionId` 从而无缝继承全部 `local_app_records` 数据）→ 发布新 `release` 并切换 `activeReleaseId`；
   - 若新版本新增了高风险权限，`manifestDigest` 变化会自动令旧 UI Grant 失效，强制用户重新审批后生效；
   - 若用户升级后不满意，直接复用现有 `rollback(appId, previousReleaseId)` 回退。

3. **`removeStoreApp(appId, { deleteRecords?: boolean })`（彻底卸载移除）**：
   - 停用并移除 `~/.xopc/extensions/<extensionId>`、更新 `xopc.json`、清理 `local_app_presentation` 与 `spaces_layout` 中的桌面/手机底栏 Pin 槽位、删除 `local_apps` 与关联 `project` 及本地工作区目录（不留草稿残影）；
   - 按 `deleteRecords` 选项决定保留或同步清除 `local_app_records` 与 `local_app_record_mutations`。

4. **首次微调切换为 `customized = 1`**：
   - 当用户通过 `POST /api/local-apps/:appId/mobile-refine` 或 Web 工坊打开开发对话并修改应用文件时，自动将 `customized` 标记为 `1`（其关联 Project 随之在项目列表中可见，且不再被商店升级自动覆盖）。

### 5.3 安全边界与 Gateway API / Scope

| 路由 | 所需 Scope | 移动端可用 | 说明 |
|---|---|---|---|
| `GET /api/local-apps/store` | `workspace.read` | 是 | 查询 `xopc-store` `type=app` 目录（支持 `q` / `category` / `sort` / `page`），合并本机已装状态与更新标识；商店不可达时回退到本地官方目录源 |
| `GET /api/local-apps/store/:name` | `workspace.read` | 是 | 查询单个商店应用详情、权限清单、集合列表、风险等级与本地安装状态 |
| `POST /api/local-apps/store/install` | `workspace.write` | 是（限官方认证） | 下载、校验并安装为立即可用的已发布 Local App（默认单实例幂等；非管理员响应剔除 `draftPreviewUrl`） |
| `POST /api/local-apps/:id/upgrade` | `workspace.write` | 是 | 升级未自定义的商店应用到指定/最新版本 |
| `DELETE /api/local-apps/:id/store` | `workspace.write` | 是 | 彻底卸载移除商店应用（可选 `deleteRecords=1` 同步清空记录数据），并清理底栏 Pin |

> 所有新增认证路由同步注册至 `src/gateway/hono/routes/lazy-bundles.ts` 与 `src/gateway/security/gateway-scopes.ts`，并在 `lazy-bundles.test.ts`、`gateway-scopes.test.ts` 与真实运行态 Gateway 集成测试中补齐正反例覆盖；浏览器扩展（`DEFAULT_BROWSER_EXTENSION_SCOPES`）因不含 `workspace.read`/`workspace.write` 仍默认隔离。

---

## 6. CLI 与自动化发布流水线

新增 `xopc app` 子命令（复用 `src/local-apps/` 校验逻辑）：
- `xopc app verify <dir>`：校验清单、`ui/` 静态资源安全规则、`.xopc/acceptance.json` 及 `390×844` / 桌面双视口渲染检查；
- `xopc app pack <dir> --out <zip>`：生成规范的 `type=app` 归档包（自动剔除多余文件与敏感文件，输出 `sha256` 与包体大小）；
- `xopc app publish <dir>`（或 CI 脚本 `scripts/publish-official-apps.mts`）：在 CI 中批量验证并发布 `catalog/apps/*` 中有版本变更的官方应用至 `xopc-store`。

---

## 7. 全端客户端交互落地

### 7.1 WebUI（`web/src/pages/local-apps-page.tsx`）
- 页面顶部提供分段切换：**「我的应用」** | **「应用商店」**，右侧保留 **「+ 新建应用」**；
- 「应用商店」展示分类筛选 chips、搜索框与官方认证应用卡片：
  - 卡片含权限摘要徽章（如「仅本地数据 · 离线可用」）、分类、集合清单、版本号与一键 **「安装」** / **「打开」** / **「更新」**（P1–P3 不维护独立免安装临时沙盒，直接一键安装试用并支持彻底卸载）；
  - 商店离线时自动降级展示本地官方目录或起手模板，不出现空白死页。

### 7.2 移动端三端（iOS / Android / HarmonyOS）
- 在 `SpacesHubView`（「我的应用」）中：
  - **已安装区块**：展示本机已有应用，点击直接打开，支持固定到底栏与查看版本更新提示；
  - **精选应用商店区块**：拉取 `GET /api/local-apps/store`，展示官方推荐应用卡片；
    - 点击 **「安装」** 弹出原生精简确认（名称、简介、权限说明），确认后调用 `POST /api/local-apps/store/install`；
    - 返回的 `SpaceSummary` 已带 `activeReleaseId`，安装成功后自动打开应用并可一键固定到底栏；
  - 断网或商店不可达时优雅回退到本地 `STARTER_TEMPLATES` 快速引导。

### 7.3 Ada 对话联动
- 新增只读检索工具 `apps_store_search`，当用户表达创建常见个人工具诉求时，Ada 可优先告知商店中已有官方认证应用（含能力差异说明），由用户选择「直接安装现成应用」或「从零定制」。

---

## 8. 分阶段落地计划

### Phase 1 · 契约、存储与 Gateway 商店安装闭环
- `packages/gateway-contract`：新增 `StoreAppCatalogItemSchema`、`StoreAppDetailSchema`、`StoreAppInstallRequestSchema` 等契约，扩展 `LocalAppRecordSchema` 来源字段；
- `src/storage/sqlite/upgrades/293_local_apps_store_source.sql` + `schema.sql` + `schema.ts` + 升级链测试；
- `src/agent/skills/marketplace/adapters/store/store-api-client.ts`：新增 `listAppPackages` / `fetchStoreAppPackageDetail` / `resolveAppZipDownloadUrl` / `downloadAppStoreZipBuffer`；
- `src/local-apps/service.ts` + `store.ts`：实现 `installFromStore`、`upgradeFromStore`、按需懒建 Project 与 `customized` 标记；
- `src/gateway/hono/routes/local-app-spaces.ts`（或独立 `local-app-store.ts`）+ `lazy-bundles.ts` + `gateway-scopes.ts` + HTTP 集成测试。

### Phase 2 · 首批 6 个官方应用源码 + 打包校验 CLI
- 在 `catalog/apps/` 落地 6 个生产级官方应用（全部通过 `validateLocalAppPackage` + `client.records` 联调 + `390×844` 亮暗色验收）；
- 新增 `xopc app verify` / `xopc app pack` 命令与打包脚本，生成可直接上传 `xopc-store` 的标准 ZIP + 清单；
- 同步对接 `xopc-store` 服务端 `type=app` 上架首批 6 个官方应用。

### Phase 3 · WebUI 与三端移动端商店入口
- WebUI `local-apps-page.tsx` 接入「应用商店」Tab、搜索分类、安装与更新状态；
- iOS / Android / HarmonyOS `SpacesHubView` 与 API Client 接入商店列表与一键安装，装完即打开并支持直接固定到底栏；
- 保留离线降级到起手模板逻辑。

### Phase 4 · 升级闭环、微调派生与 Ada 推荐
- 打通版本更新提示与一键无损升级（保留 `local_app_records`）；
- 打通「安装后点击 `✨ 微调` → 自动标记 `customized=1` 并懒建 Project」；
- 接入 Ada `apps_store_search` 工具与推荐引导。
