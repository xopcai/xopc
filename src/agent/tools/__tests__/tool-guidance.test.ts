import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, it } from 'vitest';

it('keeps retired tool instructions out of built-in skills and prompts', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const files = [
    'src/assistant/prompts.ts', 'src/gateway/agent-builtin-tools.ts', 'src/agent/tools/task-collaboration-tool.ts',
    'src/agent/tools/delegate-tool.ts', 'src/agent/tools/request-secret-tool.ts', 'src/storage/sqlite/secret-request-repository.ts',
  ];
  for (const dir of ['skills', 'src/agent/prompt']) {
    for (const file of readdirSync(join(root, dir), { recursive: true })) {
      if (/\.(md|ts)$/.test(file) && !file.includes('__tests__')) files.push(join(dir, file));
    }
  }
  const retired = /\b(?:browser_use|tool_manual|session_recall|web_extract|read_media|media_read|data_batch|managed_job|publish_task_result|read_task_result|section evidence)\b/;
  for (const file of files) expect(readFileSync(join(root, file), 'utf8'), file).not.toMatch(retired);
});
