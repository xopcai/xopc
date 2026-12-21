import { z } from 'zod';

import { requireBrowserAssistance } from '../browser/assistance.js';
import type { BrowserSessionManager } from '../browser/engine/browser-session-manager.js';
import {
  CapabilityError,
  defineExternalCapability,
  defineReadCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import type { Config } from '../config/schema.js';

export interface McpBrowserToolsDeps {
  getConfig: () => Config;
  getBrowserRuntime?: () => BrowserSessionManager | undefined;
  getActiveRunId?: (conversationId: string) => string | undefined;
}

const BrowserScriptInputSchema = z.strictObject({
  code: z.string().min(1).max(65_536).describe(
    'Async Playwright JavaScript body using `page`, `vault`, `user`, and `state`. Return any JSON-serializable value.',
  ),
  timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
  browserTarget: z.enum(['builtin', 'chrome']).optional(),
});

const BrowserToolOutputSchema = z.object({
  ok: z.boolean(),
  text: z.string(),
  kind: z.string().optional(),
  browserSessionId: z.string().optional(),
  waitId: z.string().optional(),
  category: z.string().optional(),
  reason: z.string().optional(),
  url: z.string().optional(),
  title: z.string().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

export const mcpBrowserTools = {
  'xopc.browser.read': {
    scope: 'workspace.read' as const,
    output: BrowserToolOutputSchema,
    description:
      'Read the accessibility snapshot of the current browser session with no arguments. Use xopc_browser_act for navigation or scripts.',
  },
  'xopc.browser.act': {
    scope: 'workspace.write' as const,
    output: BrowserToolOutputSchema,
    description:
      'Run interactive Playwright JavaScript in the xopc guarded QuickJS-WASM browser sandbox (`page`, `vault`, `user`, `state`). Enforces SSRF/domain/payment policies, isolated-world Vault autofill, and live user takeover.',
  },
} as const;

function resolveTaskKey(ctx: CapabilityContext): string {
  const conversationId = ctx.conversationId?.trim();
  if (conversationId) return conversationId;
  return `mcp:${ctx.principalId}`;
}

async function runMcpBrowserScript(
  deps: McpBrowserToolsDeps,
  ctx: CapabilityContext,
  input?: z.infer<typeof BrowserScriptInputSchema>,
): Promise<z.infer<typeof BrowserToolOutputSchema>> {
  const cfg = deps.getConfig();
  if (!cfg.browser.enabled) {
    throw new CapabilityError('FORBIDDEN', 'Browser control is disabled in xopc config.');
  }
  const runtime = deps.getBrowserRuntime?.();
  if (!runtime) {
    throw new CapabilityError('UNAVAILABLE', 'Browser runtime is unavailable.');
  }

  const taskKey = resolveTaskKey(ctx);
  if (!input && !runtime.getSessionId(taskKey)) {
    throw new CapabilityError('UNAVAILABLE', 'No active browser session to inspect.');
  }
  const outcome = await runtime.executeScript(taskKey, {
    ...(input ?? { code: 'return await page.ariaSnapshot();' }),
    signal: ctx.signal,
  });

  if (outcome.takeover) {
    const conversationId = ctx.conversationId?.trim();
    const runId = conversationId ? deps.getActiveRunId?.(conversationId) : undefined;
    let waitId: string | undefined;
    if (conversationId && runId) {
      try {
        const wait = requireBrowserAssistance(conversationId, runId, `mcp-browser:${Date.now()}`, {
          browserTarget: outcome.backendKind.startsWith('chrome_') ? 'chrome' : 'builtin',
          toolSurface: 'mcp',
          browserSessionId: outcome.sessionId,
          category: outcome.takeover.category,
          reason: outcome.takeover.reason,
          url: outcome.takeover.url,
          title: outcome.takeover.title,
        });
        waitId = wait.id;
      } catch {
        // Ignore if DB/run context is absent.
      }
    }
    return {
      ok: false,
      kind: 'browser_assistance_required',
      browserSessionId: outcome.sessionId,
      waitId,
      category: outcome.takeover.category,
      reason: outcome.takeover.reason,
      url: outcome.takeover.url,
      title: outcome.takeover.title,
      text: `${outcome.factsHeader}\nUser takeover required (${outcome.takeover.category}): ${outcome.takeover.reason}`,
    };
  }

  return {
    ok: outcome.ok,
    browserSessionId: outcome.sessionId,
    text: outcome.text,
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}

export function registerBrowserTools(
  dispatcher: CapabilityDispatcher,
  deps: McpBrowserToolsDeps,
): void {
  dispatcher.register(defineReadCapability({
    id: 'xopc.browser.read',
    majorVersion: 1,
    description: mcpBrowserTools['xopc.browser.read'].description,
    effect: 'read',
    surfaces: ['mcp'],
    scopes: ['workspace.read'],
    input: z.strictObject({}),
    output: BrowserToolOutputSchema,
    execute: (_input, ctx) => runMcpBrowserScript(deps, ctx),
  }));

  dispatcher.exposeToMcp('xopc.browser.read', { output: BrowserToolOutputSchema });

  dispatcher.register(defineExternalCapability({
    id: 'xopc.browser.act',
    majorVersion: 1,
    description: mcpBrowserTools['xopc.browser.act'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['workspace.write'],
    input: BrowserScriptInputSchema,
    output: BrowserToolOutputSchema,
    execute: (input, ctx) => runMcpBrowserScript(deps, ctx, input),
  }));
  dispatcher.exposeToMcp('xopc.browser.act', { output: BrowserToolOutputSchema });
}
