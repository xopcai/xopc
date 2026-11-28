import './quiet-env.js';

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  failedEarly,
  gradeSample,
  passesCaseThreshold,
  passRate,
  summarize,
} from './grader.js';
import {
  McpHandoffCaseSchema,
  type EvalUsage,
  type McpHandoffCase,
  type RecordedToolCall,
  type ResultRow,
  type SampleOutcome,
} from './schema.js';
import { renderSourceContextReport, type EvalToolDefinition } from './source-context.js';
import { createEvalWorld, type SeededEvalWorld } from './world.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let stdoutBroken = false;
let epipeListenerAttached = false;

function ensureStdoutEpipeHandler(): void {
  if (epipeListenerAttached) return;
  epipeListenerAttached = true;
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err?.code === 'EPIPE') {
      stdoutBroken = true;
      return;
    }
    throw err;
  });
}

function writeStdoutLine(line: string): boolean {
  if (stdoutBroken) return false;
  process.stdout.write(`${line}\n`);
  return !stdoutBroken;
}

export interface CliFlags {
  out?: string;
  cases?: string[];
  case?: string[];
  samples?: number;
  concurrency: number;
  maxSteps: number;
  model: string;
  baseline?: string;
  stopOnRegression: boolean;
  regressionBudget: number;
  dryRun: boolean;
  context: boolean;
}

export interface DryRunPayload {
  id: string;
  area: string;
  kind: McpHandoffCase['kind'];
  pattern: string;
  harness: McpHandoffCase['setup']['harness'];
  model: string;
  system: string;
  messages: Array<{ role: string; content: string }>;
  tools: EvalToolDefinition[];
  expect: McpHandoffCase['expect'];
}

function parsePositiveInt(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error(`Invalid --${flagName}: ${raw}`);
  }
  return Number(raw);
}

