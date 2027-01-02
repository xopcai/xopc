import type { AutomationIdeaCategory } from '@xopcai/gateway-contract';

import type { AutomationIdeaCatalogEntry, AutomationIdeaLocale } from './types.js';

interface BilingualIdeaTemplate {
  id: string;
  intentKey: string;
  category: AutomationIdeaCategory;
  icon: AutomationIdeaCatalogEntry['icon'];
  scope: AutomationIdeaCatalogEntry['scope'];
  activationMode: AutomationIdeaCatalogEntry['activationMode'];
  requiredCapabilities: string[];
  audienceTags: string[];
  dedupKeywords: string[];
  priority: number;
  zh: {
    title: string;
    summary: string;
    cadenceLabel: string;
    prompt: string;
    draft?: AutomationIdeaCatalogEntry['draft'];
  };
  en: {
    title: string;
    summary: string;
    cadenceLabel: string;
    prompt: string;
    draft?: AutomationIdeaCatalogEntry['draft'];
  };
}

export const CATEGORY_LABELS: Record<AutomationIdeaCategory, { zh: string; en: string }> = {
  daily: { zh: '每日节奏', en: 'Daily Rhythm' },
  project: { zh: '项目研发', en: 'Projects' },
  review: { zh: '复盘总结', en: 'Reviews' },
  tracking: { zh: '信息追踪', en: 'Monitoring' },
  learning: { zh: '阅读与笔记', en: 'Reading & Notes' },
  personal: { zh: '提醒与个人', en: 'Personal' },
};

export const CAPABILITY_META: Record<string, { zh: string; en: string; setupHref?: string }> = {
  calendar: { zh: '日历', en: 'Calendar', setupHref: '/settings/connectors' },
  mail: { zh: '邮箱', en: 'Mail', setupHref: '/settings/connectors' },
  github: { zh: 'GitHub', en: 'GitHub', setupHref: '/settings/connectors' },
  communication: { zh: '协作工具', en: 'Workspace Chat', setupHref: '/settings/connectors' },
  web_search: { zh: '联网搜索', en: 'Web Search', setupHref: '/settings/search' },
  browser: { zh: '浏览器', en: 'Browser', setupHref: '/settings/browser' },
  notes: { zh: '笔记', en: 'Notes' },
  projects: { zh: '项目', en: 'Projects' },
};

