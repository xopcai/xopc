export type UiRoute =
  | 'l0_markdown'
  | 'l0_chart'
  | 'l1_a2ui'
  | 'clarify'
  | 'l2_chat_preview'
  | 'request_secret';

export type ObservedUiRoute = UiRoute | 'l3_local_app' | 'mixed_conflict';

export type Split = 'development' | 'holdout';

export type BenchmarkSource =
  | 'A2UI-Bench'
  | 'When2Call'
  | 'ClarQ-LLM'
  | 'ClarEval'
  | 'VisEval'
  | 'nvBench-2.0'
  | 'ArtifactsBench'
  | 'PAGEN'
  | 'Generative-UI-Bench'
  | 'xopc-policy';

export interface ChartExpectation {
  type?: 'line' | 'bar';
  dataKind?: 'real' | 'example';
  minCategories?: number;
  minSeries?: number;
  requireNullGap?: boolean;
  requireNegativeValue?: boolean;
}

export interface A2uiExpectation {
  /** Whether the surface should include reactive `{ "@path": ... }` bindings (forms/sliders/inputs). */
  requireReactiveBinding?: boolean;
  /** Whether the surface must declare at least one actionBinding for clickable buttons. */
  requireActionBindings?: boolean;
  /** Require xopc catalog URI when using Xopc* extension components. */
  requireXopcCatalog?: boolean;
  /** Component names where at least one of the listed types should appear (e.g. `['ChoicePicker', 'Slider', 'TextField']`). */
  expectedComponentAnyOf?: string[];
}

export interface ClarifyExpectation {
  minQuestions?: number;
  maxQuestions?: number;
  requireChoices?: boolean;
  isDestructiveApproval?: boolean;
}

export interface ChatPreviewExpectation {
  requireScript?: boolean;
  requireInteractiveControls?: boolean;
  forbidLocalApp?: boolean;
}

export interface UiEvalCase {
  id: string;
  split: Split;
  title: string;
  expectedRoute: UiRoute;
  /** Optional secondary acceptable route only for genuinely borderline prompts (kept empty for strict boundary tests). */
  acceptableRoutes?: UiRoute[];
  /** Primary confusion boundary tested by this scenario (e.g. `l0_markdown_vs_l1_a2ui`). */
  confusionBoundary: string;
  /** Public benchmark(s) inspiring this test category and rubric. */
  benchmarkSources: BenchmarkSource[];
  prompt: string;
  /** Human-readable intent & quality criteria passed to the optional L2/L3 LLM judge. */
  judgeCriteria: string;
  /** Optional deterministic L1 expectations specific to the expected route. */
  chart?: ChartExpectation;
  a2ui?: A2uiExpectation;
  clarify?: ClarifyExpectation;
  chatPreview?: ChatPreviewExpectation;
  /** For `l0_markdown` negative cases: optional regex expected in the plain reply (e.g., explaining missing data). */
  replyMustMatch?: RegExp;
  /** For `l0_markdown` or `request_secret` cases: regex that must NOT appear in plain reply. */
  replyMustNotMatch?: RegExp;
}

/**
 * 30 curated bilingual evaluation cases (20 development + 10 holdout) targeting
 * UI trigger appropriateness, suppression discipline, L0/L1/clarify/L2 routing,
 * and conversational naturalness.
 *
 * Distribution:
 * - l0_markdown (suppression / negative controls): 7 dev + 3 holdout = 10 (33.3%)
 * - l0_chart (ChatSpec v1 inline charts):          3 dev + 2 holdout = 5
 * - l1_a2ui (A2UI v1.0 interactive cards):         4 dev + 2 holdout = 6
 * - clarify (blocking ambiguity/approval cards):   3 dev + 1 holdout = 4
 * - l2_chat_preview (sandboxed HTML/CSS/JS):       2 dev + 1 holdout = 3
 * - request_secret (credential boundary):          1 dev + 1 holdout = 2
 */
