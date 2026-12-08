import type { WelcomeRecommendation } from '@/features/chat/welcome/welcome-suggestions';
import type { StoredLanguage } from '@/lib/storage';

export type WelcomeIdeaIcon =
  | 'context'
  | 'folder'
  | 'project'
  | 'research'
  | 'app'
  | 'schedule'
  | 'calendar'
  | 'mcp'
  | 'channel'
  | 'search'
  | 'skills'
  | 'browser'
  | 'voice'
  | 'customize';

export type WelcomeIdeaCategory = 'context' | 'capability' | 'setup';
export type WelcomeIdeaSubmitMode = 'prefill' | 'send';
export type WelcomeIdeaSurface = 'chat' | 'home';

export interface WelcomeIdeaItem {
  id: string;
  /** Persistent dismissal key stored in localStorage. Omit for session-only dismissal (e.g. live blockers). */
  dismissKey?: string;
  category: WelcomeIdeaCategory;
  icon: WelcomeIdeaIcon;
  title: string;
  subtitle?: string;
  prompt: string;
  submitMode: WelcomeIdeaSubmitMode;
  /** Present when derived from a WelcomeRecommendation so existing handlers keep working. */
  suggestionId?: string;
}

export interface WelcomeConfigReadiness {
  loaded: boolean;
  hasConnectedTools: boolean;
  hasChannels: boolean;
  hasWebSearch: boolean;
  hasVoice: boolean;
  hasBrowser: boolean;
  hasComputer: boolean;
  hasCustomSkills: boolean;
  hasAutomations: boolean;
  hasNotes: boolean;
  hasLocalApps: boolean;
  hasProjects: boolean;
  agentCount: number;
}

export interface SelectWelcomeIdeasInput {
  language: StoredLanguage;
  surface: WelcomeIdeaSurface;
  recommendation?: WelcomeRecommendation;
  projectName?: string | null;
  workspaceName?: string | null;
  readiness?: WelcomeConfigReadiness;
  dismissedKeys?: ReadonlySet<string>;
  dismissedSessionIds?: ReadonlySet<string>;
  limit?: number;
}

export const MAX_WELCOME_IDEAS = 3;

const DISMISSED_STORAGE_KEY = 'xopc-welcome-ideas-dismissed-v1';
export const WELCOME_IDEAS_CHANGED_EVENT = 'xopc-welcome-ideas-changed';

export const DEFAULT_WELCOME_READINESS: WelcomeConfigReadiness = {
  loaded: false,
  hasConnectedTools: false,
  hasChannels: false,
  hasWebSearch: false,
  hasVoice: false,
  hasBrowser: false,
  hasComputer: false,
  hasCustomSkills: false,
  hasAutomations: false,
  hasNotes: false,
  hasLocalApps: false,
  hasProjects: false,
  agentCount: 1,
};

interface CapabilityIdeaDefinition {
  id: string;
  icon: WelcomeIdeaIcon;
  /** Returns true when the user has NOT yet used this capability, so it floats ahead of familiar ones. */
  unexplored?: (readiness: WelcomeConfigReadiness) => boolean;
  zh: { title: string; prompt: string };
  en: { title: string; prompt: string };
}

interface SetupIdeaDefinition {
  id: string;
  icon: WelcomeIdeaIcon;
  /** Only recommended when readiness is loaded and this predicate confirms the setup is still missing. */
  when: (readiness: WelcomeConfigReadiness) => boolean;
  zh: { title: string; prompt: string };
  en: { title: string; prompt: string };
}

