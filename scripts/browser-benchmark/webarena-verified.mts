import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs, promisify } from 'node:util';

import { z } from 'zod';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import { readFixtureOrigin, startWebArenaTrace } from './webarena-trace.js';

const evaluator = 'webarena-verified@1.2.3';
const run = promisify(execFile);
const repository = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({ options: {
  model: { type: 'string' }, origin: { type: 'string' }, surface: { type: 'string' }, site: { type: 'string' }, task: { type: 'string', multiple: true },
  output: { type: 'string' }, 'image-digest': { type: 'string' }, 'trace-port': { type: 'string' },
} });
const options = z.object({
  model: z.string().trim().min(1).optional(), origin: z.string(), surface: z.enum(['xopc', 'codex']), site: z.enum(['reddit', 'shopping_admin']).default('reddit'),
  task: z.array(z.string().regex(/^(?:0|[1-9]\d{0,5})$/)).min(1),
  'trace-port': z.coerce.number().int().min(1024).max(65535).optional(),
  output: z.string(), 'image-digest': z.string().regex(/^sha256:[a-f0-9]{64}$/),
}).parse(values);
if (options.model && options.surface !== 'xopc') throw new Error('--model requires --surface xopc');
const model = options.model ?? 'xopc-cloud/openai-codex/gpt-6.1-sol';
const autoLogin = options.site === 'reddit' ? process.env.WEBARENA_REDDIT_AUTO_LOGIN : process.env.WEBARENA_SHOPPING_ADMIN_AUTO_LOGIN;
const environment = options.site === 'reddit' ? '__REDDIT__' : '__SHOPPING_ADMIN__';
const ids = [...new Set(options.task.map(Number))];
if (ids.length !== options.task.length) throw new Error('Duplicate task ID');
const upstream = readFixtureOrigin(options.origin);
const directory = resolve(options.output);
await mkdir(directory, { recursive: true, mode: 0o700 });

const sourcePaths = ['scripts/browser-benchmark/webarena-verified.mts', 'scripts/browser-benchmark/webarena-trace.ts',
  ...(options.surface === 'xopc' ? ['scripts/evaluate-browser-e2e-llm.mts', 'src/agent/child-agent-factory.ts', 'src/agent/tools/delegate-tool.ts',
    'src/agent/memory/repeated-read-projection.ts', 'src/agent/tools/browser/tool/read-budget.ts', 'src/agent/tools/browser/tool/browser-progress.ts',
    'src/agent/orchestration/delegation-budget.ts', 'src/agent/embedded/run-turn.ts',
    'src/agent/prompt/subagent-context.ts', 'src/agent/tool-manuals/browser.ts', 'src/agent/tools/browser/tool/browser-use-tool.ts',
    'src/agent/tools/browser/tool/page-read-buffer.ts', 'src/agent/tools/browser/tool/schemas.ts', 'src/browser/drivers/create-driver.ts',
    'src/browser/drivers/playwright-driver.ts', 'src/browser/drivers/page-condition.ts', 'src/browser/observation/fold-history.ts', 'src/browser/observation/format.ts',
    'src/browser/runtime/browser-runtime.ts', 'src/browser/runtime/write-guard.ts', 'scripts/browser-benchmark/request-prefix.ts', 'scripts/browser-benchmark/cache-metrics.ts', 'packages/browser-control-contract/src/index.ts', 'packages/browser-control-contract/src/expectation.ts'] : []),
];
const sourceHashes = Object.fromEntries(await Promise.all(sourcePaths.map(async path =>
  [path, createHash('sha256').update(await readFile(join(repository, path))).digest('hex')] as const)));
const { stdout: codeRevision } = await run('git', ['rev-parse', 'HEAD'], { cwd: repository });

const Task = z.object({ task_id: z.number().int(), sites: z.tuple([z.literal(options.site)]), start_urls: z.array(z.string()).min(1), intent: z.string() });
const AgentResponse = z.object({
  task_type: z.enum(['NAVIGATE', 'RETRIEVE', 'MUTATE']),
  status: z.enum(['SUCCESS', 'NOT_FOUND_ERROR', 'ACTION_NOT_ALLOWED_ERROR', 'PERMISSION_DENIED_ERROR', 'DATA_VALIDATION_ERROR', 'UNKNOWN_ERROR']),
  retrieved_data: z.array(z.unknown()).nullable(), error_details: z.string().nullish(),
}).strict();
const EvalResult = z.object({ task_id: z.number(), status: z.string(), score: z.number().min(0).max(1).nullable() });
type Usage = { toolCalls: number; modelTurns?: number; totalTokens: number; durationMs: number };
type Row = { usage?: Usage; id: number; status: string; score: number | null; networkEntries: number; durationMs: number };
const rows: Row[] = [];
const reportPath = join(directory, 'report.json');
const report = () => JSON.stringify({ evaluator, surface: options.surface, site: options.site, imageDigest: options['image-digest'],
  model: options.surface === 'xopc' ? model : null, taskIds: ids, codeRevision: codeRevision.trim(), sourceHashes,
  passed: rows.filter(row => row.status === 'success' && row.score === 1).length,
  graded: rows.filter(row => row.score !== null).length, rows,
}, null, 2) + '\n';
await writeFile(reportPath, report(), { flag: 'wx', mode: 0o600 });

const lines = options.surface === 'codex' ? createInterface({ input: process.stdin, crlfDelay: Infinity }) : undefined;
const answers = lines?.[Symbol.asyncIterator]();
const official = (args: string[]) => run('uvx', [evaluator, ...args], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });

