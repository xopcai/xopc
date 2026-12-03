import type { AgentDefaults, AgentEntry } from '../agent-config/index.js';
import type { BindingRule } from '../routing/binding-schema.js';

export type AgentProvisioningState = 'pending' | 'ready' | 'error';

export type AgentSourceKind = 'authored' | 'starter' | 'store';

export interface AgentStoreSourceMetadata {
  sourceKind: AgentSourceKind;
  storePackageName?: string;
  storeVersion?: string;
  storeSourceHash?: string;
  storeManifestJson?: string;
  customized: boolean;
}

export interface StoredAgent extends AgentEntry {
  revision: number;
  provisioningState: AgentProvisioningState;
  provisioningError?: string;
  sourceKind: AgentSourceKind;
  storePackageName?: string;
  storeVersion?: string;
  storeSourceHash?: string;
  storeManifestJson?: string;
  customized: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

/** Strip SQLite catalog/store metadata columns so strict `AgentEntrySchema` parsing succeeds. */
export function toAgentEntry(stored: StoredAgent): AgentEntry {
  const {
    revision: _revision,
    provisioningState: _state,
    provisioningError: _error,
    sourceKind: _sourceKind,
    storePackageName: _storePkg,
    storeVersion: _storeVer,
    storeSourceHash: _storeHash,
    storeManifestJson: _storeManifest,
    customized: _customized,
    createdAt: _created,
    updatedAt: _updated,
    deletedAt: _deleted,
    ...entry
  } = stored;
  return entry;
}

export interface AgentCatalogSnapshot {
  revision: number;
  defaultAgentId: string;
  defaults: AgentDefaults;
  agents: AgentEntry[];
  bindings: BindingRule[];
  surfaceDefaults: Record<string, string>;
}

export interface AgentCatalogSettings {
  defaultAgentId: string;
  defaults: AgentDefaults;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

