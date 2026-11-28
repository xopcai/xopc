import { AsyncLocalStorage } from 'node:async_hooks';

import type { ResolveSkillSourcesOptions } from './skill-sources.js';
import type {
  SkillDiagnostic,
  SkillOriginId,
  SkillSourceDescriptor,
  SkillsConfig,
} from './types.js';

export interface VirtualSkillDocument {
  filePath: string;
  rawContent: string;
  source: SkillSourceDescriptor;
  rootDir?: string;
  alias?: string;
}

export interface VirtualSkillsPayload {
  documents: VirtualSkillDocument[];
  skillsConfig?: SkillsConfig;
  diagnostics?: SkillDiagnostic[];
}

export interface CognitiveSkillStore {
  /**
   * Return virtual skill documents when running in a diskless Cloud Brain runtime,
   * or `undefined` to use standard filesystem skill discovery.
   */
  loadVirtualSkills(options: ResolveSkillSourcesOptions): VirtualSkillsPayload | undefined;
}

export class FileSystemCognitiveSkillStore implements CognitiveSkillStore {
  loadVirtualSkills(_options: ResolveSkillSourcesOptions): undefined {
    return undefined;
  }
}

export interface InMemorySkillInput {
  name: string;
  rawContent: string;
  scope?: SkillSourceDescriptor['scope'];
  originId?: SkillOriginId;
  priority?: number;
  category?: string;
}

/**
 * Diskless skill catalog store for multi-tenant Cloud Brain workers and isolated tests (ADR 0004 Invariant 1).
 */
export class InMemoryCognitiveSkillStore implements CognitiveSkillStore {
  private readonly documents: VirtualSkillDocument[] = [];
  private readonly skillsConfig: SkillsConfig;

  constructor(inputs: readonly InMemorySkillInput[] = [], skillsConfig: SkillsConfig = {}) {
    this.skillsConfig = skillsConfig;
    for (const item of inputs) {
      this.addSkill(item);
    }
  }

  addSkill(input: InMemorySkillInput): void {
    const scope = input.scope ?? 'global';
    const originId: SkillOriginId = input.originId ?? 'xopc-global';
    const priority = input.priority ?? 400;
    const rootDir = `cognitive://skills/${originId}`;
    const relDir = input.category ? `${input.category}/${input.name}` : input.name;
    const filePath = `${rootDir}/${relDir}/SKILL.md`;
    this.documents.push({
      filePath,
      rawContent: input.rawContent,
      rootDir,
      source: {
        id: originId,
        rootDir,
        priority,
        scope,
        managed: true,
        writable: false,
      },
    });
  }

  loadVirtualSkills(_options: ResolveSkillSourcesOptions): VirtualSkillsPayload {
    return {
      documents: [...this.documents],
      skillsConfig: this.skillsConfig,
    };
  }
}

const defaultFsSkillStore = new FileSystemCognitiveSkillStore();
let activeDefaultSkillStore: CognitiveSkillStore = defaultFsSkillStore;
const scopedSkillStore = new AsyncLocalStorage<CognitiveSkillStore>();

export function getCognitiveSkillStore(): CognitiveSkillStore {
  return scopedSkillStore.getStore() ?? activeDefaultSkillStore;
}

export function setDefaultCognitiveSkillStore(store: CognitiveSkillStore): void {
  activeDefaultSkillStore = store;
}

export function resetDefaultCognitiveSkillStore(): void {
  activeDefaultSkillStore = defaultFsSkillStore;
}

export function runWithCognitiveSkillStore<T>(
  store: CognitiveSkillStore,
  fn: () => T,
): T {
  return scopedSkillStore.run(store, fn);
}