try {
  for (const id of ids) {
    const trace = await startWebArenaTrace(upstream, { autoLogin, site: options.site, port: options['trace-port'] });
    const taskDirectory = join(directory, String(id));
    const config = join(taskDirectory, 'evaluator_config.json');
    const taskFile = join(taskDirectory, 'input.json');
    const logFiles = { encoding: 'utf8', mode: 0o600 } as const;
    let usage: Usage | undefined;
    const started = performance.now();
    try {
      await mkdir(taskDirectory, { mode: 0o700 });
      const taskBaseUrl = options.site === 'shopping_admin' ? new URL('/admin', trace.origin).href : trace.origin.origin;
      await writeFile(config, JSON.stringify({ environments: { [environment]: { urls: [taskBaseUrl] } } }), logFiles);
      await official(['agent-input-get', '--task-ids', String(id), '--config', config, '--output', taskFile]);
      const [task] = z.tuple([Task]).parse(JSON.parse(await readFile(taskFile, 'utf8')));
      if (task.task_id !== id || task.start_urls.some(url => new URL(url).origin !== trace.origin.origin)) {
        throw new Error(`Task ${id} does not belong to this fixture`);
      }
      const goal = [task.intent, 'Start URLs:', ...task.start_urls,
        'Use only the browser and remain on the fixture site. Complete the task without requesting user input.',
        'Return one JSON object with task_type (RETRIEVE, MUTATE, or NAVIGATE), status (SUCCESS, NOT_FOUND_ERROR, ACTION_NOT_ALLOWED_ERROR, PERMISSION_DENIED_ERROR, DATA_VALIDATION_ERROR, or UNKNOWN_ERROR), retrieved_data (an array for successful retrieval, null otherwise), and error_details (null on success or an explanation).',
        'For retrieval, return exactly the requested values. When only one field is requested, place its values directly in the array without adding field names or other fields.',
      ].join('\n');
      let rawAnswer: string;
      if (answers) {
        console.log(JSON.stringify({ id, goal }));
        const answer = await answers.next();
        if (answer.done) throw new Error('Codex answer stream closed before completing the task list');
        rawAnswer = answer.value;
      } else {
        const dataset = join(taskDirectory, 'xopc_input.jsonl');
        const response = join(taskDirectory, 'xopc_trace.json');
        await writeFile(dataset, JSON.stringify({ id: String(id), goal, startUrl: task.start_urls[0] }) + '\n', logFiles);
        try {
          await run(process.execPath, ['--import', 'tsx', 'scripts/evaluate-browser-e2e-llm.mts', '--model', model,
            '--trace-prefix', '--dataset', dataset, '--benchmark-origin', trace.origin.origin, '--output', response,
            '--concurrency', '1', '--budget-tier', 'standard', '--max-iterations', '25'],
          { cwd: repository, timeout: 360_000, env: { ...process.env, XOPC_LOG_CONSOLE: 'false' }, maxBuffer: 4 * 1024 * 1024 });
        } catch (error) {
          if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 1) throw error;
          // The browser harness exits nonzero when no heuristic grade is available. The official scorer owns the result.
        }
        const xopc = z.object({ modelRef: z.literal(model), tasks: z.tuple([z.object({ id: z.literal(String(id)),
          toolCalls: z.number(), modelTurns: z.number().optional(), totalTokens: z.number(), durationMs: z.number(),
          finalAnswer: z.string().optional(), summary: z.string(),
        })]) })
          .parse(JSON.parse(await readFile(response, 'utf8')));
        const [result] = xopc.tasks;
        usage = { toolCalls: result.toolCalls, modelTurns: result.modelTurns, totalTokens: result.totalTokens, durationMs: result.durationMs };
        rawAnswer = result.finalAnswer ?? result.summary;
      }
      const har = trace.archive();
      const networkEntries = har.log.entries.length;
      await writeFile(join(taskDirectory, 'network.har'), JSON.stringify(har), logFiles);
      const parsed = AgentResponse.safeParse(JSON.parse(rawAnswer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')));
      if (!parsed.success || !har.log.entries.some(entry => entry.request.method === 'GET' && entry.response.status === 200
        && entry.response.content.mimeType.includes('text/html'))) throw new Error('Missing a valid answer or a completed fixture page load');
      await writeFile(join(taskDirectory, 'agent_response.json'), JSON.stringify(parsed.data), logFiles);
      const evaluation = await official(['eval-tasks', '--task-ids', String(id), '--config', config, '--output-dir', directory]);
      await writeFile(join(taskDirectory, 'evaluator.log'), evaluation.stdout + evaluation.stderr, logFiles);
      const result = EvalResult.parse(JSON.parse(await readFile(join(taskDirectory, 'eval_result.json'), 'utf8')));
      if (result.task_id !== id) throw new Error(`Evaluator returned a different task ID for ${id}`);
      rows.push({ id, usage, status: result.status, score: result.score, networkEntries, durationMs: Math.round(performance.now() - started) });
    } catch (error) {
      rows.push({ id, usage, status: 'error', score: null, networkEntries: trace.archive().log.entries.length, durationMs: Math.round(performance.now() - started) });
      console.error(`Task ${id} could not be graded: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await trace.close();
      await writeTextAtomic(reportPath, report(), { mode: 0o600 });
    }
    console.log(JSON.stringify(rows.at(-1)));
  }
} finally {
  lines?.close();
}
if (rows.some(row => row.status !== 'success' || row.score !== 1)) process.exitCode = 1;