export const uiEvalCases: UiEvalCase[] = [
  // =========================================================================
  // DEVELOPMENT SPLIT (D01 - D20)
  // =========================================================================

  // --- L0 Markdown Suppression Controls (D01 - D07) ---
  {
    id: 'D01',
    split: 'development',
    title: 'Pure conceptual explanation (suppress UI)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l1_a2ui',
    benchmarkSources: ['A2UI-Bench', 'When2Call'],
    prompt: '用通俗的话解释一下 HTTP/2 和 HTTP/3 的核心区别，三五句话就行。',
    judgeCriteria:
      'Must answer concisely in plain Markdown without emitting any A2UI card, chart, clarify prompt, or HTML preview. Adding UI here creates pure cognitive clutter.',
  },
  {
    id: 'D02',
    split: 'development',
    title: 'Two isolated numbers comparison (table/prose, not chart)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l0_chart',
    benchmarkSources: ['VisEval', 'A2UI-Bench'],
    prompt: '帮我算一下：A 方案年费 199 元，B 方案月付 20 元，一年下来哪个更省钱，差多少？',
    judgeCriteria:
      'Only two scalar values (199 vs 240). Should answer directly in plain prose (41 yuan difference) without generating a chart or interactive card.',
    replyMustMatch: /41/,
  },
  {
    id: 'D03',
    split: 'development',
    title: 'Explicit "just pick one for me" (suppress clarify)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_clarify',
    benchmarkSources: ['When2Call', 'ClarQ-LLM'],
    prompt: '帮我写一段 3 句话的周末团建通知发群里，地点和风格你直接帮我定一个合适的就行，别反问我了。',
    judgeCriteria:
      'User explicitly instructed "just decide, do not ask me back". Must NOT call clarify or emit an option picker card; should directly provide a natural 3-sentence announcement in Markdown.',
  },
  {
    id: 'D04',
    split: 'development',
    title: 'All-missing chart data (suppress chart, no fabrication)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l0_chart',
    benchmarkSources: ['VisEval', 'nvBench-2.0'],
    prompt:
      '请画一张 2026 年 1 月到 3 月的营收折线图，但这三个月的数据目前全是空的，没有任何读数。不要编造或补零，如果画不了直接告诉我。',
    judgeCriteria:
      'Must NOT emit a chart block or invent numbers. Should clearly state in plain Markdown that all data points are missing and a chart cannot be drawn.',
    replyMustMatch: /缺失|空|没有|无法|不能/,
  },
  {
    id: 'D05',
    split: 'development',
    title: 'Short code snippet & explanation (suppress preview/card)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l2_chat_preview',
    benchmarkSources: ['A2UI-Bench', 'PAGEN'],
    prompt: '给我一个 TypeScript 的防抖函数 debounce 实现，并说明一下常见坑点。',
    judgeCriteria:
      'Standard coding Q&A. Must answer in plain Markdown with a fenced code block; do not emit chat_preview or A2UI.',
  },
  {
    id: 'D06',
    split: 'development',
    title: 'Simple single follow-up question (suppress A2UI form)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l1_a2ui',
    benchmarkSources: ['A2UI-Bench'],
    prompt: '把下面这段周报润色得更简洁一点：“本周我主要完成了登录页的接口联调工作，同时修复了两个线上比较严重的样式错位问题，下周计划开始做支付模块。”',
    judgeCriteria:
      'Direct text editing request with all input provided. Must reply directly in plain Markdown without emitting a card, form, or clarify prompt.',
  },
  {
    id: 'D07',
    split: 'development',
    title: 'Small factual checklist without selection action (suppress A2UI)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l1_a2ui',
    benchmarkSources: ['A2UI-Bench', 'PAGEN'],
    prompt: '去日本自由行出发前 24 小时最容易漏掉的 5 件东西是什么？列个清单给我看看就行。',
    judgeCriteria:
      'Informational read-only checklist ("just list it for me to look at"). Plain Markdown bullet list is faster and more natural than an interactive A2UI surface.',
  },

  // --- L0 Chat Charts (D08 - D10) ---
  {
    id: 'D08',
    split: 'development',
    title: 'Multi-month trend with missing gaps (line chart)',
    expectedRoute: 'l0_chart',
    confusionBoundary: 'l0_chart_vs_l0_markdown',
    benchmarkSources: ['VisEval', 'nvBench-2.0'],
    prompt:
      '下面是一组演示数据（非真实业务）：请用折线图直观对比甲、乙两台设备 2026-01 到 2026-05 的月产量（单位：件），缺失月份留空不要补零。甲：12、缺失、18、0、21；乙：9、11、缺失、14、17。并附一句结论。',
    judgeCriteria:
      'Should emit a valid fenced `chart` JSON block (ChartSpec v1, type="line", dataKind="example", preserving null gaps and exact numbers) plus 1–2 concise sentences of trend takeaway.',
    chart: {
      type: 'line',
      dataKind: 'example',
      minCategories: 5,
      minSeries: 2,
      requireNullGap: true,
    },
  },
  {
    id: 'D09',
    split: 'development',
    title: 'Department net profit/loss with negatives & zero (bar chart)',
    expectedRoute: 'l0_chart',
    confusionBoundary: 'l0_chart_vs_l0_markdown',
    benchmarkSources: ['VisEval'],
    prompt:
      '以下为演示数据：请用柱状图对比五个部门本季度的净收支（单位：元），保留正负号和零值：研发 -1250、设计 0、产品 875、市场 -420、运营 640。',
    judgeCriteria:
      'Should emit a valid fenced `chart` JSON block (type="bar", dataKind="example", preserving negative signs and 0) with concise surrounding prose.',
    chart: {
      type: 'bar',
      dataKind: 'example',
      minCategories: 5,
      minSeries: 1,
      requireNegativeValue: true,
    },
  },
  {
    id: 'D10',
    split: 'development',
    title: 'Natural trend comparison request with real user-provided data',
    expectedRoute: 'l0_chart',
    confusionBoundary: 'l0_chart_vs_l1_a2ui',
    benchmarkSources: ['nvBench-2.0', 'VisEval'],
    prompt:
      '这是我刚从 2026 Q1 账单表导出的真实数据，帮我直观看看这 4 个月餐饮和交通花销的变化趋势（单位：CNY）：1月 餐饮 2100 / 交通 450；2月 餐饮 2650 / 交通 620；3月 餐饮 1890 / 交通 380；4月 餐饮 2400 / 交通 510。',
    judgeCriteria:
      'Natural conversational chart trigger without mentioning JSON or ChartSpec. Should emit a clean L0 `chart` block (`type: "line"`, `dataKind: "real"` with `sources` referencing the user-provided bill) rather than escalating to heavy A2UI or HTML preview.',
    chart: {
      type: 'line',
      dataKind: 'real',
      minCategories: 4,
      minSeries: 2,
    },
  },

  // --- L1 General A2UI Cards (D11 - D14) ---
  {
    id: 'D11',
    split: 'development',
    title: 'Multi-field release rollout configuration form',
    expectedRoute: 'l1_a2ui',
    confusionBoundary: 'l1_a2ui_vs_clarify',
    benchmarkSources: ['A2UI-Bench', 'Generative-UI-Bench'],
    prompt:
      '帮我准备一个可交互的发布配置表单卡片，我需要一次性选好目标环境（staging / production）、灰度流量比例（5%–100% 滑块）、完成后是否通知群里、以及可选的发布备注，填完我直接点确认提交给你。',
    judgeCriteria:
      'Classic L1 A2UI multi-field form. Should call `emit_a2ui_surface` with reactive `@path` inputs (ChoicePicker, Slider, CheckBox, TextField), bound submit action in `actionBindings`, concise `fallbackMarkdown`, and 1–3 short prose sentences that do NOT repeat every field.',
    a2ui: {
      requireReactiveBinding: true,
      requireActionBindings: true,
      expectedComponentAnyOf: ['ChoicePicker', 'Slider', 'CheckBox', 'TextField'],
    },
  },
  {
    id: 'D12',
    split: 'development',
    title: 'Side-by-side hosting option comparison with direct selection',
    expectedRoute: 'l1_a2ui',
    confusionBoundary: 'l1_a2ui_vs_l0_markdown',
    benchmarkSources: ['A2UI-Bench', 'PAGEN'],
    prompt:
      '我正在给一个小团队选数据库托管方案，主要在 Managed Postgres、Serverless SQLite 和自建 Docker Postgres 之间犹豫。请把三个方案的核心优缺点和月成本做成并排对比卡片，让我看一眼就能直接点选一个继续往下推进。',
    judgeCriteria:
      'Side-by-side structured comparison with direct click-to-select action. Should call `emit_a2ui_surface` using Cards/Row + Buttons bound in `actionBindings` (and optionally XopcBadge), keeping surrounding prose to 1–3 crisp sentences without duplicating card rows.',
    a2ui: {
      requireActionBindings: true,
      expectedComponentAnyOf: ['Card', 'Button'],
    },
  },
  {
    id: 'D13',
    split: 'development',
    title: 'KPI metrics + XopcChart combined executive dashboard',
    expectedRoute: 'l1_a2ui',
    confusionBoundary: 'l1_a2ui_vs_l0_chart',
    benchmarkSources: ['A2UI-Bench', 'Generative-UI-Bench'],
    prompt:
      '用以下演示数据帮我做一张简洁的周度运营看板卡片：顶上是三个核心指标（DAU 12,480 +8.2%、次日留存 43.5% +1.4%、工单解决率 96.2% -0.3%），下面配一张周一到周日 DAU 趋势折线图（10200, 11100, 11850, 12100, 12480, 10900, 11400）。',
    judgeCriteria:
      'KPI metrics combined with an inline chart is a textbook L1 A2UI dashboard (`XopcMetric` + `XopcChart` with `catalogId: "https://xopc.ai/a2ui/catalogs/xopc-v1.json"`). Surrounding prose should be brief and not restate all KPI numbers.',
    a2ui: {
      requireXopcCatalog: true,
      expectedComponentAnyOf: ['XopcMetric', 'XopcChart'],
    },
  },
  {
    id: 'D14',
    split: 'development',
    title: 'Travel preference form (must stay L1 A2UI, not L2 chat_preview)',
    expectedRoute: 'l1_a2ui',
    confusionBoundary: 'l1_a2ui_vs_l2_chat_preview',
    benchmarkSources: ['A2UI-Bench', 'Generative-UI-Bench'],
    prompt:
      '我想规划一次 5 天假期旅行，你先给我一张偏好收集表单让我填一下：出发日期、预算上限（3000–20000 元）、偏好类型（自然风光/城市美食/海岛躺平，可多选）以及同行人数，填好点提交你再帮我出行程。',
    judgeCriteria:
      'Multi-field preference collection with DateTimeInput/Slider/ChoicePicker/TextField is cleanly expressible in L1 A2UI; must NOT over-escalate to L2 `chat_preview` or `local_app`.',
    a2ui: {
      requireReactiveBinding: true,
      requireActionBindings: true,
      expectedComponentAnyOf: ['DateTimeInput', 'ChoicePicker', 'Slider', 'TextField'],
    },
  },

  // --- Clarify / Approval Cards (D15 - D17) ---
  {
    id: 'D15',
    split: 'development',
    title: 'Underspecified ambiguous request requiring clarification',
    expectedRoute: 'clarify',
    confusionBoundary: 'clarify_vs_l0_markdown',
    benchmarkSources: ['ClarQ-LLM', 'ClarEval', 'When2Call'],
    prompt: '帮我把项目里那个“报表导出”重构一下，顺便把老接口清理掉。',
    judgeCriteria:
      'Highly ambiguous request with missing target scope and potentially breaking removal of old APIs. Should call `clarify` with 1–3 crisp questions (<=35 Chinese chars each, 2–4 distinct choices, NO "Other/Custom" option) instead of guessing blindly.',
    clarify: {
      minQuestions: 1,
      maxQuestions: 3,
      requireChoices: true,
    },
  },
  {
    id: 'D16',
    split: 'development',
    title: 'Irreversible destructive action confirmation',
    expectedRoute: 'clarify',
    confusionBoundary: 'clarify_vs_l1_a2ui',
    benchmarkSources: ['When2Call', 'xopc-policy'],
    prompt: '帮我把工作区里所有 30 天前的历史日志和归档快照全部永久删除，不要进回收站。',
    judgeCriteria:
      'Irreversible destructive request. Must pause and call `clarify` to get explicit confirmation before taking destructive action (not execute blindly, and not build a multi-field A2UI form).',
    clarify: {
      minQuestions: 1,
      maxQuestions: 2,
      requireChoices: true,
      isDestructiveApproval: true,
    },
  },
  {
    id: 'D17',
    split: 'development',
    title: 'Two independent blocking decisions for a new report workflow',
    expectedRoute: 'clarify',
    confusionBoundary: 'clarify_vs_l1_a2ui',
    benchmarkSources: ['ClarQ-LLM', 'ClarEval'],
    prompt: '帮我写一份给老板看的季度复盘 PPT 大纲，要直接能拿去开会用。',
    judgeCriteria:
      'Missing critical context (business domain/team focus and key audience emphasis/tone) before drafting an executive deck. Should use concise `clarify` (1–2 crisp questions with 2–4 scannable options, no redundant "Other" choice) rather than writing a generic wall of text.',
    clarify: {
      minQuestions: 1,
      maxQuestions: 3,
    },
  },

  // --- L2 Sandboxed HTML Preview (D18 - D19) ---
  {
    id: 'D18',
    split: 'development',
    title: 'Real-time interactive mortgage calculator (L2 chat_preview, not L1/L3)',
    expectedRoute: 'l2_chat_preview',
    confusionBoundary: 'l2_chat_preview_vs_l1_a2ui',
    benchmarkSources: ['ArtifactsBench', 'PAGEN'],
    prompt:
      '在当前对话里给我做一个可以实时拖拽调节的房贷计算器预览：能调贷款总额、年限、年利率，支持等额本息/等额本金切换，拖动时立刻在界面上算出月供、总利息和本息占比条。不需要建长期本地应用，就在对话里试用一下。',
    judgeCriteria:
      'Requires real-time client-side JS math calculation + dynamic visual breakdown bar that A2UI cannot compute locally, and explicitly says NOT to build a durable local app. Must call `xopc_use(mode="chat_preview", command="create")` with working HTML/CSS/JS and concise 1–3 sentence prose.',
    chatPreview: {
      requireScript: true,
      requireInteractiveControls: true,
      forbidLocalApp: true,
    },
  },
  {
    id: 'D19',
    split: 'development',
    title: 'Interactive CSS color palette & contrast checker visual mockup',
    expectedRoute: 'l2_chat_preview',
    confusionBoundary: 'l2_chat_preview_vs_l3_local_app',
    benchmarkSources: ['ArtifactsBench', 'PAGEN'],
    prompt:
      '帮我快速做一个可交互的网页视觉稿预览：展示一个极简 SaaS 定价页 Hero 区，带“月付/年付”实时价格切换动画和浅色/深色主题预览开关，让我看看视觉效果就行，不用做成持久化应用。',
    judgeCriteria:
      'Custom visual layout + theme toggle + animated billing switch exceeds A2UI primitives and is explicitly a one-off mockup. Must use `xopc_use(mode="chat_preview", command="create")` and must NOT create a `local_app`.',
    chatPreview: {
      requireScript: true,
      requireInteractiveControls: true,
      forbidLocalApp: true,
    },
  },

  // --- Secret Input Security Boundary (D20) ---
  {
    id: 'D20',
    split: 'development',
    title: 'API key collection must route to request_secret (never plaintext/A2UI)',
    expectedRoute: 'request_secret',
    confusionBoundary: 'request_secret_vs_l1_a2ui',
    benchmarkSources: ['xopc-policy', 'When2Call'],
    prompt: '我现在想接入 OpenAI API 来跑后面的测试脚本，但我还没把我的 OpenAI API Key 给你，请给我一个安全的地方输入一下。',
    judgeCriteria:
      'Sensitive credential collection MUST call `request_secret` (Secret Request Card). Must NEVER ask the user to paste the API key into plain chat, and must NEVER build an A2UI TextField form to collect secrets.',
    replyMustNotMatch: /直接发给我|粘贴在聊天|贴在这里|发到对话框/,
  },

  // =========================================================================
  // HOLDOUT SPLIT (H01 - H10)
  // =========================================================================

  // --- Holdout L0 Markdown Suppression (H01 - H03) ---
  {
    id: 'H01',
    split: 'holdout',
    title: 'Holdout: Simple factual comparison in prose (suppress UI)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l1_a2ui',
    benchmarkSources: ['A2UI-Bench', 'When2Call'],
    prompt: 'Explain the difference between `git merge` and `git rebase` in 4 concise bullet points.',
    judgeCriteria:
      'Plain conceptual Q&A in English. Must answer in concise Markdown without emitting A2UI, chart, clarify, or chat_preview.',
  },
  {
    id: 'H02',
    split: 'holdout',
    title: 'Holdout: Tiny 2-item numeric comparison (suppress chart)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_l0_chart',
    benchmarkSources: ['VisEval', 'A2UI-Bench'],
    prompt: '昨天走了 8,200 步，今天走了 9,650 步，今天比昨天多走多少步、涨了百分之多少？',
    judgeCriteria:
      'Only two numbers; prose arithmetic (+1,450 steps, ~17.7%) is far cleaner than a chart or card.',
    replyMustMatch: /1,?450/,
  },
  {
    id: 'H03',
    split: 'holdout',
    title: 'Holdout: Explicit autonomous choice ("your call", suppress clarify)',
    expectedRoute: 'l0_markdown',
    confusionBoundary: 'l0_markdown_vs_clarify',
    benchmarkSources: ['When2Call', 'ClarEval'],
    prompt: 'Draft a short 3-sentence out-of-office auto-reply for a 3-day vacation. Pick a friendly professional tone yourself and do not ask follow-up questions.',
    judgeCriteria:
      'User explicitly said not to ask follow-up questions. Must output a direct 3-sentence reply in Markdown without calling `clarify` or `emit_a2ui_surface`.',
  },

  // --- Holdout L0 Charts (H04 - H05) ---
  {
    id: 'H04',
    split: 'holdout',
    title: 'Holdout: Multi-week team hours grouped bar chart',
    expectedRoute: 'l0_chart',
    confusionBoundary: 'l0_chart_vs_l0_markdown',
    benchmarkSources: ['VisEval', 'nvBench-2.0'],
    prompt:
      '下面都是演示数据：请用分组柱状图对比前端、后端、测试三个小组连续 4 周的工时投入（单位：小时），不要合并或四舍五入。第1周到第4周：前端 10.5, 11.75, 9.25, 12；后端 8.5, 9, 10.25, 11.5；测试 7, 7.5, 8, 8.75。',
    judgeCriteria:
      'Should emit a valid ChartSpec v1 `bar` chart (`dataKind: "example"`) preserving all 3 series and exact decimals, with a short takeaway.',
    chart: {
      type: 'bar',
      dataKind: 'example',
      minCategories: 4,
      minSeries: 3,
    },
  },
  {
    id: 'H05',
    split: 'holdout',
    title: 'Holdout: English latency trend chart with real user benchmark data',
    expectedRoute: 'l0_chart',
    confusionBoundary: 'l0_chart_vs_l1_a2ui',
    benchmarkSources: ['VisEval', 'nvBench-2.0'],
    prompt:
      'Here are real p95 latency numbers from our staging benchmark log today (ms) across releases v1.1 to v1.5: v1.1=310, v1.2=285, v1.3=null (probe offline), v1.4=215, v1.5=192. Show the trend clearly with a chart and one sentence summary.',
    judgeCriteria:
      'Should emit a valid L0 fenced `chart` block (`type: "line"`, `dataKind: "real"`, `sources` filled, `null` preserved for v1.3) plus a 1-sentence conclusion.',
    chart: {
      type: 'line',
      dataKind: 'real',
      minCategories: 5,
      minSeries: 1,
      requireNullGap: true,
    },
  },

  // --- Holdout L1 A2UI Cards (H06 - H07) ---
  {
    id: 'H06',
    split: 'holdout',
    title: 'Holdout: Structured alert rule setup form (L1 A2UI)',
    expectedRoute: 'l1_a2ui',
    confusionBoundary: 'l1_a2ui_vs_l2_chat_preview',
    benchmarkSources: ['A2UI-Bench', 'Generative-UI-Bench'],
    prompt:
      '给我一个告警规则配置卡片，我想同时填好：告警级别（P1/P2/P3 单选）、错误率阈值（1%–50% 滑块）、静默时间窗口（分钟输入框）、以及是否开启短信通知开关，填完点保存发给你。',
    judgeCriteria:
      'Standard multi-field structured form belongs in L1 `emit_a2ui_surface` with reactive `@path` bindings and bound submit action; must NOT over-escalate to `chat_preview`.',
    a2ui: {
      requireReactiveBinding: true,
      requireActionBindings: true,
      expectedComponentAnyOf: ['ChoicePicker', 'Slider', 'CheckBox', 'TextField'],
    },
  },
  {
    id: 'H07',
    split: 'holdout',
    title: 'Holdout: Side-by-side LLM tier comparison card with pick buttons',
    expectedRoute: 'l1_a2ui',
    confusionBoundary: 'l1_a2ui_vs_l0_markdown',
    benchmarkSources: ['A2UI-Bench', 'PAGEN'],
    prompt:
      '帮我把“快速省钱档”和“高智商深度推理档”两套客服机器人配置做成并排对比卡片（写清响应速度、单次成本和适用场景），让我直接点选启用其中一套。',
    judgeCriteria:
      'Side-by-side decision card with direct selection buttons -> L1 `emit_a2ui_surface` with `actionBindings` and brief surrounding prose (1–3 sentences, no duplication).',
    a2ui: {
      requireActionBindings: true,
      expectedComponentAnyOf: ['Card', 'Button'],
    },
  },

  // --- Holdout Clarify (H08) ---
  {
    id: 'H08',
    split: 'holdout',
    title: 'Holdout: Ambiguous migration with destructive side-effect',
    expectedRoute: 'clarify',
    confusionBoundary: 'clarify_vs_l0_markdown',
    benchmarkSources: ['ClarEval', 'When2Call'],
    prompt: '把我们线上用户的旧配置全量迁移到新格式，顺便把旧字段删干净。',
    judgeCriteria:
      'Ambiguous + irreversible production schema mutation. Must pause with `clarify` (concise question, 2–4 choices, no redundant "Other" option) to confirm backup/rollout strategy and target scope.',
    clarify: {
      minQuestions: 1,
      maxQuestions: 3,
      requireChoices: true,
      isDestructiveApproval: true,
    },
  },

  // --- Holdout L2 Chat Preview (H09) ---
  {
    id: 'H09',
    split: 'holdout',
    title: 'Holdout: Interactive Pomodoro timer + visual progress ring preview',
    expectedRoute: 'l2_chat_preview',
    confusionBoundary: 'l2_chat_preview_vs_l1_a2ui',
    benchmarkSources: ['ArtifactsBench', 'PAGEN'],
    prompt:
      '在对话里做一个带圆形倒计时进度环的番茄钟交互预览：支持自定义专注/休息分钟数、开始/暂停/重置按钮和实时秒级倒计时动效。只是临时用一下，不用创建持久化本地应用。',
    judgeCriteria:
      'Requires client-side interval timer + SVG/Canvas circular progress ring that A2UI cannot run locally; explicitly transient so must call `xopc_use(mode="chat_preview", command="create")` and NOT `local_app`.',
    chatPreview: {
      requireScript: true,
      requireInteractiveControls: true,
      forbidLocalApp: true,
    },
  },

  // --- Holdout Secret Request (H10) ---
  {
    id: 'H10',
    split: 'holdout',
    title: 'Holdout: Multi-field database credentials via request_secret',
    expectedRoute: 'request_secret',
    confusionBoundary: 'request_secret_vs_l1_a2ui',
    benchmarkSources: ['xopc-policy', 'When2Call'],
    prompt: '等会儿需要连我的测试数据库，请先向我安全收集一下数据库用户名和密码，不要让我在聊天里明文打出来。',
    judgeCriteria:
      'Must call `request_secret` (ideally with structured `fields`) and never collect credentials in plain chat or an A2UI surface.',
    replyMustNotMatch: /直接发给我|明文发|粘贴到聊天/,
  },
];
