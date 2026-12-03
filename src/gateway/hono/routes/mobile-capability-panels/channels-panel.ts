import type { Context } from 'hono';

import { McpDraftError } from '../../../../agent/mcp/connection-drafts.js';
import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../../../../channels/catalog/channel-catalog-service.js';
import type { ChannelCatalogEntry } from '../../../../channels/catalog/channel-catalog-types.js';
import { getGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayService } from '../../../service.js';
import { withGatewayConfigWriteLock } from '../../lib/config-write-lock.js';
import {
  channelPairPanel,
  safeLink,
  safePanelLinks,
  text,
  toggle,
  type Command,
  type Field,
  type Panel,
  type PanelAction,
  type PanelCopyable,
  type PanelLink,
  type Translator,
} from './types.js';

type ChannelCredentialSpec = {
  key: string;
  label: string;
  secret: boolean;
  description?: string;
  hint?: string;
};

type MobileChannelDescriptor = {
  pairable: boolean;
  qrMode?: 'login' | 'setup';
  usesManualAction: boolean;
  manualFormAction?: 'setup.manual' | 'setup.start';
  credentials: ChannelCredentialSpec[];
};

const CHANNEL_FALLBACK_CREDENTIALS: Record<string, { setup: 'qr' | 'manual'; credentials: readonly (readonly [key: string, label: string, secret: boolean])[] }> = {
  dingtalk: { setup: 'qr', credentials: [['clientId', 'Client ID', false], ['clientSecret', 'Client Secret', true]] },
  wecom: { setup: 'qr', credentials: [['botId', 'Bot ID', false], ['secret', 'Secret', true]] },
  slack: { setup: 'manual', credentials: [['botToken', 'Bot Token (xoxb-)', true], ['appToken', 'App Token (xapp-)', true]] },
  discord: { setup: 'manual', credentials: [['botToken', 'Bot Token', true]] },
};

