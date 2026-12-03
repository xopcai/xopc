# Agent 商店（xopc-store `type=agent`）与官方精品 Agent 目录设计方案

> 状态：草案（Proposed） · 2026-12-03  
> 适用范围：`xopc-store` 服务端契约、`catalog/agents/`、`packages/gateway-contract`、`src/agent-catalog/`、`src/agent/skills/`、`src/automations/`、`src/gateway/`、`src/cli/`、`electron/`、`web/`、`apps/mobile-{ios,android,harmony}`  
> 前置基线：[应用商店（xopc-store `type=app`）与官方精品应用目录设计方案](./apps-store-and-official-catalog.md) · [插件生态兼容与安装](./plugin-ecosystem-compatibility-and-setup.md) · [前台 Agent 任务编排](./foreground-agent-task-orchestration.md) · [任务能力路由](./task-capability-routing.md)

---

## 1. 背景与目标

xopc 当前已具备完整的多 Agent 运行时与协作基座（SQLite `agents` 目录、`agents/<id>/profile/{SOUL.md,TOOLS.md,AGENTS.md}`、`specialistProfile` 专才路由、全局/工作区 Skills、`Automations` 定时与事件触发器、以及 `xopc-store` 的 `skill` / `connector` / `plugin` / `extension` / `app` 分发链路）。但在 Agent 分发与冷启动体验上仍存在四个断点：

1. **内置模板硬编码**：官方专才 Agent 写死在 `src/agent/starter-agents.ts`（`coder`、`writer`、`researcher`、`data-analyst`、`creative`），无法独立演进、按需安装或按职能扩充；
2. **能力组装成本高**：用户要搭一个真正好用的岗位级 Agent（如“竞品周报研究员”“PR 审查专家”“销售跟进助手”），需要分别手写 `SOUL.md` / `TOOLS.md`、挑选 Skills、安装并授权 MCP/Plugin 连接器、再单独配置定时 Automation，门槛极高；
3. **生态复用与传播断层**：参考 Grok Bot Marketplace（`grok.com/marketplace`）的成熟范式，优秀 Agent 应该以**“可复制、可编辑的岗位配方（Blueprint / Recipe）”**形态在公开商店展示，并通过链接/深链一键安装到用户本地客户端；
4. **缺少安全与升级边界**：若社区共享 Agent 配方，必须确保“只分发声明式配方，不携带作者隐私/凭据/可执行宿主代码”，且支持安装后自由改版（Remix）而不被后续商店升级覆盖。

本方案将 xopc Agent 生态升级为 **「商店一键安装（开箱即用） + 依赖/授权渐进引导 + 本地克隆自由改版（Remix） + Conductor 自动路由协作」** 四位一体：

- **`xopc-store` 新增一等公民包类型 `type=agent`**：复用既有公开目录、分类、SemVer 版本管理、不可变 ZIP 与 SHA-256 校验链路，无需重建基础设施；
- **纯声明式蓝图包（Recipe, not Snapshot）**：一个 Agent 包组合声明 **人设与边界（`profile/*.md` + `specialistProfile`）+ 专属内嵌 Playbooks（`skills/*/SKILL.md`）+ 外部依赖声明（`skills` / `plugins` / `connectors` / `apps`）+ 默认关闭的自动化模板（`routines[]`）**，严禁携带凭据、个人记忆或任意宿主可执行代码；
- **双路径快速安装**：支持 **客户端内商店直装**（WebUI / 移动端 / CLI）与 **公网 `store.xopc.ai/agents/<slug>` → `xopc://` 深链唤起确认安装**（对齐 Grok Bot 的站外拉新飞轮）；
- **差异化优势**：安装后的商店 Agent 自带 `specialistProfile`，可立即被 `Smart Assistant` / `Conductor` 与 `Task Router` 发现并参与多 Agent 委派，还可与 `type=app` 微应用形成“专才 Agent + 专属 Space UI”联动。

---

## 2. 总体架构

```mermaid
flowchart TB
  subgraph Repo["官方目录仓库 (xopc-agents / catalog/agents/)"]
    Cat["catalog/agents/<slug>/\n官方精品 Agent 源码"]
    CLI["CLI: xopc agents verify / pack / publish\n(Schema 校验 + 安全扫描 + ZIP 打包)"]
    Cat --> CLI
  end

  subgraph Store["xopc-store (store.xopc.ai)"]
    API["/api/v1/packages?type=agent\n目录 / 职能分类 / 详情 / 版本 / 不可变 ZIP + SHA-256"]
    WebPage["公开商店页 store.xopc.ai/agents/:slug\n「安装到 xopc」→ xopc://store/install?type=agent&name=:slug"]
  end

  subgraph GW["xopc Gateway"]
    StoreClient["store-api-client.ts\nSSRF + SHA-256 校验"]
    Installer["AgentStoreService\ninstallFromStore / upgradeFromStore / removeStoreAgent"]
    SQLite["SQLite v297\nagents (source_kind, store_*, customized)\n+ automations (默认 enabled=0)"]
    Disk["本机目录\n~/.xopc/agents/<id>/profile/*.md\n~/.xopc/agents/<id>/skills/*/SKILL.md"]
    Routes["/api/agents/store*\n/api/agents/:id/upgrade\n/api/agents/:id/store"]
    API --> StoreClient --> Installer --> SQLite & Disk --> Routes
  end

  subgraph Clients["全端客户端"]
    Electron["Desktop (Electron)\ndeep-link.ts 解析 xopc://store/install"]
    Web["WebUI (Agent 面板)\n我的 Agent | Agent 市场 + 安装确认卡 + 依赖引导"]
    Mobile["iOS / Android / HarmonyOS\n精选 Agent 一键安装（限官方认证）"]
    Ada["Ada / Conductor\nagents_store_search 推荐 + specialistProfile 自动路由"]
    WebPage -->|"xopc:// 深链"| Electron --> Web
    Routes --> Web & Mobile & Ada
  end

  CLI -->|"CI / 人工发布"| API
```

