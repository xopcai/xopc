import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { hasMcpAuthorizationHeader } from '../../../../../agent/mcp/authentication.js';
import { McpDraftError, type McpConnectionDrafts } from '../../../../../agent/mcp/connection-drafts.js';
import type { McpAuthorization } from '../../../../../agent/mcp/connection-setup.js';
import { registerMobileMcpCallbackRelay, type MobileMcpCallbackTarget } from '../../../../../agent/mcp/mobile-oauth-relay.js';
import { isManagedConnectorServer } from '../../../../../connectors/materialize.js';
import {
  useCapability,
  type Command,
  type Panel,
  type Translator,
} from '../types.js';
import {
  assertMobileStdioAllowed,
  assertOAuthHeaders,
  authSchema,
  bearerHeaders,
  browserAuthorizationUrl,
  detectInstalledAuthMethod,
  environment,
  headerMap,
  importCandidates,
  isManagedSetup,
  keyValueRows,
  linkCandidate,
  networkSchema,
  oauthSchema,
  serverAddress,
  stdioCandidate,
  TTL_MS,
  urlTransport,
  type AuthMethod,
  type Candidate,
  type Flow,
  type InstalledTarget,
  type McpSetupHost,
} from './config-import.js';
import {
  authorizingPanel,
  backAction,
  connectionSummary,
  entryPanel,
  needsAuthPanel,
  oauthReadyPanel,
  oauthSettingsPanel,
  previewPanel,
  retryPanel,
  reviewPanel,
  reviewSummary,
} from './panel-builders.js';

export { assertMobileStdioAllowed, type McpSetupHost };

