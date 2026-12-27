import { BUILTIN_TOOL_CATALOG } from '../agent/tools/builtin-catalog.js';

export type GatewayBuiltinToolSummary = {
  id: string;
  description: { en: string; zh: string };
};

/** Built-in agent tools exposed by the gateway configuration UI (derived from BUILTIN_TOOL_CATALOG). */
export const GATEWAY_BUILTIN_TOOLS: readonly GatewayBuiltinToolSummary[] = BUILTIN_TOOL_CATALOG.map(
  ({ id, description }) => ({ id, description }),
);

export const GATEWAY_BUILTIN_TOOL_IDS = GATEWAY_BUILTIN_TOOLS.map(({ id }) => id);
