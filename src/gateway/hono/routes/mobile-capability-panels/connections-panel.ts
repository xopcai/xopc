import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Context } from 'hono';
import { z } from 'zod';

import { hasMcpAuthorizationHeader } from '../../../../agent/mcp/authentication.js';
import {
  getMcpConnectionCheck,
  McpDraftError,
  type McpConnectionDrafts,
} from '../../../../agent/mcp/connection-drafts.js';
import { resolveMobileMcpCallbackOrigin } from '../../../../agent/mcp/mobile-oauth-relay.js';
import { CredentialResolver } from '../../../../auth/credentials.js';
import { getStoreConnectorInstallPlan, installStoreConnector } from '../../../../capabilities/store-connector.js';
import type { McpServerConfig } from '../../../../config/schema.js';
import { getWorkspacePath } from '../../../../config/workspace-path-helpers.js';
import { startConnectorAuthorization } from '../../../../connectors/auth-provider-registry.js';
import { getConnectorDefinition } from '../../../../connectors/catalog.js';
import { listComposioConnections, revokeComposioConnection } from '../../../../connectors/composio.js';
import { assertComposioAccessConfigured } from '../../../../connectors/composio-sessions.js';
import { getInstalledConnectorDefinition, listConnectorInstances } from '../../../../connectors/instances.js';
import { installConnectorDefinition, uninstallConnector, updateConnectorConfig } from '../../../../connectors/install.js';
import { setConnectorEnabled } from '../../../../connectors/lifecycle.js';
import { isManagedConnectorServer, materializeConnectorMcpServer } from '../../../../connectors/materialize.js';
import { connectorPrincipalForSession } from '../../../../connectors/principal.js';
import { connectorSecretProviderId } from '../../../../connectors/secret-store.js';
import type { ConnectorDefinition, ConnectorInstallInput } from '../../../../connectors/types.js';
import { listConnectorConnections } from '../../../../storage/sqlite/connector-repository.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import { withGatewayConfigWriteLock } from '../../lib/config-write-lock.js';
import { assertMobileStdioAllowed, createMobileMcpSetup } from './mcp-setup/index.js';
import {
  safeLink,
  safePanelLinks,
  text,
  toggle,
  useCapability,
  type Command,
  type Field,
  type Panel,
  type PanelAction,
  type PanelLink,
  type Translator,
} from './types.js';

function mcpAuthSummary(server: McpServerConfig, t: Translator): string {
  const headerCount = Object.keys(server.headers ?? {}).length;
  if (server.oauth) {
    return headerCount > 0
      ? t(`认证：OAuth + ${headerCount} 个请求头`, `Auth: OAuth + ${headerCount} header(s)`)
      : t('认证：OAuth', 'Auth: OAuth');
  }
  if (hasMcpAuthorizationHeader(server.headers)) {
    return headerCount > 1
      ? t(`认证：Authorization + ${headerCount - 1} 项`, `Auth: Authorization + ${headerCount - 1} more`)
      : t('认证：Authorization', 'Auth: Authorization');
  }
  if (headerCount > 0) {
    return t(`认证：${headerCount} 个自定义请求头`, `Auth: ${headerCount} custom header(s)`);
  }
  if (server.auth) {
    return t('认证：已配置凭据', 'Auth: Configured');
  }
  return t('认证：未配置', 'Auth: None');
}

function connectorFields(definition: ConnectorDefinition, config: Record<string, unknown> = {}, t?: Translator): Field[] {
  return [
    ...(definition.setup.config ?? []).map((field): Field => {
      const value = config[field.key] ?? field.defaultValue;
      const pathHint = field.type === 'path' && t
        ? t('请填写运行 Gateway 的电脑上的目录路径。', 'Enter a folder path on the computer running the Gateway.')
        : undefined;
      const description = [field.description?.trim(), pathHint].filter(Boolean).join(' ');
      return {
        ...text(
          field.key,
          field.label,
          value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value),
          field.type === 'boolean' ? 'toggle' : field.type === 'json' ? 'multiline' : 'text',
        ),
        ...(field.placeholder ? { hint: field.placeholder } : {}),
        ...(description ? { description } : {}),
        ...(field.required ? { required: true } : {}),
        ...(field.type === 'json' ? { format: 'json' as const } : {}),
      };
    }),
    ...(definition.setup.secrets ?? []).map((field): Field => ({
      ...text(field.key, field.label, '', 'secret'),
      pasteable: true,
      ...(field.description?.trim() ? { description: field.description.trim() } : {}),
      ...(field.required ? { required: true } : {}),
    })),
  ];
}

function connectorLinks(definition: ConnectorDefinition): PanelLink[] | undefined {
  return safePanelLinks(definition.setup.links?.map(link => ({ label: link.label, url: link.href })));
}

function connectorSetupSteps(definition: ConnectorDefinition, t: Translator): string[] | undefined {
  const { instructions } = definition.setup;
  const guide = instructions && t(instructions['zh-CN'] ?? instructions.en ?? '', instructions.en ?? instructions['zh-CN'] ?? '');
  const steps: string[] = guide ? [guide] : [];
  const hasLinks = Boolean(definition.setup.links?.some(link => safeLink(link.href)));
  const hasPath = Boolean(definition.setup.config?.some(field => field.type === 'path'));
  const hasSecrets = Boolean(definition.setup.secrets?.length);
  if (hasLinks && !guide) {
    steps.push(t('可先打开下方链接获取所需凭据或查看说明。', 'Open the link below to get the required credentials or instructions.'));
  }
  if (hasPath) {
    steps.push(t('目录路径填写运行 Gateway 的电脑上的本地路径。', 'Folder paths refer to directories on the computer running the Gateway.'));
  }
  if (hasSecrets) {
    if (!hasLinks && !guide && definition.auth.mode === 'apiKey') {
      steps.push(t('请在服务商后台创建或复制所需凭据，再回到这里填写。', 'Create or copy the credential in the provider’s console, then return here to enter it.'));
    }
    steps.push(t('填写下方凭据后保存，密钥会加密保存在 Gateway。', 'Enter the credentials below and save. Secrets are stored encrypted on the Gateway.'));
  } else if (definition.setup.config?.length) {
    steps.push(t('填写并保存下方设置。', 'Enter and save the settings below.'));
  }
  return steps.length ? steps : undefined;
}