export function createMobileMcpSetup(
  drafts: McpConnectionDrafts,
  readHost: () => McpSetupHost,
  publish: (owner: string, draftId: string, enable: boolean, stdio: boolean, t: Translator) => ReturnType<McpConnectionDrafts['commit']>,
) {
  const flows = new Map<string, Flow>();

  function clearRelay(flow: Flow) {
    flow.relayDispose?.();
    flow.relayDispose = undefined;
    flow.hasCallbackRelay = false;
  }

  function clearDraft(flow: Flow) {
    clearRelay(flow);
    if (flow.draftId) drafts.remove(flow.owner, flow.draftId);
    flow.draftId = undefined;
    flow.toolCount = undefined;
  }

  function renew(flow: Flow, expiresAt = Date.now() + TTL_MS) {
    clearTimeout(flow.timer);
    flow.timer = setTimeout(() => {
      if (flow.busy) { renew(flow, Date.now() + 1000); return; }
      clearDraft(flow);
      flows.delete(flow.id);
    }, Math.max(1, expiresAt - Date.now()));
    flow.timer.unref();
  }

  function newFlow(owner: string, t: Translator, callbackTarget: MobileMcpCallbackTarget): Flow {
    const owned = [...flows.values()].filter(flow => flow.owner === owner);
    if (owned.filter(flow => flow.phase !== 'saved').length >= 8) {
      const idle = owned.find(flow => !flow.busy && flow.phase !== 'authorizing' && flow.phase !== 'saved');
      if (idle) {
        clearTimeout(idle.timer);
        clearDraft(idle);
        flows.delete(idle.id);
      }
    }
    if (flows.size >= 100 || [...flows.values()].filter(flow => flow.owner === owner && flow.phase !== 'saved').length >= 8) {
      throw new McpDraftError(429, t('未完成的配置过多，请稍后重试。', 'Too many unfinished configurations. Try again shortly.'));
    }
    const id = randomUUID();
    const flow: Flow = { id, owner, callbackTarget, phase: 'preview', revision: 1, busy: false };
    flows.set(id, flow);
    renew(flow);
    return flow;
  }

  async function completeAndSave(flow: Flow, t: Translator, toolCount: number): Promise<Panel> {
    const candidate = flow.candidate!;
    const enable = candidate.server.enabled !== false;
    const result = await publish(flow.owner, flow.draftId!, enable, candidate.server.type === 'stdio', t);
    clearRelay(flow);
    const remaining = flow.candidates?.filter(item => item.id !== candidate.id) ?? [];
    const targetName = flow.installed?.name ?? candidate.name;
    const targetId = flow.installed?.serverId ?? candidate.id;
    const message = result.reloadRequired
      ? t('连接已保存，重启网关后生效。', 'Connection saved. Restart the Gateway to apply it.')
      : !enable
        ? t('连接已添加 · 已停用', 'Connection added · Disabled')
        : toolCount > 0
          ? t(`已连接 · 发现 ${toolCount} 个工具`, `Connected · ${toolCount} tools found`)
          : t('已连接 · 暂未发现工具', 'Connected · No tools found');
    const saved: Panel = {
      flow: flow.id,
      ...connectionSummary(flow, t),
      message,
      tone: 'success',
      ...(!result.reloadRequired && enable ? { chatPrompt: useCapability(targetName, targetId, t) } : {}),
      actions: [
        { id: 'done', label: t('完成', 'Done'), dismiss: true },
        ...(remaining.length ? [{ id: 'add-another', label: t('继续添加其他服务', 'Add another server') }] : []),
      ],
    };
    flow.phase = 'saved';
    flow.toolCount = toolCount;
    flow.candidate = undefined;
    flow.selected = undefined;
    flow.candidates = remaining.length ? remaining : undefined;
    flow.draftId = undefined;
    renew(flow);
    return saved;
  }

  function startAuthorization(flow: Flow, t: Translator): Promise<Panel> {
    clearRelay(flow);
    const publicOrigin = readHost().publicOrigin;
    let callbackRelayUrl: string | undefined;
    if (publicOrigin && flow.draftId) {
      const draftId = flow.draftId;
      const relay = registerMobileMcpCallbackRelay(publicOrigin, callbackUrl => {
        drafts.redirect(flow.owner, draftId, callbackUrl);
      }, { target: flow.callbackTarget });
      flow.relayDispose = relay.dispose;
      flow.hasCallbackRelay = true;
      callbackRelayUrl = relay.callbackRelayUrl;
    }
    const result = drafts.authorize(flow.owner, flow.draftId!, callbackRelayUrl ? { callbackRelayUrl } : undefined);
    return authorization(flow, t, result);
  }

  async function probe(flow: Flow, t: Translator): Promise<Panel> {
    if (flow.candidate?.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
    const result = await drafts.probe(flow.owner, flow.draftId!);
    if (result.state === 'connected') return await completeAndSave(flow, t, result.toolCount ?? 0);
    if (result.state === 'oauth_required' && flow.method === 'auto' && !isManagedSetup(flow) && flow.candidate) {
      const candidate = flow.candidate;
      flow.candidate = { ...candidate, server: { ...candidate.server, oauth: candidate.server.oauth ?? {} } };
      flow.method = 'oauth';
      return testDraft(flow, t);
    }
    if (result.state === 'oauth_required' || result.state === 'token_required' || result.state === 'auth_unknown' ||
        (flow.candidate?.server.url && result.errorCode === 'access_denied')) {
      const hasCredentials = Boolean(flow.candidate?.server.auth) || Object.keys(flow.candidate?.server.headers ?? {}).length > 0;
      if (isManagedSetup(flow)) {
        if (result.state === 'oauth_required') {
          flow.method = 'oauth';
          return await startAuthorization(flow, t);
        }
        return {
          flow: flow.id,
          ...connectionSummary(flow, t),
          message: t('连接需要有效凭据。请返回连接设置检查服务商配置。', 'The connection requires valid credentials. Return to connection settings and check the provider configuration.'),
          actions: [backAction(t)],
        };
      }
      flow.rejectedHeaders = hasCredentials;
      return needsAuthPanel(flow, t, hasCredentials
        ? t('访问被拒绝，请检查密钥或切换认证方式。', 'Access was denied. Check your key or choose another authentication method.')
        : t('此服务需要访问密钥。粘贴密钥后即可完成连接。', 'This service requires an access key. Paste it below to connect.'));
    }
    return retryPanel(flow, t, result);
  }

  async function start(flow: Flow, candidate: Candidate, method: AuthMethod, t: Translator): Promise<Panel> {
    flow.candidate = candidate;
    flow.method = method;
    flow.reviewed = false;
    if (candidate.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
    if (candidate.server.type === 'stdio' || candidate.server.xopcPrivateNetwork) return reviewPanel(flow, candidate, t);
    return connect(flow, t);
  }

  async function connect(flow: Flow, t: Translator): Promise<Panel> {
    const method = flow.method;
    if ((method === 'apiKey' || method === 'headers' || method === 'bearer') && !flow.candidate?.server.headers) {
      return needsAuthPanel(flow, t);
    }
    return testDraft(flow, t);
  }

  async function testDraft(flow: Flow, t: Translator): Promise<Panel> {
    const candidate = flow.candidate!;
    if ((candidate.server.type === 'stdio' || candidate.server.xopcPrivateNetwork) && !flow.reviewed) {
      throw new McpDraftError(409, t('请先审阅连接。', 'Review the connection first.'));
    }
    if (candidate.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
    if (flow.method === 'oauth') assertOAuthHeaders(candidate.server.headers, t);
    clearDraft(flow);
    flow.phase = 'retry';
    try {
      const draft = flow.installed
        ? await drafts.createInstalled(flow.owner, candidate.id, flow.installed.server, candidate.server)
        : await drafts.create(flow.owner, { serverId: candidate.id, server: candidate.server }, { protectCredentials: true });
      flow.draftId = draft.id;
      renew(flow, draft.expiresAt);
      return flow.method === 'oauth' ? await startAuthorization(flow, t) : await probe(flow, t);
    } catch (error) {
      if (flow.installed || !(error instanceof McpDraftError) || error.status !== 409) throw error;
      return {
        flow: flow.id,
        ...reviewSummary(candidate, t),
        message: t('此服务已添加，请返回修改地址或选择其他配置。', 'This server is already added. Go back to change the URL or select another configuration.'),
        actions: [backAction(t)],
      };
    }
  }

  async function authorization(flow: Flow, t: Translator, result: McpAuthorization): Promise<Panel> {
    if (result.state === 'connected') return await completeAndSave(flow, t, result.toolCount ?? 0);
    if (result.state === 'error' || result.state === 'cancelled') {
      clearRelay(flow);
      return oauthReadyPanel(flow, t, result.errorCode === 'client_registration_failed'
        ? t('服务商拒绝了自动客户端注册，请在「OAuth 客户端设置」填写服务商提供的客户端 ID。',
          'The provider rejected automatic client registration. Enter an approved client ID in OAuth client settings.')
        : t('授权未完成，可以重试或返回。', 'Authorization did not finish. Try again or go back.'));
    }
    flow.phase = 'authorizing';
    let authorizationUrl: string | undefined;
    if (result.authorizationUrl) {
      authorizationUrl = browserAuthorizationUrl(result.authorizationUrl, flow.candidate?.server);
      if (!authorizationUrl) {
        clearRelay(flow);
        drafts.cancelAuthorization(flow.owner, flow.draftId!);
        return oauthReadyPanel(flow, t, t('服务未提供可用的授权链接。', 'The provider did not return a usable authorization link.'));
      }
    }
    return authorizingPanel(flow, t, authorizationUrl, Boolean(result.acceptsRedirect));
  }

  async function operate(flow: Flow, t: Translator, { action, values }: Command): Promise<Panel> {
    const { owner } = flow;
    if (action === 'edit' && flow.phase !== 'saved') {
      clearDraft(flow);
      if (flow.candidates && flow.candidates.length > 1 && flow.phase !== 'preview') {
        flow.phase = 'preview';
        flow.candidate = undefined;
        flow.method = undefined;
        flow.rejectedHeaders = undefined;
        renew(flow);
        return previewPanel(flow, t);
      }
      clearTimeout(flow.timer);
      flows.delete(flow.id);
      if (flow.installed) return {};
      return entryPanel(t, { candidate: flow.candidate, method: flow.method, allowStdio: readHost().allowStdio });
    }
    if (action === 'select' && flow.phase === 'preview') {
      const index = z.string().regex(/^\d+$/).safeParse(values.selection);
      const candidate = index.success ? flow.candidates?.[Number(index.data)] : undefined;
      if (!candidate) throw new McpDraftError(400, t('请选择一个服务。', 'Select a server.'));
      flow.selected = candidate;
      return await start(flow, candidate, candidate.server.oauth ? 'oauth' : 'auto', t);
    }
    if (action === 'confirm-check' && flow.phase === 'review' && flow.candidate) {
      if (flow.candidate.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
      flow.reviewed = true;
      return await connect(flow, t);
    }
    if (action === 'verify' && flow.phase === 'auth' && flow.candidate) {
      const method = authSchema.safeParse(values.method || 'bearer');
      if (!method.success) throw new McpDraftError(400, t('请选择认证方式。', 'Choose an authentication method.'));
      const server = { ...flow.candidate.server };
      if (method.data !== 'oauth' || flow.method !== 'oauth' || hasMcpAuthorizationHeader(server.headers)) {
        server.headers = undefined;
      }
      if (method.data === 'bearer') {
        server.headers = bearerHeaders(values.token, t);
      } else if (method.data === 'apiKey') {
        server.headers = headerMap([[values.apiKeyHeader ?? 'X-API-Key', values.apiKey ?? '']], t);
      } else if (method.data === 'headers') {
        const entries = keyValueRows(values.requestHeaders, t);
        server.headers = headerMap(entries.filter(([name, value]) => name.trim() || value.trim()), t);
      }
      server.oauth = method.data === 'oauth' ? server.oauth ?? {} : undefined;
      if (method.data !== 'auto') server.auth = undefined;
      flow.candidate = { ...flow.candidate, server };
      flow.method = method.data;
      flow.rejectedHeaders = false;
      return await testDraft(flow, t);
    }
    if (action === 'change-auth' && (flow.phase === 'oauth' || flow.phase === 'authorizing') && !isManagedSetup(flow)) {
      if (flow.phase === 'authorizing' && flow.draftId) {
        clearRelay(flow);
        drafts.cancelAuthorization(owner, flow.draftId);
      }
      return needsAuthPanel(flow, t);
    }
    if (action === 'oauth-settings' && (flow.phase === 'oauth' || flow.phase === 'authorizing')) {
      if (flow.phase === 'authorizing' && flow.draftId) {
        clearRelay(flow);
        drafts.cancelAuthorization(owner, flow.draftId);
      }
      return oauthSettingsPanel(flow, t);
    }
    if (action === 'back-to-oauth' && flow.phase === 'oauth-settings') return oauthReadyPanel(flow, t);
    if (action === 'save-oauth-settings' && flow.phase === 'oauth-settings' && flow.candidate) {
      const server = flow.candidate.server;
      const current = server.oauth;
      const parsed = oauthSchema.safeParse({
        clientId: values.oauthClientId?.trim() || undefined,
        clientSecret: values.oauthClientSecret?.trim() || undefined,
        scope: values.oauthScope?.trim() || undefined,
        callbackPort: values.oauthCallbackPort?.trim() ? Number(values.oauthCallbackPort) : undefined,
      });
      if (!parsed.success) throw new McpDraftError(400, t('请检查 OAuth 客户端设置。', 'Check the OAuth client settings.'));
      const { clientId, clientSecret, scope, callbackPort } = parsed.data;
      const secret = clientSecret ?? (clientId === current?.clientId ? current?.clientSecret : undefined);
      if (secret && !clientId) throw new McpDraftError(400, t('客户端密钥需要搭配客户端 ID。', 'A client secret requires a client ID.'));
      const entries = isManagedSetup(flow) ? [] : keyValueRows(values.requestHeaders, t)
        .filter(([name, value]) => name.trim() || value.trim());
      const headers = entries.length ? headerMap(entries, t) : server.headers;
      assertOAuthHeaders(headers, t);
      flow.candidate = {
        ...flow.candidate,
        server: {
          ...server,
          headers,
          oauth: { ...current, clientId, clientSecret: secret, scope, callbackPort },
        },
      };
      flow.method = 'oauth';
      return await testDraft(flow, t);
    }
    if (action === 'retry' && flow.phase === 'retry' && flow.draftId) return await probe(flow, t);
    if (action === 'authorize' && flow.phase === 'oauth' && flow.draftId) {
      return await startAuthorization(flow, t);
    }
    if ((action === 'status' || action === 'callback') && flow.phase === 'authorizing' && flow.draftId) {
      if (action === 'callback') {
        const url = z.url().max(8192).safeParse(values.callback?.trim());
        if (!url.success) throw new McpDraftError(400, t('请粘贴完整的浏览器地址。', 'Paste the complete browser address.'));
        drafts.redirect(owner, flow.draftId, url.data);
      }
      return await authorization(flow, t, drafts.authorization(owner, flow.draftId));
    }
    if (action === 'save' && flow.phase === 'verified' && flow.draftId && flow.candidate) {
      return await completeAndSave(flow, t, flow.toolCount ?? 0);
    }
    if (action === 'add-another' && flow.phase === 'saved' && flow.candidates?.length) {
      flow.phase = 'preview';
      return previewPanel(flow, t);
    }
    if (action === 'status' && flow.phase === 'saved') {
      return {
        flow: flow.id,
        ...connectionSummary(flow, t),
        tone: 'success',
        message: flow.toolCount
          ? t(`已连接 · 发现 ${flow.toolCount} 个工具`, `Connected · ${flow.toolCount} tools found`)
          : t('连接已完成', 'Connection complete'),
        actions: [{ id: 'done', label: t('完成', 'Done'), dismiss: true }],
      };
    }
    throw new McpDraftError(409, t('此操作已失效，请返回当前配置步骤。', 'This action is no longer available. Return to the current setup step.'));
  }

  return async function mobileMcpSetup(
    owner: string,
    t: Translator,
    command?: Command,
    installed?: InstalledTarget,
    callbackTarget: MobileMcpCallbackTarget = 'standard',
  ): Promise<Panel> {
    if (!command) return entryPanel(t, { allowStdio: readHost().allowStdio });
    const { action, values } = command;
    if (installed && !command.flow && action === 'edit-auth') {
      if (isManagedConnectorServer(installed.server)) {
        throw new McpDraftError(409, t(
          '此连接的认证方式由连接器定义管理。',
          'Authentication for this connection is managed by its connector definition.',
        ));
      }
      const flow = newFlow(owner, t, callbackTarget);
      flow.installed = installed;
      flow.reviewed = true;
      flow.candidate = {
        id: installed.serverId,
        name: installed.name,
        server: { ...installed.server, displayName: installed.name },
      };
      flow.method = detectInstalledAuthMethod(installed.server);
      return {
        ...needsAuthPanel(flow, t, null),
        revision: flow.revision,
      };
    }
    if (installed && !command.flow && action === 'configure-mcp') {
      const flow = newFlow(owner, t, callbackTarget);
      flow.installed = installed;
      flow.reviewed = true;
      flow.candidate = {
        id: installed.serverId,
        name: installed.name,
        server: { ...installed.server, displayName: installed.name },
      };
      flow.method = installed.method;
      flow.busy = true;
      try {
        return { ...await testDraft(flow, t), revision: flow.revision };
      } catch (error) {
        clearTimeout(flow.timer);
        clearDraft(flow);
        flows.delete(flow.id);
        throw error;
      } finally { flow.busy = false; }
    }
    if (!command.flow && action === 'preview') {
      const imported = importCandidates(values['mcp-json'] ?? values.target, readHost(), t);
      const flow = newFlow(owner, t, callbackTarget);
      flow.candidates = imported.candidates;
      flow.unsupported = imported.unsupported;
      return { ...previewPanel(flow, t), revision: flow.revision };
    }
    if (!command.flow && (action === 'connect' || action === 'create' || action === 'review-command')) {
      const rawTarget = (values.target ?? values.url ?? values['mcp-json'] ?? '').trim();
      const isJsonInput = action === 'connect' && rawTarget.startsWith('{');
      if (isJsonInput) {
        const imported = importCandidates(rawTarget, readHost(), t);
        const flow = newFlow(owner, t, callbackTarget);
        flow.candidates = imported.candidates;
        flow.unsupported = imported.unsupported;
        if (imported.candidates.length === 1 && imported.unsupported === 0) {
          const single = imported.candidates[0];
          flow.selected = single;
          flow.busy = true;
          try {
            return { ...await start(flow, single, single.server.oauth ? 'oauth' : 'auto', t), revision: flow.revision };
          } catch (error) {
            clearTimeout(flow.timer);
            clearDraft(flow);
            flows.delete(flow.id);
            throw error;
          } finally { flow.busy = false; }
        }
        return { ...previewPanel(flow, t), revision: flow.revision };
      }
      const stdio = action === 'review-command' || (action === 'connect' && !rawTarget && Boolean(values.command?.trim()));
      const name = z.string().trim().max(64).safeParse((stdio ? (values.commandName ?? values.id) : values.id) ?? '');
      const method = authSchema.safeParse(stdio ? 'none' : values.authMethod ?? (values.token ? 'bearer' : 'auto'));
      if (!name.success || !method.success) {
        throw new McpDraftError(400, t('请检查名称和认证方式。', 'Check the name and authentication method.'));
      }
      let candidate: Candidate;
      if (stdio) {
        const host = readHost();
        assertMobileStdioAllowed(host.allowStdio, t);
        candidate = stdioCandidate(
          { command: values.command, args: values.args?.split(/\r?\n/).filter(line => line.length > 0), cwd: values.cwd },
          name.data,
          host,
          t,
          {},
          environment(keyValueRows(values['mcp-env'], t), t),
        );
      } else {
        const transport = urlTransport.safeParse(values.transport ?? 'http');
        const network = networkSchema.safeParse(values.network ?? 'auto');
        if (!transport.success || !network.success) throw new McpDraftError(400, t('请检查传输协议和网络范围。', 'Check the transport and network scope.'));
        const address = serverAddress(rawTarget, network.data, t);
        let headers: Record<string, string> | undefined;
        if (method.data === 'bearer' && values.token?.trim()) {
          headers = bearerHeaders(values.token, t);
        } else if (method.data === 'apiKey' && values.apiKey?.trim()) {
          headers = headerMap([[values.apiKeyHeader ?? 'X-API-Key', values.apiKey]], t);
        } else if (method.data === 'headers' && values.requestHeaders?.trim()) {
          const entries = keyValueRows(values.requestHeaders, t)
            .filter(([headerName, headerValue]) => headerName.trim() || headerValue.trim());
          if (entries.length) headers = headerMap(entries, t);
        }
        candidate = linkCandidate(address, name.data, {
          type: transport.data,
          headers,
          ...(method.data === 'oauth' ? { oauth: {} } : {}),
        });
      }
      const flow = newFlow(owner, t, callbackTarget);
      flow.busy = true;
      try {
        return { ...await start(flow, candidate, method.data, t), revision: flow.revision };
      } catch (error) {
        clearTimeout(flow.timer);
        clearDraft(flow);
        flows.delete(flow.id);
        throw error;
      } finally { flow.busy = false; }
    }

    const flow = command.flow ? flows.get(command.flow) : undefined;
    if (!flow || flow.owner !== owner || flow.installed?.id !== installed?.id) {
      if (installed || flow?.installed) throw new McpDraftError(409, t('配置已过期，请重新打开连接。', 'Setup expired. Reopen the connection.'));
      return entryPanel(t, { message: t('配置已过期，请重新连接。', 'Setup expired. Try connecting again.'), allowStdio: readHost().allowStdio });
    }
    if (flow.busy) throw new McpDraftError(409, t('正在处理，请稍后重试。', 'An operation is in progress. Try again shortly.'));
    if (flow.receipt?.action === action && flow.receipt.revision === command.revision) return flow.receipt.panel;
    if (command.revision !== flow.revision) {
      throw new McpDraftError(409, t('配置步骤已变更，请刷新后重试。', 'The setup step changed. Refresh and try again.'));
    }
    const phase = flow.phase;
    flow.busy = true;
    try {
      const panel = await operate(flow, t, command);
      if (!panel.flow) return panel;
      const revision = flow.revision;
      if (action !== 'status' || phase !== flow.phase) flow.revision += 1;
      const result = { ...panel, revision: flow.revision };
      if (flow.revision !== revision) {
        flow.receipt = action === 'save' || action === 'status' || action === 'callback'
          ? { action, revision, panel: result } : undefined;
      }
      return result;
    } finally {
      flow.busy = false;
    }
  };
}