function parseNonNegativeInt(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --${flagName}: ${raw}`);
  }
  return Number(raw);
}

export function parseCliFlags(argv: string[] = process.argv.slice(2)): CliFlags {
  const normalizedArgv = argv[0] === '--' ? argv.slice(1) : argv;
  const { values } = parseArgs({
    args: normalizedArgv,
    options: {
      out: { type: 'string' },
      cases: { type: 'string', multiple: true },
      case: { type: 'string', multiple: true },
      samples: { type: 'string' },
      concurrency: { type: 'string', default: '1' },
      'max-steps': { type: 'string', default: '8' },
      model: { type: 'string', default: process.env.XOPC_EVAL_MODEL ?? 'claude-sonnet-4-5' },
      baseline: { type: 'string' },
      'stop-on-regression': { type: 'boolean', default: false },
      'regression-budget': { type: 'string', default: '0' },
      'dry-run': { type: 'boolean', default: false },
      context: { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values['stop-on-regression'] && !values.baseline) {
    throw new Error('--stop-on-regression requires --baseline <results.jsonl>.');
  }

  return {
    out: values.out,
    cases: values.cases,
    case: values.case,
    samples: parsePositiveInt(values.samples, 'samples'),
    concurrency: parsePositiveInt(values.concurrency, 'concurrency') ?? 1,
    maxSteps: parsePositiveInt(values['max-steps'], 'max-steps') ?? 8,
    model: values.model ?? 'claude-sonnet-4-5',
    baseline: values.baseline,
    stopOnRegression: Boolean(values['stop-on-regression']),
    regressionBudget: parseNonNegativeInt(values['regression-budget'], 'regression-budget') ?? 0,
    dryRun: Boolean(values['dry-run']),
    context: Boolean(values.context),
  };
}

export function loadCases(files?: string[], caseFilter?: string[]): McpHandoffCase[] {
  const casesDir = join(__dirname, 'cases');
  const caseFiles = files && files.length > 0
    ? files.map((file) => resolve(file))
    : readdirSync(casesDir)
        .filter((name) => name.endsWith('.ndjson'))
        .sort()
        .map((name) => join(casesDir, name));

  const allCases: McpHandoffCase[] = [];
  for (const file of caseFiles) {
    const raw = readFileSync(file, 'utf8');
    const lines = raw.split('\n').filter((line) => line.trim() !== '');
    for (let idx = 0; idx < lines.length; idx += 1) {
      const parsedJson = JSON.parse(lines[idx]!) as unknown;
      const parsed = McpHandoffCaseSchema.parse(parsedJson);
      allCases.push(parsed);
    }
  }

  const wanted = caseFilter?.flatMap((item) => item.split(',').map((s) => s.trim()).filter(Boolean));
  const selected = wanted && wanted.length > 0
    ? allCases.filter((item) => wanted.includes(item.id))
    : allCases;

  if (selected.length === 0) {
    throw new Error('No eval cases matched selection.');
  }
  return selected;
}

export async function buildDryRunPayload(testCase: McpHandoffCase, model: string): Promise<DryRunPayload> {
  const world = await createEvalWorld(testCase);
  try {
    const messages: Array<{ role: string; content: string }> = [];
    for (const prior of testCase.setup.priorTurns ?? []) {
      const contentParts: string[] = [];
      if (prior.text) contentParts.push(world.resolvePlaceholders(prior.text));
      for (const tc of prior.toolCalls ?? []) {
        contentParts.push(`[tool ${tc.tool} ${JSON.stringify(tc.input)} -> ${JSON.stringify(tc.result)}]`);
      }
      if (contentParts.length > 0) {
        messages.push({ role: prior.role, content: contentParts.join('\n') });
      }
    }
    messages.push({ role: 'user', content: world.userPrompt });

    return {
      id: testCase.id,
      area: testCase.area,
      kind: testCase.kind,
      pattern: testCase.pattern,
      harness: testCase.setup.harness,
      model,
      system: world.systemPrompt,
      messages,
      tools: world.tools,
      expect: world.resolvedExpect,
    };
  } finally {
    world.dispose();
  }
}

export function loadBaselinePassRates(baselinePath: string): Map<string, number> {
  const raw = readFileSync(resolve(baselinePath), 'utf8');
  const rows = raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { id: string; pass: boolean; error?: string });

  const byId = new Map<string, Array<{ pass: boolean; error?: string }>>();
  for (const row of rows) {
    const list = byId.get(row.id) ?? [];
    list.push(row);
    byId.set(row.id, list);
  }
  const rates = new Map<string, number>();
  for (const [id, group] of byId.entries()) {
    const rate = passRate(group);
    if (!Number.isNaN(rate)) rates.set(id, rate);
  }
  return rates;
}

interface ProviderTurnResult {
  text: string;
  toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  stopReason: string;
  usage: EvalUsage;
}

async function callAnthropicTurn(params: {
  apiKey: string;
  model: string;
  system: string;
  messages: unknown[];
  tools: EvalToolDefinition[];
}): Promise<ProviderTurnResult> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: 2048,
      system: params.system,
      messages: params.messages,
      tools: params.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    }),
  });
  if (!response.ok) {
    throw new Error(`Anthropic API error ${response.status}: ${await response.text()}`);
  }
  const payload = (await response.json()) as {
    content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const blocks = payload.content ?? [];
  const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text!).join('\n');
  const toolUses = blocks
    .filter((b) => b.type === 'tool_use' && b.id && b.name)
    .map((b) => ({ id: b.id!, name: b.name!, input: b.input ?? {} }));
  const inputTokens = payload.usage?.input_tokens ?? 0;
  const outputTokens = payload.usage?.output_tokens ?? 0;
  return {
    text,
    toolUses,
    stopReason: payload.stop_reason ?? 'end_turn',
    usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
  };
}

async function runLiveSample(testCase: McpHandoffCase, flags: CliFlags, apiKey: string): Promise<ResultRow> {
  const usage: EvalUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let world: SeededEvalWorld | undefined;
  try {
    world = await createEvalWorld(testCase);
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    for (const prior of testCase.setup.priorTurns ?? []) {
      const parts: string[] = [];
      if (prior.text) parts.push(world.resolvePlaceholders(prior.text));
      for (const tc of prior.toolCalls ?? []) {
        parts.push(`[tool ${tc.tool} ${JSON.stringify(tc.input)} -> ${JSON.stringify(tc.result)}]`);
      }
      if (parts.length > 0) {
        messages.push({ role: prior.role, content: parts.join('\n') });
      }
    }
    messages.push({ role: 'user', content: world.userPrompt });

    const calls: RecordedToolCall[] = [];
    const textChunks: string[] = [];
    let finalText = '';
    let stopReason = 'end_turn';
    const maxSteps = testCase.maxSteps ?? flags.maxSteps;

    for (let step = 0; step < maxSteps; step += 1) {
      const turn = await callAnthropicTurn({
        apiKey,
        model: flags.model,
        system: world.systemPrompt,
        messages,
        tools: world.tools,
      });
      usage.inputTokens += turn.usage.inputTokens;
      usage.outputTokens += turn.usage.outputTokens;
      usage.totalTokens += turn.usage.totalTokens;

      if (turn.text) {
        textChunks.push(turn.text);
        finalText = turn.text;
      }

      if (turn.toolUses.length === 0) {
        stopReason = turn.stopReason;
        break;
      }

      messages.push({
        role: 'assistant',
        content: [
          ...(turn.text ? [{ type: 'text', text: turn.text }] : []),
          ...turn.toolUses.map((tu) => ({
            type: 'tool_use',
            id: tu.id,
            name: tu.name,
            input: tu.input,
          })),
        ],
      });

      const toolResults: Array<{ type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }> = [];
      for (const tu of turn.toolUses) {
        const recorded = await world.executeToolCall(tu.name, tu.input);
        calls.push(recorded);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: JSON.stringify(recorded.result),
          ...(recorded.failed ? { is_error: true } : {}),
        });
      }
      messages.push({ role: 'user', content: toolResults });

      const earlyReason = failedEarly(world.resolvedExpect, calls);
      if (earlyReason) {
        stopReason = `failed_early:${earlyReason}`;
        break;
      }
      if (step === maxSteps - 1) {
        stopReason = 'max_steps';
      }
    }

    const outcome: SampleOutcome = {
      calls,
      text: textChunks.join('\n\n'),
      finalText,
      stopReason,
    };
    const checks = gradeSample(world.resolvedExpect, outcome);
    return {
      id: testCase.id,
      area: testCase.area,
      kind: testCase.kind,
      pattern: testCase.pattern,
      harness: testCase.setup.harness,
      pass: checks.every((c) => c.pass),
      checks,
      calls,
      text: outcome.text,
      finalText: outcome.finalText,
      stopReason: outcome.stopReason,
      usage,
    };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    return {
      id: testCase.id,
      area: testCase.area,
      kind: testCase.kind,
      pattern: testCase.pattern,
      harness: testCase.setup.harness,
      pass: false,
      error: apiKey ? rawMsg.replaceAll(apiKey, '[redacted]') : rawMsg,
      usage,
    };
  } finally {
    world?.dispose();
  }
}

async function runPool<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(lanes);
  return results;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  ensureStdoutEpipeHandler();
  const flags = parseCliFlags(argv);

  if (flags.context) {
    writeStdoutLine(renderSourceContextReport());
    return;
  }

  const cases = loadCases(flags.cases, flags.case);

  if (flags.dryRun) {
    for (const testCase of cases) {
      if (stdoutBroken) break;
      const payload = await buildDryRunPayload(testCase, flags.model);
      if (!writeStdoutLine(JSON.stringify(payload))) break;
    }
    return;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY?.trim() ?? '';
  if (!apiKey || !flags.out) {
    throw new Error('Live eval runs require ANTHROPIC_API_KEY and --out <dir>. Use --dry-run or --context for $0 offline inspection.');
  }

  const baseline = flags.baseline ? loadBaselinePassRates(flags.baseline) : undefined;
  const passedBefore = (id: string) => baseline?.get(id) === 1;
  const ordered = flags.stopOnRegression
    ? [...cases].sort((a, b) => Number(passedBefore(b.id)) - Number(passedBefore(a.id)))
    : cases;

  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8' }).trim();
  } catch {
    // Ignore when git is unavailable.
  }

  const rows: ResultRow[] = [];
  const regressions: string[] = [];

  await runPool(ordered, flags.concurrency, async (testCase) => {
    if (flags.stopOnRegression && regressions.length > flags.regressionBudget) {
      return;
    }
    const initialCount = flags.samples ?? 2;
    const first: ResultRow[] = [];
    for (let i = 0; i < initialCount; i += 1) {
      first.push(await runLiveSample(testCase, flags, apiKey));
    }
    const split = flags.samples === undefined && new Set(first.map((r) => r.pass)).size > 1;
    const caseRows = split ? [...first, await runLiveSample(testCase, flags, apiKey)] : first;
    rows.push(...caseRows);

    if (flags.stopOnRegression && passedBefore(testCase.id) && !passesCaseThreshold(caseRows)) {
      regressions.push(testCase.id);
    }
  });

  const outDir = resolve(flags.out);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'results.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);

  const sampleMode = flags.samples === undefined ? '2-3 (adaptive)' : String(flags.samples);
  const header = [
    `# MCP / Handoff Eval Summary`,
    '',
    `Commit \`${commit}\`, model \`${flags.model}\`, ${sampleMode} samples/case, cases=${cases.length}, out=\`${basename(outDir)}\``,
    ...(regressions.length > 0
      ? [`- Regressions vs baseline: ${regressions.map((id) => `\`${id}\``).join(', ')}`]
      : []),
  ].join('\n');

  const summary = summarize(rows, { header }, baseline);
  writeFileSync(join(outDir, 'summary.md'), `${summary}\n`);
  writeStdoutLine(summary);

  const byId = new Map<string, ResultRow[]>();
  for (const row of rows) {
    const list = byId.get(row.id) ?? [];
    list.push(row);
    byId.set(row.id, list);
  }
  const failedCases = [...byId.entries()]
    .filter(([, group]) => !passesCaseThreshold(group))
    .map(([id]) => id);

  if (failedCases.length > 0 || regressions.length > flags.regressionBudget) {
    process.exitCode = 1;
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
