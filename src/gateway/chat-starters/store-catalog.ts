import type { MobileChatStarterCard } from '@xopcai/gateway-contract';

import {
  listStoreChatStarters,
  resolveSkillsStoreBaseUrl,
  type StoreChatStarterEntry,
} from '../../agent/skills/marketplace/adapters/store/store-api-client.js';
import type { Config } from '../../config/schema.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('ChatStarters:StoreCatalog');

const STORE_CATALOG_TTL_MS = 6 * 60 * 60_000;
const STORE_NEGATIVE_COOLDOWN_MS = 10 * 60_000;

export type ChatStarterLocale = 'zh' | 'en';

export type ChatStarterGraduationFlag =
  | 'hasConnectedTools'
  | 'hasWebSearch'
  | 'hasAutomations'
  | 'hasProjects'
  | 'hasNotes'
  | 'hasChannels'
  | 'hasBrowser'
  | 'hasVoice'
  | 'hasUserProfile';

export interface ChatStarterCatalogEntry {
  id: string;
  intentKey: string;
  origin: 'store' | 'builtin';
  tier: 'cold_start' | 'explore';
  deploymentMode: 'all' | 'cloud' | 'local';
  iconKind: MobileChatStarterCard['iconKind'];
  title: string;
  teaser: string;
  summary: string;
  ctaLabel: string;
  prefillPrompt: string;
  navigateHref?: string;
  requiredCapabilities: string[];
  graduateWhen: ChatStarterGraduationFlag[];
  audienceTags: string[];
  priority: number;
}

interface BilingualExploreTemplate {
  id: string;
  intentKey: string;
  deploymentMode: 'all' | 'cloud' | 'local';
  iconKind: MobileChatStarterCard['iconKind'];
  requiredCapabilities: string[];
  audienceTags: string[];
  priority: number;
  zh: {
    title: string;
    teaser: string;
    summary: string;
    ctaLabel: string;
    prefillPrompt: string;
  };
  en: {
    title: string;
    teaser: string;
    summary: string;
    ctaLabel: string;
    prefillPrompt: string;
  };
}

