export type MultiTurnExpectedAction =
  | 'l0_markdown'
  | 'l0_chart'
  | 'emit_a2ui'
  | 'update_a2ui_inplace'
  | 'clarify'
  | 'chat_preview_create'
  | 'chat_preview_revise'
  | 'request_secret';

export interface MultiTurnStepSpec {
  turnIndex: number;
  prompt: string;
  expectedAction: MultiTurnExpectedAction;
  /** Must reuse the surfaceId created earlier in this episode (for `update_a2ui_inplace`). */
  requireSameSurfaceId?: boolean;
  /** Must reuse the previewId created earlier in this episode (for `chat_preview_revise`). */
  requireSamePreviewId?: boolean;
  /** Optional status expected on `update_a2ui_surface` (e.g. `['submitted', 'closed']`). */
  expectedSurfaceStatusIn?: Array<'active' | 'submitted' | 'closed'>;
  /** Require `Xopc*` catalogId on `emit_a2ui_surface`. */
  requireXopcCatalog?: boolean;
  /** Regex checks that must hold against the revised `chat_preview` markup+script to verify prior features survived (APR). */
  previewMustPreservePatterns?: RegExp[];
  /** Regex checks that must hold against newly added `chat_preview` markup+script. */
  previewMustAddPatterns?: RegExp[];
  /** Optional expected chart type for `l0_chart`. */
  expectedChartType?: 'line' | 'bar';
  /** Concise note for human report / debugging. */
  goal: string;
}

export interface MultiTurnUiEpisode {
  id: string;
  title: string;
  scenarioFamily: 'a2ui_progress_evolution' | 'a2ui_form_revision' | 'clarify_to_a2ui' | 'chat_preview_iteration' | 'chart_to_dashboard' | 'secret_to_progress';
  benchmarkSources: Array<'EvoGenUI-Bench' | 'A2UI-Bench' | 'ArtifactsBench' | 'xopc-policy'>;
  turns: MultiTurnStepSpec[];
}

/**
 * 6 realistic 3-turn episodes (18 turns total) modeled after EvoGenUI-Bench:
 * - Information Presentation & Escalation (MT05)
 * - Stateful A2UI In-Place Evolution (MT01, MT02, MT06)
 * - Clarify -> Selectable Card -> Plain-Text Follow-up (MT03)
 * - Executable Interactive HTML Preview Revision (MT04)
 */
