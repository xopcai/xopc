import type { McpConnectionProbe } from '../../../../../agent/mcp/connection-setup.js';
import type { Field, Panel, PanelAction, Translator } from '../types.js';
import {
  isManagedSetup,
  type AuthMethod,
  type Candidate,
  type Flow,
} from './config-import.js';

export function authOptions(t: Translator): NonNullable<Field['options']> {
  return [
    { id: 'auto', label: t('自动探测', 'Detect automatically') },
    { id: 'oauth', label: t('OAuth 浏览器授权', 'OAuth in browser') },
    { id: 'bearer', label: 'Bearer Token' },
    { id: 'apiKey', label: 'API Key' },
    { id: 'headers', label: t('自定义请求头', 'Custom request headers') },
    { id: 'none', label: t('无需认证', 'No authentication') },
  ];
}

export function backAction(t: Translator): PanelAction {
  return { id: 'edit', label: t('返回', 'Back') };
}

export function reviewSummary(candidate: Candidate | undefined, t: Translator): Partial<Panel> {
  if (!candidate) return {};
  const { server } = candidate;
  const transport = server.type === 'sse' ? t('旧版 SSE', 'Legacy SSE') : 'Streamable HTTP';
  const network = server.xopcPrivateNetwork ? t('Gateway 内网', 'Gateway private network') : transport;
  return {
    headline: candidate.name,
    subtitle: typeof server.url === 'string'
      ? `${server.url} · ${network}${server.xopcPrivateNetwork && server.type === 'sse' ? ` · ${transport}` : ''}`
      : t('在 Gateway 上运行 · stdio', 'Runs on the Gateway · stdio'),
  };
}

export function connectionSummary(flow: Flow, t: Translator): Partial<Panel> {
  return flow.installed ? { headline: flow.installed.name, ...flow.installed.guide } : reviewSummary(flow.candidate, t);
}

export function entryPanel(t: Translator, options: {
  candidate?: Candidate;
  method?: AuthMethod;
  message?: string;
  allowStdio?: boolean;
} = {}): Panel {
  const server = options.candidate?.server;
  return {
    message: options.message,
    fields: [
      { id: 'target', label: t('服务地址或 JSON', 'Server URL or JSON'), type: 'multiline', format: 'url',
        required: true, retain: true, pasteable: true,
        value: typeof server?.url === 'string' ? server.url : '',
        hint: 'https://example.com/mcp',
        description: t('支持远程 MCP 地址或 JSON 配置', 'Remote MCP URL or JSON snippet') },
      { id: 'id', label: t('名称（选填）', 'Name (optional)'), type: 'text', value: options.candidate?.name ?? '',
        hint: t('默认使用域名', 'Defaults to domain'), advanced: true },
      { id: 'authMethod', label: t('认证方式', 'Authentication'), type: 'select', value: options.method ?? 'auto',
        advanced: true, options: authOptions(t) },
      { id: 'token', label: 'Bearer Token', type: 'secret', pasteable: true, advanced: true,
        hint: t('粘贴令牌', 'Paste token'),
        visibleWhen: { field: 'authMethod', value: 'bearer' } },
      { id: 'apiKeyHeader', label: t('请求头名称', 'Header name'), type: 'text', advanced: true,
        value: 'X-API-Key', hint: 'X-API-Key',
        visibleWhen: { field: 'authMethod', value: 'apiKey' } },
      { id: 'apiKey', label: 'API Key', type: 'secret', pasteable: true, advanced: true,
        hint: t('粘贴密钥', 'Paste key'),
        visibleWhen: { field: 'authMethod', value: 'apiKey' } },
      { id: 'requestHeaders', label: t('请求头', 'Request headers'), type: 'headers', advanced: true,
        keyLabel: t('名称', 'Name'), valueLabel: t('值', 'Value'),
        keyPlaceholder: 'Authorization', addLabel: t('添加请求头', 'Add header'), maxItems: 16,
        visibleWhen: { field: 'authMethod', value: 'headers' } },
      { id: 'transport', label: t('传输协议', 'Transport'), type: 'select', value: server?.type === 'sse' ? 'sse' : 'http',
        advanced: true, options: [
          { id: 'http', label: 'Streamable HTTP' }, { id: 'sse', label: t('旧版 SSE', 'Legacy SSE') },
        ] },
      { id: 'network', label: t('网络范围', 'Network scope'), type: 'select', value: server?.xopcPrivateNetwork ? 'private' : 'auto',
        advanced: true, options: [
          { id: 'auto', label: t('自动识别', 'Detect automatically') }, { id: 'private', label: t('Gateway 内网', 'Gateway private network') },
        ] },
      ...(options.allowStdio ? [
        { id: 'command', label: t('电脑端命令（选填）', 'Host command (optional)'), type: 'text' as const, format: 'code' as const,
          value: server?.command ?? '', hint: 'npx / uvx / node', advanced: true },
        { id: 'args', label: t('命令参数（选填）', 'Command arguments (optional)'), type: 'multiline' as const, format: 'code' as const,
          value: server?.args?.join('\n') ?? '', hint: t('每行一个参数', 'One argument per line'), advanced: true },
        { id: 'cwd', label: t('工作目录（选填）', 'Working directory (optional)'), type: 'text' as const, format: 'code' as const,
          value: server?.cwd ?? '', hint: t('默认使用 Gateway 工作区', 'Defaults to the Gateway workspace'), advanced: true },
        { id: 'mcp-env', label: t('环境变量（选填）', 'Environment variables (optional)'), type: 'headers' as const, retain: true,
          keyLabel: t('变量名', 'Variable name'), valueLabel: t('变量值', 'Variable value'),
          keyPlaceholder: 'API_KEY', addLabel: t('添加变量', 'Add variable'), maxItems: 32, advanced: true },
      ] : []),
    ],
    advancedLabel: t('高级选项', 'Advanced options'),
    detailsLabel: t('连接与数据说明', 'Connection and data'),
    details: t('检查由 Gateway 执行，验证通过后自动启用。使用工具时，任务数据可能发送给服务。',
      'The Gateway checks and enables the connection once verified. Tool calls may send task data to the service.'),
    actions: [
      { id: 'connect', label: t('连接', 'Connect') },
      ...(options.allowStdio ? [{ id: 'review-command', label: t('审阅命令并连接', 'Review command'), advanced: true }] : []),
    ],
  };
}

