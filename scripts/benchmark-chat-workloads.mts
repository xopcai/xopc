import assert from 'node:assert/strict';
import { once } from 'node:events';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

import type { TranscriptStoredRow } from '../src/session/session-context-for-llm.js';

export const workload = process.argv.find(arg => arg.startsWith('--case='))?.slice(7) ?? 'standard';
assert(['standard', 'tools', 'markdown', 'mixed'].includes(workload), 'Unknown --case');
export const withTools = workload === 'tools' || workload === 'mixed';
export const withMarkdown = workload === 'markdown' || workload === 'mixed';
const workers = Number(process.argv.find(arg => arg.startsWith('--pressure='))?.slice(11) ?? 0);
assert(Number.isInteger(workers) && workers >= 0 && workers < availableParallelism(), 'Leave at least one CPU free');

export function benchmarkTail(index: number, last: number, timestamp: number): TranscriptStoredRow | undefined {
  if (withTools && index < last && index >= last - 40) {
    const step = Math.floor((index - last + 40) / 2);
    const id = 'bench-' + step;
    const name = ['read_file', 'exec_command', 'search_files', 'mcp__benchmark__sample'][step % 4]!;
    if ((last - index) % 2 === 0) {
      return { role: 'assistant', timestamp, content: [
        { type: 'thinking', thinking: 'Check the results for step ' + step },
        { type: 'toolCall', name, id, arguments: { path: 'src/module-' + step + '.ts', query: 'progress', offset: step } },
      ] } as TranscriptStoredRow;
    }
    return {
      role: 'toolResult', toolCallId: id, toolName: name, timestamp, isError: step === 7,
      content: [{ type: 'text', text: ('Result ' + step + ' | filename | status | duration\n').repeat(200) }],
      details: { exitCode: step === 7 ? 1 : 0 },
    };
  }
}

export function markdownAnswer(marker: string) {
  return Array.from({ length: 24 }, (_, i) => [
    '## Section ' + (i + 1),
    '**进度报告** ' + '这是本轮测试的结果。分析每个阶段的耗时，比较各批次的分布，验证实际完成情况。'.repeat(6),
    '- **Result** ' + i + '\n- Review `module_' + i + '` and the next step.',
    i % 3 === 0 ? '| phase | time |\n| --- | ---: |\n| parse | 10 |\n| layout | 12 |' : '',
    i % 3 === 1 ? '```ts\nconst phase = ' + i + ';\nconsole.log(phase);\n```' : '',
  ].filter(Boolean).join('\n\n')).join('\n\n') + '\n\n**' + marker + '**';
}

// Start after seeding the DB. A hard deadline also bounds CPU usage if Chrome stalls.
export async function applyPressure(pool: Worker[]) {
  for (let i = 0; i < workers; i++) {
    const worker = new Worker(`
      const { parentPort } = require('node:worker_threads');
      const stop = Date.now() + 90000;
      let value = 1;
      parentPort.postMessage('ready');
      while (Date.now() < stop) {
        for (let i = 0; i < 100000; i++) value = Math.imul(value, 1664525) + 1013904223;
      }
      parentPort.postMessage(value);
    `, { eval: true });
    pool.push(worker);
    await once(worker, 'message');
  }
  console.log('workload', { workload, workers, cpus: availableParallelism() });
}