function connectorSetupGuide(definition: ConnectorDefinition, t: Translator): Pick<Panel, 'links' | 'steps'> {
  return { links: connectorLinks(definition), steps: connectorSetupSteps(definition, t) };
}

function connectorInput(definition: ConnectorDefinition, values: Record<string, string>): ConnectorInstallInput {
  return {
    config: Object.fromEntries((definition.setup.config ?? []).flatMap(field => {
      const value = values[field.key];
      if (value === undefined || value === '') return [];
      return [[field.key, field.type === 'number' ? z.coerce.number().parse(value) : field.type === 'boolean' ? value === 'true'
        : field.type === 'json' ? JSON.parse(value) as unknown : value]];
    })),
    secrets: Object.fromEntries((definition.setup.secrets ?? []).flatMap(field =>
      values[field.key]?.trim() ? [[field.key, values[field.key].trim()]] : [])),
  };
}

export function createConnectionsPanelHandler(service: GatewayService, drafts: McpConnectionDrafts) {
  const allowStdio = () => service.currentConfig.gateway?.mobileMcpAllowStdio === true;
  const mobileCallbackOrigin = () => resolveMobileMcpCallbackOrigin(service.currentConfig.gateway?.publicUrl);
  const mobileMcpSetup = createMobileMcpSetup(
    drafts,
    () => ({
      allowStdio: allowStdio(),
      workspace: getWorkspacePath(service.currentConfig) || process.cwd(),
      publicOrigin: mobileCallbackOrigin(),
    }),
    (owner, id, enable, stdio, t) => withGatewayConfigWriteLock(service, () => {
      if (stdio) assertMobileStdioAllowed(allowStdio(), t);
      return drafts.commit(owner, id, enable);
    }),
  );
  const conversationChecks = new Map<string, { failed: boolean; errorMessage?: string }>();
  const connectorReviews = new Map<string, {
    principal: string;
    id: string;
    expires: number;
    plan: Awaited<ReturnType<typeof getStoreConnectorInstallPlan>>;
  }>();
  const connectorSignIns = new Map<string, {
    principal: string;
    connectorId: string;
    url: string;
    existing: Set<string>;
    providerConnectionId?: string;
    expires: number;
    verification?: Promise<unknown>;
    checkedAt?: number;
  }>();

  return async function connection(c: Context, id: string, t: Translator, command?: Command): Promise<Panel> {
    const callbackTarget = c.req.query('callbackTarget') === 'android-beta' ? 'android-beta' : 'standard';

    async function setupInstalledMcp(
      serverId: string,
      name: string,
      server: McpServerConfig,
      oauth: boolean,
      guide?: Pick<Panel, 'steps' | 'links'>,
    ) {
      if (!command || (!command.flow && command.action !== 'configure-mcp' && command.action !== 'edit-auth')) return;
      const panel = await mobileMcpSetup(getGatewayPrincipal(c).principalId, t, command, {
        id,
        serverId,
        name,
        server,
        method: oauth ? 'oauth' : 'auto',
        guide,
      }, callbackTarget);
      return command.action === 'edit' && !panel.flow ? await connection(c, id, t) : panel;
    }

    if (id.startsWith('conversation:')) {
      const conversationId = z.uuid().parse(id.slice('conversation:'.length));
      if (!connectorPrincipalForSession(conversationId).isLocalOwner) return { available: false };
      const setup = service.mcpSetup.currentForConversation(conversationId).setup;
      const flow = setup?.setupId ?? (command?.action === 'check' ? command.flow : undefined);
      const ended = { message: t('此连接流程已结束。', 'This connection request has ended.') };
      if (!flow) return command?.flow ? ended : { available: false };
      const checkingName = setup?.displayName ?? setup?.serverId ?? t('服务连接', 'Connection');
      const checking: Panel = {
        available: true,
        flow,
        pollAction: 'check',
        message: t('正在连接…', 'Connecting…'),
        inlineCard: {
          title: checkingName,
          subtitle: t('正在验证并准备连接…', 'Verifying and preparing connection…'),
          phase: 'verifying',
          actionLabel: t('连接中…', 'Connecting…'),
          tone: 'waiting',
        },
      };
      const check = setup ? conversationChecks.get(flow) : undefined;
      if (command) {
        if (command.flow !== flow) throw new McpDraftError(409, 'The connection request changed. Reopen the form.');
        if (command.action !== 'check') {
          const action = z.enum(['advance', 'authorize', 'token', 'cancel', 'approve']).parse(command.action);
          if (check && !check.failed) return checking;
          if (command.revision !== setup?.version) throw new McpDraftError(409, 'The secure form changed. Reopen it before submitting.');
          if (check) conversationChecks.delete(flow);
          const owner = getGatewayPrincipal(c).principalId;
          const relayOrigin = mobileCallbackOrigin();
          const invokeInteract = (
            nextAction: 'advance' | 'authorize' | 'token' | 'cancel' | 'approve',
            values: Record<string, string> | undefined,
            version: number | undefined,
          ) => relayOrigin
            ? service.mcpSetup.interact(flow, nextAction, values, version, owner, { mobileCallbackOrigin: relayOrigin, mobileCallbackTarget: callbackTarget })
            : service.mcpSetup.interact(flow, nextAction, values, version, owner);
          if (action === 'advance' || action === 'token' || action === 'approve') {
            if (conversationChecks.size >= 128) throw new McpDraftError(429, t('连接验证繁忙，请稍后重试。', 'Connection checks are busy. Try again shortly.'));
            const current: { failed: boolean; errorMessage?: string } = { failed: false };
            conversationChecks.set(flow, current);
            void invokeInteract(action, action === 'token' ? command.values : undefined, command.revision)
              .then(async (next) => {
                if (action === 'approve' && next?.phase === 'oauth_required' && typeof next.version === 'number') {
                  await invokeInteract('authorize', undefined, next.version);
                }
                conversationChecks.delete(flow);
              }, (error) => {
                current.failed = true;
                current.errorMessage = error instanceof McpDraftError && error.status === 400 ? error.message : undefined;
                setTimeout(() => { if (conversationChecks.get(flow) === current) conversationChecks.delete(flow); }, 60_000).unref();
              });
            return checking;
          }
          await invokeInteract(action, undefined, command.revision);
        }
      }
      if (check && !check.failed) return checking;
      const result = await service.mcpSetup.interact(flow, 'get').catch(error => {
        if (!setup && error instanceof McpDraftError && error.status === 404) return undefined;
        throw error;
      });
      if (!result) return ended;
      if (result.conversationId !== conversationId) throw new McpDraftError(404, 'Connection request not found.');
      const name = result.displayName ?? result.serverId;
      const failure = check?.failed
        ? (check.errorMessage ?? t('未能完成验证，请重试。', 'Could not finish verification. Try again.'))
        : undefined;
      const status = { available: true, flow, revision: result.version, message: failure ? `${name} · ${failure}` : name };
      if (result.expired || result.phase === 'cancelled') {
        return {
          message: result.expired ? t('连接请求已过期。', 'Connection request expired.') : t('连接已取消。', 'Connection cancelled.'),
        };
      }
      if (result.phase === 'ready') {
        return {
          tone: 'success',
          message: result.reloadRequired
            ? t('连接已保存，重启网关后生效。', 'Connection saved. Restart the Gateway to apply it.')
            : t('连接已完成。', 'Connection complete.'),
          ...(!result.reloadRequired ? { chatPrompt: useCapability(name, result.serverId, t) } : {}),
          inlineCard: {
            title: name,
            subtitle: result.reloadRequired
              ? t('已保存，重启网关后生效', 'Saved · restart Gateway to apply')
              : t('已连接，可直接继续对话', 'Connected and ready'),
            phase: 'ready',
            actionLabel: t('已连接', 'Connected'),
            tone: 'success',
          },
        };
      }
      if (!setup) return ended;
      const cancel: PanelAction = { id: 'cancel', label: t('取消连接', 'Cancel connection'), advanced: true };
      const plan = result.planApproval;
      const execution = plan?.execution;
      const details = [
        plan?.endpoint,
        plan?.purpose,
        execution && [t('将在网关主机运行', 'Runs on the Gateway host'), JSON.stringify(execution.args), execution.cwd, execution.sourceUrl]
          .filter(Boolean).join('\n'),
        ...(plan?.sources ?? []).map(source => source.url),
      ].filter(Boolean).join('\n');
      const endpoint = plan?.endpoint ? URL.parse(plan.endpoint)?.host : undefined;
      const cardHost = endpoint ?? execution?.command;
      const reviewSummary = [
        name,
        cardHost,
        plan?.purpose?.trim().slice(0, 160),
        execution && t('将在网关运行本地程序。', 'Runs a local program on the Gateway.'),
      ].filter(Boolean).join('\n');
      const requiresToken = result.phase === 'token_required' || result.approveWithToken || result.canProvideToken
        || (result.phase === 'blocked' && 'canReplaceToken' in result && result.canReplaceToken);
      if (requiresToken) {
        if (result.reauth) {
          const initialMethod = result.defaultAuthMethod ?? 'bearer';
          const apiKeyVisible = { field: 'method', value: 'apiKey' };
          return {
            ...status,
            message: failure ?? (result.errorCode === 'credential_rejected'
              ? t('凭据未通过验证，请检查后重试', 'Credentials rejected. Check and try again.')
              : t('更新后将自动继续原任务', 'Updates resume your task automatically.')),
            fields: [
              {
                id: 'method',
                label: t('认证方式', 'Authentication'),
                type: 'select',
                required: true,
                value: initialMethod,
                options: [
                  { id: 'bearer', label: 'Bearer Token' },
                  { id: 'apiKey', label: 'API Key' },
                  { id: 'headers', label: t('自定义请求头', 'Custom request headers') },
                  { id: 'oauth', label: t('OAuth 授权', 'OAuth') },
                  { id: 'none', label: t('无需认证', 'No authentication') },
                ],
              },
              {
                id: 'token',
                label: 'Bearer Token',
                type: 'secret',
                required: true,
                pasteable: true,
                hint: t('粘贴令牌', 'Paste token'),
                visibleWhen: { field: 'method', value: 'bearer' },
              },
              {
                id: 'apiKeyHeader',
                label: t('请求头名称', 'Header name'),
                type: 'text',
                required: true,
                value: 'X-API-Key',
                hint: 'X-API-Key',
                visibleWhen: apiKeyVisible,
              },
              {
                id: 'apiKey',
                label: 'API Key',
                type: 'secret',
                required: true,
                pasteable: true,
                hint: t('粘贴密钥', 'Paste key'),
                visibleWhen: apiKeyVisible,
              },
              {
                id: 'requestHeaders',
                label: t('请求头', 'Request headers'),
                type: 'headers',
                keyLabel: t('名称', 'Name'),
                valueLabel: t('值', 'Value'),
                keyPlaceholder: 'Authorization',
                addLabel: t('添加请求头', 'Add header'),
                maxItems: 16,
                visibleWhen: { field: 'method', value: 'headers' },
              },
            ],
            actions: [
              { id: 'token', label: t('验证并继续', 'Verify and continue') },
              cancel,
            ],
            inlineCard: {
              title: name,
              subtitle: t('授权已失效', 'Authorization expired'),
              phase: 'token_required',
              actionLabel: t('更新授权', 'Update auth'),
              actionId: 'open_form',
              tone: 'default',
            },
          };
        }
        return {
          ...status,
          ...(result.approveWithToken ? { details } : {}),
          message: (result.approveWithToken ? reviewSummary + '\n' : name + ' · ') + (failure ?? (result.errorCode === 'credential_rejected'
            ? t('访问密钥未通过验证，请检查后重试。', 'The service rejected the access key. Check it and try again.')
            : t('需要访问密钥', 'Access key required'))),
          fields: (result.secretFields?.length ? result.secretFields : [{ id: 'token', label: 'Token' }])
            .map(field => ({ ...text(field.id, field.label, '', 'secret'), pasteable: true })),
          actions: [{
            id: 'token',
            label: t('验证并连接', 'Verify and connect'),
            ...(result.approveWithToken ? { confirmation: [name, details].filter(Boolean).join('\n'), inlineReview: true } : {}),
          }, cancel],
          inlineCard: {
            title: name,
            subtitle: [cardHost, t('需要输入访问密钥', 'Access key required')].filter(Boolean).join(' · '),
            phase: 'token_required',
            actionLabel: t('输入密钥并连接', 'Enter key to connect'),
            actionId: 'open_form',
            tone: 'default',
          },
        };
      }
      if (result.phase === 'approval_required') {
        return {
          ...status,
          message: [reviewSummary, failure].filter(Boolean).join('\n'),
          details,
          actions: [{
            id: 'approve',
            label: t('确认连接', 'Approve connection'),
            confirmation: [name, details].filter(Boolean).join('\n'),
            inlineReview: true,
          }, cancel],
          inlineCard: {
            title: name,
            subtitle: [cardHost, execution ? t('在电脑端运行命令', 'Runs command on Gateway') : t('连接后即可在对话中使用', 'Connect to use in chat')].filter(Boolean).join(' · '),
            phase: 'approval_required',
            actionLabel: t('连接', 'Connect'),
            actionId: execution ? 'open_form' : 'approve',
            tone: 'default',
          },
        };
      }
      if (result.phase === 'oauth_required') {
        return {
          ...status,
          actions: [{ id: 'authorize', label: t('授权并连接', 'Sign in and connect') }, cancel],
          inlineCard: {
            title: name,
            subtitle: [cardHost, t('需在浏览器中完成授权', 'Browser sign-in required')].filter(Boolean).join(' · '),
            phase: 'oauth_required',
            actionLabel: t('授权并连接', 'Sign in & connect'),
            actionId: 'authorize',
            tone: 'default',
          },
        };
      }
      if (result.phase === 'authorizing') {
        const authUrl = 'authorizationUrl' in result ? safeLink(result.authorizationUrl) : undefined;
        return {
          ...status,
          authorizationUrl: authUrl,
          autoOpen: true,
          pollAction: 'check',
          message: name + ' · ' + t('请在服务商页面完成授权', 'Finish signing in with the provider'),
          actions: [cancel],
          inlineCard: {
            title: name,
            subtitle: t('等待浏览器授权完成…', 'Waiting for browser sign-in…'),
            phase: 'authorizing',
            actionLabel: authUrl ? t('打开授权页', 'Open sign-in') : t('等待授权…', 'Waiting…'),
            actionId: 'open_form',
            tone: 'waiting',
          },
        };
      }
      return {
        ...status,
        actions: [{ id: 'advance', label: t('检查连接', 'Check connection') }, cancel],
        inlineCard: {
          title: name,
          subtitle: cardHost ?? t('点击继续完成连接', 'Tap to finish connecting'),
          phase: result.phase,
          actionLabel: t('连接', 'Connect'),
          actionId: 'advance',
          tone: 'default',
        },
      };
    }

    if (id === 'mcp:setup') {
      return mobileMcpSetup(getGatewayPrincipal(c).principalId, t, command, undefined, callbackTarget);
    }

    if (id.startsWith('mcp:')) {
      const key = id === 'mcp:server:setup' ? 'setup' : id.slice(4);
      const server = Object.hasOwn(service.currentConfig.mcp?.servers ?? {}, key) ? service.currentConfig.mcp?.servers?.[key] : undefined;
      if (!server || isManagedConnectorServer(server)) throw new McpDraftError(404, 'Connection not found.');
      if (server.url && server.enabled !== false) {
        const setup = await setupInstalledMcp(key, server.displayName ?? key, server, Boolean(server.oauth));
        if (setup) return setup;
      }
      if (command?.flow) throw new McpDraftError(409, 'The connection setup is unavailable. Reopen the connection.');
      if (command?.action === 'save') {
        await withGatewayConfigWriteLock(service, async () => {
          const before = service.currentConfig;
          const next = structuredClone(before);
          const selected = next.mcp?.servers?.[key];
          if (!selected) throw new McpDraftError(404, 'Connection not found.');
          selected.enabled = command.values.enabled === 'true';
          if (!(await service.saveConfig(next, before)).saved) throw new McpDraftError(409, 'Connection settings changed.');
        });
        return connection(c, id, t);
      }
      if (command?.action === 'remove') {
        await withGatewayConfigWriteLock(service, async () => {
          const before = service.currentConfig;
          const next = structuredClone(before);
          if (!next.mcp?.servers || !Object.hasOwn(next.mcp.servers, key)) throw new McpDraftError(404, 'Connection not found.');
          delete next.mcp.servers[key];
          if (!(await service.saveConfig(next, before)).saved) throw new McpDraftError(409, 'Connection settings changed.');
        });
        return {
          message: t('连接已移除。', 'Connection removed.'),
          actions: [{ id: 'done', label: t('完成', 'Done'), dismiss: true }],
        };
      }
      const transportLabel = server.type === 'stdio'
        ? t('命令启动 · 在 Gateway 主机运行', 'Command · Runs on the Gateway host')
        : server.type === 'sse'
          ? t('远程 MCP · 旧版 SSE', 'Remote MCP · Legacy SSE')
          : t('远程 MCP · Streamable HTTP', 'Remote MCP · Streamable HTTP');
      const subtitle = [transportLabel, server.description?.trim()].filter(Boolean).join(' · ');
      const ready = server.enabled !== false && (!server.url || Boolean(getMcpConnectionCheck(server)));
      return {
        subtitle,
        message: ready
          ? t('已启用', 'Enabled')
          : server.enabled === false
            ? t('已停用', 'Disabled')
            : t('待验证', 'Verification required'),
        detailsLabel: t('关于此连接', 'About'),
        details: server.url
          ? `${mcpAuthSummary(server, t)}\n${t(
            '地址与凭据加密保存在 Gateway。修改地址请移除后重新添加。',
            'Address and credentials are encrypted on the Gateway. Remove and re-add to change the URL.',
          )}`
          : t(
            '命令与环境变量保存在 Gateway。修改配置请移除后重新添加。',
            'Command and environment variables are stored on the Gateway. Remove and re-add to change them.',
          ),
        fields: [toggle('enabled', t('启用连接', 'Enable connection'), server.enabled !== false)],
        chatPrompt: ready ? useCapability(server.displayName ?? key, key, t) : undefined,
        actions: [
          ...(server.url && server.enabled !== false ? [
            {
              id: 'configure-mcp',
              label: server.oauth
                ? ready ? t('重新授权', 'Reauthorize') : t('连接账号', 'Connect account')
                : t('验证连接', 'Verify connection'),
              advanced: ready,
            },
            {
              id: 'edit-auth',
              label: t('认证与请求头', 'Auth & headers'),
            },
          ] : []),
          { id: 'save', label: t('保存', 'Save') },
          {
            id: 'remove',
            label: t('移除连接', 'Remove connection'),
            confirmation: t('移除后，助理将无法再使用此 MCP 服务。', 'The assistant will no longer be able to use this MCP server.'),
            destructive: true,
            advanced: true,
          },
        ],
      };
    }

    const removeConnectorAction = (confirmation: string, advanced = true): PanelAction => ({
      id: 'remove',
      label: t('移除连接', 'Remove connection'),
      confirmation,
      destructive: true,
      ...(advanced ? { advanced: true } : {}),
    });

    const definition = getConnectorDefinition(id, service.currentConfig);
    if (definition?.auth.mode !== 'oauth' || definition.auth.provider !== 'composio') {
      const instance = listConnectorInstances(service.currentConfig).find(row => row.connectorId === id);
      const known = instance ? getInstalledConnectorDefinition(service.currentConfig, instance.instanceId) ?? definition : definition;
      if (known) {
        let guide = connectorSetupGuide(known, t);
        const guideSource = instance && known.source === 'store' && !known.setup.links?.length && !known.setup.instructions
          ? known.provenance
          : undefined;
        if (guideSource && command?.action === 'setup-guide') {
          const { packageName, sha256 } = guideSource;
          const published = await getStoreConnectorInstallPlan(service.currentConfig, packageName, known.version).catch(() => undefined);
          if (published?.definition.provenance?.sha256 !== sha256) {
            throw new McpDraftError(409, t('暂时无法读取此版本的官方配置说明。', 'The setup guide for this installed version is unavailable.'));
          }
          guide = connectorSetupGuide(published.definition, t);
        }
        const server = instance?.materialized.type === 'mcp' ? service.currentConfig.mcp?.servers?.[instance.instanceId] : undefined;
        const remote = server?.url ? server : undefined;
        const oauth = known.auth.mode === 'oauth' || Boolean(remote?.oauth);
        if (instance?.enabled && remote) {
          const setup = await setupInstalledMcp(instance.instanceId, instance.displayName, remote, oauth, guide);
          if (setup) return setup;
        }
        if (command?.flow) throw new McpDraftError(409, 'The connection setup is unavailable. Reopen the connection.');
        if (command?.action === 'remove') {
          if (!instance) throw new McpDraftError(404, 'Connection not found.');
          await withGatewayConfigWriteLock(service, async () => {
            const previous = service.currentConfig;
            const target = listConnectorInstances(previous).find(row => row.connectorId === id);
            if (!target) throw new McpDraftError(404, 'Connection not found.');
            const next = structuredClone(previous);
            uninstallConnector(next, target.instanceId);
            if (!(await service.saveConfig(next, previous)).saved) throw new McpDraftError(409, 'Connection settings changed.');
          });
          if (listConnectorInstances(service.currentConfig).some(row => row.connectorId === id)) {
            return {
              ...await connection(c, id, t),
              message: t('已移除一个连接实例。', 'Removed one connection instance.'),
            };
          }
          return {
            message: t('连接已移除。', 'Connection removed.'),
            actions: [{ id: 'done', label: t('完成', 'Done'), dismiss: true }],
          };
        }
        if (command?.action === 'save') {
          await withGatewayConfigWriteLock(service, async () => {
            const previous = service.currentConfig;
            const next = structuredClone(previous);
            const input = connectorInput(known, command.values);
            if (instance) {
              const configChanged = !isDeepStrictEqual(input.config ?? {}, instance.config ?? {});
              const secretsChanged = Object.keys(input.secrets ?? {}).length > 0;
              if (configChanged || secretsChanged) {
                if (known.runtime.type === 'mcp' && known.setup.secrets?.length) {
                  const resolver = new CredentialResolver();
                  const secrets = { ...input.secrets };
                  for (const field of known.setup.secrets) {
                    if (field.required && !secrets[field.key]) {
                      secrets[field.key] = await resolver.resolveApiKey(connectorSecretProviderId(known.id, field.key));
                    }
                  }
                  const replacement = { ...input, secrets };
                  if (materializeConnectorMcpServer(known, replacement).serverId !== instance.instanceId) {
                    throw new McpDraftError(400, t('连接名称不能在这里更改。', 'This connection name cannot be changed here.'));
                  }
                  await installConnectorDefinition(next, known, replacement, resolver);
                } else {
                  updateConnectorConfig(next, instance.instanceId, input);
                }
              }
              setConnectorEnabled(next, instance.instanceId, command.values.enabled === undefined ? instance.enabled : command.values.enabled === 'true');
            } else {
              await installConnectorDefinition(next, known, input);
            }
            if (!(await service.saveConfig(next, previous)).saved) throw new McpDraftError(409, 'Connection settings changed.');
          });
          return { ...await connection(c, id, t), message: t('连接设置已保存。', 'Connection settings saved.') };
        }
        const ready = instance?.enabled && (remote
          ? instance.connectionStatus === 'connected'
          : instance.connectionStatus !== 'unauthorized' && instance.connectionStatus !== 'error'
            && instance.authStatus !== 'missing' && instance.authStatus !== 'unauthorized');
        return {
          ...guide,
          ...(instance?.enabled && remote && !ready ? {
            message: oauth
              ? t('此连接需要完成 OAuth 授权和验证。', 'Complete OAuth authorization and verification to use this connection.')
              : t('请先验证连接。', 'Verify this connection before using it.'),
          } : {}),
          fields: [
            ...connectorFields(known, instance?.config, t),
            ...(instance ? [toggle('enabled', t('启用连接', 'Enable connection'), instance.enabled)] : []),
          ],
          chatPrompt: ready ? useCapability(instance.displayName, id, t) : undefined,
          actions: [
            ...(instance?.enabled && remote ? [{
              id: 'configure-mcp',
              label: oauth
                ? ready ? t('重新授权', 'Reauthorize') : t('连接账号', 'Connect account')
                : t('验证连接', 'Verify connection'),
              advanced: Boolean(ready),
            }] : []),
            ...(guideSource && command?.action !== 'setup-guide' && (known.auth.mode === 'apiKey' || oauth) ? [{
              id: 'setup-guide',
              label: t('查看服务商配置说明', 'View provider setup guide'),
              advanced: true,
            }] : []),
            {
              id: 'save',
              label: instance ? t('保存设置', 'Save settings') : t('添加连接', 'Add connection'),
              ...(!instance ? { confirmation: [known.displayName, ...(known.capabilities ?? [])].join('\n') } : {}),
            },
            ...(instance ? [removeConnectorAction(
              t('移除后，助理将无法再使用此连接。', 'The assistant will no longer be able to use this connection.'),
            )] : []),
          ],
        };
      }
      if (instance) {
        if (command?.action === 'remove') {
          await withGatewayConfigWriteLock(service, async () => {
            const previous = service.currentConfig;
            const target = listConnectorInstances(previous).find(row => row.connectorId === id);
            if (!target) throw new McpDraftError(404, 'Connection not found.');
            const next = structuredClone(previous);
            if (target.materialized.type === 'mcp') {
              const managed = next.mcp?.servers?.[target.instanceId];
              if (!managed || !isManagedConnectorServer(managed)) throw new McpDraftError(404, 'Connection not found.');
              delete next.mcp!.servers![target.instanceId];
            } else {
              if (!next.connectors?.instances || !Object.hasOwn(next.connectors.instances, target.instanceId)) {
                throw new McpDraftError(404, 'Connection not found.');
              }
              delete next.connectors.instances[target.instanceId];
            }
            if (!(await service.saveConfig(next, previous)).saved) throw new McpDraftError(409, 'Connection settings changed.');
          });
          if (listConnectorInstances(service.currentConfig).some(row => row.connectorId === id)) {
            return {
              ...await connection(c, id, t),
              message: t('已移除一个连接实例。', 'Removed one connection instance.'),
            };
          }
          return {
            message: t('连接已移除。', 'Connection removed.'),
            actions: [{ id: 'done', label: t('完成', 'Done'), dismiss: true }],
          };
        }
        return {
          message: t('此连接配置已失效，可移除后重新添加。', 'This connection configuration is unavailable. Remove and re-add it if needed.'),
          actions: [removeConnectorAction(
            t('移除后，助理将无法再使用此连接。', 'The assistant will no longer be able to use this connection.'),
            false,
          )],
        };
      }
      const principal = getGatewayPrincipal(c).principalId;
      const buildStoreInstallPanel = async (): Promise<Panel> => {
        const plan = await getStoreConnectorInstallPlan(service.currentConfig, id).catch(() => {
          throw new McpDraftError(404, t('未能读取市场连接。请稍后重试。', 'Could not read this marketplace connection. Try again.'));
        });
        for (const [key, review] of connectorReviews) if (review.expires <= Date.now()) connectorReviews.delete(key);
        if (connectorReviews.size >= 128) connectorReviews.delete(connectorReviews.keys().next().value!);
        const flow = randomUUID();
        connectorReviews.set(flow, { principal, id, plan, expires: Date.now() + 600_000 });
        const isOAuthMcp = plan.definition.runtime.type === 'mcp' && plan.definition.auth.mode === 'oauth';
        const fields = connectorFields(plan.definition, {}, t);
        return {
          flow,
          ...(isOAuthMcp ? {
            message: t('点击连接后将直接在浏览器中完成授权。', 'Tap Connect to install and authorize directly in your browser.'),
          } : {}),
          ...connectorSetupGuide(plan.definition, t),
          fields,
          actions: [{
            id: 'install',
            label: isOAuthMcp && fields.length === 0 ? t('连接并授权', 'Connect & authorize') : t('连接', 'Connect'),
            confirmation: [plan.packageName, plan.version, ...plan.definition.capabilities].join('\n'),
            inlineReview: true,
          }],
        };
      };
      if (!command || command.action === 'inspect') {
        try {
          return await buildStoreInstallPanel();
        } catch (error) {
          if (command?.action === 'inspect') throw error;
          return {
            steps: [
              t('点击下方「重试加载」拉取此连接所需的配置项与权限说明。', 'Tap Retry to load required settings and permissions for this connection.'),
            ],
            actions: [{ id: 'inspect', label: t('重试加载', 'Retry') }],
          };
        }
      }
      if (command?.action === 'install') {
        const flow = command.flow ?? '';
        const review = connectorReviews.get(flow);
        if (!review || review.principal !== principal || review.id !== id || review.expires <= Date.now()) {
          throw new McpDraftError(409, t('请重新查看安装信息。', 'Review the installation again.'));
        }
        connectorReviews.delete(flow);
        try {
          await withGatewayConfigWriteLock(service, async () => {
            const previous = service.currentConfig;
            const next = structuredClone(previous);
            await installStoreConnector(
              next,
              id,
              connectorInput(review.plan.definition, command.values),
              review.plan.version,
              review.plan.reviewHash,
            );
            if (!(await service.saveConfig(next, previous)).saved) throw new McpDraftError(409, 'Connection settings changed.');
          });
          // Seamlessly chain into MCP OAuth / verification so the user finishes in one flow
          const installedInstance = listConnectorInstances(service.currentConfig).find(row => row.connectorId === id);
          const installedDef = installedInstance ? getInstalledConnectorDefinition(service.currentConfig, installedInstance.instanceId) ?? review.plan.definition : review.plan.definition;
          const installedServer = installedInstance?.materialized.type === 'mcp' ? service.currentConfig.mcp?.servers?.[installedInstance.instanceId] : undefined;
          if (installedInstance?.enabled && installedServer?.url) {
            const isOAuth = installedDef.auth.mode === 'oauth' || Boolean(installedServer.oauth);
            const chained = await mobileMcpSetup(principal, t, { action: 'configure-mcp', values: {} }, {
              id,
              serverId: installedInstance.instanceId,
              name: installedInstance.displayName,
              server: installedServer,
              method: isOAuth ? 'oauth' : 'auto',
              guide: connectorSetupGuide(installedDef, t),
            }, callbackTarget);
            return chained;
          }
          const installed = await connection(c, id, t);
          return { ...installed, message: [t('连接已安装。', 'Connection installed.'), installed.message].filter(Boolean).join(' ') };
        } catch (error) {
          connectorReviews.set(flow, review);
          throw error;
        }
      }
      return await buildStoreInstallPanel();
    }

    const currentAccounts = () => listConnectorConnections({ principalId: 'local-owner', connectorId: id }).filter(row => row.status === 'active');
    const instanceFor = (config: typeof service.currentConfig) => listConnectorInstances(config).find(row => row.connectorId === id);
    const ensureEnabled = () => withGatewayConfigWriteLock(service, async () => {
      const previous = service.currentConfig;
      const instance = instanceFor(previous);
      if (instance?.enabled) return;
      const next = structuredClone(previous);
      if (instance) setConnectorEnabled(next, instance.instanceId, true);
      else await installConnectorDefinition(next, definition, {});
      if (!(await service.saveConfig(next, previous)).saved) throw new McpDraftError(409, 'Connection settings changed.');
    });
    const rows = currentAccounts();
    const principal = getGatewayPrincipal(c).principalId;
    const waiting = (flow: string, url: string): Panel => ({
      flow,
      authorizationUrl: url,
      autoOpen: true,
      pollAction: 'check',
      message: t('在服务商页面完成授权。返回后会自动刷新。', 'Finish signing in with the provider. This panel updates automatically.'),
      actions: [{ id: 'cancel-sign-in', label: t('取消连接', 'Cancel sign-in') }],
    });
    if (command?.action === 'authorize' || command?.action === 'enable') {
      await assertComposioAccessConfigured().catch(() => {
        throw new McpDraftError(
          400,
          t(
            '请先在电脑端的连接服务设置中配置 Composio 或登录 XOPC Cloud，再回到手机连接此账号。',
            'Set up Composio or sign in to XOPC Cloud in Connection service settings on your computer, then try again here.',
          ),
        );
      });
      await ensureEnabled();
      if (command.action === 'enable') return connection(c, id, t);
      const auth = await startConnectorAuthorization(definition, service.currentConfig).catch(() => {
        throw new McpDraftError(
          400,
          t(
            '无法启动授权。请检查电脑端的连接服务和此应用的授权配置，然后重试。',
            'Could not start sign-in. Check the connection service and this app’s authorization settings on your computer, then try again.',
          ),
        );
      });
      const authorizationUrl = safeLink(auth.authorizationUrl);
      if (!authorizationUrl) throw new McpDraftError(500, t('未收到可用的授权链接。', 'No valid authorization link was returned.'));
      const flow = randomUUID();
      for (const [key, value] of connectorSignIns) if (value.expires <= Date.now()) connectorSignIns.delete(key);
      if (connectorSignIns.size >= 128) connectorSignIns.delete(connectorSignIns.keys().next().value!);
      connectorSignIns.set(flow, {
        principal,
        connectorId: id,
        url: authorizationUrl,
        providerConnectionId: auth.connectionId,
        existing: new Set(rows.map(row => row.id)),
        expires: Date.now() + 300_000,
      });
      return waiting(flow, authorizationUrl);
    }
    if (command?.action === 'check' || command?.action === 'cancel-sign-in') {
      const flow = command.flow ?? '';
      const signIn = connectorSignIns.get(flow);
      if (!signIn || signIn.principal !== principal || signIn.connectorId !== id || signIn.expires <= Date.now()) {
        return { ...await connection(c, id, t), message: t('授权已过期，请重新连接。', 'Sign-in expired. Connect again.') };
      }
      if (command.action === 'cancel-sign-in') {
        connectorSignIns.delete(flow);
        return connection(c, id, t);
      }
      if (!signIn.verification && Date.now() - (signIn.checkedAt ?? 0) >= 3500) {
        signIn.verification = listComposioConnections().catch(() => undefined).finally(() => {
          signIn.verification = undefined;
          signIn.checkedAt = Date.now();
        });
      }
      await signIn.verification;
      if (!currentAccounts().some(row => signIn.providerConnectionId
        ? row.providerConnectionId === signIn.providerConnectionId
        : !signIn.existing.has(row.id))) return waiting(flow, signIn.url);
      connectorSignIns.delete(flow);
      return connection(c, id, t);
    }
    if (command?.action === 'remove') {
      await withGatewayConfigWriteLock(service, async () => {
        const previous = service.currentConfig;
        const target = instanceFor(previous);
        if (!target) throw new McpDraftError(404, 'Connection not found.');
        const next = structuredClone(previous);
        uninstallConnector(next, target.instanceId);
        if (!(await service.saveConfig(next, previous)).saved) throw new McpDraftError(409, 'Connection settings changed.');
      });
      return {
        message: t('连接已移除。', 'Connection removed.'),
        actions: [{ id: 'done', label: t('完成', 'Done'), dismiss: true }],
      };
    }
    if (command?.action.startsWith('disconnect:')) {
      const row = rows.find(candidate => candidate.id === command.action.slice('disconnect:'.length));
      if (!row || definition.auth.mode !== 'oauth' || definition.auth.provider !== 'composio') throw new McpDraftError(404, 'Connection not found.');
      await revokeComposioConnection(row.id);
      return connection(c, id, t);
    }
    const installedInstance = instanceFor(service.currentConfig);
    const disconnectActions: PanelAction[] = rows.map((row, index) => ({
      id: 'disconnect:' + row.id,
      label: rows.length > 1 ? t('断开账号 ', 'Disconnect account ') + (index + 1) : t('断开连接', 'Disconnect'),
      confirmation: t('断开后，助理将无法使用此账号。', 'The assistant will lose access to this account.'),
      destructive: true,
      advanced: true,
    }));
    const composioRemoveAction: PanelAction[] = installedInstance ? [removeConnectorAction(
      rows.length > 0
        ? t('移除后，助理将无法再使用此连接；已授权账号需单独断开。', 'The assistant will no longer be able to use this connection. Authorized accounts are managed separately.')
        : t('移除后，助理将无法再使用此连接。', 'The assistant will no longer be able to use this connection.'),
    )] : [];
    if (rows.length && !installedInstance?.enabled) {
      return {
        message: t('账号已授权，连接待启用。', 'Account authorized. Enable the connection to use it.'),
        actions: [
          { id: 'enable', label: t('启用连接', 'Enable connection') },
          ...disconnectActions,
          ...composioRemoveAction,
        ],
      };
    }
    if (rows.length) {
      return {
        message: t('已连接', 'Connected'),
        chatPrompt: useCapability(definition.displayName, id, t),
        actions: [
          ...disconnectActions,
          ...composioRemoveAction,
        ],
      };
    }
    const composioReady = await assertComposioAccessConfigured().then(() => true, () => false);
    if (!composioReady) {
      return {
        message: t('需先在电脑端配置连接服务。', 'Set up the connection service on your computer first.'),
        steps: [
          t('在电脑端打开「能力 → 连接 → 应用连接服务」，配置 Composio 或登录 XOPC Cloud。', 'Open Capabilities → Connections → Connection service on your computer and configure Composio or sign in to XOPC Cloud.'),
          t('完成后回到此处点击「连接账号」即可完成授权。', 'Return here and tap Connect account to authorize.'),
        ],
        actions: [
          { id: 'authorize', label: t('连接账号', 'Connect account'), advanced: true },
          ...composioRemoveAction,
        ],
      };
    }
    return {
      message: t('尚未连接', 'Not connected'),
      steps: [
        t('点击下方「连接账号」，在浏览器登录服务商账号并授权。', 'Tap Connect account to sign in and authorize in your browser.'),
        t('授权完成后返回本应用，状态会自动更新。', 'Return to this app after signing in; the status updates automatically.'),
      ],
      actions: [
        { id: 'authorize', label: t('连接账号', 'Connect account') },
        ...composioRemoveAction,
      ],
    };
  };
}
