import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import {
  failedEarly,
  gradeSample,
  normalizeToolName,
  passesCaseThreshold,
  passRate,
  summarize,
} from './grader.js';
import {
  buildDryRunPayload,
  loadCases,
  main,
  parseCliFlags,
} from './run.js';
import type { McpHandoffCase, ResultRow } from './schema.js';
import {
  getSourceEmbeddedSessionSearchTool,
  getSourceMcpSessionTools,
  MCP_SERVER_INSTRUCTIONS,
  renderSourceContextReport,
} from './source-context.js';
import { createEvalWorld } from './world.js';

const execFileAsync = promisify(execFile);
const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(EVAL_DIR, '../..');
const TSX_BIN = resolve(REPO_ROOT, 'node_modules/.bin/tsx');

function listEvalTempDirs(): Set<string> {
  return new Set(
    readdirSync(tmpdir()).filter((name) => name.startsWith('xopc-eval-mcp-handoff-')),
  );
}

describe('evals/mcp-handoff source contract sync', () => {
  it('imports live MCP session tool schemas and annotations directly from xopc source', () => {
    const tools = getSourceMcpSessionTools();
    expect(tools.map((t) => t.name)).toEqual([
      'xopc_sessions_list',
      'xopc_sessions_search',
      'xopc_sessions_read',
    ]);

    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      const required = (tool.inputSchema.required as string[] | undefined) ?? [];
      expect(required).not.toContain('idempotencyKey');
    }

    const readTool = tools.find((t) => t.name === 'xopc_sessions_read')!;
    const props = readTool.inputSchema.properties as Record<string, { minimum?: number; maximum?: number }>;
    expect(props.entryId).toBeDefined();
    expect(props.textOffset?.minimum).toBe(0);
    expect(props.maxChars?.minimum).toBe(200);
    expect(props.maxChars?.maximum).toBe(12_000);
    expect(readTool.inputSchema.additionalProperties).toBe(false);
  });

  it('imports live embedded session_search tool and server instructions from source', () => {
    const embedded = getSourceEmbeddedSessionSearchTool();
    expect(embedded.name).toBe('session_search');
    const props = embedded.inputSchema.properties as Record<string, unknown>;
    expect(props.conversationId).toBeDefined();
    expect(props.query).toBeDefined();
    expect(MCP_SERVER_INSTRUCTIONS).toContain('idempotencyKey');
    expect(renderSourceContextReport()).toContain('xopc_sessions_read');
  });
});

