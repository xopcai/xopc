/**
 * Bundled Feishu/Lark channel extension entry.
 */

import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { feishuPlugin } from './plugin.js';
import { createFeishuAgentTools } from './tools/feishu-agent-tools.js';

export { feishuPlugin } from './plugin.js';
export { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';
export { feishuObservedCache } from './state/observed-cache.js';
export { createFeishuAgentTools } from './tools/feishu-agent-tools.js';

export default defineChannelPluginEntry({
  id: 'feishu',
  name: 'Feishu',
  description: 'Feishu/Lark messaging, workspace tools, and Realtime events',
  plugin: feishuPlugin,
  registerFull(api) {
    const tools = createFeishuAgentTools({
      getConfig: () => feishuPlugin.getCurrentConfig(),
      getOutbound: () => feishuPlugin.outbound,
    });
    for (const tool of tools) {
      api.registerTool(tool);
    }
  },
});
