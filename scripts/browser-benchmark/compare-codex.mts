import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { z } from 'zod';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import { buildLocalE2ETasks, startLocalBenchmarkServer } from './local-apps.js';

// These fixtures corroborate the answer with server-side changes made by the browser.
const taskIds = ['e2e_webarena_shop_cart', 'e2e_webarena_issue_close', 'e2e_workarena_iframe_ticket'] as const;
const Result = z.object({
  id: z.enum(taskIds),
  summary: z.string().max(4000),
}).strict();

const destination = process.argv[2];
if (!destination) throw new Error('Usage: node --import tsx scripts/browser-benchmark/compare-codex.mts <output.json>');
const output = resolve(destination);
await mkdir(dirname(output), { recursive: true });
const server = await startLocalBenchmarkServer();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

try {
  const tasks = buildLocalE2ETasks(server).filter(task => taskIds.some(id => task.id === id));
  const results = new Map<string, { id: string; passed: boolean; reason: string; summary: string }>();
  const report = () => JSON.stringify({
    suite: 'xopc-local-browser-state',
    surface: 'codex-computer-use',
    plannedTaskIds: taskIds,
    completed: results.size,
    passed: [...results.values()].filter(result => result.passed).length,
    tasks: [...results.values()],
  }, null, 2) + '\n';
  await writeFile(output, report(), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(tasks.map(({ id, goal }) => ({ id, goal }))));

  // The tasks mutate separate fixtures. Each task is graded exactly once against its browser-owned state.
  for await (const line of lines) {
    const input = Result.parse(JSON.parse(line));
    if (results.has(input.id)) throw new Error(`Duplicate result for ${input.id}`);
    const task = tasks.find(task => task.id === input.id);
    if (!task?.grade) throw new Error(`Missing local oracle for ${input.id}`);
    const grade = task.grade({ summary: input.summary, stopReason: 'completed', trajectory: [] });
    const result = { ...input, passed: grade.passed, reason: grade.reason };
    results.set(input.id, result);
    await writeTextAtomic(output, report(), { mode: 0o600 });
    console.log(JSON.stringify(result));
    if (results.size === taskIds.length) break;
  }
  if (results.size !== taskIds.length || [...results.values()].some(result => !result.passed)) process.exitCode = 1;
} finally {
  lines.close();
  await server.close();
}
