import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Type } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'test',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      await runtime.setRuntimeApiKey('openai', 'test');
      return runtime;
    },
  };
});

import { RuntimePolicySchema } from '../../../agent-config/schema.js';
import { markCodemodeBrowserTool } from '../../tools/codemode-permissions.js';
import { runXopcEmbeddedTurn } from '../run-turn.js';
import { evictAllEmbeddedSessionRunners } from '../session-runner.js';
import { InMemoryTranscriptRuntime } from '../transcript-runtime.js';
import type { RunXopcEmbeddedTurnParams } from '../types.js';

const model = {
  id: 'gpt-6-sol',
  name: 'Test',
  provider: 'openai',
  api: 'openai-completions' as const,
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text' as const],
  contextWindow: 128000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

const roots: string[] = [];

afterEach(async () => {
  evictAllEmbeddedSessionRunners();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function runCodemodeScript(
  browserExecute: AgentTool<any, any>['execute'],
  code: string,
) {
  const cwd = await mkdtemp(join(tmpdir(), 'xopc-codemode-browser-'));
  roots.push(cwd);
  const conversationId = crypto.randomUUID();
  const runtime = new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd });
  const browserTool = markCodemodeBrowserTool({
    name: 'browser_use',
    label: 'Browser',
    description: 'Atomic browser control',
    parameters: Type.Object({
      action: Type.String(),
      url: Type.Optional(Type.String()),
      reason: Type.Optional(Type.String()),
    }),
    execute: browserExecute,
  });

  const params: RunXopcEmbeddedTurnParams = {
    conversationId,
    workspaceDir: cwd,
    transcriptRuntime: runtime,
    runId: crypto.randomUUID(),
    userMessage: { role: 'user', content: 'Run browser script', timestamp: Date.now() },
    model,
    modelRef: 'openai/gpt-6-sol',
    systemPrompt: 'Browser subagent with codemode',
    timeoutMs: 10_000,
    tools: [browserTool],
    codemode: RuntimePolicySchema.parse({ codemode: { enabled: true } }).codemode,
  };

  let round = 0;
  let toolResult: Record<string, unknown> | undefined;
  scripted.stream.mockImplementation((_model, context) => {
    if (round++ > 0) {
      toolResult = context.messages.findLast((m: { role: string }) => m.role === 'toolResult') as Record<string, unknown> | undefined;
    }
    const message = {
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: round === 1
        ? [{ type: 'toolCall', id: `cm-${params.runId}`, name: 'codemode', arguments: { code } }]
        : [{ type: 'text', text: 'Done' }],
      stopReason: round === 1 ? 'toolUse' : 'stop',
      timestamp: Date.now(),
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { ...model.cost, total: 0 } },
    } as AssistantMessage;
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
    return stream;
  });

  const turn = await runXopcEmbeddedTurn(params);
  expect(turn).toMatchObject({ ok: true });
  return { toolResult };
}

describe('codemode + browser_use CodeAct integration', () => {
  it('allows multi-step browser_use loops inside codemode', async () => {
    const seen: string[] = [];
    const { toolResult } = await runCodemodeScript(
      async (_id, args: { action: string; url?: string }) => {
        seen.push(`${args.action}:${args.url ?? ''}`);
        return {
          content: [{ type: 'text', text: `Visited ${args.url}` }],
          details: { ok: true, receipt: { action: args.action, risk: 'read', durationMs: 2, verified: true } },
        };
      },
      `
        const out = [];
        for (const page of ['/a', '/b']) {
          const r = await tools.browser_use({ action: 'navigate', url: 'https://example.com' + page });
          out.push(typeof r === 'string' ? r : JSON.stringify(r));
        }
        return out;
      `,
    );

    expect(seen).toEqual(['navigate:https://example.com/a', 'navigate:https://example.com/b']);
    expect(JSON.stringify(toolResult)).toContain('Visited https://example.com/b');
  });

  it('fatally aborts codemode on browser_assistance_required or BLOCKED_URL even inside try/catch', async () => {
    const seen: string[] = [];
    const { toolResult } = await runCodemodeScript(
      async (_id, args: { action: string; url?: string }) => {
        seen.push(args.action);
        if (args.action === 'request_user') {
          return {
            content: [{ type: 'text', text: 'Sign in required' }],
            details: { ok: true, kind: 'browser_assistance_required', waitId: 'w-1', reason: 'Sign in required' },
          };
        }
        return {
          content: [{ type: 'text', text: 'Should not run after takeover' }],
          details: { ok: true },
        };
      },
      `
        try {
          await tools.browser_use({ action: 'request_user', reason: 'Sign in required' });
        } catch {}
        await tools.browser_use({ action: 'navigate', url: 'https://example.com/after' });
        return 'swallowed';
      `,
    );

    expect(seen).toEqual(['request_user']);
    expect(JSON.stringify(toolResult)).not.toContain('swallowed');
  });

  it('fatally aborts codemode on POLICY_REQUIRES_USER even inside try/catch', async () => {
    const seen: string[] = [];
    const { toolResult } = await runCodemodeScript(
      async (_id, args: { action: string }) => {
        seen.push(args.action);
        if (args.action === 'navigate') {
          return {
            content: [{ type: 'text', text: '[POLICY_REQUIRES_USER] Payment page requires takeover.' }],
            details: { ok: false, kind: 'browser_error', error: { code: 'POLICY_REQUIRES_USER', message: 'Payment page requires takeover.' } },
          };
        }
        return { content: [{ type: 'text', text: 'after' }], details: { ok: true } };
      },
      `
        try {
          await tools.browser_use({ action: 'navigate', url: 'https://checkout.stripe.com/pay' });
        } catch {}
        await tools.browser_use({ action: 'observe' });
        return 'bypassed';
      `,
    );

    expect(seen).toEqual(['navigate']);
    expect(JSON.stringify(toolResult)).not.toContain('bypassed');
  });
});