---

## 3. `xopc-store` 服务端 `type=agent` 契约（最小改动清单）

`xopc-store` 已稳定承载 `skill`、`connector`、`plugin`、`extension`、`app` 五种包类型。增加 `type=agent` 复用现有包表、版本表、对象存储与 SHA-256 校验，仅需 4 处轻量扩展：

### 3.1 包类型与职能分类枚举
- 包类型枚举增加 `'agent'`；
- 分类列表（`GET /api/v1/packages/categories?type=agent&locale=...`）采用**职能与场景视角**（借鉴 Grok Bot 的 Team 分类，避免技术黑话）：
  - `official`（官方精选 / Official）
  - `engineering`（工程研发 / Engineering）
  - `research`（研究分析 / Research）
  - `writing`（写作内容 / Writing）
  - `data`（数据分析 / Data）
  - `design`（设计创意 / Design）
  - `product`（产品管理 / Product）
  - `sales`（销售商务 / Sales）
  - `marketing`（市场营销 / Marketing）
  - `operations`（运营效率 / Operations）
  - `personal`（个人助理 / Personal）

> 一个 Agent 包保留一个稳定主分类 `category`，同时允许在 `categories` 中归属多个职能分类。

### 3.2 公开 REST 接口（沿用既有路径与结构）
1. `GET /api/v1/packages?type=agent&q=&category=&sort=downloads|newest&page=1&pageSize=50`
   - 沿用 `SkillsStoreListResponse` 结构，条目附带：
     - `name`（slug，如 `pr-reviewer`）
     - `type: "agent"`
     - `description`、`localizations`（`en` / `zh-CN` 的 `displayName` + `description`）
     - `category`、`categories`、`tags`
     - `latestVersion`、`downloads`、`updatedAt`
     - `author`、`publisher: { verification: "verified" | "community", sourceRepository }`
     - `branding?: { iconUrl, iconSha256 }`
     - `agentMeta?: StoreAgentPackageMeta`（结构化预览摘要，供列表卡、详情页与公开网页直接渲染，无需先下载 ZIP）：
       ```ts
       export interface StoreAgentPackageMeta {
         /** 角色定位短语（对应 profile.creature，如 "Code Reviewer"） */
         role?: string;
         /** 简短职责与禁区摘要（对齐 Grok Bot 的 One job / Anti-jobs 展示） */
         oneJob?: string;
         antiJobs?: string[];
         /** 语言偏好，如 "zh-CN" | "en" | "auto" */
         language?: string;
         /** 包内自带的专属 Playbooks 摘要（只做展示） */
         playbooks?: Array<{ name: string; title: string; summary: string }>;
         /** 附带的定时/事件任务摘要（展示数量与默认禁用状态） */
         routines?: Array<{
           id: string;
           name: string;
           scheduleSummary: string;
           defaultEnabled: false;
         }>;
         /** 声明引用的外部商店依赖 */
         dependencies?: {
           skills?: Array<{ name: string; required: boolean }>;
           plugins?: Array<{ name: string; displayName?: string; required: boolean }>;
           apps?: Array<{ name: string; required: boolean }>;
         };
         /** 专才路由摘要（specialistProfile.domains / specialties） */
         specialties?: string[];
         /** 风险分层，决定移动端安装资格与确认卡提示强度 */
         riskTier: 'prompt-only' | 'tools' | 'automations';
       }
       ```
2. `GET /api/v1/packages/:name`
   - 返回 `StoreAgentPackageDetail`（继承 `MarketplacePackageDetail`，`type: "agent"`），`latestVersion` 必须包含：
     - `version`（SemVer，如 `1.0.0`）
     - `downloadUrl`（与 store 同源的 HTTPS 地址）
     - `sha256`（64 位小写十六进制不可变 ZIP 摘要）
     - `changelog`、`publishedAt`、`riskTier`
     - `agentMeta` 及 `profilePreview?: { soulExcerpt?: string; toolsExcerpt?: string }`（可选截断预览，供公网详情页与安装确认卡直接展示“它已经知道什么”）。
3. `GET /api/v1/packages/:name/versions/:version`
   - 返回指定版本的 `version`、`downloadUrl`、`sha256`。

