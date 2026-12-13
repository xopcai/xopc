import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PROMPT_CACHE_BOUNDARY } from '../../agent/prompt/cache-boundary.js';
import { defaultTracingConfig } from '../config.js';
import { closeTracing, configureTracing, flushTracing, getDebugBlobs, localStore, traceRun } from '../runtime.js';
import { analyzeSystemPromptSections, buildGenerationDebugAttributes } from '../workbench-capture.js';

let directory: string;
const previousStateDir = process.env.XOPC_STATE_DIR;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'xopc-workbench-capture-'));
  process.env.XOPC_STATE_DIR = directory;
  const cfg = defaultTracingConfig();
  cfg.local.workbenchCapture = true;
  await configureTracing(cfg);
});

afterAll(async () => {
  await closeTracing();
  await rm(directory, { recursive: true, force: true });
  if (previousStateDir === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = previousStateDir;
});

describe('workbench capture & content-addressable blobs', () => {
  it('analyzes system prompt sections across the cache boundary', () => {
    const prompt = [
      'You are a personal AI assistant running inside xopc.',
      '<custom_instructions>\nAlways be concise.\n</custom_instructions>',
      '## Tooling\nUse read_file and grep.',
      '# Project Context\nAGENTS.md content here.',
      PROMPT_CACHE_BOUNDARY,
      '## Runtime\nOS: macOS',
      '<mcp_servers>\nfilesystem\n</mcp_servers>',
    ].join('\n\n');

    const analyzed = analyzeSystemPromptSections(prompt);
    expect(analyzed.hasCacheBoundary).toBe(true);
    expect(analyzed.stablePrefix).toContain('## Tooling');
    expect(analyzed.dynamicSuffix).toContain('## Runtime');

    const stableTitles = analyzed.sections.filter((s) => s.zone === 'stable').map((s) => s.title);
    const dynamicTitles = analyzed.sections.filter((s) => s.zone === 'dynamic').map((s) => s.title);
    expect(stableTitles).toEqual(['Base Identity', '<custom_instructions>', 'Tooling', 'Project Context']);
    expect(dynamicTitles).toEqual(['Runtime', '<mcp_servers>']);
    expect(analyzed.sections.every((s) => s.chars > 0 && s.estimatedTokens > 0)).toBe(true);
  });

  it('deduplicates repeated system prompts & tools, redacts secrets, and retrieves full blobs', async () => {
    const hugePrompt = `You are xopc.\n\n## Tooling\n${'Tool documentation line.\n'.repeat(1200)}\n${PROMPT_CACHE_BOUNDARY}\n## Runtime\nAPI token=sk-secret-abc123456`;
    const tools = [{ name: 'read_file', description: 'Reads a file', parameters: { type: 'object' } }];
    const messages = [
      { role: 'user', content: 'Inspect Bearer super-secret-jwt and check files' },
      { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA'.repeat(500) }] },
    ];
    const baseInput = {
      modelRef: 'anthropic/claude-sonnet-4',
      reasoning: 'medium',
      systemPrompt: hugePrompt,
      tools,
      messages,
      contextBudget: {
        route: 'fits' as const,
        estimatedTokens: 9000,
        transcriptTokens: 1200,
        systemPromptTokens: 7000,
        currentUserTokens: 100,
        toolSchemaTokens: 400,
        imageTokens: 300,
        reducibleToolResultTokens: 0,
        triggerTokens: 100000,
        hardLimitTokens: 120000,
        usagePercent: 7.5,
      },
      promptCacheSnapshot: {
        modelRef: 'anthropic/claude-sonnet-4',
        api: 'anthropic-messages',
        stableSystemDigest: 'abc',
        dynamicSystemDigest: 'def',
        toolDigest: 'ghi',
        toolCount: 1,
      },
      promptCacheChanges: ['dynamic_context_changed' as const],
      interventions: {
        prunedToolResults: 2,
        prunedImages: 0,
        sharedEvidenceChars: 0,
        sharedReviews: 0,
        sharedReads: 0,
        loopWarningInjected: false,
        transcriptRepaired: false,
        hasExecutionGuidance: false,
        hasReadAuthorization: false,
      },
    };

    const attrsStep1 = buildGenerationDebugAttributes({ ...baseInput, stepIndex: 1 });
    const attrsStep2 = buildGenerationDebugAttributes({ ...baseInput, stepIndex: 2 });
    await flushTracing();
    await localStore().flush();

    const refs1 = JSON.parse(String(attrsStep1['xopc.debug.blobRefs']));
    const refs2 = JSON.parse(String(attrsStep2['xopc.debug.blobRefs']));
    expect(refs1.stablePromptHash).toBe(refs2.stablePromptHash);
    expect(refs1.toolsHash).toBe(refs2.toolsHash);

    const status = await localStore().request('status');
    // 5 unique blobs: stable, dynamic, tools, msg0, msg1 (step 2 fully deduplicated!)
    expect(status.blobs).toBe(5);

    const hydrated = await getDebugBlobs([
      refs1.stablePromptHash,
      refs1.dynamicPromptHash,
      refs1.toolsHash,
      refs1.messages[0].hash,
      refs1.messages[1].hash,
    ]);
    expect(hydrated[refs1.stablePromptHash]!.length).toBeGreaterThan(25_000);
    expect(hydrated[refs1.dynamicPromptHash]).not.toContain('sk-secret-abc123456');
    expect(hydrated[refs1.messages[0].hash]).not.toContain('super-secret-jwt');
    expect(hydrated[refs1.messages[1].hash]).toContain('[IMAGE_BYTES_OMITTED]');

    // Also verify listWorkbench returns rich stats
    await traceRun('agent.run', { runId: 'wb-run-1', conversationId: 'wb-conv-1', agentId: 'coder' }, async () => ({ ok: true }));
    await flushTracing();
    await localStore().flush();
    const list = await localStore().request('listWorkbench', { runId: 'wb-run-1' });
    expect(list.traces).toHaveLength(1);
    expect(list.traces[0].stats).toMatchObject({
      generations: 0,
      toolCalls: 0,
      toolErrors: 0,
      hasIntervention: false,
    });
  });
});