export function previewPanel(flow: Flow, t: Translator): Panel {
  const candidates = flow.candidates ?? [];
  const skipped = flow.unsupported ?? 0;
  return {
    flow: flow.id,
    headline: t('选择要连接的服务', 'Choose a server'),
    message: skipped
      ? t(`发现 ${candidates.length} 个服务，另有 ${skipped} 项暂不支持。`, `Found ${candidates.length} servers. ${skipped} other entries are unsupported on mobile.`)
      : t(`发现 ${candidates.length} 个服务，选择一个即可连接。`, `Found ${candidates.length} servers. Select one to connect.`),
    fields: [{
      id: 'selection',
      label: t('服务', 'Server'),
      type: 'select',
      value: String(Math.max(0, candidates.indexOf(flow.selected ?? candidates[0]))),
      options: candidates.map((item, index) => ({
        id: String(index),
        label: `${item.name} · ${typeof item.server.url === 'string' ? item.server.url.replace(/^https?:\/\//, '').slice(0, 112)
          : t('命令启动', 'Command')}`,
      })),
    }],
    actions: [{ id: 'select', label: t('连接所选服务', 'Connect selected') }, backAction(t)],
  };
}

export function needsAuthPanel(flow: Flow, t: Translator, message?: string | null): Panel {
  flow.phase = 'auth';
  const initial = flow.method && flow.method !== 'auto' && flow.method !== 'oauth'
    ? flow.method : flow.rejectedHeaders ? 'headers' : 'bearer';
  const apiKey = { field: 'method', value: 'apiKey' };
  const previousKeyHeader = flow.method === 'apiKey' ? Object.keys(flow.candidate?.server.headers ?? {})[0] : undefined;
  const resolvedMessage = message === null ? undefined : (message ?? t('请输入认证信息', 'Enter credentials to connect'));
  return {
    flow: flow.id,
    ...connectionSummary(flow, t),
    ...(resolvedMessage ? { message: resolvedMessage } : {}),
    fields: [
      { id: 'method', label: t('认证方式', 'Authentication'), type: 'select', required: true, value: initial, options: authOptions(t) },
      { id: 'token', label: 'Bearer Token', type: 'secret', required: true, pasteable: true,
        hint: t('粘贴令牌', 'Paste token'),
        visibleWhen: { field: 'method', value: 'bearer' } },
      { id: 'apiKeyHeader', label: t('请求头名称', 'Header name'), type: 'text', required: true,
        value: previousKeyHeader ?? 'X-API-Key', hint: 'X-API-Key', visibleWhen: apiKey },
      { id: 'apiKey', label: 'API Key', type: 'secret', required: true, pasteable: true,
        hint: t('粘贴密钥', 'Paste key'), visibleWhen: apiKey },
      { id: 'requestHeaders', label: t('请求头', 'Request headers'), type: 'headers',
        keyLabel: t('名称', 'Name'), valueLabel: t('值', 'Value'),
        keyPlaceholder: 'Authorization', addLabel: t('添加请求头', 'Add header'), maxItems: 16,
        visibleWhen: { field: 'method', value: 'headers' } },
    ],
    actions: [
      { id: 'verify', label: flow.installed ? t('验证并保存', 'Verify and save') : t('验证并连接', 'Verify and connect') },
      backAction(t),
    ],
  };
}

