/**
 * Bundled Discord channel extension entry.
 */

import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { discordPlugin } from './plugin.js';
import { createDiscordAgentTools } from './tools/discord-tools.js';

export { discordPlugin, DiscordChannelPlugin } from './plugin.js';
export { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';
export {
  DEFAULT_DISCORD_ACCOUNT_ID,
  listDiscordAccountIds,
  resolveDiscordAccount,
} from './state/accounts.js';
export { createDiscordAgentTools } from './tools/discord-tools.js';

export default defineChannelPluginEntry({
  id: 'discord',
  name: 'Discord',
  description: 'Full-featured Discord Gateway, streaming, components, and server tools',
  plugin: discordPlugin,
  registerFull(api) {
    for (const tool of createDiscordAgentTools(() => discordPlugin.getCurrentConfig())) {
      api.registerTool(tool);
    }
  },
});
