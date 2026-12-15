import { describe, expect, it } from 'vitest';

import { buildLocalE2ETasks, startLocalBenchmarkServer } from '../browser-benchmark/local-apps.js';
import { buildTransferTasks } from '../browser-benchmark/transfer.js';

describe('isolated browser transfer suite', () => {
  it('serves independent origins and grades ordered evidence and state changes', async () => {
    const server = await startLocalBenchmarkServer();
    try {
      const local = buildLocalE2ETasks(server);
      const tasks = buildTransferTasks(server, local);
      expect(new Set(tasks.map(t => t.id)).size).toBe(6);
      expect(tasks.some(task => task.followUp)).toBe(true);
      expect(local.some(task => task.id.startsWith('transfer_'))).toBe(false);

      const [dispatch, inspection, shift] = tasks;
      const manifest = await (await fetch(dispatch!.startUrl!)).text();
      const directory = /href="([^"]+)"/.exec(manifest)![1]!;
      expect(new URL(directory).origin).not.toBe(new URL(dispatch!.startUrl!).origin);
      expect(await (await fetch(directory)).text()).toContain('gate G59');
      const log = await (await fetch(inspection!.startUrl!)).text();
      const codes = await Promise.all([...log.matchAll(/href="([^"]+)"/g)].map(async match => {
        const html = await (await fetch(new URL(match[1]!, inspection!.startUrl!))).text();
        return /Release code (\w+)/.exec(html)![1]!;
      }));
      const grade = async (summary: string) => (await inspection!.grade!({ summary, stopReason: 'completed', trajectory: [] })).passed;
      expect(codes).toHaveLength(5);
      expect(await grade(codes.join('\n'))).toBe(true);
      expect(await grade(codes.toReversed().join(' '))).toBe(false);
      expect(await grade(codes.slice(1).join(' '))).toBe(false);
      expect(await (await fetch(shift!.startUrl!)).text()).toContain('Next shift');
      expect((await shift!.grade!({ summary: 'Marin Marin', stopReason: 'completed', trajectory: [] })).passed).toBe(false);
    } finally {
      await server.close();
    }
  });
});
