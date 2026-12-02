import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { wecomPlugin } from './plugin.js';
import { createWeComAgentTools } from './tools/wecom-tools.js';

export { wecomPlugin, WeComChannelPlugin } from './plugin.js';
export { WeComConfigSchema } from './schema/config-schema.js';
export {
  DEFAULT_WECOM_ACCOUNT_ID,
  listWeComAccountIds,
  resolveWeComAccount,
} from './state/accounts.js';
export {
  beginWeComRegistration,
  verifyWeComCredentials,
  WeComWsClient,
  WeComCommandError,
} from './transport/ws-client.js';
export { parseWeComCallbackBody } from './inbound/pipeline.js';
export { createWeComAgentTools } from './tools/wecom-tools.js';

export default defineChannelPluginEntry({
  id: 'wecom',
  name: 'WeCom',
  description: 'Full-featured WeCom AI Bot over WebSocket with native streaming, rich media, and agent tools',
  plugin: wecomPlugin,
  registerFull(api) {
    const tools = createWeComAgentTools({
      getConfig: () => wecomPlugin.getConfig(),
      getClient: (accountId) => wecomPlugin.getClient(accountId),
      caches: wecomPlugin.caches,
    });
    for (const tool of tools) {
      api.registerTool(tool);
    }
  },
});
