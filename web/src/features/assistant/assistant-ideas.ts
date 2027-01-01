import type { StoredLanguage } from '@/lib/storage';

export type AssistantIdeaIcon =
  | 'sparkles'
  | 'search'
  | 'checklist'
  | 'doc'
  | 'bell'
  | 'eye'
  | 'shield'
  | 'clock'
  | 'calendar'
  | 'mic'
  | 'user'
  | 'plug'
  | 'sliders'
  | 'folder';

export type AssistantIdeaTone = 'accent' | 'neutral' | 'warning' | 'success';

export type AssistantIdeaFloorId =
  | 'onboarding'
  | 'delegate'
  | 'follow'
  | 'schedule'
  | 'daily'
  | 'setup';

export interface AssistantIdeaSlot {
  label: string;
  options: readonly string[];
}

export interface AssistantIdeaItem {
  id: string;
  shortLabel: string;
  icon: AssistantIdeaIcon;
  tone: AssistantIdeaTone;
  title: string;
  desc: string;
  prompt: string;
  directSend?: boolean;
  navigateHref?: string;
  slots?: readonly AssistantIdeaSlot[];
}

export interface AssistantIdeaFloor {
  id: AssistantIdeaFloorId;
  label: string;
  subtitle: string;
  items: readonly AssistantIdeaItem[];
}

export interface PromptSlotMatch {
  start: number;
  end: number;
  inner: string;
  open: string;
  close: string;
}

export interface ActiveIdeaSlotSession {
  item: AssistantIdeaItem;
  slotIndex: number;
}

export interface PromptTokenPart {
  text: string;
  isSlot: boolean;
  isEmpty?: boolean;
}

const ZH_ONBOARDING_FLOOR: AssistantIdeaFloor = {
  id: 'onboarding',
  label: '快速上手',
  subtitle: '3 步让 Ada 更懂你',
  items: [
    {
      id: 'ada-ob-profile',
      shortLabel: '认识我',
      icon: 'user',
      tone: 'accent',
      title: '1 分钟让 Ada 认识你',
      desc: '3 个轻问题建立个人长期记忆与协作偏好',
      prompt: '先通过 3 个简短问题了解我的工作角色、当前重点目标和沟通偏好，帮我建立长期记忆画像。',
      directSend: true,
    },
    {
      id: 'ada-ob-brief',
      shortLabel: '开启早报',
      icon: 'clock',
      tone: 'accent',
      title: '开启每日早报推送',
      desc: '每天准点唤醒，整理热点与待办同步桌面和手机',
      prompt: '帮我设一个自动化：每天「早上 8:30」，整理「AI 行业动态与我的待办」并推送早报给我。',
      slots: [
        { label: '时间', options: ['早上 8:30', '早上 9:00', '中午 12:30', '每周一早 9:00'] },
        { label: '内容', options: ['AI 行业动态与我的待办', '今日日程与重点提醒', 'GitHub 与项目进展'] },
      ],
    },
    {
      id: 'ada-ob-workspace',
      shortLabel: '熟悉工作区',
      icon: 'folder',
      tone: 'neutral',
      title: '熟悉当前电脑项目并沉淀上下文',
      desc: 'PC 端专属：快速梳理本地代码或文档目录并建立项目记忆',
      prompt: '帮我快速熟悉项目「」，整理背景、技术栈与关键约定并沉淀到项目上下文，给出 2-3 个可推进事项。',
      slots: [
        { label: '项目', options: ['当前工作目录', '核心代码仓库', 'Q2 产品规划'] },
      ],
    },
    {
      id: 'ada-ob-connect',
      shortLabel: '连常用工具',
      icon: 'plug',
      tone: 'neutral',
      title: '连接日历 / 邮件 / GitHub',
      desc: '一键授权后，Ada 能主动发现日程冲突与 PR 线索',
      prompt: '帮我看看有哪些常用工具可以直接一键连接，并带我完成配置。',
      navigateHref: '/capabilities/connectors',
    },
  ],
};

