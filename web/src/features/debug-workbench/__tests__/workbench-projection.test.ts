import { describe, expect, it } from 'vitest';

import type { WorkbenchRunPayload } from '../workbench-api';
import {
  computeLineDiff,
  extractCleanUserPrompt,
  projectWorkbenchRun,
  summarizeToolInline,
} from '../workbench-projection';

describe('projectWorkbenchRun', () => {
  it('pairs tool calls with tool spans, aggregates cache stats, and surfaces interventions', () => {
    const payload: WorkbenchRunPayload = {
      workbenchCaptureEnabled: true,
      relatedTraces: [],
      usageEvents: [],
      executionContextAudits: [
        {
          runId: 'ctx-1',
          principalId: 'local-owner',
          turnId: 'turn-1',
          conversationId: 'conv-1',
          queryHash: 'abc',
          asOf: 1000,
          budget: { maxAssertions: 5, maxKnowledge: 5, maxChars: 4000 },
          metrics: { renderedChars: 640 },
          items: [
            { objectType: 'rule', objectId: 'r1', reasons: ['hard_rule'], included: true },
            { objectType: 'knowledge', objectId: 'k1', score: 0.4, reasons: ['low_score'], included: false },
          ],
          createdAt: 1000,
        },
      ],
      blobs: {
        out1: JSON.stringify([
          { type: 'thinking', thinking: 'Let me inspect the file first.' },
          { type: 'toolCall', id: 'tc-1', name: 'read_file', arguments: { path: 'src/index.ts' } },
        ]),
        toolIn1: JSON.stringify({ path: 'src/index.ts' }),
        toolOut1: JSON.stringify({ content: [{ type: 'text', text: 'export const x = 1;' }] }),
        out2: JSON.stringify([{ type: 'text', text: 'Done! File exports x = 1.' }]),
      },
      trace: {
        traceId: '0123456789abcdef0123456789abcdef',
        spanId: 'root-span',
        name: 'agent.run',
        type: 'agent',
        startedAt: 1000,
        endedAt: 5000,
        status: 'success',
        attributes: {
          'xopc.localRoot': true,
          'xopc.conversationId': 'conv-1',
          'xopc.runId': 'run-1',
          'xopc.agentId': 'coder',
          'xopc.latency.embeddedPreparationMs': 120,
          'xopc.latency.modelFirstTextMs': 850,
        },
      },
      spans: [
        {
          traceId: '0123456789abcdef0123456789abcdef',
          spanId: 'root-span',
          name: 'agent.run',
          type: 'agent',
          startedAt: 1000,
          endedAt: 5000,
          status: 'success',
          attributes: {
            'xopc.localRoot': true,
            'xopc.latency.embeddedPreparationMs': 120,
            'xopc.latency.modelFirstTextMs': 850,
          },
        },
        {
          traceId: '0123456789abcdef0123456789abcdef',
          spanId: 'gen-1',
          parentSpanId: 'root-span',
          name: 'agent.answer',
          type: 'generation',
          startedAt: 1120,
          endedAt: 2500,
          status: 'success',
          attributes: {
            'gen_ai.system': 'anthropic',
            'gen_ai.request.model': 'claude-sonnet-4',
            'gen_ai.usage.input_tokens': 2000,
            'gen_ai.usage.output_tokens': 300,
            'xopc.usage.totalInputTokens': 20000,
            'langfuse.observation.usage_details': JSON.stringify({ input: 2000, output: 300, cache_read: 18000, cache_write: 0 }),
            'langfuse.observation.cost_details': JSON.stringify({ total: 0.012 }),
            'xopc.debug.stepIndex': 1,
            'xopc.debug.outputBlobHash': 'out1',
            'xopc.debug.interventions': JSON.stringify({ prunedToolResults: 1, prunedImages: 0, sharedEvidenceChars: 0, sharedReviews: 0, sharedReads: 0, loopWarningInjected: false, transcriptRepaired: false, hasExecutionGuidance: false, hasReadAuthorization: false }),
          },
        },
        {
          traceId: '0123456789abcdef0123456789abcdef',
          spanId: 'tool-1',
          parentSpanId: 'root-span',
          name: 'tool.read_file',
          type: 'tool',
          startedAt: 2520,
          endedAt: 2600,
          status: 'success',
          attributes: {
            'xopc.toolCallId': 'tc-1',
            'xopc.debug.toolInputBlobHash': 'toolIn1',
            'xopc.debug.toolResultBlobHash': 'toolOut1',
            'xopc.debug.toolResultRawBytes': 64,
          },
        },
        {
          traceId: '0123456789abcdef0123456789abcdef',
          spanId: 'gen-2',
          parentSpanId: 'root-span',
          name: 'agent.continue_after_tool',
          type: 'generation',
          startedAt: 2650,
          endedAt: 4900,
          status: 'success',
          attributes: {
            'gen_ai.system': 'anthropic',
            'gen_ai.request.model': 'claude-sonnet-4',
            'gen_ai.usage.input_tokens': 1000,
            'gen_ai.usage.output_tokens': 200,
            'xopc.usage.totalInputTokens': 20000,
            'langfuse.observation.usage_details': JSON.stringify({ input: 1000, output: 200, cache_read: 19000, cache_write: 0 }),
            'langfuse.observation.cost_details': JSON.stringify({ total: 0.01 }),
            'xopc.debug.stepIndex': 2,
            'xopc.debug.outputBlobHash': 'out2',
          },
        },
      ],
    };

    const projected = projectWorkbenchRun(payload);
    expect(projected.steps).toHaveLength(2);
    expect(projected.steps[0].thinkingText).toContain('inspect the file');
    expect(projected.steps[0].pairedTools).toHaveLength(1);
    expect(projected.steps[0].pairedTools[0].toolName).toBe('read_file');
    expect(projected.steps[0].pairedTools[0].durationMs).toBe(80);
    expect(projected.steps[1].assistantText).toBe('Done! File exports x = 1.');

    expect(projected.health.tokens.cacheRead).toBe(37000);
    expect(projected.health.tokens.cacheHitRate).toBe(93);
    expect(projected.health.prepMs).toBe(120);
    expect(projected.health.ttftMs).toBe(850);
    expect(projected.health.interventions.some((i) => i.label.includes('Pruned 1 tool result'))).toBe(true);
    expect(projected.storyline[0].kind).toBe('prep');
    expect(projected.waterfall).toHaveLength(4);
  });

  it('computes line diffs between changed prompt snapshots', () => {
    const diff = computeLineDiff('line1\nold-line\nline3', 'line1\nnew-line\nline3');
    expect(diff.filter((d) => d.kind === 'remove').map((d) => d.text)).toEqual(['old-line']);
    expect(diff.filter((d) => d.kind === 'add').map((d) => d.text)).toEqual(['new-line']);
  });

  it('groups nested delegate_subagent spans, links parent tool call, and isolates same-actor tool pairing', () => {
    const traceId = 'abcdef0123456789abcdef0123456789';
    const payload: WorkbenchRunPayload = {
      workbenchCaptureEnabled: true,
      relatedTraces: [],
      usageEvents: [],
      executionContextAudits: [],
      blobs: {
        parentOut1: JSON.stringify([
          {
            type: 'toolCall',
            id: 'tc-sub',
            name: 'delegate_subagent',
            arguments: { mode: 'browser', goal: 'Check 12306 tickets from Shanghai to Beijing' },
          },
        ]),
        subToolIn: JSON.stringify({ mode: 'browser', goal: 'Check 12306 tickets from Shanghai to Beijing' }),
        subToolOut: JSON.stringify({ content: [{ type: 'text', text: 'Found 12 trains available.' }] }),
        subOut1: JSON.stringify([
          { type: 'toolCall', id: 'tc-browser', name: 'browser_use', arguments: { action: 'open', url: 'https://www.12306.cn' } },
        ]),
        browserIn: JSON.stringify({ action: 'open', url: 'https://www.12306.cn' }),
        browserOut: JSON.stringify({ content: [{ type: 'text', text: 'Loaded 12306 homepage' }] }),
        subOut2: JSON.stringify([{ type: 'text', text: '12 trains available tomorrow.' }]),
        parentOut2: JSON.stringify([{ type: 'text', text: 'Here are the trains from Shanghai to Beijing.' }]),
      },
      trace: {
        traceId,
        spanId: 'root',
        name: 'agent.run',
        type: 'agent',
        startedAt: 1000,
        endedAt: 9000,
        status: 'success',
        attributes: {
          'xopc.localRoot': true,
          'xopc.conversationId': 'conv-main',
          'xopc.agentId': 'main',
        },
      },
      spans: [
        {
          traceId,
          spanId: 'root',
          name: 'agent.run',
          type: 'agent',
          startedAt: 1000,
          endedAt: 9000,
          status: 'success',
          attributes: { 'xopc.localRoot': true, 'xopc.conversationId': 'conv-main' },
        },
        {
          traceId,
          spanId: 'parent-gen-1',
          parentSpanId: 'root',
          name: 'agent.answer',
          type: 'generation',
          startedAt: 1100,
          endedAt: 1800,
          status: 'success',
          attributes: {
            'gen_ai.system': 'openai',
            'gen_ai.request.model': 'gpt-5',
            'gen_ai.usage.input_tokens': 1000,
            'gen_ai.usage.output_tokens': 100,
            'xopc.conversationId': 'conv-main',
            'xopc.debug.stepIndex': 1,
            'xopc.debug.outputBlobHash': 'parentOut1',
          },
        },
        {
          traceId,
          spanId: 'tool-delegate-1',
          parentSpanId: 'root',
          name: 'tool.delegate_subagent',
          type: 'tool',
          startedAt: 1850,
          endedAt: 7500,
          status: 'success',
          attributes: {
            'xopc.toolCallId': 'tc-sub',
            'xopc.debug.toolInputBlobHash': 'subToolIn',
            'xopc.debug.toolResultBlobHash': 'subToolOut',
          },
        },
        {
          traceId,
          spanId: 'subagent-span-1',
          parentSpanId: 'tool-delegate-1',
          name: 'subagent.browser',
          type: 'span',
          startedAt: 1900,
          endedAt: 7400,
          status: 'success',
          attributes: {
            'xopc.subagent.mode': 'browser',
            'xopc.subagent.goal': 'Check 12306 tickets from Shanghai to Beijing',
            'xopc.subagent.childConversationId': 'child-conv-1',
            'xopc.subagent.modelRef': 'openai/gpt-5-mini',
          },
        },
        {
          traceId,
          spanId: 'sub-gen-1',
          parentSpanId: 'subagent-span-1',
          name: 'agent.answer',
          type: 'generation',
          startedAt: 2000,
          endedAt: 3200,
          status: 'success',
          attributes: {
            'gen_ai.system': 'openai',
            'gen_ai.request.model': 'gpt-5-mini',
            'gen_ai.usage.input_tokens': 500,
            'gen_ai.usage.output_tokens': 80,
            'xopc.conversationId': 'child-conv-1',
            'xopc.debug.stepIndex': 1,
            'xopc.debug.outputBlobHash': 'subOut1',
          },
        },
        {
          traceId,
          spanId: 'sub-tool-browser',
          parentSpanId: 'subagent-span-1',
          name: 'tool.browser_use',
          type: 'tool',
          startedAt: 3250,
          endedAt: 5200,
          status: 'success',
          attributes: {
            'xopc.toolCallId': 'tc-browser',
            'xopc.debug.toolInputBlobHash': 'browserIn',
            'xopc.debug.toolResultBlobHash': 'browserOut',
          },
        },
        {
          traceId,
          spanId: 'sub-gen-2',
          parentSpanId: 'subagent-span-1',
          name: 'agent.continue_after_tool',
          type: 'generation',
          startedAt: 5300,
          endedAt: 7300,
          status: 'success',
          attributes: {
            'gen_ai.system': 'openai',
            'gen_ai.request.model': 'gpt-5-mini',
            'gen_ai.usage.input_tokens': 800,
            'gen_ai.usage.output_tokens': 120,
            'xopc.conversationId': 'child-conv-1',
            'xopc.debug.stepIndex': 2,
            'xopc.debug.outputBlobHash': 'subOut2',
          },
        },
        {
          traceId,
          spanId: 'parent-gen-2',
          parentSpanId: 'root',
          name: 'agent.continue_after_tool',
          type: 'generation',
          startedAt: 7600,
          endedAt: 8900,
          status: 'success',
          attributes: {
            'gen_ai.system': 'openai',
            'gen_ai.request.model': 'gpt-5',
            'gen_ai.usage.input_tokens': 1500,
            'gen_ai.usage.output_tokens': 150,
            'xopc.conversationId': 'conv-main',
            'xopc.debug.stepIndex': 2,
            'xopc.debug.outputBlobHash': 'parentOut2',
          },
        },
      ],
    };

    const projected = projectWorkbenchRun(payload);
    expect(projected.steps).toHaveLength(4);
    expect(projected.subagentGroups).toHaveLength(1);

    const group = projected.subagentGroups[0];
    expect(group.mode).toBe('browser');
    expect(group.goal).toContain('12306');
    expect(group.stepCount).toBe(2);
    expect(group.toolCount).toBe(1);
    expect(group.parentToolCallId).toBe('tc-sub');
    expect(group.conversationId).toBe('child-conv-1');

    // Main step 1 -> delegate_subagent linked to subagent group
    expect(projected.steps[0].actor.kind).toBe('main');
    expect(projected.steps[0].actorStepIndex).toBe(1);
    expect(projected.steps[0].pairedTools).toHaveLength(1);
    expect(projected.steps[0].pairedTools[0].toolName).toBe('delegate_subagent');
    expect(projected.steps[0].pairedTools[0].subagentGroupId).toBe(group.id);

    // Subagent steps 1 & 2
    expect(projected.steps[1].actor.kind).toBe('subagent');
    expect(projected.steps[1].actorStepIndex).toBe(1);
    expect(projected.steps[1].pairedTools).toHaveLength(1);
    expect(projected.steps[1].pairedTools[0].toolName).toBe('browser_use');

    expect(projected.steps[2].actor.kind).toBe('subagent');
    expect(projected.steps[2].actorStepIndex).toBe(2);

    // Main step 2
    expect(projected.steps[3].actor.kind).toBe('main');
    expect(projected.steps[3].actorStepIndex).toBe(2);
    expect(projected.steps[3].cumulativeTokens.output).toBe(100 + 80 + 120 + 150);
  });

  it('strips injected source_contexts envelopes and summarizes inline tool previews', () => {
    const wrapped = JSON.stringify({
      role: 'user',
      content: [
        { type: 'text', text: '<source_contexts>{"kind":"device_context"}</source_contexts>\nAnalyze the project architecture' },
      ],
    });
    const cleaned = extractCleanUserPrompt(wrapped);
    expect(cleaned.hasInjectedContext).toBe(true);
    expect(cleaned.cleanText).toBe('Analyze the project architecture');

    const inline = summarizeToolInline({
      toolCallId: 'tc-1',
      toolName: 'list_dir',
      status: 'success',
      arguments: { path: 'src/agent', limit: 80 },
      result: { content: [{ type: 'text', text: 'index.ts\nservice.ts' }] },
    });
    expect(inline.argsPreview).toBe('path=src/agent');
    expect(inline.resultPreview).toBe('index.ts service.ts');
  });
});
