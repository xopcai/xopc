import { getCloudCellOAuthTokenRecord } from './cloud-cell-model-auth.js';
import { isCloudCellMode } from '../security/cloud-edge-assertion.js';

let inflightCatalogWarm: Promise<void> | null = null;
let capabilitySetupRunner: (() => Promise<boolean>) | null = null;
let inflightCapabilitySetup: Promise<void> | null = null;
let capabilitiesConfigured = false;

/**
 * Registers the Gateway-owned capability auto-setup callback invoked once in
 * Hosted Cloud Cell mode after the `xopc-cloud` catalog becomes ready.
 */
export function registerCloudCellCapabilitySetupRunner(runner: (() => Promise<boolean>) | null): void {
  capabilitySetupRunner = runner;
  capabilitiesConfigured = false;
  inflightCapabilitySetup = null;
}

export async function ensureCloudCellCapabilitiesConfigured(): Promise<void> {
  if (!isCloudCellMode()) return;
  if (capabilitiesConfigured || !capabilitySetupRunner) return;
  if (inflightCapabilitySetup) {
    await inflightCapabilitySetup;
    return;
  }
  const runner = capabilitySetupRunner;
  inflightCapabilitySetup = runner()
    .then((configured) => {
      if (configured) capabilitiesConfigured = true;
    })
    .catch(() => undefined)
    .finally(() => {
      inflightCapabilitySetup = null;
    });
  await inflightCapabilitySetup;
}

/**
 * Triggers a singleflight `xopc-cloud` model catalog refresh once the Cell receives
 * its first edge-injected tenant token so `xopc-cloud/auto`, web search, image
 * generation, and voice capabilities are immediately callable with zero setup.
 */
export async function ensureCloudCellCatalogWarm(): Promise<void> {
  if (!isCloudCellMode()) return;
  if (!getCloudCellOAuthTokenRecord()) return;
  if (inflightCatalogWarm) {
    await inflightCatalogWarm;
    await ensureCloudCellCapabilitiesConfigured();
    return;
  }

  inflightCatalogWarm = (async () => {
    const { getXopcCloudCatalogCoordinator } = await import('../../providers/xopc-cloud-catalog-coordinator.js');
    const coordinator = getXopcCloudCatalogCoordinator();
    const snap = coordinator.snapshot();
    if (snap.state === 'ready' && snap.modelCount > 0) {
      return;
    }
    await coordinator.ensure({ reason: 'oauth', network: 'if-empty', timeoutMs: 10_000 }).catch(() => undefined);
  })().finally(() => {
    inflightCatalogWarm = null;
  });

  await inflightCatalogWarm;

  const { getXopcCloudCatalogCoordinator } = await import('../../providers/xopc-cloud-catalog-coordinator.js');
  const after = getXopcCloudCatalogCoordinator().snapshot();
  if (after.state === 'ready' && after.modelCount > 0) {
    await ensureCloudCellCapabilitiesConfigured();
  }
}

export function resetCloudCellCatalogWarmForTests(): void {
  inflightCatalogWarm = null;
  registerCloudCellCapabilitySetupRunner(null);
}