const ZH_STANDARD_FLOORS: readonly AssistantIdeaFloor[] = [
  {
    id: 'delegate',
    label: '交办任务',
    subtitle: '派给后台执行并交付结构化成果',
    items: [
      {
        id: 'ada-idea-research',
        shortLabel: '派个调研',
        icon: 'search',
        tone: 'accent',
        title: '调研一个主题并整理成对比清单',
        desc: '联网深挖要点，自动沉淀为结构化笔记',
        prompt: '帮我完成一件事：深度调研「」，整理一份包含核心差异与结论的对比清单并保存为笔记。',
        slots: [
          { label: '主题', options: ['PC 端 AI 助手交互范式', '主流代码 Agent 对比', '个人知识库工具选型'] },
        ],
      },
      {
        id: 'ada-idea-plan',
        shortLabel: '拆解方案',
        icon: 'checklist',
        tone: 'neutral',
        title: '把模糊目标拆成可执行行动方案',
        desc: '理清里程碑、优先级与今天就能开始的第 1 步',
        prompt: '帮我完成一件事：把「」这个目标拆解成 3 个阶段的可执行方案，并给出今天就能开始的第 1 步。',
        slots: [
          { label: '目标', options: ['两周内上线新版本', '准备下周产品评审会', '建立个人周复盘习惯'] },
        ],
      },
      {
        id: 'ada-idea-summary',
        shortLabel: '整理纪要',
        icon: 'doc',
        tone: 'neutral',
        title: '把长文或会议记录整理成结构化结论',
        desc: '提炼关键决策、责任人与下一步待办',
        prompt: '帮我把接下来发给你的「」整理成结构化纪要，单独列出核心结论和待办清单。',
        slots: [
          { label: '材料', options: ['会议录音/草稿', '竞品调研链接', '群聊讨论记录'] },
        ],
      },
      {
        id: 'ada-idea-project',
        shortLabel: '建个项目',
        icon: 'folder',
        tone: 'neutral',
        title: '围绕持续目标建项目并拆解任务',
        desc: '把分散的文档、对话与任务归拢到同一工作流',
        prompt: '帮我围绕「」创建一个项目，梳理背景目标并拆解成清晰的可执行任务。',
        slots: [
          { label: '项目主题', options: ['产品迭代计划', '年度知识沉淀', '客户交付看板'] },
        ],
      },
    ],
  },
  {
    id: 'follow',
    label: '替我盯着',
    subtitle: '持续跟进，只在重要变化时提醒',
    items: [
      {
        id: 'ada-idea-follow',
        shortLabel: '替我盯着',
        icon: 'bell',
        tone: 'accent',
        title: '持续跟进一件事，有进展再提醒我',
        desc: '无需反复追问，到点或状态变化主动汇报',
        prompt: '帮我持续跟进「」，重点留意「」，有新进展或到截止前主动提醒我。',
        slots: [
          { label: '事项', options: ['下周发版验收进度', '客户合同回签状态', '核心 PR 评审意见'] },
          { label: '关注点', options: ['阻塞风险与负责人回复', '状态变更', '截止前 24 小时提醒'] },
        ],
      },
      {
        id: 'ada-idea-watch',
        shortLabel: '盯紧动态',
        icon: 'eye',
        tone: 'warning',
        title: '添加关注规则，长期盯紧某个主题',
        desc: '自动过滤噪音，只在需要决策时通知',
        prompt: '以后重点帮我盯着「」相关的动态，只在我需要决策或有重大变化时提醒我。',
        slots: [
          { label: '关注主题', options: ['竞品大版本更新', '核心客户工单与反馈', '模型 API 新特性'] },
        ],
      },
      {
        id: 'ada-idea-risk',
        shortLabel: '巡检风险',
        icon: 'shield',
        tone: 'warning',
        title: '排查本周项目的潜在延期风险',
        desc: '结合项目任务与近期进展提前预警阻塞点',
        prompt: '帮我巡检一下「」本周的推进状态，找出可能延期的阻塞点并给出处理建议。',
        slots: [
          { label: '范围', options: ['所有进行中的项目', '本周发版相关任务', '我负责的高优事项'] },
        ],
      },
    ],
  },
  {
    id: 'schedule',
    label: '定时简报',
    subtitle: '准点唤醒自动整理，同步桌面与手机',
    items: [
      {
        id: 'ada-idea-brief',
        shortLabel: '定时早报',
        icon: 'clock',
        tone: 'neutral',
        title: '设一个准点唤醒的定时简报',
        desc: '每天或每周自动汇总并推送精简摘要',
        prompt: '帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。',
        slots: [
          { label: '频率', options: ['天早上 8:30', '周一早上 9:00', '天晚上 9:00', '周五下午 5:00'] },
          { label: '主题', options: ['今日日程与待处理事项', 'AI 产品与模型新动态', '项目本周关键变化'] },
        ],
      },
      {
        id: 'ada-idea-weekly',
        shortLabel: '每周复盘',
        icon: 'calendar',
        tone: 'success',
        title: '每周五自动整理本周进展与周报草稿',
        desc: '沉淀工作成果，顺手生成简洁周报',
        prompt: '帮我设一个每周自动化：每周五「下午 5:30」，汇总我本周完成的任务与推进的项目，生成一份简洁周报草稿。',
        slots: [
          { label: '时间', options: ['下午 5:30', '下午 4:00', '周日晚上 8:00'] },
        ],
      },
    ],
  },
  {
    id: 'daily',
    label: '效率日常',
    subtitle: '随手梳理思路、日程与个人记忆',
    items: [
      {
        id: 'ada-idea-today',
        shortLabel: '梳理今日',
        icon: 'calendar',
        tone: 'neutral',
        title: '梳理今天安排并预留专注时段',
        desc: '结合待办与日程，给出合理的节奏建议',
        prompt: '帮我梳理一下今天和明天的重点安排，指出最容易延误的事项，并建议 2 段不被打扰的专注时间。',
        directSend: true,
      },
      {
        id: 'ada-idea-note',
        shortLabel: '记个灵感',
        icon: 'mic',
        tone: 'neutral',
        title: '随手倾倒零散想法，整理成清晰笔记',
        desc: '直接说或贴草稿，Ada 自动归类保存',
        prompt: '我刚想到一个关于「」的想法，先发几句零散草稿，帮我整理成条理清晰的笔记：',
        slots: [
          { label: '主题', options: ['产品新交互', '下阶段 OKR', '一篇分享提纲'] },
        ],
      },
      {
        id: 'ada-idea-profile',
        shortLabel: '认识我',
        icon: 'user',
        tone: 'accent',
        title: '让 Ada 了解我的工作方式与偏好',
        desc: '3 个轻问题建立记忆，以后回复更合拍',
        prompt: '先通过 3 个简短问题了解我的工作角色、当前重点目标和沟通偏好，帮我建立长期记忆画像。',
        directSend: true,
      },
    ],
  },
  {
    id: 'setup',
    label: '连接进阶',
    subtitle: '扩展工具授权与长期协作约定',
    items: [
      {
        id: 'ada-idea-connect',
        shortLabel: '连常用工具',
        icon: 'plug',
        tone: 'accent',
        title: '一键接入日历、邮件或 GitHub',
        desc: '授权后 Ada 能直接查日程、读邮件并追踪 PR',
        prompt: '帮我看看有哪些常用工具可以直接一键连接，并带我完成配置。',
        navigateHref: '/capabilities/connectors',
      },
      {
        id: 'ada-idea-habit',
        shortLabel: '教新习惯',
        icon: 'sliders',
        tone: 'neutral',
        title: '给 Ada 定制一条专属协作约定',
        desc: '定制汇报格式、提醒时间或回复风格',
        prompt: '记住一条长期协作习惯：以后当我让你处理「」时，默认按「」的方式回复我。',
        slots: [
          { label: '场景', options: ['每日早报', '调研对比', '会议纪要'] },
          { label: '习惯', options: ['先给 3 条核心结论，再附细节', '控制在一屏内看完', '附带明确下一步建议'] },
        ],
      },
    ],
  },
];