const CORE_CAPABILITY_IDEAS: readonly CapabilityIdeaDefinition[] = [
  {
    id: 'idea:research-note',
    icon: 'research',
    unexplored: (readiness) => !readiness.hasNotes,
    zh: {
      title: '调研一个主题并整理成结构化笔记',
      prompt: '帮我调研一个主题的核心要点与最新进展，整理成清晰的结构化笔记保存下来。',
    },
    en: {
      title: 'Research a topic and save a structured note',
      prompt: 'Research a topic for me and save a clear structured summary into my notes.',
    },
  },
  {
    id: 'idea:automation-briefing',
    icon: 'schedule',
    unexplored: (readiness) => !readiness.hasAutomations,
    zh: {
      title: '建一个定时任务，每天早 8 点发行业简报',
      prompt: '帮我创建一个定时任务：每天早上 8:00 整理 3 条核心行业动态发给我。',
    },
    en: {
      title: 'Set up a daily 8 AM industry briefing',
      prompt: 'Set up a recurring automation to send me a concise 3-bullet industry briefing every morning at 8:00 AM.',
    },
  },
  {
    id: 'idea:interactive-app',
    icon: 'app',
    unexplored: (readiness) => !readiness.hasLocalApps,
    zh: {
      title: '做一个可交互的轻量应用或个人看板',
      prompt: '帮我做一个轻量可交互的个人周计划或开销统计小看板，方便我直接在这里使用。',
    },
    en: {
      title: 'Build a lightweight interactive app or tracker',
      prompt: 'Build a small interactive weekly planner or expense tracker I can use right here.',
    },
  },
  {
    id: 'idea:start-project',
    icon: 'project',
    unexplored: (readiness) => !readiness.hasProjects,
    zh: {
      title: '为一个持续推进的目标建项目并拆解步骤',
      prompt: '帮我围绕一个持续推进的目标创建一个项目，梳理背景并拆解成清晰的可执行任务。',
    },
    en: {
      title: 'Create a project and break down a goal into tasks',
      prompt: 'Help me create a project around an ongoing goal, capture the context, and break it into clear tasks.',
    },
  },
  {
    id: 'idea:calendar-focus',
    icon: 'calendar',
    zh: {
      title: '梳理本周日程并在日历里预留专注时段',
      prompt: '帮我梳理今天和本周的重要安排，并在日历里帮我预留专注时段。',
    },
    en: {
      title: 'Plan this week’s schedule and block focus time',
      prompt: 'Review my upcoming schedule and help block focused time on my calendar.',
    },
  },
];

