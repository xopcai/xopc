import type { StoredLanguage } from '@/lib/storage';
import { messages, tabLabel, type Tab } from '@/i18n/messages';
import { capabilitySettingsPath, pathForTab } from '@/navigation';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import {
  isAppPathBlockedByCloudMode,
  isSettingsPathVisibleInMode,
  isSettingsTabVisibleInMode,
} from '@/navigation/settings-nav-visibility';
import { AGENTS_APP_LIST_PATH } from '@/features/agents/agents-app-path';
import { CHANNELS_HUB_PATH, channelDetailPath } from '@/features/channels/channels-routes';
import { capabilityPath } from '@/navigation/product-navigation';
import { useSettingsModeStore } from '@/stores/settings-mode-store';

export type RouteHitSeed = {
  id: string;
  title: string;
  subtitle?: string;
  path: string;
  keywords?: string[];
};

/**
 * Tabs for which the command palette offers a deep-link shortcut.
 *
 * Agent management lives in the capability center; browser automation
 * remains a standalone agent-related settings route.
 */
const AGENT_SETTINGS_PALETTE_TABS: readonly Tab[] = ['settingsAgentBrowser'];

const AGENT_SETTINGS_ROUTE_KEYWORDS: Partial<Record<Tab, string[]>> = {
  settingsAgentBrowser: ['browser', 'playwright', 'automation'],
};

function buildAgentSettingsRouteSeeds(language: StoredLanguage, settingsMode: ReturnType<typeof useSettingsModeStore.getState>['mode']): RouteHitSeed[] {
  const m = messages(language);
  const subtitle = m.commandPalette.routes.agentsSubtitle;
  return AGENT_SETTINGS_PALETTE_TABS.filter((tab) =>
    isSettingsTabVisibleInMode(tab, settingsMode),
  ).map((tab) => ({
    id: `route:settings:agent:${tab}`,
    title: tabLabel(language, tab),
    subtitle,
    path: pathForTab(tab),
    keywords: ['agent', 'manifest', 'preset', 'config', ...(AGENT_SETTINGS_ROUTE_KEYWORDS[tab] ?? [])],
  }));
}

function filterRouteSeedsBySettingsMode(
  seeds: RouteHitSeed[],
  settingsMode: ReturnType<typeof useSettingsModeStore.getState>['mode'],
): RouteHitSeed[] {
  const cloudMode = isCloudModeEnabled();
  return seeds.filter((seed) => {
    if (cloudMode && seed.id === 'route:agents:external') {
      return false;
    }
    const pathname = seed.path.split('?')[0] ?? seed.path;
    if (isAppPathBlockedByCloudMode(pathname)) {
      return false;
    }
    return isSettingsPathVisibleInMode(pathname, settingsMode);
  });
}