const EN_ONBOARDING_FLOOR: AssistantIdeaFloor = {
  id: 'onboarding',
  label: 'Quick start',
  subtitle: '3 quick ways to help Ada learn your workflow',
  items: [
    {
      id: 'ada-ob-profile',
      shortLabel: 'Know me',
      icon: 'user',
      tone: 'accent',
      title: 'Introduce yourself in 1 minute',
      desc: '3 light questions to build your long-term memory & preferences',
      prompt: 'Ask me 3 brief questions about my role, current top goals, and communication style to set up my long-term profile.',
      directSend: true,
    },
    {
      id: 'ada-ob-brief',
      shortLabel: 'Morning brief',
      icon: 'clock',
      tone: 'accent',
      title: 'Turn on a daily morning brief',
      desc: 'Wake up on schedule and send highlights to desktop & mobile',
      prompt: 'Set up a daily automation at [8:30 AM] to summarize [AI industry news and my top todos] and send me a concise brief.',
      slots: [
        { label: 'Time', options: ['8:30 AM', '9:00 AM', '12:30 PM', 'Mondays 9:00 AM'] },
        { label: 'Topics', options: ['AI industry news and my top todos', "today's calendar and priorities", 'GitHub and project updates'] },
      ],
    },
    {
      id: 'ada-ob-workspace',
      shortLabel: 'Local project',
      icon: 'folder',
      tone: 'neutral',
      title: 'Explore a local project & capture context',
      desc: 'Desktop exclusive: scan a repo or folder and save project memory',
      prompt: 'Help me get oriented in project [], summarize its architecture and conventions into project context, and suggest 2-3 next steps.',
      slots: [
        { label: 'Project', options: ['current workspace', 'main repository', 'Q2 product roadmap'] },
      ],
    },
    {
      id: 'ada-ob-connect',
      shortLabel: 'Connect tools',
      icon: 'plug',
      tone: 'neutral',
      title: 'Connect Calendar, Email, or GitHub',
      desc: 'Authorize tools so Ada can spot schedule conflicts & PR updates',
      prompt: 'Show me which everyday tools I can connect right now and guide me through setup.',
      navigateHref: '/capabilities/connectors',
    },
  ],
};