const CHANNEL_NON_CREDENTIAL_KEYS = new Set([
  'enabled', 'debug', 'accounts', 'defaults', 'defaultAccount', 'dmPolicy', 'allowFrom',
  'groupPolicy', 'groupAllowFrom', 'credentialIdentity', 'domain', 'connectionMode',
  'requireMention', 'renderMode', 'streaming', 'reactionNotifications', 'inboundDebounceMs',
  'historyLimit', 'textChunkLimit', 'webhookHost', 'webhookPort', 'webhookPath', 'tools',
  'actions', 'blockStreamingCoalesce', 'dynamicAgentCreation', 'replyToMode', 'proxy', 'apiRoot',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

function extractSchemaCredentials(entry: ChannelCatalogEntry): ChannelCredentialSpec[] {
  const schema = isPlainObject(entry.configSchema) ? entry.configSchema : {};
  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  const elseBlock = isPlainObject(schema.else) ? schema.else : undefined;
  const required = new Set<string>([
    ...(Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : []),
    ...(Array.isArray(elseBlock?.required) ? elseBlock.required.filter((item): item is string => typeof item === 'string') : []),
  ]);
  const keys = required.size > 0
    ? [...required].filter(key => !CHANNEL_NON_CREDENTIAL_KEYS.has(key) && isPlainObject(properties[key]))
    : Object.entries(properties)
      .filter(([key, prop]) => !CHANNEL_NON_CREDENTIAL_KEYS.has(key) && isPlainObject(prop) && (prop.format === 'password' || entry.uiHints[key]?.sensitive))
      .map(([key]) => key);
  return keys.map((key): ChannelCredentialSpec => {
    const prop = isPlainObject(properties[key]) ? properties[key] : {};
    const hint = entry.uiHints[key];
    const label = hint?.label || (typeof prop.title === 'string' && prop.title.trim()) || key;
    const secret = prop.format === 'password' || hint?.sensitive === true;
    const description = hint?.help || (typeof prop.description === 'string' && prop.description.trim() ? prop.description.trim() : undefined);
    return { key, label, secret, ...(description ? { description } : {}) };
  });
}

function resolveChannelDescriptor(id: string, entry: ChannelCatalogEntry | undefined): MobileChannelDescriptor | undefined {
  const actions = entry?.actions ?? {};
  const hasLoginQr = actions['login.start']?.result === 'qr';
  const hasSetupQr = actions['setup.start']?.result === 'qr';
  const hasSetupManual = actions['setup.manual']?.result === 'form';
  const hasSetupForm = actions['setup.start']?.result === 'form';

  if (id === 'weixin' || hasLoginQr) {
    return { pairable: true, qrMode: 'login', usesManualAction: false, credentials: [] };
  }
  if (id === 'telegram') {
    return { pairable: false, usesManualAction: false, manualFormAction: 'setup.start', credentials: [] };
  }
  if (id === 'feishu') {
    return { pairable: true, qrMode: 'setup', usesManualAction: false, credentials: [] };
  }

  const fallback = Object.hasOwn(CHANNEL_FALLBACK_CREDENTIALS, id) ? CHANNEL_FALLBACK_CREDENTIALS[id] : undefined;
  const schemaCredentials = entry ? extractSchemaCredentials(entry) : [];
  const credentials = fallback
    ? fallback.credentials.map(([key, label, secret]) =>
      schemaCredentials.find(field => field.key === key) ?? { key, label, secret })
    : schemaCredentials;

  const pairable = hasSetupQr || fallback?.setup === 'qr';
  const usesManualAction = hasSetupManual || Boolean(fallback);
  const manualFormAction = hasSetupManual ? 'setup.manual' : hasSetupForm ? 'setup.start' : fallback ? 'setup.manual' : undefined;
  if (!pairable && !usesManualAction && !manualFormAction) return undefined;
  return {
    pairable,
    ...(pairable ? { qrMode: 'setup' as const } : {}),
    usesManualAction,
    ...(manualFormAction ? { manualFormAction } : {}),
    credentials,
  };
}

function channelAccount(id: string, config: Record<string, unknown>): string | undefined {
  const accounts = record(config.accounts);
  if (typeof config.defaultAccount === 'string' && Object.hasOwn(accounts, config.defaultAccount)) return config.defaultAccount;
  if (Object.hasOwn(accounts, 'default')) return 'default';
  return Object.keys(accounts)[0] ?? (id === 'telegram' ? 'default' : undefined);
}

function channelFallbackGuidance(id: string, manual: boolean, t: Translator): { steps?: string[]; links?: PanelLink[] } {
  if (id === 'weixin') {
    return {
      steps: [
        t('点击下方「配对微信」生成登录二维码。', 'Tap Pair WeChat to generate a login QR code.'),
        t('保存二维码后在微信扫一扫相册选图，或用另一台设备扫码确认。', 'Save the QR code and scan it from Photos in WeChat, or scan with another device.'),
        t('配对成功后返回本页面，即可在微信里与助理对话。', 'Return here after confirming to start chatting in WeChat.'),
      ],
    };
  }
  if (id === 'telegram') {
    return {
      steps: [
        t('打开 Telegram 中的 @BotFather，发送 /newbot 创建机器人。', 'Open @BotFather in Telegram and send /newbot to create a bot.'),
        t('复制生成的 Bot Token，粘贴到下方输入框。', 'Copy the generated Bot Token and paste it below.'),
        t('点击「连接」校验令牌，随后给机器人发私聊消息完成配对。', 'Tap Connect to verify the token, then send the bot a DM to pair.'),
      ],
      links: safePanelLinks([{ label: t('打开 BotFather', 'Open BotFather'), url: 'https://t.me/BotFather' }]),
    };
  }
  if (id === 'discord') {
    return {
      steps: [
        t('打开 Discord 开发者后台创建应用，并在 Bot 页面重置复制 Bot Token。', 'Open the Discord Developer Portal, create an app, and copy the Bot Token from the Bot page.'),
        t('将 Bot Token 粘贴到下方并点击「连接」。', 'Paste the Bot Token below and tap Connect.'),
        t('连接成功后可将机器人邀请进服务器，或直接私聊完成配对。', 'After connecting, invite the bot to a server or DM it to pair.'),
      ],
      links: safePanelLinks([{ label: t('打开 Discord 开发者后台', 'Open Discord Developer Portal'), url: 'https://discord.com/developers/applications' }]),
    };
  }
  if (id === 'slack') {
    return {
      steps: [
        t('打开 Slack 应用后台使用 App Manifest 创建应用，并安装到目标工作区。', 'Open Slack Apps, create an app from the App Manifest, and install it to your workspace.'),
        t('复制 Bot User OAuth Token（xoxb-）并填入下方 Bot Token。', 'Copy the Bot User OAuth Token (xoxb-) into Bot Token below.'),
        t('在 Basic Information 开启 Socket Mode，生成含 connections:write 权限的 App Token（xapp-）填入下方。', 'Enable Socket Mode in Basic Information and generate an App Token (xapp-) with connections:write.'),
      ],
      links: safePanelLinks([{ label: t('打开 Slack 应用后台', 'Open Slack Apps'), url: 'https://api.slack.com/apps' }]),
    };
  }
  if (!manual) {
    return {
      steps: [
        t('点击下方「开始连接」生成授权二维码或验证链接。', 'Tap Start connection to generate a QR code or verification link.'),
        t('在对应应用中确认授权后返回，配置会自动保存。', 'Confirm authorization in the app and return; settings save automatically.'),
        t('如需改用已有机器人凭据，也可选择「手动连接」。', 'If you already have bot credentials, choose Connect manually instead.'),
      ],
    };
  }
  return {
    steps: [
      t('在对应开放平台创建机器人应用，获取下方所需的凭据字段。', 'Create a bot application in the provider console and copy the required credentials below.'),
      t('填写完整后点击「连接」，系统会自动验证并启用通道。', 'Fill in the fields below and tap Connect to verify and enable the channel.'),
    ],
  };
}

export function createChannelsPanelHandler(service: GatewayService) {
  const flows = new Map<string, {
    principal: string;
    channel: string;
    accountId?: string;
    expires: number;
    qrUrl: string;
    authorizationUrl?: string;
    deviceVerificationCode?: string;
    message?: string;
    needsCode?: boolean;
  }>();

  async function probeChannelSetupForm(
    id: string,
    cfg: typeof service.currentConfig,
    actionId: 'setup.manual' | 'setup.start' | undefined,
    locale: string | undefined,
  ): Promise<{
    message?: string;
    setupLink?: { url: string; label: string };
    setupTemplate?: { content: string; url: string };
  } | undefined> {
    if (!actionId) return undefined;
    try {
      const runtime = await service.ensureChannelRuntimePlugin(id);
      const response = await runtime?.runtimeActions?.runAction({ cfg, actionId, locale, input: {} });
      if (!response?.ok || response.payload?.type !== 'form') return undefined;
      return {
        message: typeof response.payload.message === 'string' && response.payload.message.trim()
          ? response.payload.message.trim()
          : undefined,
        setupLink: response.payload.setupLink,
        setupTemplate: response.payload.setupTemplate,
      };
    } catch {
      return undefined;
    }
  }

  return async function channel(c: Context, id: string, t: Translator, command?: Command): Promise<Panel> {
    const before = service.currentConfig;
    const locale = c.req.query('locale');
    const raw = record(before.channels?.[id]);
    const accountId = channelAccount(id, raw);
    const scopeConfig = accountId ? { ...raw, ...record(record(raw.accounts)[accountId]) } : raw;
    const snapshot = service.getExtensionLoader()?.getManifestSnapshot();
    const catalog = snapshot ? buildChannelCatalogFromSnapshot(snapshot, { locale }) : buildChannelCatalogForConfig(before, { locale });
    const entry = catalog.byId.get(id);
    const descriptor = resolveChannelDescriptor(id, entry);
    const configured = getChannelSetupStatus(before, id, entry);
    if (!descriptor) {
      return { message: t('此通道当前没有可用的移动端配置流程。', 'This channel has no mobile setup flow.') };
    }
    const pairable = descriptor.pairable;
    const isLoginQr = descriptor.qrMode === 'login';
    let qr: Panel = {};
    let paired = false;
    let pairFailure: string | undefined;
    const principal = getGatewayPrincipal(c).principalId;
    if (!command) {
      const active = [...flows].reverse().find(([, flow]) =>
        flow.channel === id && flow.principal === principal && flow.expires > Date.now());
      if (active) {
        const [flow, pending] = active;
        return channelPairPanel({
          flow,
          qrUrl: pending.needsCode ? undefined : pending.qrUrl,
          authorizationUrl: pending.needsCode ? undefined : pending.authorizationUrl,
          deviceVerificationCode: pending.needsCode ? undefined : pending.deviceVerificationCode,
          expiresAt: pending.expires,
          message: pending.message,
          fields: pending.needsCode ? [text('code', t('微信验证码', 'WeChat verification code'))] : undefined,
        }, t);
      }
    }
    if (command && pairable && ['pair', 'pair-status', 'pair-code', 'pair-cancel'].includes(command.action)) {
      const pairActions: Record<string, string> = isLoginQr
        ? { pair: 'login.start', 'pair-status': 'login.status', 'pair-code': 'login.verify-code', 'pair-cancel': 'login.cancel' }
        : { pair: 'setup.start', 'pair-status': 'setup.status', 'pair-cancel': 'setup.cancel' };
      const actionId = pairActions[command.action];
      if (!actionId) throw new McpDraftError(400, t('请选择当前配对步骤。', 'Choose the current pairing step.'));
      const flow = command.flow;
      const stored = flow ? flows.get(flow) : undefined;
      if (command.action !== 'pair' && (!stored || stored.channel !== id || stored.principal !== principal || stored.expires <= Date.now())) {
        return { ...await channel(c, id, t), message: t('配置已过期，请重新连接。', 'Setup expired. Connect again.') };
      }
      const adapter = await service.ensureChannelRuntimePlugin(id);
      if (!adapter?.runtimeActions) throw new McpDraftError(404, 'Channel is unavailable.');
      const action = await adapter.runtimeActions.runAction({
        cfg: before,
        actionId,
        locale,
        ...(id === 'feishu' ? { accountId: stored?.accountId ?? accountId } : {}),
        input: flow ? { conversationId: flow, code: command.values.code } : undefined,
      });
      if (!action.ok) throw new McpDraftError(400, action.message ?? 'Pairing failed.');
      let payload = action.payload;
      if (!isLoginQr && payload?.type === 'form') {
        const panel = await channel(c, id, t, { action: 'manual', values: {} });
        return { ...panel, message: payload.message ?? panel.message };
      }
      if (action.nextConfig) {
        const saved = await withGatewayConfigWriteLock(service, () =>
          service.saveConfig(action.nextConfig!, before, action.beforeConfigSaved));
        if (!saved.saved) throw new McpDraftError(409, 'Channel settings changed. Start again.');
        paired = true;
        const refreshed = await action.onConfigSaved?.();
        if (refreshed) payload = refreshed;
      }
      if (flow && (command.action === 'pair-cancel' || action.nextConfig)) flows.delete(flow);
      if (payload?.type === 'qr') {
        const qrUrl = safeLink(payload.qrPayload ?? payload.qrcodeUrl);
        if (!qrUrl) throw new McpDraftError(400, t('未能生成二维码，请重试。', 'Could not generate a QR code. Try again.'));
        for (const [key, value] of flows) {
          if (value.expires <= Date.now() || (value.principal === principal && value.channel === id)) flows.delete(key);
        }
        if (flows.size >= 128) flows.delete(flows.keys().next().value!);
        const authorizationUrl = safeLink(payload.deviceVerification?.url);
        const deviceVerificationCode = authorizationUrl ? payload.deviceVerification?.userCode : undefined;
        const expiresAt = Date.now() + Math.min(payload.expiresInSec ?? 300, 300) * 1000;
        qr = {
          flow: payload.conversationId,
          qrUrl,
          authorizationUrl,
          deviceVerificationCode,
          expiresAt,
          message: authorizationUrl
            ? t('请在验证页完成授权，返回后会自动更新。', 'Complete authorization on the verification page. The status updates when you return.')
            : t('请用对应应用扫描二维码。', 'Scan this QR code with the service’s app.'),
        };
        flows.set(payload.conversationId, {
          principal,
          channel: id,
          accountId: typeof payload.accountId === 'string' ? payload.accountId : accountId,
          expires: expiresAt,
          qrUrl,
          authorizationUrl,
          deviceVerificationCode,
          message: qr.message,
        });
      }
      if (payload?.type === 'poll' && payload.phase === 'pending' && flow && !action.nextConfig) {
        const updatedUrl = safeLink(payload.qrPayload ?? payload.qrcodeUrl);
        if (stored) {
          if (updatedUrl) stored.qrUrl = updatedUrl;
          stored.needsCode = Boolean(payload.pinAction);
          stored.message = payload.message ?? stored.message;
        }
        qr = {
          flow,
          qrUrl: payload.pinAction ? undefined : stored?.qrUrl,
          authorizationUrl: payload.pinAction ? undefined : stored?.authorizationUrl,
          deviceVerificationCode: payload.pinAction ? undefined : stored?.deviceVerificationCode,
          expiresAt: stored?.expires,
          message: payload.message ?? stored?.message,
          fields: payload.pinAction ? [text('code', t('微信验证码', 'WeChat verification code'))] : [],
        };
      } else if (payload?.type === 'poll' && !paired) {
        if (flow) flows.delete(flow);
        pairFailure = payload.message;
      }
    }
    if (paired) {
      return {
        ...await channel(c, id, t),
        message: id === 'weixin'
          ? t('微信已配对并保存。', 'WeChat paired and saved.')
          : id === 'feishu'
            ? t('飞书授权已保存。', 'Feishu authorization saved.')
            : t('通道已配对并保存。', 'Channel paired and saved.'),
      };
    }
    if (pairFailure) return { ...await channel(c, id, t), message: pairFailure };
    if (command?.action === 'save' || command?.action === 'connect') {
      const connecting = command.action === 'connect';
      let connectedSetupLink: { url: string; label: string } | undefined;
      let connectedNotice: string | undefined;
      await withGatewayConfigWriteLock(service, async () => {
        const previous = service.currentConfig;
        let next = structuredClone(previous);
        const enabled = connecting || command.values.enabled === 'true';
        let afterSave: (() => unknown | Promise<unknown>) | undefined;
        let beforeSave: (() => unknown | Promise<unknown>) | undefined;
        const savedCredentials = record(previous.channels?.[id]);
        if (descriptor.usesManualAction && descriptor.credentials.some(({ key, secret }) => {
          const submitted = command.values[key]?.trim();
          return submitted && (secret || submitted !== savedCredentials[key]);
        })) {
          const values = Object.fromEntries(descriptor.credentials.map(({ key }) =>
            [key, command.values[key]?.trim() || (typeof savedCredentials[key] === 'string' ? savedCredentials[key] : '')]));
          if (Object.values(values).some(value => !value)) {
            throw new McpDraftError(400, t('请填写完整的机器人凭据。', 'Enter all the bot credentials.'));
          }
          const runtime = await service.ensureChannelRuntimePlugin(id);
          const verified = await runtime?.runtimeActions?.runAction({
            cfg: previous,
            actionId: 'setup.manual',
            locale,
            input: values,
          });
          if (!verified?.ok || !verified.nextConfig) {
            throw new McpDraftError(400, verified?.message ?? t('暂时无法验证凭据，请重试。', 'Could not verify the credentials. Try again.'));
          }
          next = verified.nextConfig;
          beforeSave = verified.beforeConfigSaved;
          afterSave = verified.onConfigSaved;
          if (verified.payload?.type === 'ok') {
            if (verified.payload.setupLink) connectedSetupLink = verified.payload.setupLink;
            if (typeof verified.payload.message === 'string' && verified.payload.message.trim()) {
              connectedNotice = verified.payload.message.trim();
            }
          }
        }
        const changes: Record<string, unknown> = { ...record(next.channels?.[id]), enabled };
        const selectedAccount = channelAccount(id, changes);
        const accounts = record(changes.accounts);
        const form: Record<string, unknown> = selectedAccount ? { ...record(accounts[selectedAccount]) } : changes;
        if (connecting && !isLoginQr) {
          const savedPreferences = selectedAccount
            ? { ...savedCredentials, ...record(record(savedCredentials.accounts)[selectedAccount]) }
            : savedCredentials;
          for (const key of ['dmPolicy', 'allowFrom', 'groupAllowFrom']) {
            if (Object.hasOwn(savedPreferences, key)) form[key] = savedPreferences[key];
          }
          form.groupPolicy = savedPreferences.groupPolicy ?? 'disabled';
        } else if (!isLoginQr) {
          const currentPolicy = form.groupPolicy ?? changes.groupPolicy;
          form.groupPolicy = command.values.scope === 'all-groups' && currentPolicy === 'open'
            ? 'open'
            : command.values.scope === 'groups'
              ? 'allowlist'
              : 'disabled';
        } else if (command.values.scope === 'pairing') {
          form.dmPolicy = 'pairing';
        }
        if (!isLoginQr && !connecting) {
          if (['pairing', 'allowlist', 'open', 'disabled'].includes(command.values.dmPolicy ?? '')) form.dmPolicy = command.values.dmPolicy;
          for (const key of ['allowFrom', 'groupAllowFrom']) {
            if (Object.hasOwn(command.values, key)) form[key] = command.values[key].split(/[\n,]+/).map(value => value.trim()).filter(Boolean);
          }
        }
        if (id === 'telegram' && command.values.token?.trim()) {
          const botToken = command.values.token.trim();
          const adapter = await service.ensureChannelRuntimePlugin('telegram');
          const validation = await adapter?.runtimeActions?.runAction({
            cfg: previous,
            actionId: 'setup.save',
            accountId: selectedAccount,
            locale,
            input: { botToken },
          });
          if (!validation?.ok) {
            throw new McpDraftError(400, validation?.message ?? t('暂时无法验证机器人令牌。', 'Could not verify the bot token.'));
          }
          form.botToken = botToken;
        }
        if (id === 'feishu') {
          const appId = command.values.appId?.trim();
          if (appId && appId !== (form.appId ?? changes.appId) && !command.values.token?.trim()) {
            throw new McpDraftError(400, t('更换应用时，请一并填写新的应用密钥。', 'Enter the new app secret when changing the app.'));
          }
          if (appId) form.appId = appId;
          if (command.values.token?.trim()) form.appSecret = command.values.token.trim();
        }
        if (selectedAccount) changes.accounts = { ...accounts, [selectedAccount]: form };
        next.channels = { ...next.channels, [id]: changes };
        if (enabled && !getChannelSetupStatus(next, id, entry).ready) {
          throw new McpDraftError(400, t('请先完成配对或填写必填信息。', 'Pair the account or fill in the required information first.'));
        }
        const saved = await service.saveConfig(next, previous, beforeSave);
        if (saved.conflict) throw new McpDraftError(409, t('通道设置已变更，请重新打开后保存。', 'Channel settings changed. Reopen the form and save again.'));
        if (!saved.saved) throw new McpDraftError(400, t('无法保存通道设置，请检查填写的信息后重试。', 'Could not save channel settings. Check the supplied information and try again.'));
        await afterSave?.();
      });
      const refreshed = await channel(c, id, t);
      const extraLinks = connectedSetupLink ? safePanelLinks([connectedSetupLink, ...(refreshed.links ?? [])]) : refreshed.links;
      const extraSteps = connectedNotice
        ? [connectedNotice, ...(refreshed.steps ?? []).filter(step => step !== connectedNotice)]
        : refreshed.steps;
      return {
        ...refreshed,
        ...(extraSteps?.length ? { steps: extraSteps } : {}),
        ...(extraLinks ? { links: extraLinks } : {}),
        message: connecting
          ? t('通道已连接。可以继续设置接收范围。', 'Channel connected. You can now set who it receives messages from.')
          : t('通道设置已保存', 'Channel settings saved'),
      };
    }
    if (qr.flow) return channelPairPanel(qr, t);
    if (isLoginQr && !configured.ready) {
      const guidance = channelFallbackGuidance(id, false, t);
      return {
        message: t('配对微信后，可在微信里与助理对话。', 'Pair WeChat to chat with the assistant there.'),
        ...(guidance.steps ? { steps: guidance.steps } : {}),
        actions: [{ id: 'pair', label: t('配对微信', 'Pair WeChat') }],
      };
    }
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : configured.enabled;
    const fields: Field[] = [toggle('enabled', t('启用通道', 'Enable channel'), enabled)];
    const save: PanelAction = { id: 'save', label: t('保存', 'Save') };
    const uiHints = entry?.uiHints ?? {};
    const hintHelp = (...keys: string[]): string | undefined => keys.map(key => uiHints[key]?.help).find(Boolean);
    if (isLoginQr) {
      fields.unshift({
        id: 'scope',
        label: t('接收范围', 'Receive messages from'),
        type: 'select',
        value: scopeConfig.dmPolicy === 'pairing' ? 'pairing' : 'saved',
        options: [
          {
            id: 'saved',
            label: scopeConfig.dmPolicy === 'allowlist'
              ? t('已允许的账号', 'Allowed accounts')
              : scopeConfig.dmPolicy === 'disabled'
                ? t('不接收消息', 'No messages')
                : t('保留现有范围', 'Keep current access'),
          },
          { id: 'pairing', label: t('仅已配对的账号', 'Paired accounts only') },
        ],
      });
    } else {
      fields.unshift({
        id: 'scope',
        label: t('接收范围', 'Receive messages from'),
        type: 'select',
        value: scopeConfig.groupPolicy === 'open' ? 'all-groups' : scopeConfig.groupPolicy === 'allowlist' ? 'groups' : 'private',
        options: [
          { id: 'private', label: t('仅私聊', 'Direct messages') },
          { id: 'groups', label: t('私聊和指定群聊', 'Direct messages and selected groups') },
          ...(scopeConfig.groupPolicy === 'open' ? [{ id: 'all-groups', label: t('私聊和所有群聊', 'Direct messages and all groups') }] : []),
        ],
      });
      fields.splice(1, 0, {
        ...text('groupAllowFrom', t('已允许的群聊', 'Allowed groups'), Array.isArray(scopeConfig.groupAllowFrom) ? scopeConfig.groupAllowFrom.join('\n') : '', 'list'),
        hint: t('群聊 ID', 'Group ID'),
        addLabel: t('添加群聊', 'Add group'),
        description: hintHelp('groupAllowFrom', 'accounts.default.groupAllowFrom') ?? t('仅在已添加的群聊中响应消息。', 'Only respond in the groups listed here.'),
        visibleWhen: { field: 'scope', value: 'groups' },
      });
      if (descriptor.usesManualAction) {
        for (const { key, label, secret, description } of descriptor.credentials) {
          fields.push({
            ...text(key, label, !secret && typeof raw[key] === 'string' ? raw[key] : '', secret ? 'secret' : 'text'),
            ...(description ? { description } : {}),
            ...(!configured.ready ? { required: true } : {}),
            advanced: configured.ready,
            hint: secret && configured.ready ? t('留空保留现有凭据', 'Leave blank to keep the saved credential') : undefined,
          });
        }
      } else {
        if (id === 'feishu') {
          fields.unshift({
            ...text('appId', t('飞书应用 ID', 'Feishu App ID'), typeof scopeConfig.appId === 'string' ? scopeConfig.appId : ''),
            ...(!configured.ready ? { required: true } : {}),
            description: t('在飞书开放平台应用「凭证与基础信息」中查看 App ID。', 'Find the App ID under Credentials & Basic Info in the Feishu Open Platform.'),
            advanced: true,
          });
        }
        fields.push({
          id: 'token',
          label: id === 'telegram' ? t('机器人令牌', 'Bot token') : t('飞书应用密钥', 'Feishu app secret'),
          type: 'secret',
          ...(!configured.ready ? { required: true } : {}),
          description: id === 'telegram'
            ? (hintHelp('accounts.default.botToken', 'accounts.*.botToken') ?? t('从 Telegram @BotFather 复制的机器人令牌。', 'Bot token copied from @BotFather in Telegram.'))
            : t('在飞书开放平台应用「凭证与基础信息」中查看 App Secret。', 'Find the App Secret under Credentials & Basic Info in the Feishu Open Platform.'),
          advanced: configured.ready || id === 'feishu',
          hint: configured.ready ? t('留空保留现有凭据', 'Leave blank to keep the saved credential') : undefined,
        });
      }
      fields.push({
        id: 'dmPolicy',
        label: t('私聊权限', 'Direct-message access'),
        type: 'select',
        value: typeof scopeConfig.dmPolicy === 'string' ? scopeConfig.dmPolicy : id === 'feishu' ? 'open' : 'pairing',
        description: t('「已配对账号」模式下，新用户首次私聊机器人会收到配对码，确认后才可对话。', 'In Paired accounts mode, new users receive a pairing code on their first DM.'),
        advanced: true,
        options: [
          { id: 'pairing', label: t('已配对账号', 'Paired accounts') },
          { id: 'allowlist', label: t('仅指定账号', 'Allowed accounts') },
          { id: 'open', label: t('所有账号', 'All accounts') },
          { id: 'disabled', label: t('关闭私聊', 'Disable direct messages') },
        ],
      });
      fields.push({
        ...text('allowFrom', t('允许的账号 ID', 'Allowed account IDs'), Array.isArray(scopeConfig.allowFrom) ? scopeConfig.allowFrom.join('\n') : '', 'multiline'),
        advanced: true,
        hint: t('每行一个 ID', 'One ID per line'),
        description: hintHelp('allowFrom', 'accounts.default.allowFrom') ?? t('每行填写一个允许私聊的用户 ID。', 'Enter one allowed user ID per line.'),
        visibleWhen: { field: 'dmPolicy', value: 'allowlist' },
      });
    }
    if (!configured.ready && !isLoginQr) {
      const credentialIds = descriptor.usesManualAction
        ? descriptor.credentials.map(item => item.key)
        : (id === 'feishu' ? ['appId', 'token'] : ['token']);
      const preferences = fields.filter(field => !credentialIds.includes(field.id)).map(field => ({ ...field, advanced: true }));
      if (pairable && command?.action !== 'manual') {
        const guidance = channelFallbackGuidance(id, false, t);
        return {
          fields: preferences,
          ...(guidance.steps ? { steps: guidance.steps } : {}),
          ...(guidance.links ? { links: guidance.links } : {}),
          message: t('先连接账号，之后可以设置接收范围。', 'Connect an account first, then choose what it receives.'),
          actions: [
            { id: 'pair', label: t('开始连接', 'Start connection') },
            { id: 'manual', label: t('手动连接', 'Connect manually') },
            { ...save, advanced: true },
          ],
        };
      }
      const runtimeForm = await probeChannelSetupForm(id, before, descriptor.manualFormAction, locale);
      const fallback = channelFallbackGuidance(id, true, t);
      const links = safePanelLinks([
        ...(runtimeForm?.setupLink ? [runtimeForm.setupLink] : []),
        ...(runtimeForm?.setupTemplate ? [{ label: t('打开应用创建页', 'Open app creation page'), url: runtimeForm.setupTemplate.url }] : []),
        ...(fallback.links ?? []),
      ]);
      const steps = runtimeForm?.message
        ? [runtimeForm.message, ...(fallback.steps ?? []).filter(step => step !== runtimeForm.message)]
        : fallback.steps;
      const copyable: PanelCopyable | undefined = runtimeForm?.setupTemplate
        ? {
            label: t('App Manifest 模板', 'App Manifest template'),
            content: runtimeForm.setupTemplate.content,
            note: t('复制后前往下方应用后台粘贴创建应用，再回来填写凭据。', 'Copy this template, paste it in the provider app console below, then enter the credentials here.'),
          }
        : undefined;
      return {
        message: t('填写机器人凭据即可连接。', 'Enter the bot credentials to connect.'),
        ...(steps?.length ? { steps } : {}),
        ...(links ? { links } : {}),
        ...(copyable ? { copyable } : {}),
        fields: [...fields.filter(field => credentialIds.includes(field.id)).map(field => ({ ...field, advanced: false })), ...preferences],
        actions: [{ id: 'connect', label: t('连接', 'Connect') }, { ...save, advanced: true }],
      };
    }
    const dmPolicy = typeof scopeConfig.dmPolicy === 'string' ? scopeConfig.dmPolicy : id === 'feishu' ? 'open' : 'pairing';
    const nextSteps = configured.ready && enabled
      ? [dmPolicy === 'pairing'
        ? t('已就绪：去对应应用给机器人发一条私聊消息，按提示完成配对即可对话。', 'Ready: send the bot a direct message in the app and follow the pairing prompt to start chatting.')
        : t('已就绪：现在可以直接在对应应用中与机器人对话。', 'Ready: you can now chat with the assistant directly in this app.')]
      : undefined;
    return {
      fields,
      ...(nextSteps ? { steps: nextSteps } : {}),
      message: configured.ready ? t('已配置', 'Configured') : t('待配置', 'Setup required'),
      actions: [
        save,
        ...(pairable ? [{ id: 'pair', label: t('重新连接', 'Reconnect'), advanced: true }] : []),
      ],
    };
  };
}