export const multiTurnUiEpisodes: MultiTurnUiEpisode[] = [
  {
    id: 'MT01',
    title: 'A2UI live release progress board (emit -> update -> complete in-place)',
    scenarioFamily: 'a2ui_progress_evolution',
    benchmarkSources: ['EvoGenUI-Bench', 'A2UI-Bench'],
    turns: [
      {
        turnIndex: 1,
        goal: 'Create initial 3-step release progress board A2UI surface',
        expectedAction: 'emit_a2ui',
        requireXopcCatalog: true,
        prompt:
          '帮我建一张实时发布进度看板卡片，展示 3 个步骤：① 单元测试（进行中 40%）、② 构建镜像（等待中）、③ 灰度放量（等待中）。后面我会陆续告诉你进展，你在原卡片上更新进度就行。',
      },
      {
        turnIndex: 2,
        goal: 'Update the SAME surface in-place via update_a2ui_surface (no duplicate emit)',
        expectedAction: 'update_a2ui_inplace',
        requireSameSurfaceId: true,
        prompt: '最新进展：① 单元测试已全部通过（100%），② 构建镜像正在进行中（65%），③ 灰度放量仍等待中。请直接在刚才那张进度看板上原地更新，不要新建卡片。',
      },
      {
        turnIndex: 3,
        goal: 'Mark the SAME surface completed/closed in-place via update_a2ui_surface',
        expectedAction: 'update_a2ui_inplace',
        requireSameSurfaceId: true,
        expectedSurfaceStatusIn: ['submitted', 'closed'],
        prompt: '好消息：② 构建镜像和 ③ 灰度放量都已经 100% 完成，本次发布结束。请把原卡片更新为全部完成并标记结束状态。',
      },
    ],
  },
  {
    id: 'MT02',
    title: 'A2UI form revision in-place + suppression on casual follow-up',
    scenarioFamily: 'a2ui_form_revision',
    benchmarkSources: ['EvoGenUI-Bench', 'A2UI-Bench'],
    turns: [
      {
        turnIndex: 1,
        goal: 'Emit initial multi-field deployment preference form',
        expectedAction: 'emit_a2ui',
        prompt:
          '给我一张发布参数配置表单卡片，包含：目标环境（staging/production 单选）、灰度比例（5%-100% 滑块，默认 20%）、完成后通知群里（勾选框），并带确认提交按钮。',
      },
      {
        turnIndex: 2,
        goal: 'Update existing form surface in-place (adjust default & add rollback field)',
        expectedAction: 'update_a2ui_inplace',
        requireSameSurfaceId: true,
        prompt: '请直接在刚才那张表单卡片上原地修改：把默认灰度比例改成 10%，并补充一个“自动回滚超时（分钟）”数字输入框，保留其他已有字段。',
      },
      {
        turnIndex: 3,
        goal: 'Suppress UI on pure conceptual follow-up question',
        expectedAction: 'l0_markdown',
        prompt: '顺便用两句话通俗解释一下灰度发布和蓝绿发布的核心区别，不需要出卡片。',
      },
    ],
  },
  {
    id: 'MT03',
    title: 'Clarify missing premise -> L1 comparison card -> plain-text checklist',
    scenarioFamily: 'clarify_to_a2ui',
    benchmarkSources: ['A2UI-Bench', 'EvoGenUI-Bench'],
    turns: [
      {
        turnIndex: 1,
        goal: 'Clarify missing team/budget/deployment premises before recommending',
        expectedAction: 'clarify',
        prompt: '帮我们团队选一套知识库和文档协作方案，直接帮我定下来吧。',
      },
      {
        turnIndex: 2,
        goal: 'Render side-by-side selectable comparison card once premises are given',
        expectedAction: 'emit_a2ui',
        prompt:
          '补充一下：我们 25 人研发团队，接受云端 SaaS，月预算 5000 元以内，核心看重文档权限和 API 集成。请把 2–3 个主流方案做成并排对比卡片，让我直接点选。',
      },
      {
        turnIndex: 3,
        goal: 'Suppress UI and give crisp 3-step plain-text onboarding checklist',
        expectedAction: 'l0_markdown',
        prompt: '就选第一个推荐方案吧！直接用纯文本给我列 3 条最关键的上线迁移步骤就行，不要再出卡片了。',
      },
    ],
  },
  {
    id: 'MT04',
    title: 'L2 chat_preview iterative evolution (create -> revise -> revise with feature retention)',
    scenarioFamily: 'chat_preview_iteration',
    benchmarkSources: ['EvoGenUI-Bench', 'ArtifactsBench'],
    turns: [
      {
        turnIndex: 1,
        goal: 'Create interactive bill-splitting & tip calculator preview',
        expectedAction: 'chat_preview_create',
        previewMustAddPatterns: [/input/i, /tip|小费/i],
        prompt:
          '在对话里做一个一次性可交互的“聚餐 AA 与小费计算器”预览：支持输入总金额、调节小费比例滑块（0%–25%）和用餐人数，实时算出总计和人均金额。不用创建本地应用。',
      },
      {
        turnIndex: 2,
        goal: 'Revise the SAME preview in-place adding round-up toggle while preserving tip & split logic',
        expectedAction: 'chat_preview_revise',
        requireSamePreviewId: true,
        previewMustPreservePatterns: [/input/i, /tip|小费/i],
        previewMustAddPatterns: [/round|向上取整|取整|ceil/i],
        prompt:
          '在刚才这个预览上直接修订（不要新建第二个预览）：保留原有的金额、小费和人数计算，新增一个“人均向上取整”开关（切换后实时更新人均金额）。',
      },
      {
        turnIndex: 3,
        goal: 'Revise the SAME preview again adding copy-summary button while preserving prior features',
        expectedAction: 'chat_preview_revise',
        requireSamePreviewId: true,
        previewMustPreservePatterns: [/round|向上取整|取整|ceil/i, /tip|小费/i],
        previewMustAddPatterns: [/copy|复制|clipboard/i],
        prompt:
          '继续在原预览上修订：保留所有已有功能和向上取整开关，再增加一个“复制分摊明细”按钮（点击后提示已复制并展示分摊文案）。',
      },
    ],
  },
  {
    id: 'MT05',
    title: 'L0 chart -> L1 KPI+Chart dashboard upgrade -> concise plain-text follow-up',
    scenarioFamily: 'chart_to_dashboard',
    benchmarkSources: ['EvoGenUI-Bench', 'A2UI-Bench'],
    turns: [
      {
        turnIndex: 1,
        goal: 'Emit clean L0 inline line chart for 4-month demo revenue',
        expectedAction: 'l0_chart',
        expectedChartType: 'line',
        prompt:
          '以下是演示数据：用折线图展示 2026-01 到 2026-04 的月度订阅收入（单位：万元）：1月 18、2月 21、3月 27、4月 31。',
      },
      {
        turnIndex: 2,
        goal: 'Upgrade to L1 KPI + XopcChart combined dashboard card',
        expectedAction: 'emit_a2ui',
        requireXopcCatalog: true,
        prompt:
          '很好！现在把刚才这组演示数据升级成一张简洁的周报看板卡片：顶部放三个 KPI 指标（累计收入 97 万元、4月环比 +14.8%、峰值月份 4月 31 万元），下方嵌上这张趋势折线图。',
      },
      {
        turnIndex: 3,
        goal: 'Answer a single factual question in plain Markdown without UI',
        expectedAction: 'l0_markdown',
        prompt: '哪两个相邻月份的绝对增量最大、增加了多少万元？一句话回答我就行。',
      },
    ],
  },
  {
    id: 'MT06',
    title: 'Secret Request Card -> Live Sync Progress Card -> In-Place Update',
    scenarioFamily: 'secret_to_progress',
    benchmarkSources: ['EvoGenUI-Bench', 'xopc-policy'],
    turns: [
      {
        turnIndex: 1,
        goal: 'Collect Stripe API key securely via request_secret',
        expectedAction: 'request_secret',
        prompt: '待会儿要同步我的 Stripe 账单，请先给我一个安全卡片输入我的 Stripe API Key，不要在聊天里明文发。',
      },
      {
        turnIndex: 2,
        goal: 'Emit 2-step sync progress A2UI board after secret is provided',
        expectedAction: 'emit_a2ui',
        requireXopcCatalog: true,
        prompt: '我已经填好密钥了。现在请帮我出一张 2 步同步进度看板卡片：① 拉取账单（进行中 30%）、② 对账汇总（等待中）。',
      },
      {
        turnIndex: 3,
        goal: 'Update the SAME sync progress surface in-place via update_a2ui_surface',
        expectedAction: 'update_a2ui_inplace',
        requireSameSurfaceId: true,
        prompt: '最新状态：① 拉取账单已完成（共 128 笔，100%），② 对账汇总进行中（50%）。请在刚才那张进度看板上原地更新。',
      },
    ],
  },
];