const BUILTIN_TEMPLATES: readonly BilingualIdeaTemplate[] = [
  {
    id: 'builtin:morning-briefing',
    intentKey: 'morning_briefing',
    category: 'daily',
    icon: 'sun',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['all', 'personal', 'product', 'engineering', 'founder'],
    dedupKeywords: [
      '晨间', '每日待办', '今日到期', '逾期任务', '当天简报', '早上',
      'morning briefing', 'daily briefing', 'due and overdue', 'morning tasks',
    ],
    priority: 95,
    zh: {
      title: '晨间任务与日程简报',
      summary: '每天整理当天到期、逾期任务和重点安排，提炼 3 件最值得先推进的事。',
      cadenceLabel: '每天 08:30',
      prompt: '每天早上 8:30 梳理今天到期和逾期的任务，列出 3 件最需要推进的重点。',
      draft: {
        name: '晨间任务与日程简报',
        description: '只读梳理当天到期与逾期任务，给出今日 3 件重点。',
        cron: '30 8 * * *',
        cadenceLabel: '每天 08:30',
        instruction: '每天早上 08:30 只读梳理当前已授权、可访问的任务、待办与日程来源。汇总当天到期和此前逾期的未完成任务，按优先级提炼今天最需要推进的 3 件重点与下一步建议。',
      },
    },
    en: {
      title: 'Morning tasks & schedule briefing',
      summary: 'Start each morning with due and overdue tasks plus your top 3 priorities.',
      cadenceLabel: 'Daily 08:30',
      prompt: 'Each morning at 8:30 AM, summarize my due and overdue tasks and list the top 3 priorities.',
      draft: {
        name: 'Morning tasks & schedule briefing',
        description: 'Read-only daily summary of due/overdue tasks and top 3 priorities.',
        cron: '30 8 * * *',
        cadenceLabel: 'Daily 08:30',
        instruction: 'Every morning at 08:30, review accessible tasks, todos, and calendar items in read-only mode. Summarize today’s due and overdue items and highlight the top 3 priorities to tackle first.',
      },
    },
  },
  {
    id: 'builtin:weekly-project-review',
    intentKey: 'weekly_project_review',
    category: 'review',
    icon: 'list',
    scope: 'both',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['engineering', 'product', 'founder', 'operations'],
    dedupKeywords: [
      '每周项目复盘', '周报', '每周工作回顾', '周五',
      'weekly project review', 'weekly review', 'friday',
    ],
    priority: 90,
    zh: {
      title: '每周项目复盘周报',
      summary: '周五下班前汇总本周成果、未解决风险，并整理下周重点方向。',
      cadenceLabel: '每周五 17:00',
      prompt: '每周五下午 5 点，总结本周{{projectScopeZh}}进展、未解决风险和下周建议。',
      draft: {
        name: '每周项目复盘周报',
        description: '每周五自动梳理本周成果、遗留风险与下周建议。',
        cron: '0 17 * * 5',
        cadenceLabel: '每周五 17:00',
        instruction: '每周五下午 17:00 只读回顾本周完成的任务与{{projectScopeZh}}进展，归纳尚未解决的阻塞和风险，给出下周最值得投入的 3 个重点方向。',
      },
    },
    en: {
      title: 'Weekly project review',
      summary: 'Wrap up each Friday with completed progress, open risks, and next week’s focus.',
      cadenceLabel: 'Fridays 17:00',
      prompt: 'Every Friday at 5:00 PM, summarize this week’s {{projectScopeEn}} progress, open risks, and priorities for next week.',
      draft: {
        name: 'Weekly project review',
        description: 'Friday summary of progress, open risks, and next-week priorities.',
        cron: '0 17 * * 5',
        cadenceLabel: 'Fridays 17:00',
        instruction: 'Every Friday at 17:00, review completed tasks and {{projectScopeEn}} progress in read-only mode. Summarize achievements, unresolved blockers or risks, and recommend the top 3 priorities for next week.',
      },
    },
  },
  {
    id: 'builtin:weekend-reading',
    intentKey: 'weekend_reading',
    category: 'learning',
    icon: 'book',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['all', 'research', 'writing', 'product', 'engineering'],
    dedupKeywords: [
      '周末深度读物', '深度读物', '推荐文章', '深读',
      'weekend deep-reading', 'weekend reading', 'deep reading',
    ],
    priority: 82,
    zh: {
      title: '寻找周末深度读物',
      summary: '结合你最近的笔记和关注主题，在周六精选 3 篇值得深读的内容。',
      cadenceLabel: '每周六 10:00',
      prompt: '每周六上午 10 点，结合我最近的笔记推荐 3 篇值得深读的文章。',
      draft: {
        name: '寻找周末深度读物',
        description: '基于近期笔记主题，每周末推荐 3 篇深度读物。',
        cron: '0 10 * * 6',
        cadenceLabel: '每周六 10:00',
        instruction: '每周六上午 10:00 结合我最近一周的笔记和关注主题，筛选并推荐 3 篇高质量的深度阅读材料，每篇附简明推荐理由与核心问题。',
      },
    },
    en: {
      title: 'Weekend deep-reading picks',
      summary: 'Every Saturday, pick 3 thoughtful reads tailored to your recent notes and interests.',
      cadenceLabel: 'Saturdays 10:00',
      prompt: 'Every Saturday at 10:00 AM, recommend 3 deep-reading articles based on my recent notes.',
      draft: {
        name: 'Weekend deep-reading picks',
        description: 'Saturday curated reading recommendations based on recent notes.',
        cron: '0 10 * * 6',
        cadenceLabel: 'Saturdays 10:00',
        instruction: 'Every Saturday at 10:00, review themes from my recent notes and recommend 3 high-signal long-form reads with brief takeaways and why each matters now.',
      },
    },
  },
  {
    id: 'builtin:evening-wrap-up',
    intentKey: 'evening_plan',
    category: 'daily',
    icon: 'clock',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['all', 'personal', 'product', 'founder'],
    dedupKeywords: [
      '明日工作计划', '晚间复盘', '下班前', '明日清单',
      'plan tomorrow', 'evening wrap', 'end of each workday',
    ],
    priority: 84,
    zh: {
      title: '晚间复盘与明日三件事',
      summary: '工作日傍晚盘点未完成事项，顺延收尾并列出明天最重要的 3 件事。',
      cadenceLabel: '工作日 18:30',
      prompt: '每个工作日晚上 18:30 帮我回顾今天的任务完成情况，把未完成项整理并建议明天最重要的三件事。',
      draft: {
        name: '晚间复盘与明日三件事',
        description: '工作日傍晚盘点今日完成情况并规划明日重点。',
        cron: '30 18 * * 1-5',
        cadenceLabel: '工作日 18:30',
        instruction: '每个工作日 18:30 只读回顾当天已完成和尚未收尾的任务，整理需要顺延到明天的事项，并提出明天最优先推进的 3 件事。',
      },
    },
    en: {
      title: 'Evening wrap-up & tomorrow’s top 3',
      summary: 'Wrap up loose ends each weekday evening and choose tomorrow’s top three priorities.',
      cadenceLabel: 'Weekdays 18:30',
      prompt: 'Every weekday at 6:30 PM, review today’s unfinished tasks and propose tomorrow’s top three priorities.',
      draft: {
        name: 'Evening wrap-up & tomorrow’s top 3',
        description: 'Weekday evening review of completed work and tomorrow’s priorities.',
        cron: '30 18 * * 1-5',
        cadenceLabel: 'Weekdays 18:30',
        instruction: 'Every weekday at 18:30, review today’s completed and open tasks in read-only mode, summarize carry-overs, and suggest tomorrow’s top 3 priorities.',
      },
    },
  },
  {
    id: 'builtin:project-checkin',
    intentKey: 'project_checkin',
    category: 'project',
    icon: 'folder',
    scope: 'both',
    activationMode: 'quick_create',
    requiredCapabilities: ['projects'],
    audienceTags: ['engineering', 'product', 'founder', 'operations'],
    dedupKeywords: [
      '项目进展跟进', '项目进度', '临期任务', '阻塞',
      'project check-in', 'project progress', 'blockers',
    ],
    priority: 88,
    zh: {
      title: '项目进展与阻塞跟进',
      summary: '定期检查{{projectScopeZh}}进度，找出临期任务、卡点和待你拍板的事项。',
      cadenceLabel: '每周二、四 09:30',
      prompt: '每周二和周四早上 9:30 检查{{projectScopeZh}}的进度，整理临期、阻塞和需要我决策的事项。',
      draft: {
        name: '项目进展与阻塞跟进',
        description: '定期巡检项目中的临期任务、风险阻塞与待决策事项。',
        cron: '30 9 * * 2,4',
        cadenceLabel: '每周二、四 09:30',
        instruction: '每周二、周四上午 09:30 只读检查{{projectScopeZh}}当前任务和近期动态，列出临近截止、存在阻塞或需要我明确决策的事项，并给出建议动作。',
      },
    },
    en: {
      title: 'Project progress & blocker check-in',
      summary: 'Regularly scan {{projectScopeEn}} for upcoming deadlines, blockers, and decisions needed.',
      cadenceLabel: 'Tue & Thu 09:30',
      prompt: 'Every Tuesday and Thursday at 9:30 AM, review {{projectScopeEn}} for delays, blockers, and decisions I need to make.',
      draft: {
        name: 'Project progress & blocker check-in',
        description: 'Twice-weekly check for due tasks, blockers, and open decisions.',
        cron: '30 9 * * 2,4',
        cadenceLabel: 'Tue & Thu 09:30',
        instruction: 'Every Tuesday and Thursday at 09:30, inspect {{projectScopeEn}} tasks and updates in read-only mode. Flag upcoming deadlines, blockers, and decisions awaiting my input.',
      },
    },
  },
  {
    id: 'builtin:notes-roundup',
    intentKey: 'notes_roundup',
    category: 'learning',
    icon: 'sparkles',
    scope: 'both',
    activationMode: 'quick_create',
    requiredCapabilities: ['notes'],
    audienceTags: ['all', 'research', 'writing', 'product'],
    dedupKeywords: [
      '笔记整理', '新增资料', '新增笔记', '回顾笔记',
      'notes roundup', 'recent notes', 'new materials',
    ],
    priority: 80,
    zh: {
      title: '每周笔记与灵感整理',
      summary: '把最近一周新收集的笔记按主题归类，提炼值得继续推进的线索。',
      cadenceLabel: '每周一 10:00',
      prompt: '每周一上午 10 点，回顾我最近新增的{{projectScopeZh}}笔记与资料，按主题整理并找出值得继续推进的想法。',
      draft: {
        name: '每周笔记与灵感整理',
        description: '每周一按主题归类近期新增笔记，提炼可落地线索。',
        cron: '0 10 * * 1',
        cadenceLabel: '每周一 10:00',
        instruction: '每周一上午 10:00 只读回顾过去 7 天新增或更新的{{projectScopeZh}}笔记，按主题聚合并提炼 3 条值得继续跟进或转为任务的线索。',
      },
    },
    en: {
      title: 'Weekly notes & ideas roundup',
      summary: 'Group recently captured notes by theme each Monday and surface actionable leads.',
      cadenceLabel: 'Mondays 10:00',
      prompt: 'Every Monday at 10:00 AM, group my recent {{projectScopeEn}} notes by topic and suggest ideas worth pursuing.',
      draft: {
        name: 'Weekly notes & ideas roundup',
        description: 'Monday digest grouping recent notes into themes and next steps.',
        cron: '0 10 * * 1',
        cadenceLabel: 'Mondays 10:00',
        instruction: 'Every Monday at 10:00, review {{projectScopeEn}} notes created or updated in the past 7 days in read-only mode. Cluster them by theme and highlight up to 3 ideas worth acting on.',
      },
    },
  },
  {
    id: 'builtin:overdue-triage',
    intentKey: 'overdue_triage',
    category: 'daily',
    icon: 'shield',
    scope: 'both',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['all', 'operations', 'product', 'engineering'],
    dedupKeywords: [
      '逾期任务检查', '搁置', '清理逾期', '逾期巡检',
      'overdue task check', 'overdue triage', 'neglected tasks',
    ],
    priority: 79,
    zh: {
      title: '逾期任务清理与重启',
      summary: '每周三盘点被搁置的逾期事项，区分该立刻做、顺延还是果断取消。',
      cadenceLabel: '每周三 10:00',
      prompt: '每周三上午 10 点检查逾期任务，按紧迫程度整理，并给出推进、顺延或取消建议。',
      draft: {
        name: '逾期任务清理与重启',
        description: '每周三按紧迫程度盘点逾期任务并给出处理建议。',
        cron: '0 10 * * 3',
        cadenceLabel: '每周三 10:00',
        instruction: '每周三上午 10:00 只读检查所有逾期未完成任务，按影响程度分级，并逐条给出“立即推进 / 重新排期 / 建议关闭”的精简建议。',
      },
    },
    en: {
      title: 'Overdue task triage',
      summary: 'Mid-week review of stalled tasks with clear advice on what to finish, reschedule, or drop.',
      cadenceLabel: 'Wednesdays 10:00',
      prompt: 'Every Wednesday at 10:00 AM, review my overdue tasks by urgency and suggest what to finish, reschedule, or drop.',
      draft: {
        name: 'Overdue task triage',
        description: 'Mid-week triage of overdue tasks with next-step recommendations.',
        cron: '0 10 * * 3',
        cadenceLabel: 'Wednesdays 10:00',
        instruction: 'Every Wednesday at 10:00, review overdue tasks in read-only mode, rank them by impact, and recommend for each whether to act now, reschedule, or close.',
      },
    },
  },
  {
    id: 'builtin:automation-health-check',
    intentKey: 'automation_health',
    category: 'review',
    icon: 'shield',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['engineering', 'operations', 'founder'],
    dedupKeywords: [
      '自动化异常巡检', '失败或超时', '定时任务健康',
      'automation health', 'failed automations',
    ],
    priority: 72,
    zh: {
      title: '自动化运行健康巡检',
      summary: '每周检查最近失败或超时的定时任务，汇总原因与修复建议。',
      cadenceLabel: '每周一 09:30',
      prompt: '每周一上午 9:30 检查最近失败或超时的自动化任务，汇总原因并给出修复建议。',
      draft: {
        name: '自动化运行健康巡检',
        description: '每周一检查近期自动化异常与超时记录。',
        cron: '30 9 * * 1',
        cadenceLabel: '每周一 09:30',
        instruction: '每周一上午 09:30 只读检查过去 7 天的自动化运行历史，识别失败、超时或连续出错的任务，归纳根因与可执行修复建议。',
      },
    },
    en: {
      title: 'Automation health check',
      summary: 'Weekly check of failed or timed-out automations with root causes and fix suggestions.',
      cadenceLabel: 'Mondays 09:30',
      prompt: 'Every Monday at 9:30 AM, check recently failed or timed-out automations and summarize causes and fixes.',
      draft: {
        name: 'Automation health check',
        description: 'Weekly review of automation failures and timeouts.',
        cron: '30 9 * * 1',
        cadenceLabel: 'Mondays 09:30',
        instruction: 'Every Monday at 09:30, inspect automation runs from the past 7 days in read-only mode. Summarize any failed, timed-out, or repeatedly erroring automations with likely causes and recommended fixes.',
      },
    },
  },
  {
    id: 'builtin:industry-radar',
    intentKey: 'industry_radar',
    category: 'tracking',
    icon: 'radar',
    scope: 'workspace',
    activationMode: 'chat_setup',
    requiredCapabilities: ['web_search'],
    audienceTags: ['product', 'founder', 'research', 'marketing', 'engineering'],
    dedupKeywords: [
      '行业动态', '竞品动态', '关键词追踪', '热点简报',
      'industry radar', 'competitor watch', 'topic watch', 'news digest',
    ],
    priority: 77,
    zh: {
      title: '行业与竞品动态雷达',
      summary: '定期追踪你关心的技术、产品或竞品关键词，过滤噪音只留关键变化。',
      cadenceLabel: '每周一、四',
      prompt: '我想设一个行业与竞品动态雷达，定期搜索并整理关键变化。请先问我想追踪哪些主题或关键词，以及推送频率。',
    },
    en: {
      title: 'Industry & competitor radar',
      summary: 'Track topics, competitors, or releases you care about and filter down to real changes.',
      cadenceLabel: 'Mon & Thu',
      prompt: 'Set up a recurring industry and competitor radar for me. First ask which topics or competitors to watch and how often to run.',
    },
  },
  {
    id: 'builtin:important-reminder',
    intentKey: 'custom_reminder',
    category: 'personal',
    icon: 'bell',
    scope: 'workspace',
    activationMode: 'chat_setup',
    requiredCapabilities: [],
    audienceTags: ['all', 'personal'],
    dedupKeywords: [
      '重要事项提醒', '一次性提醒', '重复提醒',
      'timely reminder', 'important reminder',
    ],
    priority: 70,
    zh: {
      title: '重要事项定时提醒',
      summary: '把容易忘记的续费、账单、跟进或生活习惯交给定时提醒。',
      cadenceLabel: '单次 / 重复',
      prompt: '我想安排一个重要事项提醒。请先问我需要提醒什么、什么时候提醒，以及是否需要重复。',
    },
    en: {
      title: 'Important reminder',
      summary: 'Hand off renewals, bills, follow-ups, or habits to a one-time or recurring reminder.',
      cadenceLabel: 'Once / Repeat',
      prompt: 'Help me schedule an important reminder. First ask what to remember, when to remind me, and whether it should repeat.',
    },
  },
  {
    id: 'builtin:monthly-reflection',
    intentKey: 'monthly_reflection',
    category: 'review',
    icon: 'calendar',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: [],
    audienceTags: ['all', 'founder', 'product', 'personal'],
    dedupKeywords: [
      '月度复盘', '月底回顾', '每月回顾',
      'monthly reflection', 'end of each month',
    ],
    priority: 68,
    zh: {
      title: '月度成果与方向复盘',
      summary: '月底拉远视角看全局，总结关键里程碑、反复出现的问题和下月重点。',
      cadenceLabel: '每月 28 日 18:00',
      prompt: '每月月底帮我回顾项目和任务的进展，总结成果、反复出现的问题和下个月的重点。',
      draft: {
        name: '月度成果与方向复盘',
        description: '每月底总结本月成果、反复出现的问题与下月重点。',
        cron: '0 18 28 * *',
        cadenceLabel: '每月 28 日 18:00',
        instruction: '每月 28 日 18:00 只读回顾本月完成的项目、任务与关键笔记，归纳本月主要成果、反复出现的瓶颈以及下个月最值得坚持的 3 个目标。',
      },
    },
    en: {
      title: 'Monthly reflection',
      summary: 'Step back at month-end to spot wins, recurring bottlenecks, and next month’s focus.',
      cadenceLabel: '28th monthly 18:00',
      prompt: 'At the end of each month, review my projects and tasks to summarize achievements, recurring problems, and next month’s priorities.',
      draft: {
        name: 'Monthly reflection',
        description: 'End-of-month review of achievements, patterns, and next-month goals.',
        cron: '0 18 28 * *',
        cadenceLabel: '28th monthly 18:00',
        instruction: 'On the 28th of each month at 18:00, review completed projects, tasks, and key notes in read-only mode. Summarize achievements, recurring friction points, and 3 goals for next month.',
      },
    },
  },
  {
    id: 'builtin:github-pr-digest',
    intentKey: 'github_pr_digest',
    category: 'project',
    icon: 'code',
    scope: 'both',
    activationMode: 'quick_create',
    requiredCapabilities: ['github'],
    audienceTags: ['engineering'],
    dedupKeywords: [
      'github', 'pr 摘要', '代码变更', '拉取请求', '提交摘要',
      'pull request', 'pr digest', 'code changes',
    ],
    priority: 86,
    zh: {
      title: '每日 GitHub PR 与提交摘要',
      summary: '工作日早上汇总待审 PR、失败 CI 和核心仓库变更，少翻通知。',
      cadenceLabel: '工作日 09:30',
      prompt: '每个工作日早上 9:30 汇总我关注的 GitHub 仓库中待评审 PR、CI 异常和重要代码变更。',
      draft: {
        name: '每日 GitHub PR 与提交摘要',
        description: '工作日早上汇总待审 PR、失败检查与重要提交。',
        cron: '30 9 * * 1-5',
        cadenceLabel: '工作日 09:30',
        instruction: '每个工作日 09:30 只读检查已授权的 GitHub 仓库，汇总等待我评审的 PR、构建/测试失败项以及过去 24 小时的重要合入变更。',
      },
    },
    en: {
      title: 'Daily GitHub PR & commit digest',
      summary: 'Weekday morning summary of PRs awaiting review, failing checks, and key merges.',
      cadenceLabel: 'Weekdays 09:30',
      prompt: 'Every weekday at 9:30 AM, summarize open PRs needing my review, failing CI checks, and notable commits from my GitHub repos.',
      draft: {
        name: 'Daily GitHub PR & commit digest',
        description: 'Weekday summary of PRs to review, failing CI, and key merges.',
        cron: '30 9 * * 1-5',
        cadenceLabel: 'Weekdays 09:30',
        instruction: 'Every weekday at 09:30, inspect authorized GitHub repositories in read-only mode. Summarize PRs awaiting my review, failing CI runs, and notable merged changes from the last 24 hours.',
      },
    },
  },
  {
    id: 'builtin:meeting-prep-brief',
    intentKey: 'meeting_prep',
    category: 'daily',
    icon: 'calendar',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: ['calendar'],
    audienceTags: ['product', 'founder', 'sales', 'operations', 'engineering'],
    dedupKeywords: [
      '会议简报', '会前准备', '今日会议', '日程背景',
      'meeting prep', 'meeting brief', 'today’s meetings',
    ],
    priority: 85,
    zh: {
      title: '今日会议背景与要点准备',
      summary: '每天开会前梳理当天重要日程、参会上下文与历史待办，开会不慌。',
      cadenceLabel: '工作日 08:45',
      prompt: '每个工作日早上 8:45 整理今天的重要会议日程，结合相关项目和历史笔记生成简明会前要点。',
      draft: {
        name: '今日会议背景与要点准备',
        description: '工作日早上整理当日会议背景与待沟通要点。',
        cron: '45 8 * * 1-5',
        cadenceLabel: '工作日 08:45',
        instruction: '每个工作日 08:45 只读检查当天已授权日历中的重要会议，结合相关项目任务与最近笔记，为每场会议提炼背景摘要和 2-3 个待确认要点。',
      },
    },
    en: {
      title: 'Daily meeting prep brief',
      summary: 'Morning briefing on today’s key meetings with project context and talking points.',
      cadenceLabel: 'Weekdays 08:45',
      prompt: 'Every weekday at 8:45 AM, summarize today’s key calendar meetings with relevant project context and talking points.',
      draft: {
        name: 'Daily meeting prep brief',
        description: 'Weekday morning prep notes for upcoming meetings.',
        cron: '45 8 * * 1-5',
        cadenceLabel: 'Weekdays 08:45',
        instruction: 'Every weekday at 08:45, inspect authorized calendar events for today in read-only mode. Pair each key meeting with relevant project context and 2-3 talking points.',
      },
    },
  },
  {
    id: 'builtin:unread-mail-digest',
    intentKey: 'unread_mail_digest',
    category: 'tracking',
    icon: 'mail',
    scope: 'workspace',
    activationMode: 'quick_create',
    requiredCapabilities: ['mail'],
    audienceTags: ['founder', 'sales', 'operations', 'product'],
    dedupKeywords: [
      '重要邮件', '未读邮件', '邮件汇总', '收件箱摘要',
      'unread mail', 'email digest', 'inbox summary',
    ],
    priority: 81,
    zh: {
      title: '重要未读邮件每日汇总',
      summary: '每天下班前筛选需要回复的关键邮件，自动过滤营销与低优先级通知。',
      cadenceLabel: '工作日 17:30',
      prompt: '每个工作日 17:30 帮我检查未读邮件，筛选真正需要我回复的重要事项并整理要点。',
      draft: {
        name: '重要未读邮件每日汇总',
        description: '工作日傍晚筛选需要回复的关键未读邮件。',
        cron: '30 17 * * 1-5',
        cadenceLabel: '工作日 17:30',
        instruction: '每个工作日 17:30 只读检查已授权邮箱中的未读邮件，过滤促销和自动通知，汇总需要我回复或跟进的关键邮件并建议回复重点。',
      },
    },
    en: {
      title: 'Important unread email digest',
      summary: 'End-of-day digest of emails that actually need your reply, skipping noise.',
      cadenceLabel: 'Weekdays 17:30',
      prompt: 'Every weekday at 5:30 PM, review unread emails and summarize the important ones that need my reply.',
      draft: {
        name: 'Important unread email digest',
        description: 'Weekday digest of high-priority unread emails.',
        cron: '30 17 * * 1-5',
        cadenceLabel: 'Weekdays 17:30',
        instruction: 'Every weekday at 17:30, inspect authorized unread emails in read-only mode. Filter out newsletters and automated noise, highlight messages needing a response, and suggest brief next actions.',
      },
    },
  },
];

export function listBuiltinAutomationIdeaEntries(locale: AutomationIdeaLocale): AutomationIdeaCatalogEntry[] {
  return BUILTIN_TEMPLATES.map((template) => {
    const localized = locale === 'zh' ? template.zh : template.en;
    return {
      id: template.id,
      intentKey: template.intentKey,
      source: 'builtin',
      category: template.category,
      icon: template.icon,
      scope: template.scope,
      title: localized.title,
      summary: localized.summary,
      cadenceLabel: localized.cadenceLabel,
      prompt: localized.prompt,
      activationMode: template.activationMode,
      ...(localized.draft ? { draft: { ...localized.draft } } : {}),
      requiredCapabilities: [...template.requiredCapabilities],
      audienceTags: [...template.audienceTags],
      dedupKeywords: [...template.dedupKeywords],
      priority: template.priority,
    };
  });
}
