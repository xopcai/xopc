/**
 * Bundled Slack channel extension entry.
 */

import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { slackPlugin } from './plugin.js';
import { registerSlackExtensionTools } from './tools/register-tools.js';

export { slackPlugin, SlackChannelPlugin } from './plugin.js';
export { buildSlackAppManifest, slackAppManifest, SLACK_FULL_BOT_SCOPES, SLACK_FULL_BOT_EVENTS } from './manifest.js';
export { subscribeSlackObservedEvents, type SlackObservedEvent } from './inbound/system-events.js';
export {
  dispatchSlackWebhookRequest,
  listRegisteredSlackWebhookPaths,
  verifySlackRequestSignature,
} from './transport/http-webhook.js';
export { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

export default defineChannelPluginEntry({
  id: 'slack',
  name: 'Slack',
  description: 'Full-featured Slack workspace bot, streaming, search, and collaboration channel',
  plugin: slackPlugin,
  registerFull(api) {
    registerSlackExtensionTools(api, {
      getConfig: () => slackPlugin.getCurrentConfig(),
      getIdentity: (accountId) => slackPlugin.getAccountIdentity(accountId),
      caches: slackPlugin.caches,
    });
  },
});