const BUILTIN_EXPLORE_TEMPLATES: readonly BilingualExploreTemplate[] = [
  {
    id: 'explore:daily-priorities',
    intentKey: 'daily_priorities',
    deploymentMode: 'all',
    iconKind: 'digest',
    requiredCapabilities: [],
    audienceTags: ['all', 'product', 'engineering', 'founder', 'operations'],
    priority: 88,
    zh: {
      title: '梳理今天最值得先推进的 3 件事',
      teaser: '结合待办、项目和近期线索排定优先级',
      summary: '只读回顾当前活跃项目、未完成任务与近期笔记，快速排出今天最该先完成的 3 件高价值事项。',
      ctaLabel: '排出今日重点',
      prefillPrompt: '帮我只读梳理当前项目、待办任务和近期笔记，挑出今天最值得先推进的 3 件事，并给出每件事的第一步行动。',
    },
    en: {
      title: 'Prioritize your top 3 moves for today',
      teaser: 'Rank active projects, tasks, and notes into a crisp plan',
      summary: 'Review active projects, open tasks, and recent notes in read-only mode to pick the top 3 highest-leverage actions for today.',
      ctaLabel: 'Plan today',
      prefillPrompt: 'Review my active projects, open tasks, and recent notes in read-only mode, and propose the top 3 priorities to tackle today with a concrete first step for each.',
    },
  },
  {
    id: 'explore:deep-research-brief',
    intentKey: 'deep_research_brief',
    deploymentMode: 'all',
    iconKind: 'research',
    requiredCapabilities: ['web_search'],
    audienceTags: ['product', 'research', 'founder', 'engineering', 'writing'],
    priority: 85,
    zh: {
      title: '围绕一个主题做带来源的深度调研',
      teaser: '联网核查事实并沉淀为结构化笔记',
      summary: '输入你想弄清楚的技术方案、竞品动向或行业问题，我先帮你检索最新权威资料、交叉核实要点并生成可复用简报。',
      ctaLabel: '开始调研',
      prefillPrompt: '我想做一个带可靠来源的深度调研简报。请先问我最想调研的主题、关注维度和输出形式（对比表/决策摘要/笔记），然后开始检索并整理。',
    },
    en: {
      title: 'Run a cited deep-research brief',
      teaser: 'Verify live sources and save a structured summary',
      summary: 'Pick a technical topic, competitor, or market question—I will gather up-to-date sources, compare tradeoffs, and write a clean brief.',
      ctaLabel: 'Start research',
      prefillPrompt: 'Help me run a cited research brief. First ask what topic I want to investigate, the key angles to compare, and whether to save the result as a note.',
    },
  },
  {
    id: 'explore:notes-to-action',
    intentKey: 'notes_to_action',
    deploymentMode: 'all',
    iconKind: 'project',
    requiredCapabilities: ['notes'],
    audienceTags: ['all', 'writing', 'product', 'research'],
    priority: 80,
    zh: {
      title: '把近期零散笔记整理成可执行清单',
      teaser: '从已有记录里发现值得推进的线索',
      summary: '回顾最近收集的灵感、会议记录或草稿，按主题归并去重，提炼出真正值得转为任务或文档的下一步。',
      ctaLabel: '整理笔记',
      prefillPrompt: '帮我回顾最近新增或修改的笔记，按主题归纳核心观点，并挑出 3 条最值得继续推进或转为任务的具体行动项。',
    },
    en: {
      title: 'Turn recent notes into an action plan',
      teaser: 'Cluster recent captures and surface concrete next steps',
      summary: 'Review recently created notes and meeting captures, group them by theme, and extract up to 3 actionable follow-ups.',
      ctaLabel: 'Synthesize notes',
      prefillPrompt: 'Review my recent notes in read-only mode, group key ideas by theme, and suggest up to 3 concrete actions worth turning into tasks.',
    },
  },
  {
    id: 'explore:code-review-focus',
    intentKey: 'code_review_focus',
    deploymentMode: 'all',
    iconKind: 'code_change',
    requiredCapabilities: ['github'],
    audienceTags: ['engineering'],
    priority: 84,
    zh: {
      title: '速览待审 PR 与近期关键代码改动',
      teaser: '快速识别高风险变更与构建异常',
      summary: '只读检查已连接代码库中的待审 PR、近期提交与失败检查，按风险高低整理审查重点。',
      ctaLabel: '查看代码动态',
      prefillPrompt: '只读检查我已授权的 GitHub 仓库或项目变更，总结等待评审的 PR、近期高风险改动和需要注意的 CI 问题。',
    },
    en: {
      title: 'Scan open PRs & key code changes',
      teaser: 'Spot high-risk diffs and failing checks quickly',
      summary: 'Inspect authorized GitHub repos in read-only mode to highlight PRs awaiting review, risky changes, and failing CI runs.',
      ctaLabel: 'Review code activity',
      prefillPrompt: 'Inspect my authorized GitHub repositories in read-only mode and summarize PRs awaiting review, notable recent commits, and any failing CI checks.',
    },
  },
  {
    id: 'explore:meeting-agenda',
    intentKey: 'meeting_agenda',
    deploymentMode: 'all',
    iconKind: 'calendar',
    requiredCapabilities: ['calendar'],
    audienceTags: ['product', 'founder', 'sales', 'operations'],
    priority: 82,
    zh: {
      title: '为接下来的重要会议准备背景要点',
      teaser: '串联日程、相关项目与历史待办',
      summary: '读取近期日程安排并结合相关项目上下文，提前梳理每场会议的目标、历史遗留项和建议提问。',
      ctaLabel: '准备会议要点',
      prefillPrompt: '帮我查看接下来 24 小时的重要日程，结合相关项目和历史笔记，为每场会议整理简明背景和 2-3 个关键沟通要点。',
    },
    en: {
      title: 'Prep talking points for upcoming meetings',
      teaser: 'Pair calendar events with project context and open items',
      summary: 'Read upcoming calendar events alongside relevant project context to build crisp pre-meeting notes and open questions.',
      ctaLabel: 'Prep meetings',
      prefillPrompt: 'Check my key calendar events in the next 24 hours, connect them with relevant projects and notes, and draft 2-3 talking points for each.',
    },
  },
  {
    id: 'explore:inbox-triage',
    intentKey: 'inbox_triage',
    deploymentMode: 'all',
    iconKind: 'mail',
    requiredCapabilities: ['mail'],
    audienceTags: ['founder', 'sales', 'operations', 'product'],
    priority: 79,
    zh: {
      title: '筛选需要回复的重要邮件并拟草稿',
      teaser: '过滤低优通知，先给只读回复建议',
      summary: '只读扫描最近未读邮件，挑出真正需要回复或跟进的事项，并为你准备简明回复草稿（不会自动发送）。',
      ctaLabel: '整理重要邮件',
      prefillPrompt: '只读检查我最近的未读邮件，过滤营销与自动通知，列出最需要回复的几封邮件并给出建议回复要点（不要直接发送）。',
    },
    en: {
      title: 'Triage important unread emails',
      teaser: 'Filter noise and draft concise replies for review',
      summary: 'Scan recent unread mail in read-only mode, surface messages that actually need a reply, and prepare concise reply drafts without sending.',
      ctaLabel: 'Triage inbox',
      prefillPrompt: 'Review my recent unread emails in read-only mode, skip newsletters and automated noise, list the messages needing a reply, and draft brief responses without sending.',
    },
  },
  {
    id: 'explore:browser-task',
    intentKey: 'browser_task',
    deploymentMode: 'all',
    iconKind: 'setup',
    requiredCapabilities: ['browser'],
    audienceTags: ['all', 'operations', 'research', 'product'],
    priority: 74,
    zh: {
      title: '让托管浏览器帮我查网页或整理信息',
      teaser: '支持实时画面观察与随时人工接管',
      summary: '把需要翻查多个网页、对比价格或核对文档的繁琐步骤交给我，遇到登录或验证码时会交给你接管。',
      ctaLabel: '委派网页任务',
      prefillPrompt: '我想用浏览器帮我查一批网页信息并整理成表格。请先问我目标网址或检索条件，以及需要提取哪些字段。',
    },
    en: {
      title: 'Delegate a multi-page web lookup',
      teaser: 'Watch live and take over anytime for logins',
      summary: 'Hand off repetitive browsing, doc lookups, or comparisons—I will pause for your takeover if any login or verification appears.',
      ctaLabel: 'Start web task',
      prefillPrompt: 'Help me gather and compare information across a few web pages using the browser. First ask which URLs or criteria to check and what fields to extract.',
    },
  },
  {
    id: 'explore:decision-memo',
    intentKey: 'decision_memo',
    deploymentMode: 'all',
    iconKind: 'research',
    requiredCapabilities: [],
    audienceTags: ['all', 'product', 'engineering', 'founder', 'writing'],
    priority: 76,
    zh: {
      title: '把模糊想法拆成方案对比与风险清单',
      teaser: '快速明确目标、备选方案和最小验证步骤',
      summary: '遇到拿不准的产品、技术或工作抉择时，我可以先和你对齐约束条件，再输出清晰利弊对比与最小试错路径。',
      ctaLabel: '梳理方案',
      prefillPrompt: '我有一个还在权衡的想法或决策，帮我用结构化方式拆解：先问清楚背景、目标和核心约束，再比较 2-3 个备选方案的利弊与最小验证步骤。',
    },
    en: {
      title: 'Turn a fuzzy idea into clear options & risks',
      teaser: 'Compare tradeoffs and define a minimal validation step',
      summary: 'Working through a product, technical, or work decision? Let’s clarify constraints and compare 2-3 concrete options with risks and next steps.',
      ctaLabel: 'Structure options',
      prefillPrompt: 'Help me structure a decision I am weighing. First ask about my goal and key constraints, then compare 2-3 options with tradeoffs, risks, and a minimal test step.',
    },
  },
];