const EN_STANDARD_FLOORS: readonly AssistantIdeaFloor[] = [
  {
    id: 'delegate',
    label: 'Delegate',
    subtitle: 'Hand off background work for structured deliverables',
    items: [
      {
        id: 'ada-idea-research',
        shortLabel: 'Research',
        icon: 'search',
        tone: 'accent',
        title: 'Research a topic into a comparison note',
        desc: 'Dig through sources and save key takeaways as a structured note',
        prompt: 'Research [] in depth, build a comparison matrix with key trade-offs and takeaways, and save it as a note.',
        slots: [
          { label: 'Topic', options: ['desktop AI assistant UX patterns', 'coding agent benchmarks', 'personal knowledge tools'] },
        ],
      },
      {
        id: 'ada-idea-plan',
        shortLabel: 'Break down',
        icon: 'checklist',
        tone: 'neutral',
        title: 'Turn a fuzzy goal into a concrete plan',
        desc: 'Clarify milestones, priorities, and the first step for today',
        prompt: 'Break down [] into a 3-phase action plan and give me the single best first step I can take today.',
        slots: [
          { label: 'Goal', options: ['ship the next release in 2 weeks', "prepare next week's product review", 'build a weekly review habit'] },
        ],
      },
      {
        id: 'ada-idea-summary',
        shortLabel: 'Summarize',
        icon: 'doc',
        tone: 'neutral',
        title: 'Distill notes or meetings into decisions',
        desc: 'Extract conclusions, owners, and clear follow-up action items',
        prompt: 'Turn the [] I am about to share into structured minutes, listing key decisions and action items separately.',
        slots: [
          { label: 'Material', options: ['meeting notes', 'research links', 'team chat thread'] },
        ],
      },
      {
        id: 'ada-idea-project',
        shortLabel: 'New project',
        icon: 'folder',
        tone: 'neutral',
        title: 'Start a project and split it into tasks',
        desc: 'Keep docs, conversations, and deliverables in one place',
        prompt: 'Create a project around [], clarify its goals, and break it into clear actionable tasks.',
        slots: [
          { label: 'Project', options: ['product iteration', 'knowledge base refresh', 'client delivery board'] },
        ],
      },
    ],
  },
  {
    id: 'follow',
    label: 'Watch & track',
    subtitle: 'Stay on top of things and alert only when it matters',
    items: [
      {
        id: 'ada-idea-follow',
        shortLabel: 'Follow up',
        icon: 'bell',
        tone: 'accent',
        title: 'Follow up on something and ping on progress',
        desc: 'No manual chasing — get notified on status changes or deadlines',
        prompt: 'Keep following up on [], watch closely for [], and notify me when there is progress or before the deadline.',
        slots: [
          { label: 'Item', options: ['release sign-off', 'contract signature status', 'core PR review comments'] },
          { label: 'Signal', options: ['blockers or owner replies', 'status changes', '24h before deadline'] },
        ],
      },
      {
        id: 'ada-idea-watch',
        shortLabel: 'Watch topic',
        icon: 'eye',
        tone: 'warning',
        title: 'Add a watch rule for ongoing updates',
        desc: 'Filter out noise and surface only decision-worthy changes',
        prompt: 'Keep watching updates related to [] and only alert me when a decision is needed or something major changes.',
        slots: [
          { label: 'Topic', options: ['major competitor launches', 'VIP customer feedback', 'model API releases'] },
        ],
      },
      {
        id: 'ada-idea-risk',
        shortLabel: 'Check risks',
        icon: 'shield',
        tone: 'warning',
        title: 'Scan active projects for schedule risks',
        desc: 'Spot potential bottlenecks early with suggested mitigations',
        prompt: 'Audit this week’s progress across [], flag likely blockers or slippage risks, and suggest next moves.',
        slots: [
          { label: 'Scope', options: ['all active projects', "this week's release tasks", 'my P0 priorities'] },
        ],
      },
    ],
  },
  {
    id: 'schedule',
    label: 'Briefings',
    subtitle: 'Wake up on schedule and deliver concise digests',
    items: [
      {
        id: 'ada-idea-brief',
        shortLabel: 'Timed brief',
        icon: 'clock',
        tone: 'neutral',
        title: 'Schedule a recurring digest',
        desc: 'Automatically compile daily or weekly summaries',
        prompt: 'Create a recurring automation every [day at 8:30 AM] to summarize [] and send me a short digest.',
        slots: [
          { label: 'Cadence', options: ['day at 8:30 AM', 'Monday at 9:00 AM', 'day at 9:00 PM', 'Friday at 5:00 PM'] },
          { label: 'Topic', options: ["today's schedule & todos", 'AI product & model news', 'key project updates'] },
        ],
      },
      {
        id: 'ada-idea-weekly',
        shortLabel: 'Weekly recap',
        icon: 'calendar',
        tone: 'success',
        title: 'Auto-draft a weekly recap every Friday',
        desc: 'Summarize completed tasks and key progress effortlessly',
        prompt: 'Set up a weekly automation every Friday at [5:30 PM] to recap my completed tasks and draft a concise weekly update.',
        slots: [
          { label: 'Time', options: ['5:30 PM', '4:00 PM', 'Sunday 8:00 PM'] },
        ],
      },
    ],
  },
  {
    id: 'daily',
    label: 'Daily flow',
    subtitle: 'Organize your day, stray thoughts, and personal context',
    items: [
      {
        id: 'ada-idea-today',
        shortLabel: 'Plan today',
        icon: 'calendar',
        tone: 'neutral',
        title: 'Organize today & carve out focus blocks',
        desc: 'Balance meetings and todos with realistic focus windows',
        prompt: 'Review my priorities for today and tomorrow, flag what is most likely to slip, and suggest two uninterrupted focus blocks.',
        directSend: true,
      },
      {
        id: 'ada-idea-note',
        shortLabel: 'Capture note',
        icon: 'mic',
        tone: 'neutral',
        title: 'Dump rough ideas into a clean structured note',
        desc: 'Paste messy thoughts and let Ada organize and file them',
        prompt: 'I have a rough idea about []. I will paste a few unstructured thoughts next — please organize them into a clean note:',
        slots: [
          { label: 'Topic', options: ['a new product flow', 'next quarter OKRs', 'a talk outline'] },
        ],
      },
      {
        id: 'ada-idea-profile',
        shortLabel: 'Know me',
        icon: 'user',
        tone: 'accent',
        title: 'Share how you work and communicate',
        desc: '3 quick questions so future replies match your style',
        prompt: 'Ask me 3 brief questions about my role, current top goals, and communication style to set up my long-term profile.',
        directSend: true,
      },
    ],
  },
  {
    id: 'setup',
    label: 'Connect & tune',
    subtitle: 'Expand tool access and teach lasting habits',
    items: [
      {
        id: 'ada-idea-connect',
        shortLabel: 'Connect tools',
        icon: 'plug',
        tone: 'accent',
        title: 'Connect Calendar, Email, or GitHub',
        desc: 'Let Ada check schedules, read threads, and track PRs',
        prompt: 'Show me which everyday tools I can connect right now and guide me through setup.',
        navigateHref: '/capabilities/connectors',
      },
      {
        id: 'ada-idea-habit',
        shortLabel: 'Teach habit',
        icon: 'sliders',
        tone: 'neutral',
        title: 'Teach Ada a lasting collaboration rule',
        desc: 'Customize report structure, timing, or response style',
        prompt: 'Remember this long-term preference: whenever I ask you to handle [], default to replying with [].',
        slots: [
          { label: 'Scenario', options: ['daily briefs', 'research comparisons', 'meeting notes'] },
          { label: 'Style', options: ['3 key takeaways first, details after', 'a single-screen concise summary', 'explicit recommended next steps'] },
        ],
      },
    ],
  },
];