export function oauthReadyPanel(flow: Flow, t: Translator, message?: string): Panel {
  flow.phase = 'oauth';
  return {
    flow: flow.id,
    ...connectionSummary(flow, t),
    message: message ?? t('在服务商页面登录授权后即可完成连接。', 'Sign in with the provider to finish connecting.'),
    actions: [
      { id: 'authorize', label: t('打开浏览器授权', 'Authorize in browser') },
      { id: 'oauth-settings', label: t('OAuth 客户端设置', 'OAuth client settings'), advanced: true },
      ...(!isManagedSetup(flow) ? [{ id: 'change-auth', label: t('改用访问密钥', 'Use access key instead'), advanced: true }] : []),
      backAction(t),
    ],
  };
}

export function oauthSettingsPanel(flow: Flow, t: Translator): Panel {
  flow.phase = 'oauth-settings';
  const oauth = flow.candidate!.server.oauth;
  return {
    flow: flow.id,
    ...connectionSummary(flow, t),
    message: t('仅当服务商要求预注册客户端时填写。', 'Only needed if the provider requires a pre-registered OAuth client.'),
    fields: [
      { id: 'oauthClientId', label: t('客户端 ID', 'Client ID'), type: 'text', format: 'code', value: oauth?.clientId, pasteable: true },
      { id: 'oauthClientSecret', label: t('客户端密钥', 'Client secret'), type: 'secret', pasteable: true,
        hint: oauth?.clientSecret ? t('留空保留已配置的密钥', 'Leave blank to keep the configured secret') : undefined },
      { id: 'oauthScope', label: t('权限范围', 'Scope'), type: 'text', format: 'code', value: oauth?.scope },
      { id: 'oauthCallbackPort', label: t('本地回调端口', 'Local callback port'), type: 'text', format: 'code',
        value: oauth?.callbackPort?.toString(), hint: '1024–65535',
        description: t('如服务商要求固定回调地址，请注册 http://127.0.0.1:<端口>/callback。', 'If required, register http://127.0.0.1:<port>/callback.') },
      ...(!isManagedSetup(flow) ? [{
        id: 'requestHeaders', label: t('附加请求头', 'Additional request headers'), type: 'headers' as const,
        description: t('留空保留已配置的请求头。Authorization 由 OAuth 提供。', 'Leave blank to keep existing headers. OAuth supplies Authorization.'),
        keyLabel: t('请求头名称', 'Header name'), valueLabel: t('请求头值', 'Header value'),
        addLabel: t('添加请求头', 'Add header'), maxItems: 16,
      }] : []),
    ],
    actions: [
      { id: 'save-oauth-settings', label: t('应用并授权', 'Apply and authorize') },
      { id: 'back-to-oauth', label: t('返回授权', 'Back to authorization') },
      backAction(t),
    ],
  };
}

