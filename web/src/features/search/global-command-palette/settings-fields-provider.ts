/**
 * Field-level settings index for the global command palette.
 *
 * Each entry represents a specific settings field (e.g. "temperature",
 * "gateway port", "TTS provider") so users can cmd-K → type a field name
 * → jump directly to the relevant settings page.
 *
 * This is a static definition — no API calls needed. The palette merges
 * these seeds with other hit sources (routes, quick settings, etc.).
 */

import type { GlobalHit } from '@/features/search/global-command-palette/types';
import { AGENTS_APP_LIST_PATH } from '@/features/agents/agents-app-path';
import { CHANNELS_HUB_PATH } from '@/features/channels/channels-routes';
import { isAppPathBlockedByCloudMode } from '@/navigation/settings-nav-visibility';
import type { StoredLanguage } from '@/lib/storage';
import type { NavigateFunction } from 'react-router-dom';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';

interface FieldSeed {
  id: string;
  title: string;
  subtitle: string;
  path: string;
  keywords: string[];
  advanced?: boolean;
}

function buildFieldSeeds(language: StoredLanguage): FieldSeed[] {
  const isZh = language === 'zh';

  return [
    // --- Gateway ---
    {
      id: 'field:gateway:proxy',
      title: isZh ? '联网代理' : 'Outbound Proxy',
      subtitle: isZh ? '配置模型和外部登录请求的 HTTP/HTTPS 代理' : 'HTTP/HTTPS proxy for model and OAuth requests',
      path: '/settings/gateway?tab=network',
      keywords: ['proxy', 'http_proxy', 'no_proxy', 'network', '代理', '联网'],
    },
    {
      advanced: true,
      id: 'field:gateway:port',
      title: isZh ? '网关端口' : 'Gateway Port',
      subtitle: isZh ? '设置 HTTP 网关监听端口' : 'HTTP gateway listen port',
      path: '/settings/gateway?tab=network',
      keywords: ['port', 'listen', 'http', 'server', '端口'],
    },
    {
      advanced: true,
      id: 'field:gateway:host',
      title: isZh ? '可访问范围（绑定地址）' : 'Gateway Access Scope (Bind Host)',
      subtitle: isZh ? '设置绑定的网络接口' : 'Network interface to bind',
      path: '/settings/gateway?tab=network',
      keywords: ['host', 'bind', 'interface', 'localhost', 'lan', '地址', '局域网'],
    },
    {
      id: 'field:gateway:auth',
      title: isZh ? '服务端访问密钥' : 'Server Access Token',
      subtitle: isZh ? '连入网关所需的服务端认证密钥与保护方式' : 'Server authentication method and Bearer token',
      path: '/settings/gateway?tab=security',
      keywords: ['auth', 'token', 'bearer', 'password', 'security', '认证', '密钥', '令牌'],
    },
    {
      id: 'field:gateway:security-audit',
      title: isZh ? '网关安全审计' : 'Gateway Security Audit',
      subtitle: isZh ? '实时检查网关安全配置风险与修复建议' : 'Live check of saved gateway security configuration',
      path: '/settings/gateway?tab=security',
      keywords: ['security', 'audit', 'doctor', 'check', '安全', '审计', '体检'],
    },
    {
      id: 'field:mcp-server',
      title: isZh ? '外部 AI 接入（MCP 服务）' : 'External AI Access (MCP Server)',
      subtitle: isZh ? '通过 stdio 或 Streamable HTTP + OAuth 2.1 对外开放能力' : 'Expose xopc tools over stdio or Streamable HTTP with OAuth 2.1',
      path: '/settings/mcp-server',
      keywords: ['mcp', 'oauth', 'claude', 'cursor', 'codex', 'stdio', '外部 ai'],
    },
    {
      id: 'field:updates:channel',
      title: isZh ? '软件更新与通道' : 'Software Updates & Channel',
      subtitle: isZh ? '检查新版本、切换更新通道与自动更新策略' : 'Check for updates, release channel, and auto-update policy',
      path: '/settings/updates',
      keywords: ['update', 'channel', 'auto', 'version', 'stable', 'beta', '更新', '版本'],
    },

    // --- Global agent defaults ---
    {
      id: 'field:agent-defaults:models',
      title: isZh ? 'Agent 全局模型' : 'Global agent models',
      subtitle: isZh ? '设置所有 Agent 继承的模型与回退' : 'Set inherited models and fallbacks',
      path: '/settings/capabilities/models',
      keywords: ['agent defaults', 'model intents', 'fallbacks', 'llm', '全局默认', '模型意图'],
    },
    {
      id: 'field:agent-defaults:skills',
      title: isZh ? 'Agent 全局技能' : 'Global agent skills',
      subtitle: isZh ? '设置所有 Agent 默认可用或排除的技能' : 'Set skills enabled or excluded for every agent',
      path: '/settings/agent-defaults?panel=skills',
      keywords: ['agent defaults', 'skills', 'inherit', '全局默认', '技能', '继承'],
    },
    {
      id: 'field:agent-defaults:tools',
      title: isZh ? 'Agent 全局工具权限' : 'Global agent tool permissions',
      subtitle: isZh ? '设置所有 Agent 继承的 allow、ask 或 deny 策略' : 'Set inherited allow, ask, or deny policies',
      path: '/settings/agent-defaults?panel=tools',
      keywords: ['agent defaults', 'tools', 'permissions', 'allow', 'ask', 'deny', '工具权限'],
    },
    {
      advanced: true,
      id: 'field:agent-defaults:runtime',
      title: isZh ? 'Agent 全局运行限制' : 'Global agent runtime limits',
      subtitle: isZh ? '设置继承的轮次和超时' : 'Set inherited turn and timeout limits',
      path: '/settings/agent-defaults?panel=runtime',
      keywords: ['agent defaults', 'runtime', 'turns', 'timeout', '运行限制'],
    },

    // --- Agent-specific profile ---
    {
      id: 'field:agent:profile',
      title: isZh ? 'Agent 个性' : 'Agent personality',
      subtitle: isZh ? '设置名称、个性指令和可选覆盖' : 'Set the name, personality, and optional overrides',
      path: AGENTS_APP_LIST_PATH,
      keywords: ['agent', 'profile', 'personality', 'instructions', 'agent 个性', '指令'],
    },
    {
      id: 'field:agent:workspace',
      title: isZh ? 'Agent 工作目录' : 'Agent workspace',
      subtitle: isZh ? '按需覆盖该 Agent 的自动工作目录' : 'Optionally override the automatic workspace',
      path: AGENTS_APP_LIST_PATH,
      keywords: ['workspace', 'directory', 'folder', 'path', 'cwd', '工作目录'],
    },

    // --- Browser settings ---
    {
      id: 'field:agent:browser',
      title: isZh ? '浏览器自动化' : 'Browser automation',
      subtitle: isZh ? '启用 browser 工具' : 'Enable the browser tool',
      path: '/settings/agent-browser',
      keywords: ['browser', 'browser_use', 'automation', '浏览器'],
    },
    {
      id: 'field:agent:browser-extension',
      title: isZh ? 'Chrome 扩展连接' : 'Chrome extension bridge',
      subtitle: isZh ? '安装扩展并启动 WebSocket 桥接' : 'Install extension and start the bridge',
      path: '/settings/agent-browser',
      keywords: ['extension', 'chrome', 'bridge', 'websocket', '扩展', '桥接'],
    },
    {
      id: 'field:agent:browser-playwright',
      title: isZh ? '安装 Playwright Chromium' : 'Install Playwright Chromium',
      subtitle: isZh ? '本地 Playwright 后端就绪检查' : 'Local Playwright backend setup',
      path: '/settings/agent-browser',
      keywords: ['playwright', 'chromium', 'install', 'local', '安装'],
    },
    {
      id: 'field:agent:browser-headless',
      title: isZh ? '浏览器无头模式' : 'Browser headless mode',
      subtitle: isZh ? '隐藏浏览器窗口' : 'Run without a visible window',
      path: '/settings/agent-browser',
      keywords: ['headless', 'window', 'visible', '无头'],
    },
    {
      advanced: true,
      id: 'field:agent:browser-private-urls',
      title: isZh ? '允许内网 URL' : 'Allow private URLs',
      subtitle: isZh ? '浏览器导航安全限制' : 'Browser navigation security policy',
      path: '/settings/agent-browser',
      keywords: ['private', 'internal', 'localhost', 'security', '内网', '安全'],
    },

    // --- Voice (STT/TTS) ---
    {
      id: 'field:voice:sttProvider',
      title: isZh ? 'STT 语音识别提供商' : 'STT Provider',
      subtitle: isZh ? '语音转文字服务商' : 'Speech-to-text service provider',
      path: '/settings/capabilities/models?configure=transcription',
      keywords: ['stt', 'speech', 'recognition', 'whisper', 'deepgram', '语音识别'],
    },
    {
      id: 'field:voice:ttsProvider',
      title: isZh ? 'TTS 语音合成提供商' : 'TTS Provider',
      subtitle: isZh ? '文字转语音服务商' : 'Text-to-speech service provider',
      path: '/settings/capabilities/models?configure=speech',
      keywords: ['tts', 'speech', 'synthesis', 'voice', 'elevenlabs', '语音合成'],
    },

    // --- Web Search ---
    {
      id: 'field:search:engine',
      title: isZh ? '搜索引擎' : 'Web Search Engine',
      subtitle: isZh ? '联网搜索使用的引擎' : 'Engine for web search tool',
      path: '/settings/capabilities/search',
      keywords: ['search', 'engine', 'tavily', 'serper', 'brave', 'bing', '搜索引擎'],
    },

    // --- Automations ---
    {
      id: 'field:automations:enabled',
      title: isZh ? '自动化' : 'Automations',
      subtitle: isZh ? '创建和管理自动化' : 'Create and manage automations',
      path: '/tasks/automations',
      keywords: ['automation', 'automations', 'scheduler', 'timer', '自动化', '调度'],
    },
    {
      id: 'field:automations:runs',
      title: isZh ? '自动化运行记录' : 'Automation Runs',
      subtitle: isZh ? '查看自动化执行历史' : 'Review automation run history',
      path: '/tasks/automations',
      keywords: ['automation', 'runs', 'history', '自动化', '历史'],
    },

    // --- Channels ---
    {
      id: 'field:channels:telegram',
      title: isZh ? 'Telegram Bot Token' : 'Telegram Bot Token',
      subtitle: isZh ? '配置 Telegram 频道连接' : 'Configure Telegram channel connection',
      path: CHANNELS_HUB_PATH,
      keywords: ['telegram', 'bot', 'token', 'channel', '频道'],
    },
    {
      id: 'field:channels:dmPolicy',
      title: isZh ? '私聊接入策略' : 'DM Access Policy',
      subtitle: isZh ? 'Telegram 私聊白名单/配对策略' : 'Telegram DM allowlist/pairing policy',
      path: CHANNELS_HUB_PATH,
      keywords: ['dm', 'policy', 'pairing', 'allowlist', 'access', '私聊', '策略'],
    },

    // --- MCP ---
    {
      id: 'field:mcp:servers',
      title: isZh ? 'MCP 服务器配置' : 'MCP Servers',
      subtitle: isZh ? '外部 MCP 工具服务器列表' : 'External MCP tool server registry',
      path: '/capabilities/connectors',
      keywords: ['mcp', 'server', 'tools', 'external', 'stdio', '服务器', 'connector'],
    },

    // --- Memory & Privacy ---
    {
      id: 'field:memory:privacy',
      title: isZh ? '长期记忆与隐私策略' : 'Long-Term Memory & Privacy',
      subtitle: isZh ? '开关长期记忆、对话引用显示与敏感信息写入策略' : 'Toggle long-term memory, chat references, and sensitive data policy',
      path: '/user-model?pane=settings',
      keywords: ['memory', 'privacy', 'profile', 'sensitive', 'export', '记忆', '隐私', '画像', '敏感信息'],
    },

    // --- Remote Access ---
    {
      id: 'field:tunnel:enabled',
      title: isZh ? '公网隧道' : 'Public Tunnel',
      subtitle: isZh ? 'FRP 远程访问隧道开关' : 'FRP remote access tunnel toggle',
      path: '/settings/remote-access',
      keywords: ['tunnel', 'frp', 'remote', 'public', 'ngrok', '隧道', '远程'],
    },
  ];
}

export function buildSettingsFieldHits(
  language: StoredLanguage,
  navigate: NavigateFunction,
  closePalette: () => void,
  groupLabel: string,
): Array<Omit<GlobalHit, 'rank'>> {
  return buildFieldSeeds(language)
    .filter((seed) => {
      const pathname = seed.path.split('?')[0] ?? seed.path;
      return !isAppPathBlockedByCloudMode(pathname);
    })
    .map((seed) => ({
    kind: 'setting' as const,
    id: seed.id,
    title: seed.title,
    subtitle: seed.advanced ? `${language === "zh" ? "高级设置" : "Advanced settings"} · ${seed.subtitle}` : seed.subtitle,
    groupLabel,
    keywords: seed.keywords,
    run: () => {
      if (seed.advanced) useUiPreferencesStore.getState().setSettingsMode("advanced");
      closePalette();
      navigate(seed.path);
    },
  }));
}
