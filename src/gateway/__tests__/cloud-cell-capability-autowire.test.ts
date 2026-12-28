import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const coordinatorState = {
  state: 'idle' as 'idle' | 'ready',
  modelCount: 0,
  ensureCalls: 0,
  onEnsure: () => {
    coordinatorState.state = 'ready';
    coordinatorState.modelCount = 6;
  },
};

vi.mock('../../providers/xopc-cloud-catalog-coordinator.js', () => ({
  getXopcCloudCatalogCoordinator: () => ({
    snapshot: () => ({
      state: coordinatorState.state,
      modelCount: coordinatorState.modelCount,
    }),
    ensure: async () => {
      coordinatorState.ensureCalls += 1;
      coordinatorState.onEnsure();
      return { state: coordinatorState.state, modelCount: coordinatorState.modelCount };
    },
  }),
}));

import {
  ensureCloudCellCatalogWarm,
  registerCloudCellCapabilitySetupRunner,
  resetCloudCellCatalogWarmForTests,
} from '../cloud-cell-catalog-warm.js';
import { __resetCloudCellModelAuthForTests, ingestCloudCellModelToken } from '../cloud-cell-model-auth.js';

describe('Cloud Cell capability auto-wiring', () => {
  const originalCloudCell = process.env.XOPC_CLOUD_CELL;

  beforeEach(() => {
    process.env.XOPC_CLOUD_CELL = 'true';
    coordinatorState.state = 'idle';
    coordinatorState.modelCount = 0;
    coordinatorState.ensureCalls = 0;
    coordinatorState.onEnsure = () => {
      coordinatorState.state = 'ready';
      coordinatorState.modelCount = 6;
    };
    __resetCloudCellModelAuthForTests();
    resetCloudCellCatalogWarmForTests();
  });

  afterEach(() => {
    __resetCloudCellModelAuthForTests();
    resetCloudCellCatalogWarmForTests();
    if (originalCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = originalCloudCell;
  });

  it('runs capability auto-setup once after catalog warm and coalesces concurrent callers', async () => {
    const setupRunner = vi.fn(async () => true);
    registerCloudCellCapabilitySetupRunner(setupRunner);
    ingestCloudCellModelToken('eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.sig', 'https://models.xopc.ai/v1');

    await Promise.all([ensureCloudCellCatalogWarm(), ensureCloudCellCatalogWarm()]);

    expect(coordinatorState.ensureCalls).toBe(1);
    expect(setupRunner).toHaveBeenCalledTimes(1);

    // Subsequent calls do not re-run setup once configured
    await ensureCloudCellCatalogWarm();
    expect(setupRunner).toHaveBeenCalledTimes(1);
  });

  it('still runs capability auto-setup when catalog was already hydrated from disk cache', async () => {
    coordinatorState.state = 'ready';
    coordinatorState.modelCount = 6;
    const setupRunner = vi.fn(async () => true);
    registerCloudCellCapabilitySetupRunner(setupRunner);
    ingestCloudCellModelToken('eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.sig', 'https://models.xopc.ai/v1');

    await ensureCloudCellCatalogWarm();

    expect(coordinatorState.ensureCalls).toBe(0);
    expect(setupRunner).toHaveBeenCalledTimes(1);
  });

  it('retries capability auto-setup on next warm if a previous attempt returned false', async () => {
    let attempt = 0;
    const setupRunner = vi.fn(async () => {
      attempt += 1;
      return attempt >= 2;
    });
    registerCloudCellCapabilitySetupRunner(setupRunner);
    ingestCloudCellModelToken('eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.sig', 'https://models.xopc.ai/v1');

    await ensureCloudCellCatalogWarm();
    expect(setupRunner).toHaveBeenCalledTimes(1);

    await ensureCloudCellCatalogWarm();
    expect(setupRunner).toHaveBeenCalledTimes(2);

    // Succeeding on attempt 2 locks it in
    await ensureCloudCellCatalogWarm();
    expect(setupRunner).toHaveBeenCalledTimes(2);
  });
});