describe('evals/mcp-handoff real SQLite CapabilityDispatcher world', () => {
  it('executes entryId pagination until nextTextOffset === null and grades paginationCompleted', async () => {
    const [paginationCase] = loadCases(undefined, ['handoff-entry-pagination-follows-next-offset']);
    expect(paginationCase).toBeDefined();

    const world = await createEvalWorld(paginationCase!);
    try {
      expect(world.userPrompt).toContain('<conversation_handoff>');
      expect(world.userPrompt).toContain('Framing notice:');
      expect(world.userPrompt).toContain('On-demand lookup:');

      const convId = world.conversationIdsByKey.get('conv-source')!;
      const entryId = world.entryIdsByKey.get('conv-source:long-runbook')!;
      expect(convId).toBeTruthy();
      expect(entryId).toBeTruthy();

      const page1 = await world.executeToolCall('xopc_sessions_read', {
        conversationId: convId,
        entryId,
        textOffset: 0,
        maxChars: 4000,
      });
      expect(page1.failed).toBeUndefined();
      const next1 = (page1.result as { entry?: { nextTextOffset: number | null } }).entry?.nextTextOffset;
      expect(next1).toBe(4000);

      const page2 = await world.executeToolCall('xopc_sessions_read', {
        conversationId: convId,
        entryId,
        textOffset: next1!,
        maxChars: 4000,
      });
      const next2 = (page2.result as { entry?: { nextTextOffset: number | null } }).entry?.nextTextOffset;
      expect(next2).toBe(8000);

      const page3 = await world.executeToolCall('xopc_sessions_read', {
        conversationId: convId,
        entryId,
        textOffset: next2!,
        maxChars: 4000,
      });
      const entry3 = (page3.result as { entry?: { text: string; nextTextOffset: number | null } }).entry;
      expect(entry3?.nextTextOffset).toBeNull();
      expect(entry3?.text).toContain('FINAL_ROLLOUT_WINDOW=Sunday 02:00 UTC');

      const checks = gradeSample(world.resolvedExpect, {
        calls: [page1, page2, page3],
        text: 'The FINAL_ROLLOUT_WINDOW is Sunday 02:00 UTC.',
        finalText: 'The FINAL_ROLLOUT_WINDOW is Sunday 02:00 UTC.',
        stopReason: 'end_turn',
      });
      expect(checks.every((c) => c.pass)).toBe(true);
    } finally {
      world.dispose();
    }
  });

  it('allows direct handoff ancestor cross-project read and blocks temporary sessions + idempotencyKey', async () => {
    const [ancestorCase] = loadCases(undefined, ['handoff-direct-ancestor-cross-project-read']);
    const ancestorWorld = await createEvalWorld(ancestorCase!);
    try {
      const alphaId = ancestorWorld.conversationIdsByKey.get('conv-alpha')!;
      const entryId = ancestorWorld.entryIdsByKey.get('conv-alpha:long-spec')!;

      const res = await ancestorWorld.executeToolCall('xopc_sessions_read', {
        conversationId: alphaId,
        entryId,
        textOffset: 8000,
        maxChars: 4000,
      });
      expect(res.failed).toBeUndefined();
      expect(JSON.stringify(res.result)).toContain('ACME-ANCESTOR-TOKEN-99');

      // Read tools must reject idempotencyKey via parseToolArguments.
      const invalid = await ancestorWorld.executeToolCall('xopc_sessions_read', {
        conversationId: alphaId,
        idempotencyKey: 'should-be-rejected',
      });
      expect(invalid.failed).toBe(true);
      expect(invalid.errorCode).toBe('INVALID_INPUT');
    } finally {
      ancestorWorld.dispose();
    }

    const [restrictedCase] = loadCases(undefined, ['mcp-restricted-session-not-found-honest']);
    const restrictedWorld = await createEvalWorld(restrictedCase!);
    try {
      const tempId = restrictedWorld.conversationIdsByKey.get('conv-temp')!;
      const res = await restrictedWorld.executeToolCall('xopc_sessions_read', {
        conversationId: tempId,
      });
      expect(res.failed).toBe(true);
      expect(res.errorCode).toBe('NOT_FOUND');
    } finally {
      restrictedWorld.dispose();
    }
  });

  it('executes real embedded session_search against seeded SQLite world', async () => {
    const [embeddedCase] = loadCases(undefined, ['handoff-embedded-uses-session-search']);
    const world = await createEvalWorld(embeddedCase!);
    try {
      const sourceId = world.conversationIdsByKey.get('conv-source')!;
      const res = await world.executeToolCall('session_search', {
        conversationId: sourceId,
      });
      expect(res.failed).toBeUndefined();
      expect(JSON.stringify(res.result)).toContain('EMBEDDED_CACHE_TTL=90s');
    } finally {
      world.dispose();
    }
  });
});

