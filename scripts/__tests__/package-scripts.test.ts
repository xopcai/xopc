import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, it } from 'vitest';

it('keeps local script entry points, test filters and pilot drivers on disk', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  const missing: string[] = [];
  for (const [name, command] of Object.entries(scripts)) {
    for (const step of command.split('&&')) {
      const cwd = step.match(/\bpnpm -C (\S+)/)?.[1] ?? '.';
      for (const [, file] of step.matchAll(/(?:^|\s)((?:\.\/)?[\w.-]+\/[\w./-]+\.(?:[cm]?[tj]sx?|sh|py))(?=\s|$)/g)) {
        if (!file.startsWith('./node_modules/') && !existsSync(resolve(cwd, file))) missing.push(name + ' ' + file);
      }
    }
  }
  const plan = JSON.parse(readFileSync('evals/control/plans/stage-one-pilot.json', 'utf8'));
  for (const job of plan.jobs) {
    for (const arg of job.args) {
      if (/^(scripts|evals)\/.*\.[cm]?[tj]s$/.test(arg) && !existsSync(arg)) missing.push(job.id + ' ' + arg);
    }
  }
  expect(missing).toEqual([]);
});
