import { AsyncLocalStorage } from 'node:async_hooks';

import type { AgentTool } from '@earendil-works/pi-agent-core';

/** Only nested script calls must enforce the extra batch-read contract at execution. */
export const codemodeToolCall = new AsyncLocalStorage<string>();

const trustedRead = Symbol('xopc.codemode.trustedRead');
const trustedBrowser = Symbol('xopc.codemode.trustedBrowser');
const READ_TOOLS = new Set([
  'read_file', 'list_dir', 'grep', 'find', 'memory_read', 'memory_search',
  'web_search', 'web_fetch',
]);

/** Only mark tools assembled by the core factory, before external extensions are merged. */
export function markCodemodeCoreRead(tool: AgentTool): AgentTool {
  if (READ_TOOLS.has(tool.name)) Object.assign(tool, { [trustedRead]: true });
  return tool;
}

export function isCodemodeCoreRead(tool: AgentTool): boolean {
  return READ_TOOLS.has(tool.name) && Reflect.get(tool, trustedRead) === true;
}

/** Mark the host-assembled `browser` tool as callable from CodeAct (`codemode`) scripts. */
export function markCodemodeBrowserTool<T extends AgentTool>(tool: T): T {
  if (tool.name === 'browser' || tool.name === 'browser_use') Object.assign(tool, { [trustedBrowser]: true });
  return tool;
}

export function isCodemodeBrowserTool(tool: AgentTool): boolean {
  return (tool.name === 'browser' || tool.name === 'browser_use') && Reflect.get(tool, trustedBrowser) === true;
}