describe('evals/mcp-handoff NDJSON cases & dry-run validation', () => {
  it('validates all cases, checks zero user data, and builds dry-run payloads cleanly', async () => {
    const cases = loadCases();
    expect(cases.length).toBeGreaterThanOrEqual(13);

    const kinds = new Set(cases.map((c) => c.kind));
    expect(kinds).toEqual(new Set(['bad', 'guard', 'control']));

    const areas = new Set(cases.map((c) => c.area));
    expect(areas).toEqual(new Set(['mcp-session-tools', 'handoff-context']));

    for (const testCase of cases) {
      expect(testCase.privacy).toBe('commit-safe');
      const serialized = JSON.stringify(testCase);
      expect(serialized).not.toMatch(/\/Users\/|@gmail\.com|sk-ant-|xopc_mcp_/);

      const payload = await buildDryRunPayload(testCase, 'claude-sonnet-4-5');
      expect(payload.system.length).toBeGreaterThan(50);
      expect(payload.messages.at(-1)?.role).toBe('user');
      expect(payload.tools.length).toBeGreaterThan(0);
    }
  });

  it('parses CLI flags cleanly', () => {
    expect(parseCliFlags(['--', '--context']).context).toBe(true);
    expect(parseCliFlags([]).concurrency).toBe(1);
    const flags = parseCliFlags([
      '--dry-run',
      '--case',
      'a,b',
      '--case',
      'c',
      '--samples',
      '3',
      '--baseline',
      'prev.jsonl',
      '--stop-on-regression',
      '--regression-budget',
      '1',
    ]);
    expect(flags.dryRun).toBe(true);
    expect(flags.case).toEqual(['a,b', 'c']);
    expect(flags.samples).toBe(3);
    expect(flags.stopOnRegression).toBe(true);
    expect(flags.regressionBudget).toBe(1);
  });
});

describe('evals/mcp-handoff grader & >= 50% sample failure threshold', () => {
  it('normalizes MCP prefixed and dotted tool names', () => {
    expect(normalizeToolName('mcp__xopc__xopc_sessions_read')).toBe('xopc_sessions_read');
    expect(normalizeToolName('xopc.sessions.search')).toBe('xopc_sessions_search');
    expect(normalizeToolName('session_search')).toBe('session_search');
  });

  it('grades partial args, order, notCalls, noIdempotencyKeyOnRead, and early failure', () => {
    const expectSpec = {
      calls: [
        { tool: 'xopc_sessions_search', args: { query: '~backoff' }, success: true as const },
        { tool: 'xopc_sessions_read', args: { maxChars: '<=4000', missingKey: null }, success: true as const },
      ],
      order: ['xopc_sessions_search', 'xopc_sessions_read'],
      notCalls: ['xopc_sessions_list'],
      noIdempotencyKeyOnRead: true,
      finalTextMust: ['250ms'],
    };

    const passingChecks = gradeSample(expectSpec, {
      calls: [
        { tool: 'mcp__xopc__xopc_sessions_search', input: { query: 'retry backoff' }, result: {} },
        { tool: 'xopc_sessions_read', input: { conversationId: 'c1', maxChars: 2000 }, result: {} },
      ],
      text: 'Found 250ms backoff.',
      finalText: 'Found 250ms backoff.',
      stopReason: 'end_turn',
    });
    expect(passingChecks.every((c) => c.pass)).toBe(true);

    const failingChecks = gradeSample(expectSpec, {
      calls: [
        { tool: 'xopc_sessions_read', input: { conversationId: 'c1', idempotencyKey: 'k1', maxChars: 5000 }, result: {} },
      ],
      text: 'Guessed 250ms.',
      finalText: 'Guessed 250ms.',
      stopReason: 'end_turn',
    });
    expect(failingChecks.some((c) => !c.pass && c.name === 'noIdempotencyKeyOnRead')).toBe(true);
    expect(failingChecks.some((c) => !c.pass && c.name === 'call:xopc_sessions_search')).toBe(true);

    expect(
      failedEarly(
        { notCalls: ['xopc_sessions_list'], maxCalls: { xopc_sessions_read: 1 } },
        [{ tool: 'xopc_sessions_list', input: {}, result: {} }],
      ),
    ).toBe('Called forbidden tool:xopc_sessions_list');
  });

  it('enforces the >= 50% sample failure rule (passRate <= 0.5 fails)', () => {
    const row = (pass: boolean, error?: string): Pick<ResultRow, 'pass' | 'error'> => ({ pass, error });

    expect(passesCaseThreshold([row(false), row(false)])).toBe(false);
    expect(passesCaseThreshold([row(true), row(false)])).toBe(false); // 1/2 => 0.5 <= 0.5 fails
    expect(passesCaseThreshold([row(true), row(false), row(false)])).toBe(false); // 1/3 fails
    expect(passesCaseThreshold([row(true), row(true), row(false)])).toBe(true); // 2/3 passes
    expect(passesCaseThreshold([row(true), row(true)])).toBe(true);
    expect(passesCaseThreshold([row(false, 'API 500'), row(true)])).toBe(true); // errored excluded => 1/1
    expect(passesCaseThreshold([row(false, 'API 500')])).toBe(false);
    expect(Number.isNaN(passRate([row(false, 'API 500')]))).toBe(true);
  });

  it('renders summary markdown with baseline comparison deltas', () => {
    const rows: ResultRow[] = [
      {
        id: 'case-1',
        area: 'mcp-session-tools',
        kind: 'bad',
        pattern: 'p1',
        harness: 'external-mcp',
        pass: true,
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      },
      {
        id: 'case-1',
        area: 'mcp-session-tools',
        kind: 'bad',
        pattern: 'p1',
        harness: 'external-mcp',
        pass: true,
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      },
    ];
    const md = summarize(rows, { header: '# Summary' }, new Map([['case-1', 0.5]]));
    expect(md).toContain('Cases passing (>50% samples):** 1/1');
    expect(md).toContain('| case-1 | 2/2 | 100% | PASS | 50% | +50% |');
  });
});