interface CachedStoreChatStarters {
  storeBaseUrl: string;
  locale: ChatStarterLocale;
  fetchedAt: number;
  version?: string;
  items: ChatStarterCatalogEntry[];
}

const persistedCatalog = new DurableState<CachedStoreChatStarters>('chat.starters-store-catalog');
const memoryCache = new Map<string, CachedStoreChatStarters>();
const failureCooldown = new Map<string, number>();

function cacheKey(storeBaseUrl: string, locale: ChatStarterLocale): string {
  return `${storeBaseUrl}::${locale}`;
}

function toCatalogEntry(item: StoreChatStarterEntry): ChatStarterCatalogEntry {
  return {
    id: item.id,
    intentKey: item.intentKey,
    origin: 'store',
    tier: item.tier,
    deploymentMode: item.deploymentMode,
    iconKind: item.iconKind,
    title: item.title,
    teaser: item.teaser,
    summary: item.summary,
    ctaLabel: item.ctaLabel,
    prefillPrompt: item.prefillPrompt,
    ...(item.navigateHref ? { navigateHref: item.navigateHref } : {}),
    requiredCapabilities: item.requiredCapabilities,
    graduateWhen: item.graduateWhen,
    audienceTags: item.audienceTags,
    priority: item.priority,
  };
}

export function listBuiltinExploreChatStarters(locale: ChatStarterLocale): ChatStarterCatalogEntry[] {
  return BUILTIN_EXPLORE_TEMPLATES.map((template) => {
    const localized = locale === 'zh' ? template.zh : template.en;
    return {
      id: template.id,
      intentKey: template.intentKey,
      origin: 'builtin',
      tier: 'explore',
      deploymentMode: template.deploymentMode,
      iconKind: template.iconKind,
      title: localized.title,
      teaser: localized.teaser,
      summary: localized.summary,
      ctaLabel: localized.ctaLabel,
      prefillPrompt: localized.prefillPrompt,
      requiredCapabilities: [...template.requiredCapabilities],
      graduateWhen: [],
      audienceTags: [...template.audienceTags],
      priority: template.priority,
    };
  });
}

