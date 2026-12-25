import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { DesktopCapabilityStore } from '../device-capability-store.js';

it('publishes a new revision for removed tools while retaining valid grants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-grants-'));
  try {
    const path = join(dir, 'grants.json');
    await writeFile(path, JSON.stringify({ revision: 7, allowed: ['desktop.file.pick', 'desktop.retired'] }));
    const store = new DesktopCapabilityStore(path);
    const publish = vi.fn(async () => {});
    await store.update(names => [...names], publish);
    expect(publish).toHaveBeenCalledWith({ revision: 8, allowed: ['desktop.file.pick'] });
    await store.update(names => [...names, 'desktop.file.save'], publish);
    expect(await store.snapshot()).toEqual({ revision: 9, allowed: ['desktop.file.pick', 'desktop.file.save'] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