const QUICK_COLLAR_IDS_COLD = [
  'ada-ob-profile',
  'ada-ob-brief',
  'ada-ob-workspace',
  'ada-idea-research',
] as const;

const QUICK_COLLAR_IDS_ACTIVE = [
  'ada-idea-research',
  'ada-idea-follow',
  'ada-idea-brief',
  'ada-idea-today',
] as const;

function getBaseCatalog(language: StoredLanguage): {
  onboarding: AssistantIdeaFloor;
  standard: readonly AssistantIdeaFloor[];
} {
  return language === 'zh'
    ? { onboarding: ZH_ONBOARDING_FLOOR, standard: ZH_STANDARD_FLOORS }
    : { onboarding: EN_ONBOARDING_FLOOR, standard: EN_STANDARD_FLOORS };
}

export function getAssistantIdeaFloors(
  language: StoredLanguage,
  isColdStart: boolean,
  searchQuery = '',
): AssistantIdeaFloor[] {
  const { onboarding, standard } = getBaseCatalog(language);
  const base = isColdStart ? [onboarding, ...standard] : [...standard];
  const query = searchQuery.trim().toLowerCase();
  if (!query) return base;

  return base
    .map((floor) => ({
      ...floor,
      items: floor.items.filter((item) =>
        item.title.toLowerCase().includes(query)
        || item.desc.toLowerCase().includes(query)
        || item.shortLabel.toLowerCase().includes(query)
        || item.prompt.toLowerCase().includes(query)
        || floor.label.toLowerCase().includes(query),
      ),
    }))
    .filter((floor) => floor.items.length > 0);
}

