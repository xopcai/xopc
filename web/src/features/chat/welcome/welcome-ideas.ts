import { externalRuntimeLabel } from '@/components/brand/external-runtime-badge';
import type { WelcomeRecommendation } from '@/features/chat/welcome/welcome-suggestions';
import { EXTERNAL_AGENT_KINDS, type ExternalAgentKind } from '@/features/settings/types/agent-gateway';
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
  | 'image'
  | 'skills'
  | 'browser'
  | 'voice'
  | 'customize'
  | 'externalAgent'
  | 'tasks'
  | 'question';

export type WelcomeIdeaCategory = 'context' | 'capability' | 'setup';
export type WelcomeIdeaSubmitMode = 'prefill' | 'send' | 'navigate' | 'pick_workspace';
export type WelcomeIdeaSurface = 'chat' | 'home';

export const WORKSPACE_BRIEF_SKILL_NAME = 'workspace-brief';

export function buildWorkspaceBriefPrompt(options: {
  folderName?: string | null;
  language: StoredLanguage;
  useSkillToken?: boolean;
}): string {
  const zh = options.language === 'zh';
  const cleanFolder = options.folderName?.trim();
  const body = cleanFolder
    ? (zh
      ? `帮我快速熟悉当前工作目录「${cleanFolder}」，沉淀关键背景到记忆，并给出 2-3 个现在就能帮我推进的具体事项。`
      : `Quickly familiarize yourself with the "${cleanFolder}" folder, save key context to memory, and suggest 2-3 concrete things we can tackle right now.`)
    : (zh
      ? '帮我快速熟悉当前工作目录，沉淀关键背景到记忆，并给出 2-3 个现在就能帮我推进的具体事项。'
      : 'Quickly familiarize yourself with the current working folder, save key context to memory, and suggest 2-3 concrete things we can tackle right now.');
  return options.useSkillToken !== false ? `/skill:${WORKSPACE_BRIEF_SKILL_NAME} ${body}` : body;
}

export function buildUserProfileBriefPrompt(options: {
  language: StoredLanguage;
  useSkillToken?: boolean;
}): string {
  const zh = options.language === 'zh';
  const body = zh
    ? '先了解一下我的工作环境、常用工具、当前关注的项目与协作偏好，帮我建立初始记忆画像。'
    : 'Get to know my working environment, primary tools, active projects, and collaboration preferences, and build my initial memory profile.';
  return options.useSkillToken !== false ? `/skill:${WORKSPACE_BRIEF_SKILL_NAME} ${body}` : body;
}

export function buildProjectBriefDraft(options: {
  projectName: string;
  workspaceRoot?: string | null;
  language: StoredLanguage;
}): string {
  const zh = options.language === 'zh';
  const cleanName = options.projectName.trim();
  const hasDir = Boolean(options.workspaceRoot?.trim());
  if (hasDir) {
    return zh
      ? `帮我快速熟悉项目「${cleanName}」绑定的工作目录，整理项目背景、技术栈与关键约定并沉淀到项目上下文，再给出 2-3 个可以立刻推进的下一步。`
      : `Familiarize yourself with the working directory bound to "${cleanName}", save the project background, stack, and key conventions into project context, and suggest 2-3 concrete next steps.`;
  }
  return zh
    ? `帮我梳理项目「${cleanName}」的目标、关键背景与阶段重点，并沉淀到项目上下文。`
    : `Help outline the goals, key context, and priorities for "${cleanName}" and save them into project context.`;
}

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
  /** Internal SPA route to open directly when `submitMode === 'navigate'`. */
  navigateTo?: string;
  /** Present when derived from a WelcomeRecommendation so existing handlers keep working. */
  suggestionId?: string;
  /** Present when backed by /api/chat/starters so dismissals sync cross-device via /api/chat/starters/feedback. */
  serverCardId?: string;
}

export interface WelcomeConfigReadiness {
  loaded: boolean;
  hasConnectedTools: boolean;
  hasChannels: boolean;
  hasWebSearch: boolean;
  hasVoice: boolean;
  hasBrowser: boolean;
  hasCustomSkills: boolean;
  hasAutomations: boolean;
  hasNotes: boolean;
  hasLocalApps: boolean;
  hasProjects: boolean;
  hasUserProfile?: boolean;
  recentProject?: { id: string; name: string };
  agentCount: number;
  hasExternalAgents?: boolean;
  detectedExternalRuntimes?: ExternalAgentKind[];
}