export function retryPanel(flow: Flow, t: Translator, result: McpConnectionProbe): Panel {
  flow.phase = 'retry';
  const stdio = flow.candidate?.server.type === 'stdio';
  const message = stdio
    ? t('程序未通过 MCP 检查。请核对 Gateway 上的可执行程序、工作目录和依赖。',
      'The program did not pass the MCP check. Verify the executable, working directory, and dependencies on the Gateway.')
    : result.errorCode === 'rate_limited'
      ? t('服务请求过于频繁，请稍后重试。', 'The service is rate limiting requests. Try again shortly.')
      : result.errorCode === 'not_found' || result.errorCode === 'invalid_response'
        ? t('此地址未返回有效的 MCP 响应，请核对服务地址。', 'This address did not return a valid MCP response. Check the URL.')
        : result.errorCode === 'access_denied'
          ? t('服务拒绝访问，请检查凭据或访问权限。', 'Access was denied. Check your credentials or access permissions.')
          : t('无法连接到此服务，请检查地址和网络后重试。', 'Could not reach this service. Check the URL and network, then try again.');
  return {
    flow: flow.id,
    ...connectionSummary(flow, t),
    message,
    actions: [{ id: 'retry', label: stdio ? t('再次运行并连接', 'Run and connect again') : t('重试连接', 'Try again') }, backAction(t)],
  };
}

export function reviewPanel(flow: Flow, candidate: Candidate, t: Translator): Panel {
  flow.phase = 'review';
  const { server } = candidate;
  const stdio = server.type === 'stdio';
  const command = JSON.stringify([server.command, ...(server.args ?? [])]);
  const variables = Object.keys(server.env ?? {});
  const message = stdio
    ? t('确认后，Gateway 会在主机上启动下面的程序并自动完成连接。', 'Confirm to start the program on the Gateway host and connect.')
    : t('此地址由 Gateway 所在网络访问。localhost 指向 Gateway 主机。', 'The Gateway accesses this address from its own network. Localhost refers to the Gateway host.');
  const details = stdio ? [
    command,
    t(`工作目录  ${server.cwd}`, `Working directory  ${server.cwd}`),
    ...(variables.length ? [t(`环境变量  ${variables.join(', ')}`, `Environment variables  ${variables.join(', ')}`)] : []),
  ].join('\n') : undefined;
  return {
    flow: flow.id,
    ...reviewSummary(candidate, t),
    message,
    reviewText: details,
    actions: [{ id: 'confirm-check', label: stdio ? t('确认并连接', 'Confirm and connect') : t('确认内网连接', 'Confirm private connection') }, backAction(t)],
  };
}

export function authorizingPanel(
  flow: Flow,
  t: Translator,
  authorizationUrl: string | undefined,
  acceptsRedirect: boolean,
): Panel {
  const needsManualCallbackFallback = Boolean(acceptsRedirect && !flow.hasCallbackRelay);
  return {
    flow: flow.id,
    ...connectionSummary(flow, t),
    authorizationUrl,
    autoOpen: true,
    pollAction: 'status',
    message: authorizationUrl
      ? flow.hasCallbackRelay
        ? t('请在浏览器中完成授权，授权后会自动返回并启用连接。', 'Finish signing in with the provider. You will be returned automatically.')
        : t('请在浏览器中完成授权；若跳转后页面无法打开，请复制地址栏粘贴到下方完成连接。',
          'Finish signing in in the browser. If the final localhost page fails to open, copy its address bar and paste it below.')
      : t('正在打开服务商授权页…', 'Preparing provider authorization…'),
    fields: acceptsRedirect ? [{
      id: 'callback',
      label: t('浏览器回调地址', 'Browser callback URL'),
      type: 'secret',
      pasteable: true,
      advanced: !needsManualCallbackFallback,
      hint: t('粘贴授权后浏览器最终打开的地址', 'Paste the final browser address after authorizing'),
    }] : undefined,
    actions: [
      ...(acceptsRedirect ? [{
        id: 'callback',
        label: t('提交回调完成授权', 'Finish authorization'),
        advanced: !needsManualCallbackFallback,
      }] : []),
      { id: 'oauth-settings', label: t('OAuth 客户端设置', 'OAuth client settings'), advanced: true },
      ...(!isManagedSetup(flow) ? [{ id: 'change-auth', label: t('改用访问密钥', 'Use access key instead'), advanced: true }] : []),
      backAction(t),
    ],
  };
}