export function getQuickCollarIdeaItems(
  language: StoredLanguage,
  isColdStart: boolean,
): AssistantIdeaItem[] {
  const { onboarding, standard } = getBaseCatalog(language);
  const byId = new Map<string, AssistantIdeaItem>();
  for (const floor of [onboarding, ...standard]) {
    for (const item of floor.items) {
      byId.set(item.id, item);
    }
  }
  const ids = isColdStart ? QUICK_COLLAR_IDS_COLD : QUICK_COLLAR_IDS_ACTIVE;
  return ids.map((id) => byId.get(id)).filter((item): item is AssistantIdeaItem => Boolean(item));
}

export function getOnboardingHeroIdea(language: StoredLanguage): AssistantIdeaItem {
  const { onboarding } = getBaseCatalog(language);
  return onboarding.items[0];
}

export function findPromptSlots(text: string): PromptSlotMatch[] {
  const cjkSlots: PromptSlotMatch[] = [];
  const cjkRe = /「([^」]*)」/g;
  let match: RegExpExecArray | null;
  while ((match = cjkRe.exec(text)) !== null) {
    cjkSlots.push({
      start: match.index,
      end: match.index + match[0].length,
      inner: match[1],
      open: '「',
      close: '」',
    });
  }
  if (cjkSlots.length > 0) return cjkSlots;

  const bracketSlots: PromptSlotMatch[] = [];
  const bracketRe = /\[([^\]]*)\]/g;
  while ((match = bracketRe.exec(text)) !== null) {
    bracketSlots.push({
      start: match.index,
      end: match.index + match[0].length,
      inner: match[1],
      open: '[',
      close: ']',
    });
  }
  return bracketSlots;
}

