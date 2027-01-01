export type AssistantIdeaTone = 'accent' | 'neutral' | 'warning' | 'success';

export interface AssistantIdeaSlot {
  label: string;
  options: string[];
}

export interface AssistantIdeaItem {
  id: string;
  shortLabel: string;
  iconKind: string;
  tone: AssistantIdeaTone;
  title: string;
  subtitle: string;
  prompt: string;
  slots: AssistantIdeaSlot[];
  featured: boolean;
  directSend: boolean;
  navigateHref: string;
}

export interface AssistantIdeaFloor {
  id: string;
  label: string;
  subtitle: string;
  items: AssistantIdeaItem[];
}

export interface AssistantIdeaSlotSession {
  item: AssistantIdeaItem;
  slotIndex: number;
}

export interface PendingAssistantIdeaAction {
  kind: 'prefill' | 'directSend' | 'navigate';
  item?: AssistantIdeaItem;
  href?: string;
}

export interface AssistantIdeaRange {
  start: number;
  end: number;
}

export interface AssistantIdeaPromptSegment {
  text: string;
  isSlot: boolean;
}

export interface AssistantIdeaSlotReplacement {
  text: string;
  nextSlotIndex: number;
  caretOffset: number;
}

export function isAssistantIdeaChinese(language: string): boolean {
  return language.trim().toLowerCase().startsWith('zh');
}

export function assistantIdeaHeroColdStart(isZh: boolean): AssistantIdeaItem {
  if (isZh) {
    return {
      id: 'ada-idea-profile',
      shortLabel: '认识我',
      iconKind: 'user',
      tone: 'accent',
      title: '1 分钟让我认识你',
      subtitle: '3 个轻问题建立个人记忆，后续协作更懂你',
      prompt: '先通过 3 个简短问题了解我的工作角色、当前重点目标和沟通偏好，帮我建立长期记忆画像。',
      slots: [],
      featured: false,
      directSend: true,
      navigateHref: '',
    };
  }
  return {
    id: 'ada-idea-profile',
    shortLabel: 'Know me',
    iconKind: 'user',
    tone: 'accent',
    title: 'Get to know me in 1 minute',
    subtitle: '3 brief questions to build your long-term memory profile',
    prompt: 'Ask me 3 brief questions about my role, current priorities, and collaboration preferences to build my long-term memory profile.',
    slots: [],
    featured: false,
    directSend: true,
    navigateHref: '',
  };
}