export interface SelectWelcomeIdeasInput {
  language: StoredLanguage;
  surface: WelcomeIdeaSurface;
  recommendation?: WelcomeRecommendation;
  projectName?: string | null;
  workspaceName?: string | null;
  canPickWorkspace?: boolean;
  cloudMode?: boolean;
  useSkillToken?: boolean;
  readiness?: WelcomeConfigReadiness;
  dismissedKeys?: ReadonlySet<string>;
  dismissedSessionIds?: ReadonlySet<string>;
  limit?: number;
}

export const MAX_WELCOME_IDEAS = 3;
export const MAX_CLOUD_WELCOME_IDEAS = 4;

const DISMISSED_STORAGE_KEY = 'xopc-welcome-ideas-dismissed-v1';
export const WELCOME_IDEAS_CHANGED_EVENT = 'xopc-welcome-ideas-changed';

export const DEFAULT_WELCOME_READINESS: WelcomeConfigReadiness = {
  loaded: false,
  hasConnectedTools: false,
  hasChannels: false,
  hasWebSearch: false,
  hasVoice: false,
  hasBrowser: false,
  hasCustomSkills: false,
  hasAutomations: false,
  hasNotes: false,
  hasLocalApps: false,
  hasProjects: false,
  agentCount: 1,
  hasExternalAgents: false,
  detectedExternalRuntimes: [],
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
  /** High-signal host-detected setup (shown even for warm users); false for quiet fallback setups. */
  highSignal?: boolean;
  /** Only recommended when readiness is loaded and this predicate confirms the setup is still missing. */
  when: (readiness: WelcomeConfigReadiness) => boolean;
  /** Real settings/capability page where the user can configure this feature directly. */
  navigateTo: string;
  zh: { title: string | ((readiness: WelcomeConfigReadiness) => string) };
  en: { title: string | ((readiness: WelcomeConfigReadiness) => string) };
}

function formatDetectedExternalNames(readiness: WelcomeConfigReadiness, zh: boolean): string {
  const kinds = readiness.detectedExternalRuntimes ?? [];
  const names = kinds.map((kind) => externalRuntimeLabel(kind, 'full'));
  return names.join(zh ? ' / ' : ', ');
}

const CLOUD_STARTER_IDEAS: readonly CapabilityIdeaDefinition[] = [
  {
    id: 'cloud:day1-concierge',
    icon: 'schedule',
    unexplored: (readiness) => !readiness.hasAutomations && !readiness.hasConnectedTools,
    zh: {
      title: '1 分钟点选配好云端助手（首个定时简报 + 试跑 + 一键连接器）',
      prompt: '帮我快速配好我的云端助手：用点选方式让我选好每天准点唤醒并推送到手机的定时简报和首个要一键连接的常用工具（Gmail / 日历 / GitHub），配好后给我一张带「立即试跑一次」和「一键授权」按钮的结果卡片。',
    },
    en: {
      title: 'Set up my Cloud assistant in 1 minute (1st brief + test-run + connector)',
      prompt: 'Set up my Cloud assistant with quick tap choices: pick my 1st auto-waking daily cloud brief and my 1st everyday connector (Gmail / Calendar / GitHub), then give me an interactive card with "Run brief now" and 1-click OAuth connect.',
    },
  },
  {
    id: 'cloud:research-note',
    icon: 'search',
    unexplored: (readiness) => !readiness.hasNotes,
    zh: {
      title: '联网深度调研并整理成结构化笔记',
      prompt: '帮我联网调研本周 AI Agent 领域最值得关注的 3 个新进展，并整理成一份结构化笔记保存下来。',
    },
    en: {
      title: 'Deep web research saved into a structured note',
      prompt: 'Search the web for the 3 most notable AI Agent developments this week and save a clear structured summary into my notes.',
    },
  },
  {
    id: 'cloud:scheduled-brief',
    icon: 'schedule',
    unexplored: (readiness) => !readiness.hasAutomations,
    zh: {
      title: '创建 7×24 云端定时简报（休眠准点醒来并推送手机）',
      prompt: '帮我创建一个云端定时任务：每天早上 9:00 自动联网搜索 AI 行业重要热点，整理成简短摘要并推送通知给我。',
    },
    en: {
      title: 'Create a 24/7 cloud brief (wakes & pushes to mobile)',
      prompt: 'Create a daily 9:00 AM cloud schedule that searches the web for top AI news and sends me a concise morning brief notification.',
    },
  },
  {
    id: 'cloud:connect-apps',
    icon: 'mcp',
    unexplored: (readiness) => !readiness.hasConnectedTools,
    zh: {
      title: '一键 OAuth 免配接入 Gmail、日历或 GitHub',
      prompt: '帮我看看有哪些云端托管连接器（如 Gmail、Google Calendar、GitHub）可以直接一键 OAuth 授权，并带我完成首次连接。',
    },
    en: {
      title: 'One-click managed OAuth for Gmail, Calendar & GitHub',
      prompt: 'Show me which managed cloud connectors (like Gmail, Google Calendar, or GitHub) I can authorize in one click and walk me through connecting my first one.',
    },
  },
  {
    id: 'cloud:cloud-browser',
    icon: 'browser',
    unexplored: (readiness) => !readiness.hasProjects,
    zh: {
      title: '用云端托管浏览器打开网页调研（支持随时接管登录）',
      prompt: '帮我打开内置云端浏览器访问 Hacker News 首页，总结今天最热的 5 条技术讨论；如果遇到需要登录的页面随时交给我接管。',
    },
    en: {
      title: 'Browse live web pages in the cloud browser (with takeover)',
      prompt: 'Open the managed cloud browser to visit Hacker News, summarize the top 5 engineering discussions today, and hand over live control if any page needs login.',
    },
  },
  {
    id: 'cloud:image-create',
    icon: 'image',
    zh: {
      title: '用内置云端模型直接生成一张视觉概念图',
      prompt: '帮我用内置云端生图能力创作一张极简科技风格的「AI 智能体工作台」概念插画，16:9 比例，柔和蓝灰光影。',
    },
    en: {
      title: 'Generate a visual concept with built-in cloud image AI',
      prompt: 'Use the built-in cloud image generator to create a clean minimalist tech concept illustration of an AI agent workspace (16:9, calm slate-blue lighting).',
    },
  },
  {
    id: 'cloud:understand-me',
    icon: 'skills',
    unexplored: (readiness) => readiness.hasUserProfile === false,
    zh: {
      title: '认识我并建立云端长期记忆画像',
      prompt: '先通过 3 个简短问题了解我的职业背景、当前重点目标和协作偏好，帮我建立云端长期记忆画像。',
    },
    en: {
      title: 'Get to know me and build my cloud memory profile',
      prompt: 'Ask me 3 brief questions about my work, current priorities, and collaboration preferences to build my long-term cloud memory profile.',
    },
  },
];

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

