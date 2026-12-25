import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';

import { evictAllEmbeddedSessionRunners } from '../../../../agent/embedded/session-runner.js';
import { McpDraftError } from '../../../../agent/mcp/connection-drafts.js';
import { isBundledChannelExtension } from '../../../../channels/bundled-channel-extensions.js';
import type { Config as SurfaceConfig } from '../../../../config/config-surface.js';
import { getWorkspacePath } from '../../../../config/workspace-path-helpers.js';
import { mergeActivationContext } from '../../../../extensions/activation-context.js';
import { ActivationPlanner } from '../../../../extensions/activation-planner.js';
import { removePluginCredentials } from '../../../../extensions/agent-plugins/credentials.js';
import { listAgentPluginInventory } from '../../../../extensions/agent-plugins/inventory.js';
import { pluginAuthorizations } from '../../../../extensions/agent-plugins/setup-contract.js';
import { PluginSetupService } from '../../../../extensions/agent-plugins/setup.js';
import { withAgentPluginSource } from '../../../../extensions/agent-plugins/sources.js';
import { AgentPluginStore } from '../../../../extensions/agent-plugins/store.js';
import { readPluginUserConfig } from '../../../../extensions/agent-plugins/user-config.js';
import { pluginName } from '../../../../extensions/agent-plugins/validation.js';
import { findExtension } from '../../../../extensions/marketplace.js';
import { createLogger } from '../../../../utils/logger.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import {
  safeLink,
  safePanelLinks,
  text,
  toggle,
  useCapability,
  type Command,
  type Panel,
  type Translator,
} from './types.js';

const log = createLogger('MobileCapabilityPanels');

