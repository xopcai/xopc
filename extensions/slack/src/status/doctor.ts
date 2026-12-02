import type {
  ChannelDoctorAdapter,
  ChannelDoctorCheckResult,
} from '@xopcai/xopc/channels/plugin-types.js';

import { listSlackAccountIds, resolveSlackAccount } from '../state/accounts.js';
import { normalizeSlackWebhookPath } from '../transport/http-webhook.js';
import { probeSlackAccount } from './probe.js';

export function createSlackDoctorAdapter(): ChannelDoctorAdapter {
  return {
    async check({ cfg }): Promise<ChannelDoctorCheckResult[]> {
      const accountIds = listSlackAccountIds(cfg);
      if (accountIds.length === 0) {
        return [
          {
            id: 'slack.config',
            label: 'Slack channel configuration',
            status: 'skip',
            message: 'Slack is not configured.',
            hints: ['Configure Slack in Settings -> Channels -> Slack using the full App Manifest.'],
          },
        ];
      }

      const results: ChannelDoctorCheckResult[] = [];
      const httpPaths = new Map<string, string>();

      for (const accountId of accountIds) {
        const account = resolveSlackAccount(cfg, accountId);
        if (!account.enabled) {
          results.push({
            id: `slack.${accountId}.enabled`,
            label: `Slack (${accountId})`,
            status: 'skip',
            message: 'Account is disabled.',
            hints: [],
          });
          continue;
        }

        if (account.mode === 'http') {
          const path = normalizeSlackWebhookPath(account.webhookPath);
          const owner = httpPaths.get(path);
          if (owner) {
            results.push({
              id: `slack.${accountId}.webhook_conflict`,
              label: `Slack (${accountId}) webhook path`,
              status: 'fail',
              message: `HTTP webhookPath "${path}" collides with account "${owner}".`,
              hints: ['Assign a unique channels.slack.accounts.<id>.webhookPath for each HTTP account.'],
            });
          } else {
            httpPaths.set(path, accountId);
          }
        }

        const probe = await probeSlackAccount({ cfg, accountId, timeoutMs: 10_000 });
        if (!probe.ok) {
          results.push({
            id: `slack.${accountId}.probe`,
            label: `Slack (${accountId}) connectivity`,
            status: 'fail',
            message: probe.error ?? 'Slack probe failed.',
            hints: [
              'Verify botToken (xoxb-) and appToken (xapp- with connections:write) belong to the same Slack App.',
              'Ensure the app is installed in the target workspace.',
            ],
          });
          continue;
        }

        results.push({
          id: `slack.${accountId}.probe`,
          label: `Slack (${accountId}) connectivity`,
          status: 'pass',
          message: `Authenticated to workspace ${probe.identity?.teamName ?? probe.identity?.teamId} (${account.mode} mode${probe.identity?.isEnterpriseInstall ? ', Enterprise Grid' : ''}).`,
          hints: [],
        });

        if (probe.missingScopes && probe.missingScopes.length > 0) {
          results.push({
            id: `slack.${accountId}.scopes`,
            label: `Slack (${accountId}) OAuth scopes`,
            status: 'warn',
            message: `Missing recommended bot scopes: ${probe.missingScopes.join(', ')}`,
            hints: [
              'Update your Slack App Manifest with the full scope list and reinstall the app to the workspace.',
            ],
          });
        }

        if (account.actions.channels && probe.identity?.scopes.length) {
          const granted = new Set(probe.identity.scopes);
          if (!granted.has('channels:manage')) {
            results.push({
              id: `slack.${accountId}.channels_manage`,
              label: `Slack (${accountId}) channel creation scope`,
              status: 'warn',
              message: 'actions.channels is enabled, but bot token lacks channels:manage scope.',
              hints: ['Add channels:manage (and optionally channels:write.invites) in OAuth & Permissions.'],
            });
          }
        }
      }

      return results;
    },
  };
}