export function mergeChatStarterCatalogEntries(
  builtin: readonly ChatStarterCatalogEntry[],
  remote: readonly ChatStarterCatalogEntry[],
): ChatStarterCatalogEntry[] {
  if (remote.length === 0) return [...builtin];
  const byId = new Map<string, ChatStarterCatalogEntry>();
  const byIntent = new Map<string, ChatStarterCatalogEntry>();
  for (const item of builtin) {
    byId.set(item.id, item);
    byIntent.set(item.intentKey, item);
  }
  const merged: ChatStarterCatalogEntry[] = [];
  const consumedBuiltinIds = new Set<string>();
  for (const remoteItem of remote) {
    const matched = byId.get(remoteItem.id) ?? byIntent.get(remoteItem.intentKey);
    if (matched) consumedBuiltinIds.add(matched.id);
    merged.push(remoteItem);
  }
  for (const item of builtin) {
    if (!consumedBuiltinIds.has(item.id)) {
      merged.push(item);
    }
  }
  return merged;
}

function readPersistedCache(key: string): CachedStoreChatStarters | undefined {
  try {
    return persistedCatalog.get(key);
  } catch {
    return undefined;
  }
}

function writePersistedCache(key: string, entry: CachedStoreChatStarters): void {
  try {
    persistedCatalog.set(key, entry);
  } catch (err) {
    log.debug({ err, key }, 'Failed to persist chat starters store catalog cache');
  }
}

export interface LoadedChatStarterCatalog {
  catalogSource: 'store' | 'cache' | 'builtin';
  entries: ChatStarterCatalogEntry[];
  fetchedAt?: number;
}

export async function loadChatStarterCatalog(options: {
  config: Config;
  locale: ChatStarterLocale;
  forceRefresh?: boolean;
  now?: number;
  fetcher?: typeof listStoreChatStarters;
}): Promise<LoadedChatStarterCatalog> {
  const now = options.now ?? Date.now();
  const builtin = listBuiltinExploreChatStarters(options.locale);
  const storeBaseUrl = resolveSkillsStoreBaseUrl(options.config);
  const key = cacheKey(storeBaseUrl, options.locale);

  const cached = memoryCache.get(key) ?? readPersistedCache(key);
  if (cached && !memoryCache.has(key)) {
    memoryCache.set(key, cached);
  }

  const cacheFresh = Boolean(cached && now - cached.fetchedAt < STORE_CATALOG_TTL_MS);
  if (!options.forceRefresh && cacheFresh && cached) {
    return {
      catalogSource: 'cache',
      entries: mergeChatStarterCatalogEntries(builtin, cached.items),
      fetchedAt: cached.fetchedAt,
    };
  }

  const lastFailureAt = failureCooldown.get(key) ?? 0;
  if (!options.forceRefresh && lastFailureAt > 0 && now - lastFailureAt < STORE_NEGATIVE_COOLDOWN_MS) {
    if (cached) {
      return {
        catalogSource: 'cache',
        entries: mergeChatStarterCatalogEntries(builtin, cached.items),
        fetchedAt: cached.fetchedAt,
      };
    }
    return { catalogSource: 'builtin', entries: builtin };
  }

  const fetchCatalog = options.fetcher ?? listStoreChatStarters;
  try {
    const response = await fetchCatalog(options.config, options.locale);
    const remoteEntries = response.items.map(toCatalogEntry);
    const nextCache: CachedStoreChatStarters = {
      storeBaseUrl,
      locale: options.locale,
      fetchedAt: now,
      ...(response.version ? { version: response.version } : {}),
      items: remoteEntries,
    };
    memoryCache.set(key, nextCache);
    failureCooldown.delete(key);
    writePersistedCache(key, nextCache);
    return {
      catalogSource: remoteEntries.length > 0 ? 'store' : 'builtin',
      entries: mergeChatStarterCatalogEntries(builtin, remoteEntries),
      fetchedAt: now,
    };
  } catch (err) {
    failureCooldown.set(key, now);
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.debug({ storeBaseUrl, locale: options.locale, errorMessage }, `Chat starters store catalog unavailable; falling back locally: ${errorMessage}`);
    if (cached) {
      return {
        catalogSource: 'cache',
        entries: mergeChatStarterCatalogEntries(builtin, cached.items),
        fetchedAt: cached.fetchedAt,
      };
    }
    return { catalogSource: 'builtin', entries: builtin };
  }
}

export function resetChatStartersStoreCatalogCacheForTest(): void {
  memoryCache.clear();
  failureCooldown.clear();
}