export function buildRouteSeeds(language: StoredLanguage): RouteHitSeed[] {
  const m = messages(language);
  const r = m.commandPalette.routes;
  const ch = m.channelsSettings;
  const settingsMode = useSettingsModeStore.getState().mode;
  return filterRouteSeedsBySettingsMode(
    [
    {
      id: 'route:chat',
      title: m.nav.chat,
      subtitle: r.chatSubtitle,
      path: '/chat',
      keywords: ['chat', 'new', 'compose', 'assistant'],
    },
    {
      id: 'route:agents',
      title: m.nav.agents,
      subtitle: r.agentsSubtitle,
      path: AGENTS_APP_LIST_PATH,
      keywords: ['agent', 'persona', 'switch'],
    },
    {
      id: 'route:agents:external',
      title: language === 'zh'
        ? '接入外部 Agent（Claude Code / Codex / Antigravity）'
        : 'Connect external agents (Claude Code / Codex / Antigravity)',
      subtitle: language === 'zh'
        ? '复用本机编程 Agent 订阅，叠加记忆上下文、内置浏览器与手机远程控制'
        : 'Reuse local coding CLI subscriptions with memory, built-in browser, and mobile control',
      path: `${AGENTS_APP_LIST_PATH}?tab=external`,
      keywords: [
        'external',
        'agent',
        'claude',
        'claude code',
        'codex',
        'antigravity',
        'agy',
        'coding',
        'cli',
        'runtime',
        '外部',
        '外部智能体',
        '外部 agent',
        '编程',
      ],
    },
    {
      id: 'route:extensions',
      title: m.nav.extensions,
      subtitle: r.extensionsSubtitle,
      path: capabilityPath('extensions'),
      keywords: ['extension', 'plugin', 'addon'],
    },
    {
      id: 'route:local-apps',
      title: m.nav.localApps,
      subtitle: r.localAppsSubtitle,
      path: '/apps',
      keywords: ['app', 'apps', 'local app', 'tool', 'workshop', 'coder', '应用', '本地应用', '工具', '工坊'],
    },
    {
      id: 'route:usage',
      title: m.nav.usage,
      subtitle: r.usageSubtitle,
      path: '/settings/usage',
      keywords: ['usage', 'cost', 'tokens', 'model', '用量', '费用'],
    },
    {
      id: 'route:logs',
      title: m.nav.logs,
      subtitle: r.logsSubtitle,
      path: '/settings/logs',
      keywords: ['debug', 'errors'],
    },
    {
      id: 'route:skills',
      title: m.nav.skills,
      subtitle: r.skillsSubtitle,
      path: capabilityPath('skills'),
      keywords: ['tools', 'catalog'],
    },
    {
      id: 'route:connectors',
      title: m.nav.connectors,
      subtitle: r.connectorsSubtitle,
      path: capabilityPath('connectors'),
      keywords: ['connector', 'mcp', 'registry', 'integration', 'tools'],
    },
    {
      id: 'route:devices',
      title: isCloudModeEnabled() ? (language === 'zh' ? '本机桥接' : 'Local bridge') : m.nav.settingsDevices,
      subtitle: isCloudModeEnabled()
        ? (language === 'zh' ? '管理 Cloud Companion 桌面端与本机 Chrome 桥接' : 'Manage Cloud Companion desktop and local Chrome bridges')
        : (language === 'zh' ? '管理已配对的手机与本机浏览器' : 'Manage paired phones and local browsers'),
      path: capabilityPath('devices'),
      keywords: ['device', 'devices', 'phone', 'mobile', 'pairing', 'qr', 'companion', 'bridge', '设备', '手机', '配对', '桥接'],
    },
    {
      id: 'route:memory',
      title: language === 'zh' ? '记忆与个人画像' : 'Memory & profile',
      subtitle: language === 'zh' ? '查看和编辑 AI 记住的偏好、主题笔记与修订记录' : 'Inspect and edit remembered preferences, topics, and revisions',
      path: '/user-model',
      keywords: ['memory', 'profile', 'user model', 'about', '记忆', '画像', '偏好', '关于你'],
    },
    {
      id: 'route:channels',
      title: m.nav.channels,
      subtitle: r.channelsSubtitle,
      path: CHANNELS_HUB_PATH,
      keywords: ['telegram', 'weixin', 'feishu', 'channel'],
    },
    {
      id: 'route:channels:telegram',
      title: 'Telegram',
      subtitle: r.channelsSubtitle,
      path: channelDetailPath('telegram'),
      keywords: ['telegram', 'bot', 'channel', 'pairing'],
    },
    {
      id: 'route:channels:weixin',
      title: 'Weixin',
      subtitle: r.channelsSubtitle,
      path: channelDetailPath('weixin'),
      keywords: ['weixin', 'wechat', 'channel', 'qr'],
    },
    {
      id: 'route:channels:feishu',
      title: 'Feishu/Lark',
      subtitle: r.channelsSubtitle,
      path: channelDetailPath('feishu'),
      keywords: ['feishu', 'lark', 'channel'],
    },
    {
      id: 'route:channels:telegram:pairing',
      title: `Telegram — ${ch.hubPairingButton}`,
      subtitle: r.channelsSubtitle,
      path: channelDetailPath('telegram'),
      keywords: ['telegram', 'pairing', 'approve', 'dm'],
    },
    {
      id: 'route:notes',
      title: language === 'zh' ? '笔记' : 'Notes',
      subtitle: language === 'zh' ? '查看、检索和编辑全部笔记与语音记录' : 'Browse, search, and edit notes and voice captures',
      path: '/notes',
      keywords: ['note', 'notes', 'memo', 'voice', 'writing', 'doc', '笔记', '记录', '备忘', '语音'],
    },
    {
      id: 'route:calendar',
      title: language === 'zh' ? '日历与日程' : 'Calendar',
      subtitle: language === 'zh' ? '查看日程安排、会议与待办时间线' : 'View schedule, meetings, and upcoming events',
      path: '/tasks/calendar',
      keywords: ['calendar', 'schedule', 'event', 'events', 'meeting', 'agenda', '日历', '日程', '会议', '行程'],
    },
    {
      id: 'route:space',
      title: language === 'zh' ? '空间与产物' : 'Space',
      subtitle: language === 'zh' ? '查看和检索会话、任务与自动化产出的文件与成果' : 'Browse deliverables and artifacts from chats, tasks, and automations',
      path: '/space',
      keywords: ['space', 'artifact', 'artifacts', 'deliverable', 'files', 'library', '空间', '产物', '成果', '文件库'],
    },
    {
      id: 'route:tasks',
      title: language === 'zh' ? '任务' : 'Tasks',
      subtitle: language === 'zh' ? '查看、筛选和管理全部任务' : 'Browse, filter, and manage all tasks',
      path: '/tasks',
      keywords: ['task', 'tasks', 'todo', 'work', '事项', '任务', '待办', '验收'],
    },
    {
      id: 'route:projects',
      title: language === 'zh' ? '项目' : 'Projects',
      subtitle: language === 'zh' ? '查看、创建和管理所有项目及其任务、文件与设置' : 'Browse, create, and manage projects, tasks, files, and settings',
      path: '/projects',
      keywords: ['project', 'projects', 'workspace', 'repo', 'work', '事项', '项目', '工作区'],
    },
    {
      id: 'route:automations',
      title: language === 'zh' ? '自动化' : 'Automations',
      subtitle: language === 'zh' ? '管理触发器、定时任务与运行历史' : 'Triggers, actions, and run history',
      path: '/tasks/automations',
      keywords: ['automation', 'automations', 'schedule', 'history', 'scheduler', 'cron', '自动化', '定时', '触发器', '调度'],
    },
    {
      id: 'route:settings',
      title: m.nav.settings,
      subtitle: r.settingsSubtitle,
      path: '/settings/overview',
      keywords: ['config', 'status', 'providers', 'models', 'agents', 'search', 'preferences'],
    },
    {
      id: 'route:settings:capabilities:models',
      title: m.nav.settingsModels,
      subtitle: r.modelsSubtitle,
      path: capabilitySettingsPath('models'),
      keywords: [
        'api',
        'key',
        'provider',
        'openai',
        'anthropic',
        'google',
        'gpt',
        'claude',
        'gemini',
        'llm',
        '模型',
        '模型服务',
        '语音', '音色', '听写', 'voice', 'stt', 'tts', 'image',
        '服务商',
        '密钥',
      ],
    },
    {
      id: 'route:settings:capabilities:search',
      title: m.nav.settingsSearch,
      subtitle: r.searchSubtitle,
      path: capabilitySettingsPath('search'),
      keywords: ['search', 'web', 'tavily', 'serper', 'brave', '搜索', '网络搜索', '联网搜索'],
    },
    {
      id: 'route:settings:gateway',
      title: m.nav.settingsGateway,
      subtitle: r.gatewaySubtitle,
      path: '/settings/gateway',
      keywords: ['server', 'port', 'auth', 'token', 'proxy', 'security', '网关', '代理', '安全'],
    },
    {
      id: 'route:settings:mcp-server',
      title: m.nav.settingsMcpServer,
      subtitle: language === 'zh'
        ? '对外开放 xopc MCP 服务，供终端里的外部 AI 工具调用'
        : 'Expose xopc as an MCP server for external AI tools to call',
      path: '/settings/mcp-server',
      keywords: ['mcp', 'mcp server', 'oauth', 'cursor', 'stdio', 'external ai', '外部 ai', '对外 mcp'],
    },
    {
      id: 'route:settings:updates',
      title: m.nav.settingsUpdates,
      subtitle: r.updatesSubtitle,
      path: '/settings/updates',
      keywords: ['update', 'version', 'channel', 'upgrade', 'release', '更新', '版本', '自动更新'],
    },
    ...(settingsMode === 'advanced' || import.meta.env.DEV
      ? [{
          id: 'route:debug-workbench',
          title: language === 'zh' ? '智能体调试工作台' : 'Agent Debug Workbench',
          subtitle: language === 'zh'
            ? '查看完整 System Prompt、工具调用、上下文占比、记忆召回与实时执行流'
            : 'Inspect lossless System Prompts, tool calls, context budgets, memory audits, and live runs',
          path: '/debug',
          keywords: ['debug', 'workbench', 'trace', 'tracing', 'prompt', 'system prompt', 'token', 'xray', '调试', '工作台', '追踪', '提示词'],
        }]
      : []),
      ...buildAgentSettingsRouteSeeds(language, settingsMode),
  ],
    settingsMode,
  );
}
