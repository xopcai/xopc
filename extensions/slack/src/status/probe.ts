import type { Config } from '@xopcai/xopc/config/schema.js';

import { SLACK_FULL_BOT_SCOPES } from '../manifest.js';
import { DEFAULT_SLACK_ACCOUNT_ID, resolveSlackAccount } from '../state/accounts.js';
import {
  authenticateSlackToken,
  formatSlackError,
  openSlackSocketUrl,
  type SlackAuthIdentity,
} from '../transport/client.js';

export interface SlackProbeResult {
  ok: boolean;
  accountId: string;
  mode: 'socket' | 'http';
  postAs: 'bot' | 'user';
  identity?: SlackAuthIdentity;
  socketOk?: boolean;
  missingScopes?: string[];
  error?: string;
}

export async function probeSlackAccount(params: {
  cfg: Config;
  accountId?: string;
  timeoutMs?: number;
}): Promise<SlackProbeResult> {
  const accountId = params.accountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID;
  const account = resolveSlackAccount(params.cfg, accountId);
  const authToken = account.postAs === 'user' ? account.userToken : account.botToken;

  if (!authToken) {
    return {
      ok: false,
      accountId,
      mode: account.mode,
      postAs: account.postAs,
      error: account.postAs === 'user' ? 'Missing Slack userToken (xoxp-)' : 'Missing Slack botToken (xoxb-)',
    };
  }

  const signal = AbortSignal.timeout(params.timeoutMs ?? 12_000);
  try {
    const identity = await authenticateSlackToken(authToken, {
      postAs: account.postAs,
      signal,
      proxyUrl: account.proxy,
    });

    let socketOk: boolean | undefined;
    if (account.mode === 'socket') {
      if (!account.appToken) {
        return {
          ok: false,
          accountId,
          mode: account.mode,
          postAs: account.postAs,
          identity,
          socketOk: false,
          error: 'Missing Slack appToken (xapp-) for Socket Mode',
        };
      }
      await openSlackSocketUrl(account.appToken, { signal, proxyUrl: account.proxy });
      socketOk = true;
    } else if (!account.signingSecret) {
      return {
        ok: false,
        accountId,
        mode: account.mode,
        postAs: account.postAs,
        identity,
        error: 'Missing Slack signingSecret for HTTP Request URLs mode',
      };
    }

    const granted = new Set(identity.scopes);
    const missingScopes =
      granted.size > 0 && account.postAs === 'bot'
        ? SLACK_FULL_BOT_SCOPES.filter((scope) => !granted.has(scope))
        : undefined;

    return {
      ok: true,
      accountId,
      mode: account.mode,
      postAs: account.postAs,
      identity,
      socketOk,
      ...(missingScopes && missingScopes.length > 0 ? { missingScopes } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      accountId,
      mode: account.mode,
      postAs: account.postAs,
      error: formatSlackError(err),
    };
  }
}