/**
 * Only genuinely high-leverage setup prompts remain here — we intentionally avoid
 * advertising unconfigured features one by one when the user already has live context.
 */
const GUIDED_SETUP_IDEAS: readonly SetupIdeaDefinition[] = [
  {
    id: 'setup:connect-detected-external-agent',
    icon: 'externalAgent',
    highSignal: true,
    when: (readiness) =>
      readiness.loaded
      && (readiness.detectedExternalRuntimes?.length ?? 0) > 0,
    navigateTo: '/capabilities/agents?tab=external',
    zh: {
      title: (readiness) =>
        `检测到本机 ${formatDetectedExternalNames(readiness, true)}，一键接入并叠加记忆与手机远程控制`,
    },
    en: {
      title: (readiness) =>
        `Detected ${formatDetectedExternalNames(readiness, false)} locally — connect in one click with memory & mobile control`,
    },
  },
  {
    id: 'setup:connect-mcp',
    icon: 'mcp',
    when: (readiness) => readiness.loaded && !readiness.hasConnectedTools,
    navigateTo: '/capabilities/connectors',
    zh: {
      title: '连接常用工具或 MCP 服务',
    },
    en: {
      title: 'Connect tools or MCP services',
    },
  },
  {
    id: 'setup:connect-channel',
    icon: 'channel',
    when: (readiness) => readiness.loaded && !readiness.hasChannels,
    navigateTo: '/capabilities/channels',
    zh: {
      title: '绑定微信 / Telegram 等消息通道，在手机上随时派活',
    },
    en: {
      title: 'Connect WeChat or Telegram to message on mobile',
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

  const rawDetected = Array.isArray(payload.detectedExternalRuntimes)
    ? payload.detectedExternalRuntimes.filter(
        (item): item is ExternalAgentKind =>
          typeof item === 'string' && (EXTERNAL_AGENT_KINDS as readonly string[]).includes(item),
      )
    : [];

  const rawRecentProject = asRecord(payload.recentProject);
  const recentProject =
    typeof rawRecentProject?.id === 'string'
    && rawRecentProject.id.trim().length > 0
    && typeof rawRecentProject.name === 'string'
    && rawRecentProject.name.trim().length > 0
      ? { id: rawRecentProject.id.trim(), name: rawRecentProject.name.trim() }
      : undefined;

  return {
    loaded: true,
    hasWebSearch: payload.hasWebSearch === true,
    hasConnectedTools: payload.hasConnectedTools === true,
    hasChannels: payload.hasChannels === true,
    hasVoice: payload.hasVoice === true,
    hasBrowser: payload.hasBrowser === true,
    hasCustomSkills: payload.hasCustomSkills === true,
    hasAutomations: payload.hasAutomations === true,
    hasNotes: payload.hasNotes === true,
    hasLocalApps: payload.hasLocalApps === true,
    hasProjects: payload.hasProjects === true,
    ...(typeof payload.hasUserProfile === 'boolean' ? { hasUserProfile: payload.hasUserProfile } : {}),
    ...(recentProject ? { recentProject } : {}),
    agentCount: typeof payload.agentCount === 'number' && Number.isFinite(payload.agentCount)
      ? payload.agentCount
      : 1,
    ...(typeof payload.hasExternalAgents === 'boolean' ? { hasExternalAgents: payload.hasExternalAgents } : {}),
    ...(Array.isArray(payload.detectedExternalRuntimes) ? { detectedExternalRuntimes: rawDetected } : {}),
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

function localizeSetupIdea(
  def: SetupIdeaDefinition,
  language: StoredLanguage,
  readiness: WelcomeConfigReadiness,
): WelcomeIdeaItem {
  const copy = language === 'zh' ? def.zh : def.en;
  const title = typeof copy.title === 'function' ? copy.title(readiness) : copy.title;
  return {
    id: def.id,
    dismissKey: def.id,
    category: 'setup',
    icon: def.icon,
    title,
    prompt: '',
    submitMode: 'navigate',
    navigateTo: def.navigateTo,
  };
}

function buildContextIdeas(
  input: SelectWelcomeIdeasInput,
  readiness: WelcomeConfigReadiness,
): WelcomeIdeaItem[] {
  const { language, surface, recommendation, projectName, workspaceName } = input;
  const zh = language === 'zh';
  const items: WelcomeIdeaItem[] = [];

  if (recommendation) {
    items.push({
      id: `context:${recommendation.id}`,
      category: 'context',
      icon: 'context',
      title: recommendation.title,
      subtitle: recommendation.reason,
      prompt: recommendation.prompt,
      submitMode: 'prefill',
      suggestionId: recommendation.id,
    });
    return items;
  }

  if (surface === 'chat' && projectName?.trim()) {
    const cleanProject = projectName.trim();
    items.push({
      id: `context:project-overview:${cleanProject}`,
      category: 'context',
      icon: 'folder',
      title: zh ? `梳理项目「${cleanProject}」现状并列出下一步` : `Review "${cleanProject}" and outline next steps`,
      prompt: zh
        ? `帮我梳理项目「${cleanProject}」的当前进展和关键上下文，并给出接下来最值得先推进的 3 步。`
        : `Review the current status and key context of "${cleanProject}", then propose the top 3 concrete next steps.`,
      submitMode: 'prefill',
    });
    return items;
  }

  if (surface === 'chat' && workspaceName?.trim()) {
    const cleanWorkspace = workspaceName.trim();
    items.push({
      id: `context:workspace-explore:${cleanWorkspace}`,
      category: 'context',
      icon: 'folder',
      title: zh ? `快速熟悉「${cleanWorkspace}」并沉淀项目记忆` : `Familiarize with "${cleanWorkspace}" and save context`,
      prompt: buildWorkspaceBriefPrompt({
        folderName: cleanWorkspace,
        language,
        useSkillToken: input.useSkillToken,
      }),
      submitMode: 'send',
    });
    return items;
  }

  // Cold-start focus: when the user has not built a memory profile yet, guide them to let AI learn first.
  if (readiness.loaded && readiness.hasUserProfile === false) {
    items.push({
      id: 'context:understand-me',
      dismissKey: 'context:understand-me',
      category: 'context',
      icon: 'skills',
      title: zh ? '让 AI 先了解你的工作环境与协作偏好' : 'Let AI learn your workflow and preferences',
      prompt: buildUserProfileBriefPrompt({
        language,
        useSkillToken: input.useSkillToken,
      }),
      submitMode: 'send',
    });
  } else if (readiness.recentProject) {
    // Warm returning user: offer a direct jump back into their most recently active project.
    const recentName = readiness.recentProject.name;
    const draft = zh
      ? `帮我梳理项目「${recentName}」的当前进展和待办，给出接下来最值得推进的 2-3 步。`
      : `Review the latest status and open work in "${recentName}" and suggest the top 2-3 next steps.`;
    const params = new URLSearchParams({
      projectId: readiness.recentProject.id,
      draft,
    });
    items.push({
      id: `context:recent-project:${readiness.recentProject.id}`,
      category: 'context',
      icon: 'project',
      title: zh ? `继续推进项目「${recentName}」并梳理下一步` : `Continue "${recentName}" and outline next steps`,
      prompt: '',
      submitMode: 'navigate',
      navigateTo: `/chat/new?${params.toString()}`,
    });
  }

  if (surface === 'chat' && input.canPickWorkspace) {
    items.push({
      id: 'context:pick-workspace',
      dismissKey: 'context:pick-workspace',
      category: 'context',
      icon: 'folder',
      title: zh
        ? '选择或拖入当前工作文件夹，快速熟悉项目并记住背景'
        : 'Choose or drop a working folder to familiarize and save context',
      prompt: '',
      submitMode: 'pick_workspace',
    });
  }

  return items;
}

export function selectWelcomeIdeas(input: SelectWelcomeIdeasInput): WelcomeIdeaItem[] {
  const limit = input.limit ?? (input.cloudMode ? MAX_CLOUD_WELCOME_IDEAS : MAX_WELCOME_IDEAS);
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

  if (input.cloudMode) {
    // Preserve live recommendation or active project context, while omitting desktop-only local folder & runtime setups.
    if (input.recommendation || (input.surface === 'chat' && input.projectName?.trim())) {
      for (const contextItem of buildContextIdeas({ ...input, canPickWorkspace: false, workspaceName: null }, readiness)) {
        if (selected.length >= 1) break;
        pushUnique(contextItem);
      }
    }
    const orderedCloud = readiness.loaded
      ? [
          ...CLOUD_STARTER_IDEAS.filter((def) => def.unexplored?.(readiness) === true),
          ...CLOUD_STARTER_IDEAS.filter((def) => def.unexplored?.(readiness) !== true),
        ]
      : CLOUD_STARTER_IDEAS;
    for (const def of orderedCloud) {
      if (selected.length >= limit) break;
      const copy = input.language === 'zh' ? def.zh : def.en;
      pushUnique({
        id: def.id,
        dismissKey: def.id,
        category: 'capability',
        icon: def.icon,
        title: copy.title,
        prompt: copy.prompt,
        submitMode: 'send',
      });
    }
    return selected.slice(0, limit);
  }

  // Slot 1 (+ optional Slot 2 on cold start): Real active context, cold-start understanding, or workspace pick.
  for (const contextItem of buildContextIdeas(input, readiness)) {
    if (selected.length >= Math.min(limit, 2)) break;
    pushUnique(contextItem);
  }

  const orderedCapabilities = readiness.loaded
    ? [
        ...CORE_CAPABILITY_IDEAS.filter((def) => def.unexplored?.(readiness) === true),
        ...CORE_CAPABILITY_IDEAS.filter((def) => def.unexplored?.(readiness) !== true),
      ]
    : CORE_CAPABILITY_IDEAS;

  const capabilityItems = orderedCapabilities
    .map((def) => localizeCapabilityIdea(def, input.language))
    .filter(isVisible);

  const highSignalSetupItems = GUIDED_SETUP_IDEAS
    .filter((def) => def.highSignal === true && def.when(readiness))
    .map((def) => localizeSetupIdea(def, input.language, readiness))
    .filter(isVisible);

  const fallbackSetupItems = GUIDED_SETUP_IDEAS
    .filter((def) => def.highSignal !== true && def.when(readiness))
    .map((def) => localizeSetupIdea(def, input.language, readiness))
    .filter(isVisible);

  // Reserve 1 slot for a host-detected external agent, or for quiet setup only when the user is still cold-starting.
  const isWarmUser = readiness.hasUserProfile === true || readiness.hasProjects === true;
  const activeSetupItems = highSignalSetupItems.length > 0
    ? highSignalSetupItems
    : (!isWarmUser ? fallbackSetupItems : []);

  const targetBeforeSetup = Math.max(0, Math.min(limit - (activeSetupItems.length > 0 ? 1 : 0), 2));
  for (const item of capabilityItems) {
    if (selected.length >= targetBeforeSetup) break;
    pushUnique(item);
  }

  if (selected.length < limit && activeSetupItems.length > 0) {
    pushUnique(activeSetupItems[0]);
  }

  // Backfill any remaining capacity from capabilities first, then remaining setup items.
  for (const item of [...capabilityItems, ...highSignalSetupItems, ...fallbackSetupItems]) {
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
