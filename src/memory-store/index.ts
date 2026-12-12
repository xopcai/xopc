import { resolveMemoryDir } from '../config/paths.js';
import { MemoryFileStore } from './file-store.js';

export * from './types.js';
export * from './markdown-parser.js';
export * from './index-store.js';
export { MemoryFileStore } from './file-store.js';
export { exportLegacyDbToMarkdownFiles } from './migrate-from-db.js';
export { extractMarkdownMemoryFromTranscript, applyQuickProfileCorrection } from './background-extractor.js';
export { runDreamingConsolidation, type DreamingConsolidationResult } from './dreaming.js';

let singleton: { rootDir: string; store: MemoryFileStore } | undefined;

export function getMemoryFileStore(overrideRootDir?: string): MemoryFileStore {
  const rootDir = overrideRootDir ?? resolveMemoryDir();
  if (!singleton || singleton.rootDir !== rootDir) {
    singleton?.store.stopWatcher();
    singleton = { rootDir, store: new MemoryFileStore(rootDir) };
  }
  return singleton.store;
}

export function resetMemoryFileStoreForTest(): void {
  singleton?.store.stopWatcher();
  singleton = undefined;
}
