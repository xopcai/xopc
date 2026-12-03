/**
 * Bundled Telegram channel extension entry.
 */

import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { telegramPlugin } from './plugin.js';
import { createTelegramAgentTools } from './tools/telegram-tools.js';

export { telegramPlugin } from './plugin.js';
export type { TelegramAccount } from './plugin.js';
export { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';
export { telegramObservedCache } from './observed-cache.js';
export { createTelegramAgentTools } from './tools/telegram-tools.js';

export default defineChannelPluginEntry({
  id: 'telegram',
  name: 'Telegram',
  description: 'Telegram Bot API channel with native Agent tools and Realtime events',
  plugin: telegramPlugin,
  registerFull(api) {
    const tools = createTelegramAgentTools({
      getConfig: () => telegramPlugin.getCurrentConfig(),
      getBot: (accountId) => telegramPlugin.getBot(accountId),
      getOutbound: () => telegramPlugin.outbound,
    });
    for (const tool of tools) {
      api.registerTool(tool);
    }
  },
});
