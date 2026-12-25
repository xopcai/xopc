import { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';

import { weixinPlugin } from './plugin.js';
import { createWeixinAgentTools } from './tools/weixin-tools.js';

export { weixinPlugin, WeixinChannelPlugin } from './plugin.js';
export { defineChannelPluginEntry } from '@xopcai/xopc/extensions/sdk/channel-entry.js';
export {
  normalizeWeixinCronDeliveryTo,
  normalizeWeixinCronDeliveryToResolved,
  resolveWeixinAccountIdFromSessions,
} from './delivery-to.js';
export type { NormalizedWeixinCronDelivery } from './delivery-to.js';
export {
  inspectWeixinChannelState,
  listDeliverableWeixinTargets,
} from './outbound-targets.js';
export type {
  DeliverableWeixinTarget,
  WeixinChannelReadiness,
} from './outbound-targets.js';
export { runWeixinQrLoginCli } from './cli/qr-login.js';
export type { WeixinQrLoginCliOptions } from './cli/qr-login.js';
export {
  getWeixinGatewayQrLoginStatus,
  startWeixinGatewayQrLogin,
} from './cli/gateway-qr-login.js';
export type {
  WeixinGatewayQrLoginStartOptions,
  WeixinGatewayQrLoginStatus,
} from './cli/gateway-qr-login.js';
export { weixinObservedCache } from './messaging/observed-cache.js';
export { createWeixinAgentTools } from './tools/weixin-tools.js';

export default defineChannelPluginEntry({
  id: 'weixin',
  name: 'Weixin',
  description: 'Personal WeChat channel through QR login with native Agent tools and Realtime events',
  plugin: weixinPlugin,
  registerFull(api) {
    const tools = createWeixinAgentTools({
      getConfig: () => weixinPlugin.getCurrentConfig(),
      getOutbound: () => weixinPlugin.outbound,
    });
    for (const tool of tools) {
      api.registerTool(tool);
    }
  },
});
