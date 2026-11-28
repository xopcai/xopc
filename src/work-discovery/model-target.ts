import { resolveModelRouteForRole } from '../config/agent-model-intents.js';
import { getAgentDefaultModelRef, type Config } from '../config/schema.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';

/**
 * Resolves the model reference for background work/source understanding.
 * Uses the unified `understanding` role (`@understanding -> background -> chat`)
 * when the catalog database is open, falling back to `getAgentDefaultModelRef()`
 * in isolated unit tests or uninitialized environments.
 */
export function resolveWorkDiscoveryModelRef(
  config?: Config,
  agentId?: string,
): string | undefined {
  if (isXopcDatabaseOpen()) {
    try {
      const primary = resolveModelRouteForRole(config, agentId, 'understanding').primary;
      if (primary) return primary;
    } catch {
      // Fall through to static config default when catalog tables are not initialized.
    }
  }
  return getAgentDefaultModelRef();
}
