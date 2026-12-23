import { ensureStarterAgentsInitialized } from '../../agent/starter-agents.js';
import { AgentCatalogRepository } from '../repository.js';
import { AgentCatalogService } from '../service.js';
import { requireXopcDatabase } from '../../storage/sqlite/connection.js';

/** Initialize current application state without importing retired configuration. */
export function bootstrapApplicationStateSync(): void {
  requireXopcDatabase();
  new AgentCatalogRepository().ensureInitialized();
  ensureStarterAgentsInitialized();
  new AgentCatalogService().resumePendingProvisioningSync();
}
