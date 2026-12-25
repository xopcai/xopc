import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelRuntimeActionAdapter } from '@xopcai/xopc/channels/plugins/types.adapters.js';

import { buildSlackAppManifest, slackAppManifest } from '../manifest.js';
import { DEFAULT_SLACK_ACCOUNT_ID } from '../state/accounts.js';
import {
  authenticateSlackToken,
  formatSlackIdentityKey,
  openSlackSocketUrl,
} from '../transport/client.js';
import { probeSlackAccount } from '../status/probe.js';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export const slackGatewaySetupActions: ChannelRuntimeActionAdapter = {
  async runAction({ actionId, cfg, input, locale, accountId }) {
    const zh = locale?.toLowerCase().startsWith('zh') ?? false;
    const copy = (chinese: string, english: string) => (zh ? chinese : english);
    const targetAccountId = accountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID;
    const raw = asRecord(input);

    const buildForm = (mode: 'socket' | 'http' = 'socket') => ({
      type: 'form' as const,
      submitAction: 'setup.manual',
      setupTemplate: {
        content: JSON.stringify(
          mode === 'http' ? buildSlackAppManifest({ mode: 'http' }) : slackAppManifest,
          null,
          2,
        ),
        url: 'https://api.slack.com/apps',
      },
      message: copy(
        '在 Slack 中使用全功能 App Manifest 创建应用并安装到工作区，再填写 Bot Token 和具有 connections:write 权限的 App Token（可选填 User Token 解锁全工作区搜索）。',
        'Create a Slack app from the full App Manifest and install it to your workspace. Enter the Bot Token and an App Token with connections:write (optional User Token unlocks workspace search).',
      ),
      schema: {
        type: 'object',
        required: ['botToken', 'appToken'],
        properties: {
          botToken: { type: 'string', title: 'Bot Token (xoxb-)', format: 'password' },
          appToken: { type: 'string', title: 'App Token (xapp-)', format: 'password' },
          userToken: { type: 'string', title: 'User Token (xoxp-, optional)', format: 'password' },
        },
      },
    });

    if (actionId === 'setup.probe') {
      const probe = await probeSlackAccount({ cfg, accountId: targetAccountId });
      return {
        ok: probe.ok,
        message: probe.ok
          ? copy(
              `Slack 已连接：${probe.identity?.teamName ?? probe.identity?.teamId}`,
              `Slack verified: ${probe.identity?.teamName ?? probe.identity?.teamId}`,
            )
          : (probe.error ?? copy('Slack 连通性检测失败。', 'Slack connectivity probe failed.')),
        payload: { type: 'ok', ...probe },
      };
    }

    if (actionId === 'setup.manual') {
      const mode = asString(raw.mode) === 'http' ? 'http' : 'socket';
      const botToken = asString(raw.botToken);
      const appToken = asString(raw.appToken);
      const signingSecret = asString(raw.signingSecret);
      const userToken = asString(raw.userToken);
      const webhookPath = asString(raw.webhookPath);

      if (!botToken || (mode === 'socket' && !appToken) || (mode === 'http' && !signingSecret)) {
        return { ok: true, payload: buildForm(mode) };
      }

      let identityKey: string;
      try {
        const [identity] = await Promise.all([
          authenticateSlackToken(botToken, { postAs: 'bot' }),
          mode === 'socket' ? openSlackSocketUrl(appToken) : Promise.resolve(''),
        ]);
        identityKey = formatSlackIdentityKey(identity);
      } catch {
        return {
          ok: false,
          message: copy(
            '凭据校验失败，请确认机器人配置后重试。',
            'Credential validation failed. Check the bot settings and retry.',
          ),
        };
      }

      const currentSection = asRecord(cfg.channels?.slack);
      const isDefault = targetAccountId === DEFAULT_SLACK_ACCOUNT_ID;

      let nextSlack: Record<string, unknown>;
      if (isDefault) {
        const sameBot =
          !currentSection.botToken ||
          currentSection.botToken === botToken ||
          currentSection.credentialIdentity === identityKey;
        nextSlack = {
          ...(sameBot ? currentSection : {}),
          enabled: true,
          ...(mode === 'http' ? { mode: 'http' } : {}),
          botToken,
          ...(appToken ? { appToken } : {}),
          ...(signingSecret ? { signingSecret } : {}),
          ...(userToken ? { userToken } : {}),
          ...(webhookPath ? { webhookPath } : {}),
          credentialIdentity: identityKey,
        };
      } else {
        const accounts = asRecord(currentSection.accounts);
        const existingAcct = asRecord(accounts[targetAccountId]);
        const sameBot =
          !existingAcct.botToken ||
          existingAcct.botToken === botToken ||
          existingAcct.credentialIdentity === identityKey;
        nextSlack = {
          ...currentSection,
          enabled: true,
          accounts: {
            ...accounts,
            [targetAccountId]: {
              ...(sameBot ? existingAcct : {}),
              enabled: true,
              ...(mode === 'http' ? { mode: 'http' } : {}),
              botToken,
              ...(appToken ? { appToken } : {}),
              ...(signingSecret ? { signingSecret } : {}),
              ...(userToken ? { userToken } : {}),
              ...(webhookPath ? { webhookPath } : {}),
              credentialIdentity: identityKey,
            },
          },
        };
      }

      const nextConfig: Config = {
        ...cfg,
        channels: {
          ...cfg.channels,
          slack: nextSlack,
        },
      };

      return {
        ok: true,
        nextConfig,
        payload: { type: 'ok', configChanged: true },
      };
    }

    return { ok: false, message: 'Unsupported channel action.' };
  },
};