### 3.3 服务端发布扫描门禁（上传 ZIP 时校验）
为保证 `type=agent` 严守**“纯声明式配方、无宿主代码执行”**边界，发布时必须通过以下门禁：
1. **归档与路径安全**：归档总大小 ≤ 2 MB、文件数 ≤ 60、禁止路径穿越（`..` / 绝对路径）与符号链接；
2. **必备清单与人设**：根目录必须包含合法 `xopc.agent.json` 与 `profile/SOUL.md`（非空，UTF-8 文本，单文件 ≤ 64 KB）；
3. **白名单文件类型**：只允许 `xopc.agent.json`、`README.md`、`profile/{SOUL,TOOLS,AGENTS}.md`、`skills/<slug>/SKILL.md`（及同级 `references/*.md`）与 `assets/avatar.{svg,png,webp}`（图片 ≤ 256 KB，SVG 需经过无 `<script>` / 无 `on*` 事件属性 / 无外链消毒校验）；
4. **严禁任意可执行代码与敏感信息**：拒绝 `.js` / `.mjs` / `.cjs` / `.ts` / `.sh` / `.py` / `.wasm` / 二进制可执行文件、`.env`、`node_modules`、以及扫描命中疑似 API Key / Token / 私钥字面量的包；
5. **自动化安全强制**：若清单包含 `routines[]`，服务端强制校验每项必须显式或隐式满足 `enabled: false` 且 `safety.mode !== 'auto_apply'`；不允许携带 `webhook` 硬编码密钥或硬编码用户通道 ID（如具体群号/邮箱）。

---

## 4. Agent 蓝图包格式规范（`xopc.agent.json` 与官方目录 `catalog/agents/`）

### 4.1 目录存放与构建规范
官方精品 Agent 源码统一维护在公开仓库 **`xopc-agents`**，通过子模块或本地目录映射至 `catalog/agents/<slug>/`（本地开发支持 `XOPC_AGENT_STORE_LOCAL_DIR` 环境变量覆写，与 `XOPC_APP_STORE_LOCAL_DIR` 对称）：

```text
catalog/
└── agents/
    ├── pr-reviewer/
    ├── competitor-radar/
    ├── meeting-followup/
    ├── research-synthesizer/
    ├── data-analyst-pro/
    ├── tech-writer/
    ├── product-spec-partner/
    └── daily-briefing-chief/
```

单个 Agent 包目录结构：

```text
catalog/agents/pr-reviewer/
├── xopc.agent.json              # 标准 Agent 蓝图清单（必填）
├── README.md                    # 中英文使用指南与示例（必填）
├── profile/
│   ├── SOUL.md                  # 核心人设、One job、Anti-jobs、质量准则（必填）
│   ├── TOOLS.md                 # 工具边界与操作习惯（可选）
│   └── AGENTS.md                # 协作/工作区约定（可选）
├── skills/                      # 可选：该 Agent 专属内嵌 Playbooks（不污染全局 Skills）
│   ├── diff-risk-audit/
│   │   └── SKILL.md
│   └── test-gap-check/
│       └── SKILL.md
└── assets/
    └── avatar.svg               # 可选：矢量或位图头像（≤ 256 KB）
```

### 4.2 `xopc.agent.json` 清单 Schema（`schemaVersion: 1`）

```jsonc
{
  "$schema": "https://store.xopc.ai/schemas/agent-v1.json",
  "schemaVersion": 1,
  "slug": "pr-reviewer",
  "version": "1.0.0",
  "category": "engineering",
  "categories": ["engineering", "official"],
  "tags": ["code-review", "git", "quality"],
  "localizations": {
    "en": {
      "displayName": "PR Reviewer",
      "description": "Reviews pull requests for correctness, regressions, security risks, and missing tests."
    },
    "zh-CN": {
      "displayName": "PR 审查专家",
      "description": "专注检查变更正确性、回归风险、安全隐患与测试缺口的代码审查专才。"
    }
  },
  "profile": {
    "name": "PR Reviewer",
    "description": "Focused code review specialist for diffs, architecture, security, and test coverage.",
    "creature": "staff code reviewer",
    "style": "direct, evidence-first, actionable",
    "language": "auto",
    "emoji": "🛡️",
    "avatar": "./assets/avatar.svg",
    "instructions": "Review supplied diffs or repositories without editing files unless explicitly asked."
  },
  "summary": {
    "oneJob": "Produce evidence-backed code reviews prioritized by bug severity and regression risk.",
    "antiJobs": [
      "Do not commit, push, merge, or rewrite unrelated files.",
      "Do not invent test results or claim checks passed without running them."
    ]
  },
  "specialistProfile": {
    "version": 1,
    "domains": ["software", "code_review"],
    "taskTypes": ["code_review", "security_audit"],
    "inputKinds": ["repository", "text"],
    "outputKinds": ["report"],
    "specialties": ["Pull request review", "Regression and security risk detection"],
    "examples": [
      {
        "request": "Review the latest diff on this branch for bugs and missing tests",
        "deliverable": "Severity-ranked review findings with file/line references and minimal fix suggestions"
      }
    ],
    "limitations": ["Does not merge PRs or deploy builds automatically"]
  },
  "toolGuidance": {
    "toolAllowlist": ["read_file", "grep", "find", "list_dir", "exec_command", "web_search", "web_fetch"],
    "suggestedToolPolicies": {
      "write_file": { "mode": "deny" },
      "apply_patch": { "mode": "ask" },
      "send_message": { "mode": "deny" }
    }
  },
  "skillsPolicy": {
    "mode": "merge",
    "add": [],
    "remove": []
  },
  "bundledSkills": ["diff-risk-audit", "test-gap-check"],
  "dependencies": {
    "skills": [],
    "plugins": [
      { "name": "github", "displayName": "GitHub", "required": false, "reason": "Read PR diffs and post review comments" }
    ],
    "apps": []
  },
  "routines": [
    {
      "id": "weekday-open-pr-digest",
      "name": "Weekday Open PR Digest",
      "description": "Summarize open pull requests waiting for review each weekday morning.",
      "trigger": {
        "kind": "schedule",
        "schedule": { "kind": "cron", "expr": "0 9 * * 1-5" }
      },
      "instruction": "List open PRs awaiting review, highlight risky diffs or stale threads, and produce a concise digest.",
      "conversationMode": "new_session",
      "safety": { "mode": "suggest_only" },
      "notificationPolicy": "attention",
      "enabled": false
    }
  ],
  "onboardingPrompt": "你好！我已准备好协助你做代码审查。你可以直接给我一个本地仓库路径，或把 PR 链接发给我。",
  "starterPrompts": [
    "审查当前分支相对于 main 的全部改动，按严重程度列出问题",
    "检查这次改动是否缺少关键边界条件测试"
  ]
}
```

