import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { dingtalkPlugin } from './plugin.js';
import { createDingTalkAgentTools } from './tools/dingtalk-tools.js';

export { dingtalkPlugin, DingTalkChannelPlugin, beginDingTalkRegistration } from './plugin.js';
export { DingTalkConfigSchema } from './schema/config-schema.js';
export {
  DEFAULT_DINGTALK_ACCOUNT_ID,
  listDingTalkAccountIds,
  resolveDingTalkAccount,
} from './state/accounts.js';
export { DingTalkClient } from './transport/client.js';
export { parseDingTalkCallbackPayload } from './inbound/pipeline.js';
export { createDingTalkAgentTools } from './tools/dingtalk-tools.js';

export default defineChannelPluginEntry({
  id: 'dingtalk',
  name: 'DingTalk',
  description: 'Full-featured DingTalk Stream bot with rich media, AI Card streaming, and workspace tools',
  plugin: dingtalkPlugin,
  registerFull(api) {
    const tools = createDingTalkAgentTools({
      getConfig: () => dingtalkPlugin.getConfig(),
      getClient: (accountId) => dingtalkPlugin.getClient(accountId),
      caches: dingtalkPlugin.caches,
    });
    for (const tool of tools) {
      api.registerTool(tool);
    }
  },
});
