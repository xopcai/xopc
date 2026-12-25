import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  DEFAULT_AGENTS_FILENAME,
  DEFAULT_SOUL_FILENAME,
  DEFAULT_TOOLS_FILENAME,
  REQUIRED_AGENT_PROFILE_MARKDOWN_FILE_SET,
  stripFrontMatter,
} from '../context/workspace.js';
import type { BootstrapFileName, WorkspaceBootstrapFile } from './types.js';

export const PROFILE_LOAD_ORDER: readonly BootstrapFileName[] = [
  DEFAULT_AGENTS_FILENAME,
  DEFAULT_SOUL_FILENAME,
  DEFAULT_TOOLS_FILENAME,
];

export interface CognitiveProfileStore {
  loadProfileFiles(params: { profileDir: string; agentId?: string }): WorkspaceBootstrapFile[];
}

function readLocalProfileFile(filePath: string): string | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    return stripFrontMatter(readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export class FileSystemCognitiveProfileStore implements CognitiveProfileStore {
  loadProfileFiles(params: { profileDir: string; agentId?: string }): WorkspaceBootstrapFile[] {
    const resolvedDir = resolve(params.profileDir);
    const result: WorkspaceBootstrapFile[] = [];

    for (const name of PROFILE_LOAD_ORDER) {
      const filePath = join(resolvedDir, name);
      const content = readLocalProfileFile(filePath);
      if (content !== null) {
        result.push({ name, path: filePath, content, missing: false });
      } else if (REQUIRED_AGENT_PROFILE_MARKDOWN_FILE_SET.has(name)) {
        result.push({ name, path: filePath, missing: true });
      }
    }

    return result;
  }
}

export type InMemoryProfileRecord = Partial<Record<BootstrapFileName, string>>;

/**
 * Diskless cognitive asset store for cloud Brain workers and isolated tests (ADR 0004 Invariant 1).
 */
export class InMemoryCognitiveProfileStore implements CognitiveProfileStore {
  private readonly byKey = new Map<string, InMemoryProfileRecord>();

  constructor(initial?: Record<string, InMemoryProfileRecord>) {
    if (initial) {
      for (const [key, record] of Object.entries(initial)) {
        this.byKey.set(key, { ...record });
      }
    }
  }

  setProfile(key: string, files: InMemoryProfileRecord): void {
    this.byKey.set(key, { ...files });
  }

  loadProfileFiles(params: { profileDir: string; agentId?: string }): WorkspaceBootstrapFile[] {
    const record = (params.agentId ? this.byKey.get(params.agentId) : undefined)
      ?? this.byKey.get(params.profileDir)
      ?? this.byKey.get('default')
      ?? {};
    const virtualDir = params.profileDir || `cognitive://${params.agentId ?? 'default'}`;
    const result: WorkspaceBootstrapFile[] = [];

    for (const name of PROFILE_LOAD_ORDER) {
      const virtualPath = `${virtualDir.replace(/\/+$/, '')}/${name}`;
      const raw = record[name];
      if (typeof raw === 'string') {
        result.push({
          name,
          path: virtualPath,
          content: stripFrontMatter(raw),
          missing: false,
        });
      } else if (REQUIRED_AGENT_PROFILE_MARKDOWN_FILE_SET.has(name)) {
        result.push({ name, path: virtualPath, missing: true });
      }
    }

    return result;
  }
}

const defaultFsStore = new FileSystemCognitiveProfileStore();
let activeDefaultStore: CognitiveProfileStore = defaultFsStore;
const scopedStore = new AsyncLocalStorage<CognitiveProfileStore>();

export function getCognitiveProfileStore(): CognitiveProfileStore {
  return scopedStore.getStore() ?? activeDefaultStore;
}

export function setDefaultCognitiveProfileStore(store: CognitiveProfileStore): void {
  activeDefaultStore = store;
}

export function resetDefaultCognitiveProfileStore(): void {
  activeDefaultStore = defaultFsStore;
}

export function runWithCognitiveProfileStore<T>(
  store: CognitiveProfileStore,
  fn: () => T,
): T {
  return scopedStore.run(store, fn);
}