function onboardingFloor(isZh: boolean): AssistantIdeaFloor {
  const hero = assistantIdeaHeroColdStart(isZh);
  const onboardingProfile: AssistantIdeaItem = {
    id: 'ada-ob-profile',
    shortLabel: hero.shortLabel,
    iconKind: hero.iconKind,
    tone: hero.tone,
    title: hero.title,
    subtitle: hero.subtitle,
    prompt: hero.prompt,
    slots: hero.slots,
    featured: hero.featured,
    directSend: hero.directSend,
    navigateHref: hero.navigateHref,
  };
  if (isZh) {
    return {
      id: 'onboarding',
      label: '快速上手',
      subtitle: '3 步让 Ada 更懂你',
      items: [
        onboardingProfile,
        {
          id: 'ada-ob-brief',
          shortLabel: '开启早报',
          iconKind: 'clock',
          tone: 'accent',
          title: '开启每日早报推送',
          subtitle: '每天准点唤醒，整理热点与待办发到手机',
          prompt: '帮我设一个自动化：每天「早上 8:30」，整理「AI 行业动态与我的待办」并推送早报给我。',
          slots: [
            { label: '时间', options: ['早上 8:30', '早上 9:00', '中午 12:30', '每周一早 9:00'] },
            { label: '内容', options: ['AI 行业动态与我的待办', '今日日程与重点提醒', 'GitHub 与项目进展'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
        {
          id: 'ada-ob-connect',
          shortLabel: '连常用工具',
          iconKind: 'plug',
          tone: 'neutral',
          title: '连接日历 / 邮件 / GitHub',
          subtitle: '一键 OAuth 授权后，Ada 能主动发现风险与线索',
          prompt: '帮我看看有哪些常用工具（如日历、Gmail、GitHub）可以直接一键连接，并带我完成首次配置。',
          slots: [],
          featured: false,
          directSend: false,
          navigateHref: '/capabilities/connections',
        },
      ],
    };
  }
  return {
    id: 'onboarding',
    label: 'Quick Start',
    subtitle: '3 steps to personalize Ada',
    items: [
      onboardingProfile,
      {
        id: 'ada-ob-brief',
        shortLabel: 'Daily brief',
        iconKind: 'clock',
        tone: 'accent',
        title: 'Turn on a daily morning brief',
        subtitle: 'Wakes on schedule and pushes a concise digest to your phone',
        prompt: 'Set up an automation for me: every "day at 8:30 AM", summarize "AI news and my priorities" and push a brief to me.',
        slots: [
          { label: 'time', options: ['day at 8:30 AM', 'day at 9:00 AM', 'weekday at 8:30 AM'] },
          { label: 'topic', options: ['AI news and my priorities', "today's schedule and tasks", 'GitHub & project updates'] },
        ],
        featured: false,
        directSend: false,
        navigateHref: '',
      },
      {
        id: 'ada-ob-connect',
        shortLabel: 'Connect apps',
        iconKind: 'plug',
        tone: 'neutral',
        title: 'Connect Calendar, Email or GitHub',
        subtitle: 'Authorize in one click so Ada can surface timely updates',
        prompt: 'Show me which everyday tools like Calendar, Gmail, or GitHub I can connect and guide me through setup.',
        slots: [],
        featured: false,
        directSend: false,
        navigateHref: '/capabilities/connections',
      },
    ],
  };
}

function standardFloors(isZh: boolean): AssistantIdeaFloor[] {
  if (isZh) {
    return [
      {
        id: 'delegate',
        label: '交办任务',
        subtitle: '派给后台执行并交付成果',
        items: [
          {
            id: 'ada-idea-research',
            shortLabel: '派个调研',
            iconKind: 'search',
            tone: 'accent',
            title: '调研一个主题并整理成对比清单',
            subtitle: '联网深挖要点，自动沉淀为结构化笔记',
            prompt: '帮我完成一件事：深度调研「」，整理一份包含核心差异与结论的对比清单并保存为笔记。',
            slots: [
              { label: '主题', options: ['移动端 AI 助手交互范式', '主流代码 Agent 对比', '个人知识库工具选型'] },
            ],
            featured: true,
            directSend: false,
            navigateHref: '',
          },
          {
            id: 'ada-idea-plan',
            shortLabel: '拆解方案',
            iconKind: 'checklist',
            tone: 'neutral',
            title: '把模糊目标拆成可执行行动方案',
            subtitle: '理清里程碑、优先级与今天就能开始的第 1 步',
            prompt: '帮我完成一件事：把「」这个目标拆解成 3 个阶段的可执行方案，并给出今天就能开始的第 1 步。',
            slots: [
              { label: '目标', options: ['两周内上线移动端新引导', '准备下周产品评审会', '建立个人周复盘习惯'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
          {
            id: 'ada-idea-summary',
            shortLabel: '整理纪要',
            iconKind: 'doc',
            tone: 'neutral',
            title: '把长文或零散记录整理成结构化结论',
            subtitle: '提炼决策、待办责任人与下一步行动',
            prompt: '帮我把接下来发给你的「」整理成结构化纪要，单独列出核心结论和待办清单。',
            slots: [
              { label: '材料类型', options: ['会议录音/草稿', '竞品调研链接', '群聊讨论记录'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
        ],
      },
      {
        id: 'follow',
        label: '替我盯着',
        subtitle: '持续跟进，有变化再提醒',
        items: [
          {
            id: 'ada-idea-follow',
            shortLabel: '替我盯着',
            iconKind: 'bell',
            tone: 'accent',
            title: '持续跟进一件事，有进展再提醒我',
            subtitle: '无需反复追问，到点或状态变化主动汇报',
            prompt: '帮我持续跟进「」，重点留意「」，有新进展或到截止前主动提醒我。',
            slots: [
              { label: '事项', options: ['下周发版验收进度', '客户合同回签状态', '核心 PR 评审意见'] },
              { label: '关注点', options: ['阻塞风险与负责人回复', '状态变更', '截止前 24 小时提醒'] },
            ],
            featured: true,
            directSend: false,
            navigateHref: '',
          },
          {
            id: 'ada-idea-watch',
            shortLabel: '盯紧动态',
            iconKind: 'eye',
            tone: 'warning',
            title: '添加关注规则，长期盯紧某个主题',
            subtitle: '自动过滤噪音，只在重要变化时通知',
            prompt: '以后重点帮我盯着「」相关的动态，只在我需要决策或有重大变化时提醒我。',
            slots: [
              { label: '关注主题', options: ['竞品移动端大版本更新', '核心客户工单与反馈', '模型 API 新特性'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
          {
            id: 'ada-idea-risk',
            shortLabel: '巡检风险',
            iconKind: 'shield',
            tone: 'warning',
            title: '帮我排查本周项目的潜在延期风险',
            subtitle: '结合项目任务与近期进展提前预警',
            prompt: '帮我巡检一下「」本周的推进状态，找出可能延期的阻塞点并给出处理建议。',
            slots: [
              { label: '范围', options: ['所有进行中的项目', '移动端发版项目', '我负责的高优任务'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
        ],
      },
      {
        id: 'schedule',
        label: '定时简报',
        subtitle: '云端 7×24 准点唤醒并推送',
        items: [
          {
            id: 'ada-idea-brief',
            shortLabel: '定时早报',
            iconKind: 'clock',
            tone: 'neutral',
            title: '设一个准点唤醒的定时简报',
            subtitle: '每天或每周自动汇总，推送精简摘要',
            prompt: '帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。',
            slots: [
              { label: '频率', options: ['天早上 8:30', '周一早上 9:00', '天晚上 9:00', '周五下午 5:00'] },
              { label: '主题', options: ['今日日程与待处理事项', 'AI 产品与模型新动态', '项目本周关键变化'] },
            ],
            featured: true,
            directSend: false,
            navigateHref: '',
          },
          {
            id: 'ada-idea-weekly',
            shortLabel: '每周复盘',
            iconKind: 'calendar',
            tone: 'success',
            title: '每周五自动整理本周进展与周报草稿',
            subtitle: '沉淀工作成果，顺手生成简洁周报',
            prompt: '帮我设一个每周自动化：每周五「下午 5:30」，汇总我本周完成的任务与推进的项目，生成一份简洁周报草稿。',
            slots: [
              { label: '时间', options: ['下午 5:30', '下午 4:00', '周日晚上 8:00'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
        ],
      },
      {
        id: 'daily',
        label: '效率日常',
        subtitle: '随手梳理思路、日程与记忆',
        items: [
          {
            id: 'ada-idea-today',
            shortLabel: '梳理今日',
            iconKind: 'calendar',
            tone: 'neutral',
            title: '梳理今天安排并预留专注时段',
            subtitle: '结合待办与日程，给出合理的节奏建议',
            prompt: '帮我梳理一下今天和明天的重点安排，指出最容易延误的事项，并建议 2 段不被打扰的专注时间。',
            slots: [],
            featured: true,
            directSend: true,
            navigateHref: '',
          },
          {
            id: 'ada-idea-note',
            shortLabel: '记个灵感',
            iconKind: 'mic',
            tone: 'neutral',
            title: '随手倾倒零散想法，整理成清晰笔记',
            subtitle: '直接说或贴草稿，Ada 自动归类保存',
            prompt: '我刚想到一个关于「」的想法，先发几句零散草稿，帮我整理成条理清晰的笔记：',
            slots: [
              { label: '主题', options: ['产品新交互', '下阶段 OKR', '一篇分享提纲'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
          assistantIdeaHeroColdStart(true),
        ],
      },
      {
        id: 'setup',
        label: '连接进阶',
        subtitle: '扩展工具授权与协作习惯',
        items: [
          {
            id: 'ada-idea-connect',
            shortLabel: '连常用工具',
            iconKind: 'plug',
            tone: 'accent',
            title: '一键接入日历、邮件或 GitHub',
            subtitle: '授权后 Ada 能查日程、读邮件并追踪 PR',
            prompt: '帮我看看有哪些常用工具（如日历、Gmail、GitHub）可以直接一键连接，并带我完成配置。',
            slots: [],
            featured: false,
            directSend: false,
            navigateHref: '/capabilities/connections',
          },
          {
            id: 'ada-idea-habit',
            shortLabel: '教新习惯',
            iconKind: 'sliders',
            tone: 'neutral',
            title: '给 Ada 定制一条专属协作约定',
            subtitle: '定制汇报格式、提醒时间或回复风格',
            prompt: '记住一条长期协作习惯：以后当我让你处理「」时，默认按「」的方式回复我。',
            slots: [
              { label: '场景', options: ['每日早报', '调研对比', '会议纪要'] },
              { label: '习惯', options: ['先给 3 条核心结论，再附细节', '控制在一屏内看完', '附带明确下一步建议'] },
            ],
            featured: false,
            directSend: false,
            navigateHref: '',
          },
        ],
      },
    ];
  }

  return [
    {
      id: 'delegate',
      label: 'Delegate',
      subtitle: 'Hand off background work',
      items: [
        {
          id: 'ada-idea-research',
          shortLabel: 'Research',
          iconKind: 'search',
          tone: 'accent',
          title: 'Research a topic into a comparison brief',
          subtitle: 'Web deep dive saved straight to your notes',
          prompt: 'Help me get this done: research "" and save a structured comparison brief with key takeaways to my notes.',
          slots: [
            { label: 'topic', options: ['Mobile AI UX patterns', 'Coding agent comparison', 'Personal knowledge tools'] },
          ],
          featured: true,
          directSend: false,
          navigateHref: '',
        },
        {
          id: 'ada-idea-plan',
          shortLabel: 'Action plan',
          iconKind: 'checklist',
          tone: 'neutral',
          title: 'Turn a goal into a clear action plan',
          subtitle: 'Break down milestones and the first concrete step',
          prompt: 'Help me get this done: break "" into a 3-stage plan and suggest the first step I can take today.',
          slots: [
            { label: 'goal', options: ['Ship mobile onboarding update', "Prepare next week's review", 'Start a weekly review habit'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
        {
          id: 'ada-idea-summary',
          shortLabel: 'Summarize',
          iconKind: 'doc',
          tone: 'neutral',
          title: 'Distill notes or articles into clear takeaways',
          subtitle: 'Extract decisions, owners, and action items',
          prompt: 'Summarize the "" I am about to share into key takeaways and an action checklist.',
          slots: [
            { label: 'source', options: ['meeting notes', 'research article', 'team discussion'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
      ],
    },
    {
      id: 'follow',
      label: 'Follow Up',
      subtitle: 'Track updates without nagging',
      items: [
        {
          id: 'ada-idea-follow',
          shortLabel: 'Follow up',
          iconKind: 'bell',
          tone: 'accent',
          title: 'Keep following an item and notify on updates',
          subtitle: 'Ada tracks progress and pings you when it matters',
          prompt: 'Keep following up on "", watching for "", and remind me when there is an update or before it is due.',
          slots: [
            { label: 'item', options: ["next week's release QA", 'contract sign-off', 'PR review comments'] },
            { label: 'signal', options: ['blockers & replies', 'status changes', '24h before deadline'] },
          ],
          featured: true,
          directSend: false,
          navigateHref: '',
        },
        {
          id: 'ada-idea-watch',
          shortLabel: 'Watch topic',
          iconKind: 'eye',
          tone: 'warning',
          title: 'Add a focus rule to watch a topic',
          subtitle: 'Filter noise and alert only on important shifts',
          prompt: 'Keep a close watch on updates about "" and only alert me when a decision or major change happens.',
          slots: [
            { label: 'topic', options: ['competitor mobile releases', 'priority customer tickets', 'new model API updates'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
        {
          id: 'ada-idea-risk',
          shortLabel: 'Check risks',
          iconKind: 'shield',
          tone: 'warning',
          title: "Check this week's projects for slip risks",
          subtitle: 'Spot blockers early from recent task activity',
          prompt: 'Review "" for this week, flag any likely delays or blockers, and suggest what to unblock first.',
          slots: [
            { label: 'scope', options: ['all active projects', 'mobile release track', 'my high-priority tasks'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
      ],
    },
    {
      id: 'schedule',
      label: 'Briefings',
      subtitle: 'Scheduled digests to mobile',
      items: [
        {
          id: 'ada-idea-brief',
          shortLabel: 'Daily brief',
          iconKind: 'clock',
          tone: 'neutral',
          title: 'Schedule an automated digest',
          subtitle: 'Runs on time in the cloud and notifies your phone',
          prompt: 'Set up an automation for me: every "day at 8:30 AM", summarize "" and send me a short brief.',
          slots: [
            { label: 'cadence', options: ['day at 8:30 AM', 'Monday at 9:00 AM', 'evening at 9:00 PM'] },
            { label: 'topic', options: ["today's schedule & pending items", 'top AI product news', 'key project changes'] },
          ],
          featured: true,
          directSend: false,
          navigateHref: '',
        },
        {
          id: 'ada-idea-weekly',
          shortLabel: 'Weekly recap',
          iconKind: 'calendar',
          tone: 'success',
          title: 'Draft a weekly progress recap every Friday',
          subtitle: 'Summarize completed tasks into a clean update',
          prompt: 'Set up a weekly automation: every Friday at "5:30 PM", summarize what I finished this week into a concise draft recap.',
          slots: [
            { label: 'time', options: ['5:30 PM', '4:00 PM', 'Sunday 8:00 PM'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
      ],
    },
    {
      id: 'daily',
      label: 'Daily Flow',
      subtitle: 'Planning, capture & memory',
      items: [
        {
          id: 'ada-idea-today',
          shortLabel: 'Plan today',
          iconKind: 'calendar',
          tone: 'neutral',
          title: 'Plan today and protect focus blocks',
          subtitle: 'Review priorities and carve out uninterrupted time',
          prompt: 'Review my schedule for today and tomorrow, flag what could slip, and suggest 2 uninterrupted focus blocks.',
          slots: [],
          featured: true,
          directSend: true,
          navigateHref: '',
        },
        {
          id: 'ada-idea-note',
          shortLabel: 'Quick note',
          iconKind: 'mic',
          tone: 'neutral',
          title: 'Capture rough thoughts into a tidy note',
          subtitle: 'Dictate or paste ideas; Ada organizes and saves them',
          prompt: 'I have some rough thoughts on "". Let me share a few notes and turn them into a clean structured note:',
          slots: [
            { label: 'topic', options: ['product UX ideas', 'next quarter goals', 'an outline'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
        assistantIdeaHeroColdStart(false),
      ],
    },
    {
      id: 'setup',
      label: 'Connect',
      subtitle: 'Tools & working preferences',
      items: [
        {
          id: 'ada-idea-connect',
          shortLabel: 'Connect apps',
          iconKind: 'plug',
          tone: 'accent',
          title: 'Connect Calendar, Email or GitHub',
          subtitle: 'Let Ada read schedules, inbox threads, and PRs',
          prompt: 'Show me which everyday tools like Calendar, Gmail, or GitHub I can connect and guide me through setup.',
          slots: [],
          featured: false,
          directSend: false,
          navigateHref: '/capabilities/connections',
        },
        {
          id: 'ada-idea-habit',
          shortLabel: 'Set habit',
          iconKind: 'sliders',
          tone: 'neutral',
          title: 'Teach Ada a preferred response habit',
          subtitle: 'Save a durable rule for format, tone, or timing',
          prompt: 'Remember a working preference: whenever I ask for "", reply "" by default.',
          slots: [
            { label: 'scenario', options: ['daily briefs', 'research comparisons', 'meeting recaps'] },
            { label: 'style', options: ['with 3 key takeaways first', 'short enough for one screen', 'with clear next steps'] },
          ],
          featured: false,
          directSend: false,
          navigateHref: '',
        },
      ],
    },
  ];
}

export function assistantIdeaFloors(isZh: boolean, isColdStart: boolean): AssistantIdeaFloor[] {
  const floors: AssistantIdeaFloor[] = [];
  if (isColdStart) {
    floors.push(onboardingFloor(isZh));
  }
  const standard = standardFloors(isZh);
  for (let i = 0; i < standard.length; i++) {
    floors.push(standard[i]);
  }
  return floors;
}

export function assistantIdeaQuickItems(isZh: boolean, isColdStart: boolean): AssistantIdeaItem[] {
  const byId = new Map<string, AssistantIdeaItem>();
  const floors = standardFloors(isZh);
  for (let i = 0; i < floors.length; i++) {
    const items = floors[i].items;
    for (let j = 0; j < items.length; j++) {
      byId.set(items[j].id, items[j]);
    }
  }
  const ids = isColdStart
    ? ['ada-idea-profile', 'ada-idea-brief', 'ada-idea-follow', 'ada-idea-research']
    : ['ada-idea-research', 'ada-idea-follow', 'ada-idea-brief', 'ada-idea-today'];
  const result: AssistantIdeaItem[] = [];
  for (let i = 0; i < ids.length; i++) {
    const found = byId.get(ids[i]);
    if (found) result.push(found);
  }
  return result;
}

function matchedRanges(text: string, open: string, close: string): AssistantIdeaRange[] {
  const ranges: AssistantIdeaRange[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.charAt(i) !== open) {
      i++;
      continue;
    }
    let j = i + 1;
    let foundClose = -1;
    while (j < text.length) {
      const ch = text.charAt(j);
      if (ch === close) {
        foundClose = j;
        break;
      }
      if (open !== close && ch === open) break;
      j++;
    }
    if (foundClose !== -1) {
      ranges.push({ start: i, end: foundClose + 1 });
      i = foundClose + 1;
    } else {
      i++;
    }
  }
  return ranges;
}

export function assistantIdeaSlotRanges(text: string): AssistantIdeaRange[] {
  const zhRanges = matchedRanges(text, '「', '」');
  if (zhRanges.length > 0) return zhRanges;
  return matchedRanges(text, '"', '"');
}

export function assistantIdeaHasSlots(text: string): boolean {
  return assistantIdeaSlotRanges(text).length > 0;
}

export function assistantIdeaInitialSlotIndex(text: string): number {
  const ranges = assistantIdeaSlotRanges(text);
  if (ranges.length === 0) return 0;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges[i].end - ranges[i].start === 2) {
      return i;
    }
  }
  return 0;
}

export function assistantIdeaCaretOffset(text: string): number {
  const ranges = assistantIdeaSlotRanges(text);
  if (ranges.length === 0) return text.length;
  const idx = Math.max(0, Math.min(assistantIdeaInitialSlotIndex(text), ranges.length - 1));
  return ranges[idx].start + 1;
}

export function assistantIdeaReplaceSlot(
  text: string,
  slotIndex: number,
  value: string,
  totalSlots: number,
): AssistantIdeaSlotReplacement {
  const ranges = assistantIdeaSlotRanges(text);
  if (ranges.length === 0) {
    return { text, nextSlotIndex: -1, caretOffset: text.length };
  }
  const targetIdx = Math.max(0, Math.min(slotIndex, ranges.length - 1));
  const target = ranges[targetIdx];
  const isZhBracket = text.charAt(target.start) === '「';
  const wrapped = isZhBracket ? `「${value}」` : `"${value}"`;
  const updated = text.slice(0, target.start) + wrapped + text.slice(target.end);

  const nextIndex = slotIndex + 1;
  if (nextIndex < totalSlots) {
    const updatedRanges = assistantIdeaSlotRanges(updated);
    if (nextIndex >= 0 && nextIndex < updatedRanges.length) {
      return {
        text: updated,
        nextSlotIndex: nextIndex,
        caretOffset: updatedRanges[nextIndex].start + 1,
      };
    }
  }
  return { text: updated, nextSlotIndex: -1, caretOffset: updated.length };
}

export function assistantIdeaPromptSegments(text: string, emptyPlaceholder: string): AssistantIdeaPromptSegment[] {
  const ranges = assistantIdeaSlotRanges(text);
  if (ranges.length === 0) {
    return [{ text, isSlot: false }];
  }
  const segments: AssistantIdeaPromptSegment[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (cursor < r.start) {
      segments.push({ text: text.slice(cursor, r.start), isSlot: false });
    }
    const inner = r.end - r.start > 2 ? text.slice(r.start + 1, r.end - 1) : '';
    const isZhBracket = text.charAt(r.start) === '「';
    const display = inner.length === 0
      ? (isZhBracket ? `「${emptyPlaceholder}」` : `"${emptyPlaceholder}"`)
      : text.slice(r.start, r.end);
    segments.push({ text: display, isSlot: true });
    cursor = r.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), isSlot: false });
  }
  return segments;
}