export function createPluginsPanelHandler(service: GatewayService) {
  const store = new AgentPluginStore();
  const setup = new PluginSetupService(store);
  const setupOwner = 'gateway-owner';
  const inspected = new Map<string, {
    principal: string;
    packageName: string;
    hash: string;
    expires: number;
    autoEnable: boolean;
    locale: string;
    panel: Panel;
  }>();
  const activating = new Set<string>();

  return async function plugin(c: Context, id: string, t: Translator, command?: Command): Promise<Panel> {
    id = listAgentPluginInventory().find(row => row.provenance?.packageName === id)?.pluginId ?? id;
    const pkg = pluginName.safeParse(id).success ? store.pending(id) ?? store.get(id) : undefined;
    if (!pkg) {
      const registry = await findExtension(id);
      if (registry?.packageType !== 'plugin') {
        const loader = service.getExtensionLoader();
        if (!loader || isBundledChannelExtension(id) || !loader.discoverExtensions().some(row => row.id === id)) {
          return { message: t('未找到可配置的插件。', 'No configurable plugin was found.') };
        }
        if (command?.action === 'save') {
          const result = await service.setExtensionActivationTarget(id, command.values.enabled === 'true');
          if (!result.ok) throw new McpDraftError(400, result.error ?? 'Could not save extension settings.');
          const panel = await plugin(c, id, t);
          return {
            ...panel,
            chatPrompt: result.requiresGatewayRestart ? undefined : panel.chatPrompt,
            message: result.requiresGatewayRestart
              ? t('已保存，重启网关后生效。', 'Settings saved. Restart the Gateway to apply them.')
              : t('已保存。', 'Settings saved.'),
          };
        }
        const active = new ActivationPlanner(loader.buildManifestRegistry())
          .getActivatedIds(mergeActivationContext(service.currentConfig as unknown as SurfaceConfig)).includes(id);
        const runtime = loader.getRegistry().getExtension(id);
        return {
          fields: [toggle('enabled', t('启用插件', 'Enable plugin'), active)],
          chatPrompt: active && runtime?.enabled ? useCapability(runtime.name, id, t) : undefined,
          actions: [{ id: 'save', label: t('保存设置', 'Save settings') }],
        };
      }
      const principal = getGatewayPrincipal(c).principalId;
      const source = 'store:' + registry.id;
      if (command?.action === 'install') {
        const review = command.flow && inspected.get(command.flow);
        if (!review || review.expires <= Date.now() || review.principal !== principal || review.packageName !== registry.id) {
          throw new McpDraftError(409, 'Review the package again before installing.');
        }
        inspected.delete(command.flow!);
        const installed = await withAgentPluginSource(source, service.currentConfig, (local, provenance, commit, manifest) =>
          store.install(local, { reviewHash: review.hash, sourceLabel: source, provenance, resolvedCommit: commit, importManifest: manifest }))
          .catch(error => { inspected.set(command.flow!, review); throw error; });
        service.marketplace.reloadSkills();
        if (!review.autoEnable) return plugin(c, installed.id, t, { action: 'start', values: {} });
        const config = service.currentConfig;
        const workspace = getWorkspacePath(config) || process.cwd();
        const job = setup.create(installed.id, setupOwner);
        activating.add(installed.id);
        void setup.act(installed.id, setupOwner, { action: 'prepare', expectedRevision: job.revision }, config, workspace)
          .then(async prepared => {
            if (prepared.packageRevision !== installed.receipt.revision || prepared.state !== 'action_required' || prepared.resources !== 'ready'
              || prepared.partial || prepared.missingConfig.length || prepared.authorizations.length
              || prepared.connections.some(row => row.state !== 'connected')) return;
            await setup.act(installed.id, setupOwner, { action: 'complete', expectedRevision: prepared.revision, allowPartial: false }, config, workspace);
            evictAllEmbeddedSessionRunners('agent_plugins_changed');
            service.marketplace.reloadSkills();
          }).catch(() => { log.warn({ pluginId: installed.id }, 'Could not finish activating the reviewed plugin'); })
          .finally(() => { activating.delete(installed.id); });
        return { pollAction: 'refresh', message: t('正在安装并启用…', 'Installing and enabling…') };
      }
      for (const [key, value] of inspected) if (value.expires <= Date.now()) inspected.delete(key);
      const locale = c.req.query('locale') ?? '';
      const cached = [...inspected.values()].find(value => value.principal === principal && value.packageName === registry.id && value.locale === locale);
      if (cached && !command) return cached.panel;
      try {
        const review = await withAgentPluginSource(source, service.currentConfig, (local, _provenance, _commit, manifest) =>
          store.inspect(local, source, manifest));
        const servers = Object.entries(review.servers);
        const accountRequired = pluginAuthorizations(review.manifest).length > 0 || servers.some(([, server]) => server.type !== 'stdio');
        const autoEnable = !accountRequired && !review.diagnostics.length &&
          !Object.values(review.layout?.userConfig ?? {}).some(field => field.required && (field.default == null || field.default === ''));
        const flow = randomUUID();
        const resources = review.resources ?? [];
        const message = [
          registry.author ? t('发布者　', 'Publisher: ') + registry.author : t('来源　xopc 插件市场', 'Source: xopc Plugin Store'),
          review.skills.length ? t('向助理提供技能', 'Adds skills to the assistant') : undefined,
          resources.length ? t('下载所需文件', 'Downloads required files') : undefined,
          servers.some(([, server]) => server.type === 'stdio') || resources.some(resource => resource.executable)
            ? t('在网关运行本地工具', 'Runs local tools on the Gateway')
            : undefined,
          accountRequired ? t('安装后需完成连接设置', 'Connection setup follows installation') : undefined,
        ].filter(Boolean).join('\n');
        const details = [
          t('来源　xopc 插件市场', 'Source: xopc Plugin Store'),
          registry.version && t('版本 ', 'Version ') + registry.version,
          t('插件 ', 'Plugin ') + registry.id,
          ...review.skills.map(item => t('技能 ', 'Skill ') + item.name),
          ...resources.map(item => t('下载 ', 'Download ') + item.id + ' · ' + (URL.parse(item.url)?.host ?? '')),
          ...servers.map(([name, server]) => t('工具 ', 'Tool ') + name + (server.type === 'stdio'
            ? ' · ' + t('本地执行', 'Runs locally')
            : ' · ' + (URL.parse(server.url)?.host ?? ''))),
          ...pluginAuthorizations(review.manifest).map(account => t('账号授权 ', 'Account access ') + account.title),
          ...review.diagnostics.map(item => item.message),
        ].filter(Boolean).join('\n');
        const panel = {
          flow,
          message,
          details,
          actions: [{
            id: 'install',
            label: autoEnable ? t('安装并启用', 'Install and enable') : t('安装插件', 'Install plugin'),
            confirmation: message + '\n' + details,
            inlineReview: true,
          }],
        };
        if (inspected.size >= 128) inspected.delete(inspected.keys().next().value!);
        inspected.set(flow, { principal, packageName: registry.id, hash: review.reviewHash, expires: Date.now() + 600_000, autoEnable, locale, panel });
        return panel;
      } catch {
        return {
          message: t('暂时无法读取安装信息。', 'Installation information is unavailable.'),
          actions: [{ id: 'inspect', label: t('重试', 'Retry') }],
        };
      }
    }
    if (activating.has(id)) return { pollAction: 'refresh', message: t('正在安装并启用…', 'Installing and enabling…') };
    let job = setup.get(id, setupOwner);
    const config = service.currentConfig;
    const roots = getWorkspacePath(config) || process.cwd();
    const declarations = pluginAuthorizations(pkg.manifest);
    const methods = declarations.flatMap(account => account.methods.map(method =>
      ({ account, method, key: Buffer.from(JSON.stringify([account.id, method.id])).toString('base64url') })));
    const accountFields = new Set(methods.flatMap(({ method }) => method.type === 'form' ? method.fields : []));
    const serverKey = (name: string) => Buffer.from(name).toString('base64url');
    const directServers = Object.keys(pkg.servers).filter(name => !declarations.some(account => account.servers.includes(name)));
    let authorizationUrl: string | undefined;
    let authorizationQrUrl: string | undefined;
    let signInExpiresAt: number | undefined;
    let signInState: string | undefined;
    let signInAction: string | undefined;
    let redirectAction: string | undefined;
    let signInInstruction: string | undefined;
    if (command) {
      if (command.action === 'start') {
        job = setup.create(id, setupOwner);
        if (job.resources !== 'ready' && job.state !== 'running') setup.startPrepare(id, setupOwner, job.revision, config, roots);
      } else if (command.action === 'disable') {
        store.setEnabled(id, false);
        evictAllEmbeddedSessionRunners('agent_plugins_changed');
        service.marketplace.reloadSkills();
      } else if (command.action === 'revoke' && store.get(id)) {
        if (job && command.revision !== job.revision) throw new McpDraftError(409, 'Setup changed. Refresh the panel and retry.');
        store.setEnabled(id, false);
        if (job && job.state !== 'cancelled') {
          await setup.act(id, setupOwner, { action: 'cancel', expectedRevision: job.revision }, config, roots);
        }
        await removePluginCredentials(store, id);
        evictAllEmbeddedSessionRunners('agent_plugins_changed');
        service.marketplace.reloadSkills();
      } else if (job) {
        const [action, target] = command.action.split(':');
        if (!['refresh', 'status', 'callback', 'status-server', 'callback-server'].includes(action) && command.revision !== job.revision) {
          throw new McpDraftError(409, 'Setup changed. Refresh the panel and retry.');
        }
        if (action === 'prepare' || action === 'verify') setup.startPrepare(id, setupOwner, job.revision, config, roots);
        if (action === 'complete') {
          if (job.state === 'completed' && !job.partial && !store.pending(id)) store.setEnabled(id, true);
          else await setup.act(id, setupOwner, { action, expectedRevision: job.revision, allowPartial: false }, config, roots);
          evictAllEmbeddedSessionRunners('agent_plugins_changed');
          service.marketplace.reloadSkills();
        }
        const chosen = methods.find(item => item.key === target);
        if (chosen && action === 'authorize' && chosen.method.type !== 'form') {
          await setup.act(id, setupOwner, { action, expectedRevision: job.revision, server: chosen.account.id, method: chosen.method.id }, config, roots);
        }
        if (chosen && action === 'credentials' && chosen.method.type === 'form') {
          const values = Object.fromEntries(chosen.method.fields.filter(field => command.values[field])
            .map(field => [field, command.values[field]]));
          const updated = await setup.act(id, setupOwner, {
            action: 'configure',
            expectedRevision: job.revision,
            values,
            authorization: chosen.account.id,
            method: chosen.method.id,
          }, config, roots);
          setup.startPrepare(id, setupOwner, updated.revision, config, roots);
        }
        const standalone = directServers.find(name => serverKey(name) === target);
        const authTarget = chosen?.account.id ?? standalone;
        if (standalone && action === 'authorize-server') {
          await setup.act(id, setupOwner, { action: 'authorize', expectedRevision: job.revision, server: standalone }, config, roots);
        }
        if (authTarget && (action === 'callback' || action === 'callback-server')) {
          if (!setup.redirect(id, setupOwner, authTarget, z.url().parse(command.values.callback), config)) {
            throw new McpDraftError(400, t('此回调与当前授权不匹配。', 'This callback does not match the current authorization.'));
          }
        }
        if (authTarget && ['authorize', 'status', 'callback', 'authorize-server', 'status-server', 'callback-server'].includes(action)) {
          const auth = await setup.authorization(id, setupOwner, authTarget, config);
          signInState = auth?.state;
          if (auth && 'challenge' in auth) {
            const challengeUrl = safeLink(auth.challenge?.url);
            if (auth.challenge?.type === 'qr') authorizationQrUrl = challengeUrl;
            if (auth.challenge?.type === 'url') authorizationUrl = challengeUrl;
            signInExpiresAt = auth.expiresAt;
            signInInstruction = auth.challenge?.message;
          } else if (auth && 'authorizationUrl' in auth) {
            authorizationUrl = safeLink(auth.authorizationUrl);
          }
          signInAction = (chosen ? 'status:' : 'status-server:') + target;
          if (auth && 'acceptsRedirect' in auth && auth.acceptsRedirect) redirectAction = (chosen ? 'callback:' : 'callback-server:') + target;
          if (auth?.state === 'connected') {
            const latest = setup.get(id, setupOwner);
            if (latest && latest.state !== 'running') setup.startPrepare(id, setupOwner, latest.revision, config, roots);
          }
        }
        if (action === 'configure') {
          const values = Object.fromEntries(Object.entries(pkg.layout?.userConfig ?? {}).flatMap(([key, spec]) => {
            const value = command.values[key];
            if (accountFields.has(key) || value === undefined || value === '') return [];
            return [[key, spec.type === 'boolean' ? value === 'true' : spec.type === 'number' ? z.coerce.number().parse(value) : value]];
          }));
          const updated = await setup.act(id, setupOwner, { action, expectedRevision: job.revision, values }, config, roots);
          setup.startPrepare(id, setupOwner, updated.revision, config, roots);
        }
      }
      job = setup.get(id, setupOwner);
    }
    const active = store.get(id)?.receipt.enabled === true;
    if (pkg.readiness === 'blocked') {
      return { message: t('此插件暂不可用。请返回列表刷新后重试。', 'This plugin is unavailable. Refresh the list and try again.') };
    }
    if (signInState && ['starting', 'authorizing', 'awaiting_user', 'preparing'].includes(signInState)) {
      return {
        authorizationUrl,
        qrUrl: authorizationQrUrl,
        expiresAt: signInExpiresAt,
        revision: job?.revision,
        pollAction: signInAction,
        message: signInInstruction ?? (authorizationQrUrl
          ? t('请用对应应用扫描二维码。', 'Scan this QR code with the service’s app.')
          : t('请在服务商页面完成授权，返回后会自动更新。', 'Finish signing in with the provider. This panel updates automatically.')),
        ...(redirectAction ? {
          fields: [{ ...text('callback', t('浏览器最后打开的地址', 'Address shown in your browser')), advanced: true }],
          actions: [{ id: redirectAction, label: t('完成授权', 'Finish authorization'), advanced: true }],
        } : {}),
      };
    }
    const result: Panel = {
      revision: job?.revision,
      actions: [],
      chatPrompt: active && pkg.readiness === 'ready' && !store.pending(id) ? useCapability(pkg.manifest.name, id, t) : undefined,
      message: active ? t('已启用', 'Enabled') : t('未启用', 'Disabled'),
    };
    const actions = result.actions!;
    if (active) actions.push({ id: 'disable', label: t('停用插件', 'Disable plugin'), advanced: true });
    if (store.get(id) && (methods.length || job?.connections.length)) {
      actions.push({
        id: 'revoke',
        label: t('撤销授权并清除凭据', 'Revoke authorization and clear credentials'),
        confirmation: t('插件会停用，专属凭据和配置将被清除。', 'The plugin will be disabled and its credentials and settings cleared.'),
        advanced: true,
      });
    }
    if (!job || job.state === 'cancelled') {
      if (!active) {
        const nonAccountConfigCount = Object.keys(pkg.layout?.userConfig ?? {}).filter(key => !accountFields.has(key)).length;
        const needsAccountSetup = declarations.length > 0 || directServers.some(name => pkg.servers[name]?.type !== 'stdio');
        const previewSteps: string[] = [];
        if (nonAccountConfigCount === 0 && !needsAccountSetup) {
          previewSteps.push(t('此插件无需额外凭据，点击下方「启用插件」即可开始使用。', 'No extra credentials required. Tap Enable plugin to start using it.'));
        } else {
          previewSteps.push(t('点击下方「启用插件」初始化插件环境。', 'Tap Enable plugin to initialize the plugin environment.'));
          if (nonAccountConfigCount > 0) {
            previewSteps.push(t('按提示填写必要的配置项。', 'Fill in the required configuration fields.'));
          }
          if (needsAccountSetup) {
            previewSteps.push(t('完成服务账号授权后即可在对话中使用。', 'Complete account authorization to use this plugin in chat.'));
          }
        }
        result.steps = previewSteps;
      }
      actions.push({ id: 'start', label: active ? t('设置授权', 'Set up access') : t('启用插件', 'Enable plugin'), advanced: active });
      return result;
    }
    if (job.state === 'running' || job.resources === 'running') {
      return { revision: job.revision, pollAction: 'refresh', message: t('正在完成设置…', 'Finishing setup…') };
    }
    if (job.resources !== 'ready') {
      actions.push({ id: 'prepare', label: t('重试设置', 'Try setup again') });
      result.message = job.error ? t('暂时无法完成设置，请重试。', 'Could not finish setup. Try again.') : result.message;
      return result;
    }
    const saved = readPluginUserConfig(store, id, pkg.receipt.revision);
    const missingConfig = new Set(job.missingConfig);
    result.fields = Object.entries(pkg.layout?.userConfig ?? {}).filter(([key]) => !accountFields.has(key)).map(([key, field]) => {
      const value = saved[key] ?? field.default;
      return {
        ...(field.sensitive
          ? {
              ...text(key, field.title ?? key, '', 'secret'),
              hint: saved[key] ? t('留空保留现有凭据', 'Leave blank to keep the saved credential') : undefined,
            }
          : text(key, field.title ?? key, String(value ?? (field.type === 'boolean' ? false : '')), field.type === 'boolean' ? 'toggle' : 'text')),
        ...(field.description ? { description: field.description } : {}),
        ...(field.required ? { required: true } : {}),
        advanced: !missingConfig.size,
      };
    });
    if (result.fields.length) actions.push({ id: 'configure', label: t('保存设置', 'Save settings'), advanced: !missingConfig.size });
    const nextAccount = job.authorizations.find(row => row.state !== 'connected');
    let offeredAuthorization = false;
    const guideSteps: string[] = [];
    const guideLinks: { label: string; url: string }[] = [];
    if (missingConfig.size > 0) {
      guideSteps.push(t('先填写下方必填配置项并点击「保存设置」。', 'Fill in the required fields below and tap Save settings.'));
    }
    for (const { account, method, key } of methods) {
      if (job.authorizations.find(row => row.id === account.id)?.state === 'connected') continue;
      const advanced = missingConfig.size > 0 || account.id !== nextAccount?.id || offeredAuthorization;
      if (!advanced) {
        offeredAuthorization = true;
        if (account.description?.trim()) guideSteps.push(account.description.trim());
        for (const line of method.instructions) {
          if (line.trim()) guideSteps.push(line.trim());
        }
        if (method.helpUrl) {
          guideLinks.push({ label: t('查看配置说明', 'View setup guide'), url: method.helpUrl });
        }
      }
      if (method.type === 'form') {
        for (const field of method.fields) {
          if (!result.fields.some(existing => existing.id === field)) {
            const spec = pkg.layout?.userConfig?.[field];
            result.fields.push({
              ...text(field, spec?.title ?? field, '', 'secret'),
              ...(spec?.description ? { description: spec.description } : {}),
              ...(spec?.required ? { required: true } : {}),
              advanced,
              hint: saved[field] ? t('留空保留现有凭据', 'Leave blank to keep the saved credential') : undefined,
            });
          }
        }
        actions.push({ id: 'credentials:' + key, label: t('保存并连接', 'Save and connect'), advanced });
      } else {
        actions.push({ id: 'authorize:' + key, label: t('连接 ', 'Connect ') + account.title, advanced });
        const state = job.authorizations.find(row => row.id === account.id);
        if (state?.method === method.id && state.state === 'pending') {
          actions.push({ id: 'status:' + key, label: t('继续授权 · ', 'Resume sign-in · ') + account.title, advanced: true });
        }
      }
    }
    for (const row of job.connections.filter(value => directServers.includes(value.name))) {
      if (row.state === 'oauth_required' || (row.authorizationId && row.state !== 'connected')) {
        const key = serverKey(row.name);
        actions.push({ id: 'authorize-server:' + key, label: t('连接账号', 'Connect account'), advanced: missingConfig.size > 0 || offeredAuthorization });
        if (row.authorizationId) actions.push({ id: 'status-server:' + key, label: t('继续授权', 'Resume sign-in'), advanced: true });
        offeredAuthorization = true;
      }
    }
    const needsVerification = job.missingConfig.length > 0 || job.connections.some(row => row.state !== 'connected')
      || job.authorizations.some(row => row.state !== 'connected');
    if (guideSteps.length) result.steps = [...new Set(guideSteps)];
    const validLinks = safePanelLinks(guideLinks);
    if (validLinks) result.links = validLinks;
    if (needsVerification) {
      result.message = signInState === 'error' || job.error
        ? t('连接还未完成。请确认服务商授权已完成，再刷新状态。', 'Finish signing in with the provider, then refresh the connection status.')
        : t('完成以下设置即可使用。', 'Finish setup to use this plugin.');
      if (!actions.some(action => !action.advanced)) actions.push({ id: 'verify', label: t('重试连接', 'Retry connection') });
    } else if (!active && pkg.diagnostics.length === 0) {
      actions.push({ id: 'complete', label: t('启用插件', 'Enable plugin') });
    }
    return result;
  };
}