export function initialSlotIndex(text: string): number {
  const matches = findPromptSlots(text);
  const emptyIdx = matches.findIndex((m) => m.inner.length === 0);
  return emptyIdx >= 0 ? emptyIdx : 0;
}

export function getSlotSelectionRange(
  text: string,
  slotIndex: number,
): { start: number; end: number } | null {
  const matches = findPromptSlots(text);
  const target = matches[slotIndex] ?? matches[0];
  if (!target) return null;
  const innerStart = target.start + target.open.length;
  const innerEnd = target.end - target.close.length;
  return {
    start: innerStart,
    end: target.inner.length > 0 ? innerEnd : innerStart,
  };
}

export function replaceSlotAt(
  text: string,
  slotIndex: number,
  value: string,
): { nextText: string; caretOffset: number } | null {
  const matches = findPromptSlots(text);
  const target = matches[slotIndex] ?? matches[0];
  if (!target) return null;
  const replacement = `${target.open}${value}${target.close}`;
  const nextText = text.slice(0, target.start) + replacement + text.slice(target.end);
  return {
    nextText,
    caretOffset: target.start + replacement.length,
  };
}

export function nextSlotIndex(
  currentIndex: number,
  totalSlots: number,
  direction: 1 | -1 = 1,
): number {
  if (totalSlots <= 1) return 0;
  return (currentIndex + direction + totalSlots) % totalSlots;
}

export function resolveActiveSlotSession(
  session: ActiveIdeaSlotSession | null,
  draftText: string,
): ActiveIdeaSlotSession | null {
  if (!session?.item.slots?.length) return null;
  const matches = findPromptSlots(draftText);
  if (matches.length === 0) return null;
  const maxIndex = Math.min(session.item.slots.length, matches.length) - 1;
  return {
    item: session.item,
    slotIndex: Math.max(0, Math.min(session.slotIndex, maxIndex)),
  };
}

export function splitPromptTokens(
  prompt: string,
  language: StoredLanguage,
): PromptTokenPart[] {
  const matches = findPromptSlots(prompt);
  if (matches.length === 0) {
    return [{ text: prompt, isSlot: false }];
  }

  const parts: PromptTokenPart[] = [];
  let cursor = 0;
  const emptyPlaceholder = language === 'zh' ? '「待填入」' : '[fill in]';

  for (const match of matches) {
    if (match.start > cursor) {
      parts.push({ text: prompt.slice(cursor, match.start), isSlot: false });
    }
    const isEmpty = match.inner.length === 0;
    parts.push({
      text: isEmpty ? emptyPlaceholder : `${match.open}${match.inner}${match.close}`,
      isSlot: true,
      isEmpty,
    });
    cursor = match.end;
  }

  if (cursor < prompt.length) {
    parts.push({ text: prompt.slice(cursor), isSlot: false });
  }
  return parts;
}

export function isMacDesktopPlatform(): boolean {
  if (typeof window !== 'undefined' && window.electronAPI?.platform) {
    return window.electronAPI.platform === 'darwin';
  }
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function assistantIdeasShortcutLabel(): string {
  return isMacDesktopPlatform() ? '⌘J' : 'Ctrl+J';
}

export function isAssistantIdeasShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'repeat' | 'shiftKey'>,
): boolean {
  if (event.repeat || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'j') {
    return false;
  }
  return isMacDesktopPlatform()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}