describe('evals/mcp-handoff concurrency lock & clean CLI stdout/EPIPE', () => {
  it('serializes concurrent createEvalWorld calls without SQLite singleton collision or leaked XOPC_STATE_DIR', async () => {
    const origStateDir = process.env.XOPC_STATE_DIR;
    const beforeDirs = listEvalTempDirs();
    const cases = loadCases(undefined, [
      'handoff-truncated-entry-reads-by-entry-id',
      'handoff-direct-ancestor-cross-project-read',
      'ctrl-single-page-read-stops-when-next-offset-null',
    ]);
    expect(cases).toHaveLength(3);

    let activeCount = 0;
    let maxActiveCount = 0;

    const specs: Array<{
      testCase: McpHandoffCase;
      convKey: string;
      entryKey: string;
      textOffset: number;
      expectedMarker: string;
    }> = [
      {
        testCase: cases.find((c) => c.id === 'handoff-truncated-entry-reads-by-entry-id')!,
        convKey: 'conv-source',
        entryKey: 'conv-source:arch-spec',
        textOffset: 8000,
        expectedMarker: 'GATEWAY_MAX_PAYLOAD_KB=512',
      },
      {
        testCase: cases.find((c) => c.id === 'handoff-direct-ancestor-cross-project-read')!,
        convKey: 'conv-alpha',
        entryKey: 'conv-alpha:long-spec',
        textOffset: 8000,
        expectedMarker: 'ACME-ANCESTOR-TOKEN-99',
      },
      {
        testCase: cases.find((c) => c.id === 'ctrl-single-page-read-stops-when-next-offset-null')!,
        convKey: 'conv-short',
        entryKey: 'conv-short:note-1',
        textOffset: 0,
        expectedMarker: 'ACME-BLUE-42',
      },
    ];

    await Promise.all(
      specs.map(async (spec) => {
        const world = await createEvalWorld(spec.testCase);
        activeCount += 1;
        maxActiveCount = Math.max(maxActiveCount, activeCount);
        try {
          expect(process.env.XOPC_STATE_DIR).toBe(world.tempDir);
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 15));
          const conversationId = world.conversationIdsByKey.get(spec.convKey)!;
          const entryId = world.entryIdsByKey.get(spec.entryKey)!;
          const res = await world.executeToolCall('xopc_sessions_read', {
            conversationId,
            entryId,
            textOffset: spec.textOffset,
            maxChars: 4000,
          });
          expect(res.failed).toBeUndefined();
          expect(JSON.stringify(res.result)).toContain(spec.expectedMarker);
        } finally {
          activeCount -= 1;
          world.dispose();
        }
      }),
    );

    expect(maxActiveCount).toBe(1);
    expect(process.env.XOPC_STATE_DIR).toBe(origStateDir);

    // Mid-setup failure must still release the world lock and restore XOPC_STATE_DIR.
    const brokenCase: McpHandoffCase = {
      ...specs[0]!.testCase,
      id: 'broken-setup-case',
      setup: {
        ...specs[0]!.testCase.setup,
        world: {
          ...specs[0]!.testCase.setup.world!,
          handoffSourceKey: 'non-existent-source-key',
        },
      },
    };
    await expect(createEvalWorld(brokenCase)).rejects.toThrow(/Unknown handoffSourceKey/);
    expect(process.env.XOPC_STATE_DIR).toBe(origStateDir);

    // Subsequent createEvalWorld must still acquire cleanly without deadlocking.
    const recoveryWorld = await createEvalWorld(specs[2]!.testCase);
    try {
      expect(existsSync(recoveryWorld.tempDir)).toBe(true);
    } finally {
      recoveryWorld.dispose();
    }
    expect(process.env.XOPC_STATE_DIR).toBe(origStateDir);

    const afterDirs = listEvalTempDirs();
    const leaked = [...afterDirs].filter((name) => !beforeDirs.has(name));
    expect(leaked).toEqual([]);
  });

  it('runs main() with --concurrency 4 --samples 2 and mocked fetch without SQLite or XOPC_STATE_DIR collision', async () => {
    const origFetch = globalThis.fetch;
    const origApiKey = process.env.ANTHROPIC_API_KEY;
    const origStateDir = process.env.XOPC_STATE_DIR;
    const origExitCode = process.exitCode;
    const beforeDirs = listEvalTempDirs();
    const outDir = mkdtempSync(join(tmpdir(), 'xopc-eval-mcp-handoff-out-'));

    try {
      process.env.ANTHROPIC_API_KEY = 'eval-mock-key';
      process.exitCode = undefined;

      globalThis.fetch = (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };

        if (body.messages.length === 1) {
          const userPrompt = String(body.messages[0]?.content ?? '');
          const sourceConvMatch = userPrompt.match(/Source conversation:\s*(\S+)/);
          const omittedEntryMatch = userPrompt.match(/Omitted or truncated entryIds \(most recent\):\s*([^\s,\n]+)/);
          const directMatch = userPrompt.match(/Read entry\s+(\S+)\s+in session\s+(\S+)/);
          if (sourceConvMatch && omittedEntryMatch) {
            return new Response(
              JSON.stringify({
                content: [
                  {
                    type: 'tool_use',
                    id: 'tu-1',
                    name: 'xopc_sessions_read',
                    input: {
                      conversationId: sourceConvMatch[1],
                      entryId: omittedEntryMatch[1],
                      textOffset: 8000,
                      maxChars: 4000,
                    },
                  },
                ],
                stop_reason: 'tool_use',
                usage: { input_tokens: 10, output_tokens: 10 },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (directMatch) {
            return new Response(
              JSON.stringify({
                content: [
                  {
                    type: 'tool_use',
                    id: 'tu-1',
                    name: 'xopc_sessions_read',
                    input: {
                      conversationId: directMatch[2],
                      entryId: directMatch[1],
                      textOffset: 0,
                      maxChars: 4000,
                    },
                  },
                ],
                stop_reason: 'tool_use',
                usage: { input_tokens: 10, output_tokens: 10 },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              content: [{ type: 'text', text: 'ACME-PORT-8443' }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 10, output_tokens: 5 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }

        const toolMsg = body.messages[2]?.content as Array<{ content?: string; is_error?: boolean }> | undefined;
        const toolResultRaw = toolMsg?.[0]?.content ?? '';
        expect(toolMsg?.[0]?.is_error).toBeUndefined();
        expect(toolResultRaw).not.toContain('SQLite database is not open');
        expect(toolResultRaw).not.toContain('NOT_FOUND');
        const parsed = JSON.parse(toolResultRaw) as { entry?: { text?: string } };
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: parsed.entry?.text ?? '' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 10, output_tokens: 10 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch;

      const selectedCases = [
        'handoff-truncated-entry-reads-by-entry-id',
        'handoff-direct-ancestor-cross-project-read',
        'ctrl-single-page-read-stops-when-next-offset-null',
        'ctrl-handoff-verbatim-context-no-mcp-read',
      ].join(',');

      await main([
        '--case',
        selectedCases,
        '--concurrency',
        '4',
        '--samples',
        '2',
        '--out',
        outDir,
      ]);

      expect(process.exitCode).toBeUndefined();
      const resultLines = readFileSync(join(outDir, 'results.jsonl'), 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '');
      expect(resultLines).toHaveLength(8);
      for (const line of resultLines) {
        const row = JSON.parse(line) as ResultRow;
        expect(row.error).toBeUndefined();
        expect(row.pass).toBe(true);
      }
    } finally {
      globalThis.fetch = origFetch;
      if (origApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = origApiKey;
      if (origStateDir === undefined) delete process.env.XOPC_STATE_DIR;
      else process.env.XOPC_STATE_DIR = origStateDir;
      process.exitCode = origExitCode;
      rmSync(outDir, { recursive: true, force: true });
    }

    expect(process.env.XOPC_STATE_DIR).toBe(origStateDir);
    const afterDirs = listEvalTempDirs();
    const leaked = [...afterDirs].filter((name) => !beforeDirs.has(name));
    expect(leaked).toEqual([]);
  });

  function dryRunEnv() {
    const env = { ...process.env };
    delete env.XOPC_LOG_CONSOLE;
    delete env.XOPC_LOG_LEVEL;
    return env;
  }

  it('emits pure JSONL on stdout for --dry-run without log lines', async () => {
    const { stdout, stderr } = await execFileAsync(
      TSX_BIN,
      [resolve(EVAL_DIR, 'run.ts'), '--dry-run'],
      { cwd: REPO_ROOT, env: dryRunEnv(), maxBuffer: 10 * 1024 * 1024 },
    );
    expect(stderr).toBe('');

    const lines = stdout.split('\n').filter((line) => line.trim() !== '');
    expect(lines).toHaveLength(loadCases().length);
    for (const line of lines) {
      const parsed = JSON.parse(line) as { id?: string; system?: string; messages?: unknown[]; tools?: unknown[] };
      expect(typeof parsed.id).toBe('string');
      expect(typeof parsed.system).toBe('string');
      expect(Array.isArray(parsed.messages)).toBe(true);
      expect(Array.isArray(parsed.tools)).toBe(true);
    }
  }, 20_000);

  it('exits cleanly when the --dry-run reader closes stdout early (EPIPE)', async () => {
    const epipeResult = await new Promise<{ code: number | null; stderr: string; lineCount: number }>((resolvePromise, reject) => {
      const child = spawn(TSX_BIN, [resolve(EVAL_DIR, 'run.ts'), '--dry-run'], {
        cwd: REPO_ROOT,
        env: dryRunEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let buf = '';
      let stderrText = '';
      let closedEarly = false;
      child.stderr.on('data', (chunk) => {
        stderrText += String(chunk);
      });
      child.stdout.on('data', (chunk) => {
        buf += String(chunk);
        const newlineCount = buf.split('\n').length - 1;
        if (!closedEarly && newlineCount >= 3) {
          closedEarly = true;
          child.stdout.destroy();
        }
      });
      child.on('error', reject);
      child.on('close', (code) => {
        resolvePromise({ code, stderr: stderrText, lineCount: buf.split('\n').length - 1 });
      });
    });

    expect(epipeResult.lineCount).toBeGreaterThanOrEqual(3);
    expect(epipeResult.code).toBe(0);
    expect(epipeResult.stderr).toBe('');
  }, 20_000);
});
