import type { ExtensionApi } from '@xopcai/xopc/extensions/types/index.js';
import type { Config } from '@xopcai/xopc/config/schema.js';

import type { SlackRuntimeCaches } from '../state/caches.js';
import type { SlackAuthIdentity } from '../transport/client.js';
import { createSlackQueryTools } from './query-tools.js';
import { createSlackWriteTools } from './write-tools.js';

export function registerSlackExtensionTools(
  api: ExtensionApi,
  deps: {
    getConfig: () => Config;
    getIdentity: (accountId: string) => SlackAuthIdentity | undefined;
    caches: SlackRuntimeCaches;
  },
): void {
  const allTools = [...createSlackQueryTools(deps), ...createSlackWriteTools(deps)];
  for (const tool of allTools) {
    api.registerTool(tool);
  }
}
