import { getCognitiveProfileStore } from './profile-store.js';
import type { WorkspaceBootstrapFile } from './types.js';

export {
  FileSystemCognitiveProfileStore,
  InMemoryCognitiveProfileStore,
  PROFILE_LOAD_ORDER,
  getCognitiveProfileStore,
  resetDefaultCognitiveProfileStore,
  runWithCognitiveProfileStore,
  setDefaultCognitiveProfileStore,
  type CognitiveProfileStore,
  type InMemoryProfileRecord,
} from './profile-store.js';

/**
 * Load bootstrap profile Markdown through the configured CognitiveProfileStore.
 * Required files emit missing markers; optional files are omitted when absent.
 */
export function loadProfileBootstrapFiles(
  profileDir: string,
  agentId?: string,
): WorkspaceBootstrapFile[] {
  return getCognitiveProfileStore().loadProfileFiles({ profileDir, agentId });
}