const GUIDED_SETUP_IDEAS: readonly SetupIdeaDefinition[] = [
  {
    id: 'setup:connect-mcp',
    icon: 'mcp',
    when: (readiness) => readiness.loaded && !readiness.hasConnectedTools,
    zh: {
      title: '在对话里连接常用工具或 MCP 服务',
      prompt: '帮我连接一个外部工具或 MCP 服务。先列出常见可接入的服务和方式，再一步步带我在对话里完成配置。',
    },
    en: {
      title: 'Connect tools or MCP services in chat',
      prompt: 'Help me connect an external tool or MCP service. First outline common services or options available, then guide me step by step right here.',
    },
  },
  {
    id: 'setup:connect-channel',
    icon: 'channel',
    when: (readiness) => readiness.loaded && !readiness.hasChannels,
    zh: {
      title: '绑定 Telegram / 微信，在手机上随时派活',
      prompt: '帮我配置一个消息通道（比如 Telegram、微信或飞书），让我能在手机上随时联系你。请先检查当前通道配置状态，再一步步带我在对话里完成。',
    },
    en: {
      title: 'Connect Telegram or WeChat to message on mobile',
      prompt: 'Help me connect a messaging channel (such as Telegram, WeChat, or Feishu) so I can reach you from my phone. Check my current channel setup first, then guide me step by step here.',
    },
  },
  {
    id: 'setup:web-search',
    icon: 'search',
    when: (readiness) => readiness.loaded && !readiness.hasWebSearch,
    zh: {
      title: '配置联网搜索，让助手实时查阅资料',
      prompt: '帮我检查并配置联网搜索能力。请先查看当前搜索配置状态，再一步步引导我在对话里完成配置。',
    },
    en: {
      title: 'Set up live web search for real-time research',
      prompt: 'Check my current web search setup and guide me step by step to configure live web search right here.',
    },
  },
  {
    id: 'setup:discover-skills',
    icon: 'skills',
    when: (readiness) => readiness.loaded && !readiness.hasCustomSkills,
    zh: {
      title: '发现并安装适合你工作流的 Skills',
      prompt: '帮我发现并安装适合我日常工作流的 Skills。先问我平时最常做什么，再从商店里推荐几个实用的 Skill 并带我完成安装。',
    },
    en: {
      title: 'Find and install Skills for your workflow',
      prompt: 'Help me find and install useful Skills for my daily workflow. Ask what I work on most, recommend a few great matches, and guide me through installing them.',
    },
  },
  {
    id: 'setup:browser',
    icon: 'browser',
    when: (readiness) => readiness.loaded && !readiness.hasBrowser,
    zh: {
      title: '开启浏览器协助，让助手帮你查阅和操作网页',
      prompt: '帮我检查并开启浏览器协助能力，让我可以让你直接查看或操作网页。请先检查当前状态，再一步步带我在对话里完成配置。',
    },
    en: {
      title: 'Enable browser assistance to read and act on web pages',
      prompt: 'Check my current browser assistance setup and guide me step by step to enable it right here.',
    },
  },
  {
    id: 'setup:voice',
    icon: 'voice',
    when: (readiness) => readiness.loaded && !readiness.hasVoice,
    zh: {
      title: '开启语音输入或朗读，边说边协作',
      prompt: '帮我检查当前的语音（听写、朗读或实时语音）配置状态，并一步步带我在对话里完成开启。',
    },
    en: {
      title: 'Enable voice input and read-aloud in chat',
      prompt: 'Check my current voice (STT, TTS, or realtime voice) setup and guide me step by step to enable it right here.',
    },
  },
  {
    id: 'setup:personalize-assistant',
    icon: 'customize',
    when: (readiness) => readiness.loaded && readiness.agentCount <= 1,
    zh: {
      title: '调整助手偏好、模型或创建专属角色',
      prompt: '帮我检查当前的助手配置（模型、偏好、能力等），告诉我还可以怎么个性化调整或创建一个专属角色，并在对话里带我完成设置。',
    },
    en: {
      title: 'Customize preferences, models, or a dedicated agent',
      prompt: 'Review my current assistant setup (models, preferences, and capabilities), suggest useful customizations or a dedicated agent, and walk me through configuring it here.',
    },
  },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractWelcomeReadinessResponse(response: unknown): WelcomeConfigReadiness {
  const root = asRecord(response);
  const payload = asRecord(root?.payload) ?? root;
  if (!payload || typeof payload.hasWebSearch !== 'boolean') {
    return DEFAULT_WELCOME_READINESS;
  }

  return {
    loaded: true,
    hasWebSearch: payload.hasWebSearch === true,
    hasConnectedTools: payload.hasConnectedTools === true,
    hasChannels: payload.hasChannels === true,
    hasVoice: payload.hasVoice === true,
    hasBrowser: payload.hasBrowser === true,
    hasComputer: payload.hasComputer === true,
    hasCustomSkills: payload.hasCustomSkills === true,
    hasAutomations: payload.hasAutomations === true,
    hasNotes: payload.hasNotes === true,
    hasLocalApps: payload.hasLocalApps === true,
    hasProjects: payload.hasProjects === true,
    agentCount: typeof payload.agentCount === 'number' && Number.isFinite(payload.agentCount)
      ? payload.agentCount
      : 1,
  };
}

function localizeCapabilityIdea(def: CapabilityIdeaDefinition, language: StoredLanguage): WelcomeIdeaItem {
  const copy = language === 'zh' ? def.zh : def.en;
  return {
    id: def.id,
    dismissKey: def.id,
    category: 'capability',
    icon: def.icon,
    title: copy.title,
    prompt: copy.prompt,
    submitMode: 'prefill',
  };
}

function localizeSetupIdea(def: SetupIdeaDefinition, language: StoredLanguage): WelcomeIdeaItem {
  const copy = language === 'zh' ? def.zh : def.en;
  return {
    id: def.id,
    dismissKey: def.id,
    category: 'setup',
    icon: def.icon,
    title: copy.title,
    prompt: copy.prompt,
    submitMode: 'send',
  };
}

function buildContextIdea(input: SelectWelcomeIdeasInput): WelcomeIdeaItem | null {
  const { language, surface, recommendation, projectName, workspaceName } = input;
  const zh = language === 'zh';

  if (recommendation) {
    return {
      id: `context:${recommendation.id}`,
      category: 'context',
      icon: 'context',
      title: recommendation.title,
      subtitle: recommendation.reason,
      prompt: recommendation.prompt,
      submitMode: 'prefill',
      suggestionId: recommendation.id,
    };
  }

  if (surface === 'chat' && projectName?.trim()) {
    const cleanProject = projectName.trim();
    return {
      id: `context:project-overview:${cleanProject}`,
      category: 'context',
      icon: 'folder',
      title: zh ? `梳理项目「${cleanProject}」现状并列出下一步` : `Review "${cleanProject}" and outline next steps`,
      prompt: zh
        ? `帮我梳理项目「${cleanProject}」的当前进展和关键上下文，并给出接下来最值得先推进的 3 步。`
        : `Review the current status and key context of "${cleanProject}", then propose the top 3 concrete next steps.`,
      submitMode: 'prefill',
    };
  }

  if (surface === 'chat' && workspaceName?.trim()) {
    const cleanWorkspace = workspaceName.trim();
    return {
      id: `context:workspace-explore:${cleanWorkspace}`,
      category: 'context',
      icon: 'folder',
      title: zh ? `梳理「${cleanWorkspace}」目录结构与关键内容` : `Explore "${cleanWorkspace}" and summarize key files`,
      prompt: zh
        ? `帮我快速梳理当前工作目录「${cleanWorkspace}」的结构、核心文件，并总结我可以接着做什么。`
        : `Give me a quick overview of the "${cleanWorkspace}" directory, highlight the key files, and suggest what we can tackle next.`,
      submitMode: 'prefill',
    };
  }

  return null;
}

export function selectWelcomeIdeas(input: SelectWelcomeIdeasInput): WelcomeIdeaItem[] {
  const limit = input.limit ?? MAX_WELCOME_IDEAS;
  if (limit <= 0) return [];

  const dismissedKeys = input.dismissedKeys ?? new Set<string>();
  const dismissedSessionIds = input.dismissedSessionIds ?? new Set<string>();
  const readiness = input.readiness ?? DEFAULT_WELCOME_READINESS;

  const isVisible = (item: WelcomeIdeaItem): boolean => {
    if (dismissedSessionIds.has(item.id)) return false;
    if (item.dismissKey && dismissedKeys.has(item.dismissKey)) return false;
    return true;
  };

  const selected: WelcomeIdeaItem[] = [];
  const seenIds = new Set<string>();
  const pushUnique = (item: WelcomeIdeaItem | null | undefined): boolean => {
    if (!item || seenIds.has(item.id) || !isVisible(item)) return false;
    seenIds.add(item.id);
    selected.push(item);
    return true;
  };

  // Slot 1: Live context (project/task recommendation or active workspace), else unexplored capability.
  const contextIdea = buildContextIdea(input);
  pushUnique(contextIdea);

  // Prioritize capabilities the user has not tried yet when readiness is loaded.
  const orderedCapabilities = readiness.loaded
    ? [
        ...CORE_CAPABILITY_IDEAS.filter((def) => def.unexplored?.(readiness) === true),
        ...CORE_CAPABILITY_IDEAS.filter((def) => def.unexplored?.(readiness) !== true),
      ]
    : CORE_CAPABILITY_IDEAS;

  const capabilityItems = orderedCapabilities
    .map((def) => localizeCapabilityIdea(def, input.language))
    .filter(isVisible);

  // Only recommend setup items verified as genuinely unconfigured once readiness has loaded.
  const setupItems = GUIDED_SETUP_IDEAS
    .filter((def) => def.when(readiness))
    .map((def) => localizeSetupIdea(def, input.language))
    .filter(isVisible);

  // Fill capability slots (leave 1 slot for truthful setup guidance when applicable).
  const targetBeforeSetup = Math.max(0, Math.min(limit - (setupItems.length > 0 ? 1 : 0), 2));
  for (const item of capabilityItems) {
    if (selected.length >= targetBeforeSetup) break;
    pushUnique(item);
  }

  // Slot 3: Truthful guided setup item (only if something genuinely still needs setup).
  if (selected.length < limit) {
    for (const item of setupItems) {
      if (selected.length >= limit) break;
      if (pushUnique(item)) break;
    }
  }

  // Backfill any remaining capacity from capabilities first, then additional setup items.
  for (const item of [...capabilityItems, ...setupItems]) {
    if (selected.length >= limit) break;
    pushUnique(item);
  }

  return selected.slice(0, limit);
}

export function loadDismissedWelcomeIdeaKeys(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, 100)
      : [];
  } catch {
    return [];
  }
}

export function persistDismissedWelcomeIdeaKey(key: string): string[] {
  const current = loadDismissedWelcomeIdeaKeys();
  if (current.includes(key)) return current;
  const next = [...current, key].slice(-100);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / privacy mode failures.
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(WELCOME_IDEAS_CHANGED_EVENT));
  }
  return next;
}