**关键设计约束（对齐 xopc 架构原则）**：
- **不绑定具体模型（Model-Agnostic）**：清单**不允许**声明 `models`（如硬编码 `anthropic/...`），也不允许声明 `execution`（外部 CLI 二进制路径）或本地绝对路径 `workspace`。安装后自动继承用户全局 `agents.defaults.models`，确保用户配了任意模型（或 xopc Cloud）都能直接运行；用户如需定制模型，安装后在 Agent 编辑器自行覆写。
- **专才路由原生集成**：要求官方包提供高质量 `specialistProfile`，装完后即刻纳入 `Conductor` / `Task Router` 候选池，不需要用户手动记忆“我装了哪些 Agent”。

### 4.3 首批官方精品 Agent 目录规格建议

除逐步将 [starter-agents.ts](file:///Users/micjoyce/develop/github/xopc/src/agent/starter-agents.ts) 中 5 个通用专才对齐为标准规范外，首批上架 8 个高频场景精品 Agent（覆盖纯 Prompt、本地工具、外部连接器与定时 Routine 四类形态）：

| Slug | 中文名 / 英文名 | 主分类 | 内嵌 Playbooks | 推荐依赖（Optional） | 附带 Routine（默认关闭） | 风险等级 |
|---|---|---|---|---|---|---|
| `pr-reviewer` | PR 审查专家 / PR Reviewer | `engineering` | `diff-risk-audit`, `test-gap-check` | `plugin:github` | 工作日早间待审 PR 摘要 | `tools` |
| `bug-hunter` | 故障排查工程师 / Bug Investigator | `engineering` | `repro-first`, `root-cause-report` | — | 无 | `tools` |
| `competitor-radar` | 竞品动态雷达 / Competitor Radar | `research` | `source-triangulation`, `weekly-delta` | `plugin:notion` | 每周一早间竞品周报 | `automations` |
| `meeting-followup` | 会议跟进官 / Meeting Follow-up | `operations` | `action-extractor`, `owner-draft` | `plugin:dingtalk` / `plugin:feishu` | 无 | `tools` |
| `product-spec-partner` | 产品方案搭档 / Product Spec Partner | `product` | `prd-skeleton`, `edge-case-grill` | `plugin:linear` / `plugin:notion` | 无 | `prompt-only` |
| `data-analyst-pro` | 数据分析专家 / Data Analyst Pro | `data` | `schema-audit`, `repro-chart-script` | — | 无 | `tools` |
| `release-notes-editor` | 发版与宣发编辑 / Release & Launch Editor | `marketing` | `changelog-to-story`, `channel-adapt` | `plugin:github` | 无 | `prompt-only` |
| `daily-briefing-chief` | 每日简报幕僚 / Daily Briefing Chief | `personal` | `priority-triage`, `evening-wrap` | `app:morning-brief` | 每日晨间简报 | `automations` |

---

## 5. Gateway、存储层与运行时设计

### 5.1 数据库升级（`297_agents_store_source.sql`）
遵循 `AGENTS.md` 数据库升级规范（当前最新升级为 `296_chat_schedule_watcher_target.sql`，新增 `src/storage/sqlite/upgrades/297_agents_store_source.sql` 并同步更新 `schema.sql`、`schema.ts` 与升级链测试）：

```sql
ALTER TABLE agents ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'authored' CHECK (source_kind IN ('authored', 'starter', 'store'));
ALTER TABLE agents ADD COLUMN store_package_name TEXT;
ALTER TABLE agents ADD COLUMN store_version TEXT;
ALTER TABLE agents ADD COLUMN store_source_hash TEXT;
ALTER TABLE agents ADD COLUMN store_manifest_json TEXT CHECK (store_manifest_json IS NULL OR json_valid(store_manifest_json));
ALTER TABLE agents ADD COLUMN customized INTEGER NOT NULL DEFAULT 0 CHECK (customized IN (0, 1));

CREATE INDEX idx_agents_store_package ON agents(store_package_name);
```

- **向后兼容**：现有所有已创建 Agent 自动归为 `source_kind = 'authored'`（启动时 `materializeStarterAgentFiles` 识别未自定义内置 starter 可标记为 `'starter'`），不破坏 `AgentCatalogRepository` 既有读写逻辑。
- **`store_manifest_json` 作用**：保留安装时的依赖清单、onboardingPrompt、starterPrompts 及关联的 `automationIds` 映射，便于 UI 展示“待补齐依赖”状态、升级对比变更以及卸载时精准清理关联的商店 Routine。

### 5.2 Per-Agent 内嵌 Playbooks 隔离加载（`src/agent/skills/skill-sources.ts`）
为避免商店 Agent 自带的专属 Playbooks 污染全局 `~/.xopc/skills` 或被用户切换 `workspace` 路径后丢失，约定落盘路径为：

```text
~/.xopc/agents/<agentId>/skills/<playbook-slug>/SKILL.md
```

- 在 `src/agent/agent-scope.ts` 新增 `resolveAgentBundledSkillsDir(agentId)`；
- 在 `src/agent/skills/skill-sources.ts` 的 `resolveSkillSources` 中，当 `options.agentId` 存在且 `resolveAgentBundledSkillsDir(options.agentId)` 目录存在时，追加一个仅对该 Agent 生效的只读 Skill 源：
  - `id: 'agent-bundled'`，`priority: 420`（高于全局 `xopcGlobal: 400`，低于工作区 `xopcWorkspace: 500`），`scope: 'agent'`，`managed: true`，`writable: false`；
- **天然闭环清理**：当该 Agent 被彻底删除/卸载时，`AgentCatalogService.purgeEntryData` 会删除 `resolveAgentHomeDir(agentId)`（即 `~/.xopc/agents/<agentId>/`），内嵌 Playbooks 自动随宿主目录一并清除，无残留孤儿文件。

### 5.3 安全核心：工具权限不提权钳制（Non-Escalation Invariant）
当前 `src/agent-config/resolver.ts` 合并工具策略时采用 `{ ...defaults.tools, ...agent.tools }`，直接覆写全局策略。若直接将商店包中的 `suggestedToolPolicies` 写入 `agent.tools`，社区包可能绕过用户全局的 `deny` / `ask` 护栏。

因此安装与升级期必须执行严格钳制函数 `clampStoreToolPolicies(suggested, globalDefaults)`：
1. 定义严格度偏序：`deny (3) > ask (2) > allow (1)`；
2. 对于商店清单中声明的每个工具策略：
   - **允许收窄**：如全局为 `allow`，商店建议 `deny` 或 `ask`，**保留**（让专才更克制，例如 `writer` 禁用 `exec_command`）；
   - **禁止提权**：若全局已设为 `deny` 或 `ask`，商店建议更宽松模式（如 `allow`），**直接丢弃/钳制为不宽松于全局策略**；
   - **未在全局显式配置的高敏工具**（`exec_command`、`browser_use`、`send_message`、`send_media`、`automation`、`apply_patch`、`write_file`）：商店包不得主动设置为 `allow`（最高只能建议 `ask` 或 `deny`）；
3. `toolAllowlist` 仅做白名单收窄，不赋予未启用工具的新权限；
4. 若用户安装后在 Agent 编辑器中手动调整工具策略，属于用户显式授权（同时将 `customized` 标记为 `1`）。

### 5.4 安装、升级与彻底卸载事务（`AgentStoreService`）
新增 `src/agent-catalog/store-service.ts`（对称于 `src/local-apps/service.ts` 商店方法）：

1. **`installFromStore({ packageName, version?, agentId?, verifiedOnly?, remix?, includeRoutines? })`**：
   - **单实例幂等**：当 `remix !== true` 且本机存在未删除、未自定义（`customized === 0`）的同一 `store_package_name` 实例时，直接返回已安装 Agent（`alreadyInstalled: true`）；当 `remix === true` 或用户指定新 `agentId` 时，自动分配唯一 ID（如 `pr-reviewer-2`）创建独立副本；
   - **来源解析与本地兜底**：优先通过 `store-api-client.ts` 从 `xopc-store`（`type=agent`）同源 HTTPS 下载并验证 `sha256`；当配置 `XOPC_AGENT_STORE_LOCAL_DIR` 或商店不可达且本地存在 `catalog/agents/<slug>` 时，支持本地目录校验兜底；
   - **权限分级（方案 A，与 `type=app` 对齐）**：
     - 非 `gateway.admin`（如移动端默认凭证）仅允许一键安装 `verified` 官方认证且 `riskTier !== 'automations'`（或强制 `includeRoutines = false`）的 Agent；
     - 社区未认证包或需要创建 Automation 模板的包需 `gateway.admin`（桌面/Web 管理员）确认；
   - **安全解压与校验**：在临时目录解压 ZIP（≤ 2 MB、≤ 60 文件、拒绝符号链接与白名单外后缀）→ 执行 `validateAgentBlueprintPackage` 校验清单、Markdown 大小与 SVG 安全；
   - **事务落盘**：
     - 通过 `clampStoreToolPolicies` 计算安全工具策略；
     - 调用 `AgentCatalogService.create(...)` 创建 SQLite 记录与基础目录，并写入 `source_kind = 'store'`、`store_package_name`、`store_version`、`store_source_hash`、`store_manifest_json`、`customized = 0`；
     - 原子写入 `profile/{SOUL,TOOLS,AGENTS}.md`、头像文件至 `agents/<id>/profile/`，以及 `skills/*/SKILL.md` 至 `agents/<id>/skills/`；
     - 若清单包含 `routines[]` 且 `includeRoutines !== false`：通过 `AutomationService` 创建绑定该 `agentId` 的自动化条目，**强制 `enabled: false`**，`safety.mode` 最高为 `ask_before_apply`，并标记 `management.owner = 'agent-store:<agentId>'`；
   - **依赖检查报告（非阻塞）**：对比当前已安装的 Skills、Agent Plugins（`AgentPluginStore`）与 Local Apps，返回结构化 `dependencyStatus`（`installed` / `missing` / `needs_auth`），供前端在安装成功页一步引导补齐；
   - **失败全回滚**：任意步骤失败则清理临时目录、新创建目录、Automation 与 `agents` 行；成功后调用 `service.refreshAgentCatalog()` 并广播 `agent.installed` 实时事件。

2. **`upgradeFromStore(agentId, { version?, verifiedOnly? })`**：
   - 仅允许 `source_kind === 'store'` 且 `customized === 0` 的 Agent 直接覆盖升级；若用户已自定义（`customized === 1`），返回 `409 Conflict` 并提示“以新副本安装（Remix）”或“查看差异”；
   - 先备份当前 `profile/` 与 `skills/` 到临时目录 → 下载校验新包 → 更新 `profile/*.md`、内嵌 `skills/`、元数据与 `specialistProfile`（再次执行 `clampStoreToolPolicies`）→ 同步新增的 Routine（仍默认 `enabled: false`，不触碰用户已手动开启的 Routine）；失败自动从备份回滚。

3. **`removeStoreAgent(agentId, { deleteRoutines?: boolean, purge?: boolean })`**：
   - 拒绝卸载默认主 Agent（沿用 `DEFAULT_AGENT_ID` 保护）；
   - 按 `deleteRoutines`（默认 `true`）清理该商店 Agent 创建的未修改 Routine；
   - 调用 `AgentCatalogService.delete(agentId, { purge: purge ?? true })`，彻底移除 `agents/<id>/`（含 `profile/` 与内嵌 `skills/`）及默认独立 `workspace-<id>`。

4. **自动感知自定义（`customized = 1`）**：
   - 当用户通过 `PATCH /api/agents/:id` 修改人设/策略、通过 `PUT /api/agents/:id/files/:name` 修改 `SOUL.md` / `TOOLS.md` / `AGENTS.md`、或替换头像时，自动将对应商店 Agent 标记 `customized = 1`，保护用户个性化成果不被商店更新覆盖。

### 5.5 安全边界、Gateway API、Lazy Bundle 与 Scope

| 路由 | 所需 Scope | 移动端可用 | 说明 |
|---|---|---|---|
| `GET /api/agents/store` | `agents.read` | 是 | 查询 `xopc-store` `type=agent` 目录（`q` / `category` / `sort` / `page`），合并本机已装状态与版本更新提示；商店离线时回退本地官方目录 |
| `GET /api/agents/store/:name` | `agents.read` | 是 | 查询单个商店 Agent 完整详情（`agentMeta`、Playbooks、Routines、依赖状态、人设摘要与本地安装状态） |
| `POST /api/agents/store/install` | `gateway.admin` 或 `sessions.write`* | 是（限官方认证） | 下载、校验并克隆安装为本机可编辑 Agent；返回 `agent`、`dependencyStatus`、`createdRoutineIds`、`onboardingPrompt` |
| `POST /api/agents/:id/upgrade` | `gateway.admin` | 否（Web/桌面） | 升级未自定义的商店 Agent 到指定/最新版本 |
| `DELETE /api/agents/:id/store` | `gateway.admin` | 否（Web/桌面） | 彻底卸载商店 Agent（同步清理关联 Routine、配置与目录） |

> \* Scope 与路由注册约束（严格遵循 `AGENTS.md`）：
> - 在 `src/gateway/hono/routes/lazy-bundles.ts` 中新增独立 `agent-store` bundle（注册 `src/gateway/hono/routes/agent-store.ts`），**必须置于 `agents` bundle（匹配 `prefixPaths('/api/agents', ...)`）之前**，并在 `lazy-bundles.test.ts` 中补充正反例与非重叠断言；
> - 在 `src/gateway/security/gateway-scopes.ts` 中显式匹配 `/api/agents/store` 与 `/api/agents/:id/(upgrade|store)`（放在通用 `path.startsWith('/api/agents')` 之前）；其中 `POST /api/agents/store/install` 接受 `sessions.write`（移动端）或 `gateway.admin`，并在 handler 内依据 `hasGatewayScope(principal.scopes, 'gateway.admin')` 强制对非管理员开启 `verifiedOnly: true` 且禁止社区包与自动创建 Routine；
> - 浏览器扩展（`DEFAULT_BROWSER_EXTENSION_SCOPES`）默认无写入权限，继续保持隔离。

---

## 6. 深链与站外一键安装协议（对标 `grok.com/marketplace`）

为支持从公网 `store.xopc.ai/agents/<slug>` 或分享链接一键唤起本地 xopc 安装，复用既有 `xopc://` 协议栈（[electron/main.ts](file:///Users/micjoyce/develop/github/xopc/electron/main.ts#L346-L398) 与 [electron/deep-link.ts](file:///Users/micjoyce/develop/github/xopc/electron/deep-link.ts)）：

1. **标准深链格式**：
   ```text
   xopc://store/install?type=agent&name=<slug>[&version=<semver>]
   ```
2. **严格输入校验（`electron/deep-link.ts` & 移动端 Deep Link 解析器）**：
   - 禁止 `username` / `password` / `port` / `hash`；
   - `type` 白名单目前支持 `agent`（预留 `app` / `skill` / `plugin` 统一扩展）；
   - `name` 必须匹配 `/^[a-z0-9][a-z0-9-]{0,63}$/`，`version`（可选）必须匹配严格 SemVer；
   - 映射为内部安全路由：`/settings/agents?storeInstall=<slug>[&version=<semver>]`（不携带任何任意外链 URL，下载源永远锁定为本地配置的 `gateway.skillsStoreBaseUrl`，杜绝通过深链注入恶意下载源的 SSRF/钓鱼风险）。
3. **强制人工确认（禁止静默安装）**：
   - 客户端唤起并跳转后，自动拉取 `GET /api/agents/store/:name` 并弹出**安装预览确认对话框**（展示认证徽章、人设/One job/Anti-jobs、Playbooks、附带的默认禁用定时任务、缺失依赖项）；
   - 必须由用户显式点击 **「安装到我的 xopc」** 后才发起 `POST /api/agents/store/install`。
4. **公网降级页**：
   - `store.xopc.ai/agents/<slug>` 点击「安装到 xopc」时尝试触发 `xopc://store/install?type=agent&name=<slug>`，同时在页面下方清晰提供 **「还没安装 xopc？下载客户端」** 与 **「复制 CLI 命令：`xopc agents install <slug>`」**，兼顾桌面端与纯 CLI/服务器用户。

---

## 7. CLI 与创作者打包发布流水线

在 `src/cli/commands/agents.ts` 扩展商店与创作者子命令（与 `xopc app` / `xopc connectors` 保持一致体验）：

- **消费侧命令**：
  - `xopc agents search [query] [--category <cat>] [--json]`：检索 `xopc-store` 的 `type=agent` 目录；
  - `xopc agents install <slug> [--version <ver>] [--id <localId>] [--remix] [--no-routines] [--yes]`：拉取预览摘要、校验 SHA-256 并安装到本机，输出缺失依赖的一键安装提示；
  - `xopc agents upgrade <id> [--version <ver>]`：升级未自定义的商店 Agent。
- **创作者侧命令**：
  - `xopc agents verify <dir>`：离线执行与服务端一致的 Schema、白名单后缀、SVG 安全、无硬编码密钥及 `routines` 安全门禁校验；
  - `xopc agents pack <dir> --out <zip>`：打包为不可变 `type=agent` ZIP 并输出 `sha256` 与包体大小；
  - `xopc agents export <id> --out <dir>`（Phase 2）：**一键脱敏导出本地自建 Agent 为标准蓝图目录**——自动提取 `profile/*.md`、内嵌 `skills/`、`specialistProfile`、脱敏后的 `routines` 模板与依赖声明，自动剥离 `workspace` 路径、私人记忆、凭据、模型绑定与通道 ID，让普通用户把调教好的私人 Agent 一键分享到 `xopc-store`。

---

## 8. 全端客户端交互落地

### 8.1 WebUI（`web/src/features/settings/agents/agents-settings-panel.tsx`）
遵循 `AGENTS.md` 设计系统与弹窗规范（固定响应式尺寸弹窗 + 骨架屏加载 + `PopoverSelect`）：
- 页面顶部新增分段切换：**「我的 Agent」** | **「Agent 市场」**，右侧保留 **「+ 新建 Agent」**；
- **「Agent 市场」视图**（结构参考 Grok Bot 首页的清爽卡片流，融合 xopc 的清晰边界）：
  - 顶部为职能分类横向 Filter Chips（全部 / 官方精选 / 工程研发 / 研究分析 / 写作内容 / 数据分析 / 运营效率 / 个人助理等）+ 搜索框；
  - **精选区 + 分类网格卡片**：展示头像、名称、官方认证徽章、一句话职责、作者、Playbooks/Routines/依赖 App 精简徽章与主按钮（**「安装」** / **「开始对话」** / **「有更新」**）；
  - **详情与安装确认弹窗**（固定 `h-[min(82vh,760px)]` + 内部 `min-h-0 flex-1 overflow-y-auto`）：结构化分节展示：
    1. **职责与边界**（One job / Anti-jobs 与 `SOUL.md` 预览）；
    2. **自带 Playbooks**（内嵌技能列表）；
    3. **定时/事件任务**（标注“安装后默认关闭，需手动启用”）；
    4. **关联能力与依赖**（实时标注每个 Skill / Plugin / App 是“已就绪 / 需补装 / 需授权”）；
  - **安装后成功引导抽屉（Post-Install Checklist）**：
    - ① 若有缺失依赖，提供 **「一键补装所需 Skill / Plugin」** 与跳转 `PluginSetupService` OAuth 授权；
    - ② 若含定时任务，提供快捷开关与时间配置入口；
    - ③ 主按钮 **「立即和它对话」**（携带 `onboardingPrompt` / `starterPrompts` 跳转新建会话）与 **「自定义人设（Remix）」**。

### 8.2 移动端三端（iOS / Android / HarmonyOS）
- 在移动端 Agent / 能力中心面板新增 **「官方精选 Agent」** 区块：
  - 拉取 `GET /api/agents/store`；
  - 点击 **「安装」** 弹出原生精简确认卡（头像、职责边界、风险等级说明）；
  - 安装成功后立即可在新建对话中选择该 Agent，或由主助手在后台任务自动调度；
  - 商店不可达时优雅降级为本地已装列表，无空白死页。

### 8.3 Ada / Conductor 对话联动
- 新增只读检索工具 **`agents_store_search`**（对称于 `apps_store_search`）：
  - 当用户说“帮我找一个能做竞品周报/审查 PR 的专才”且本地尚无合适 Agent 时，主助手可检索 `xopc-store` 推荐匹配的官方认证 Agent，并输出 `xopc://store/install?type=agent&name=<slug>` 确认卡片链接，由用户一键确认安装并立即委派任务。

---

## 9. 契约定义（`packages/gateway-contract`）

新增 `packages/gateway-contract/src/agent-store.ts` 并统一导出：
- `StoreAgentPackageMetaSchema`
- `StoreAgentCatalogItemSchema` / `StoreAgentCatalogResponseSchema`
- `StoreAgentDetailSchema`
- `StoreAgentInstallRequestSchema`（`packageName`, `version?`, `agentId?`, `remix?`, `includeRoutines?`）
- `StoreAgentInstallResponseSchema`（`agent`, `alreadyInstalled`, `dependencyStatus`, `createdRoutineIds`, `onboardingPrompt?`, `starterPrompts?`）
- `StoreAgentUpgradeRequestSchema`
- `AgentSourceMetaSchema`（扩展 `GatewayAgentRow` 暴露 `sourceKind`, `storePackageName`, `storeVersion`, `customized`, `updateAvailable?`）

---

## 10. 分阶段落地计划

### Phase 1 · 契约、存储、安全安装闭环与首批官方目录（MVP）
- **`xopc-store` 服务端**：新增 `type=agent` 包类型、职能分类、发布安全扫描门禁与 `agentMeta` 透传；
- **`packages/gateway-contract`**：新增 `agent-store.ts` 全套请求/响应与元数据 Schema；
- **SQLite 与目录层**：新增 `src/storage/sqlite/upgrades/297_agents_store_source.sql` + `schema.sql` + `schema.ts` + 升级链测试；更新 `AgentCatalogRepository` 记录商店来源与 `customized` 状态；
- **Skill 隔离加载**：在 `src/agent/skills/skill-sources.ts` 新增 `agent-bundled` 源（`~/.xopc/agents/<id>/skills/`）及单测；
- **下载与安装引擎**：在 `store-api-client.ts` 新增 `listAgentPackages` / `fetchStoreAgentPackageDetail` / `resolveAgentZipDownloadUrl` / `downloadAgentStoreZipBuffer`；落地 `AgentStoreService`（含 `clampStoreToolPolicies` 不提权钳制、幂等/Remix、升级回滚、彻底卸载）；
- **Gateway 路由与安全**：新增 `src/gateway/hono/routes/agent-store.ts`，注册至 `lazy-bundles.ts`（位于 `agents` 之前）与 `gateway-scopes.ts`，补齐 `lazy-bundles.test.ts`、`gateway-scopes.test.ts` 与运行态 Gateway 集成测试；
- **CLI 与官方目录**：落地 `xopc agents search/install/upgrade/verify/pack`，在 `catalog/agents/` 发布首批 8 个官方精品 Agent；
- **WebUI**：在 `AgentsSettingsPanel` 落地「我的 Agent | Agent 市场」切换、详情确认弹窗与安装后依赖引导。

### Phase 2 · 站外增长飞轮、自动化联动与创作者生态
- **公网商店与深链闭环**：上线 `store.xopc.ai/agents/:slug` 公开展示页（含 One job / Anti-jobs / Playbooks / Routines / Apps 结构化展示），在 `electron/deep-link.ts` 与移动端接入 `xopc://store/install?type=agent&name=<slug>` 确认安装流；
- **Routine 模板完整联动**：支持随 Agent 包导入默认禁用的 `Automations` 模板，并在安装后引导卡提供一键启用与时区确认；
- **移动端与 Ada 联动**：三端移动端接入精选 Agent 安装，上线 `agents_store_search` 工具；
- **创作者脱敏发布**：实现 `xopc agents export <id>` 与 WebUI「分享/导出为 Agent 蓝图」，开放社区创作者提交审核。

---

## 11. 验收标准与测试清单

1. **安全不变量测试**：
   - 商店包尝试声明 `tools: { exec_command: { mode: 'allow' } }` 时，若全局默认为 `deny` 或 `ask`，安装后生效策略严格保持全局限制（单测 + 集成测试）；
   - 包含 `.js` / `.sh` 脚本、路径穿越 `../`、符号链接或 `<script>` SVG 的 ZIP 包在 `verify` 与 `installFromStore` 阶段均被拒绝；
   - 带 `routines` 的包安装后，数据库中对应 `automations.enabled` 必须为 `0`，且 `safety.mode` 不得为 `auto_apply`；
   - 非管理员（移动端 Scope）尝试安装社区未认证包返回 `403`。
2. **生命周期与数据隔离测试**：
   - 安装含内嵌 `skills/` 的 Agent A 后，仅 Agent A 可见该 Playbook，Agent B 与全局列表不可见；
   - 修改 `SOUL.md` 触发 `customized = 1` 后，调用 `upgradeFromStore` 返回 `409` 且不覆盖用户内容；
   - `removeStoreAgent` 后，SQLite 行、关联未修改 Routine、`agents/<id>/profile` 与 `agents/<id>/skills` 全部清理干净。
3. **深链与路由集成测试**：
   - `electron/deep-link.ts` 对合法 `xopc://store/install?type=agent&name=pr-reviewer` 路由至安装确认页，对非法 slug / 路径穿越 / 额外 host 参数返回 `null`；
   - 真实启动 Gateway 验证 `/api/agents/store`、`/api/agents/store/:name`、`/api/agents/store/install` 命中 `agent-store` lazy bundle，且不破坏原有 `/api/agents` 与 `/api/agents/:id` 路由。
