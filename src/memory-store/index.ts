export * from './types.js';
export {
  inferMemorySensitivity,
  redactSensitiveMemoryText,
  type MemorySensitivity,
} from './sensitivity.js';
export * from './markdown-parser.js';
export * from './index-store.js';
export { MemoryFileStore, getMemoryFileStore, resetMemoryFileStoreForTest } from './file-store.js';
export { extractMarkdownMemoryFromTranscript, applyQuickProfileCorrection } from './background-extractor.js';
export {
  runDreamingConsolidation,
  type DreamingConsolidationResult,
  type DreamingMode,
  type DreamingReorgStats,
} from './dreaming.js';
export {
  MEMORY_SIDECAR_CUSTOM_TYPE,
  DEFAULT_SIDECAR_FIRST_REQUEST_WAIT_MS,
  DEFAULT_SIDECAR_TTL_MS,
  MemorySidecarCache,
  snapshotMemoryDocHashes,
  verifyRecallItemsFreshness,
  areDocHashesFresh,
  type SidecarVerifiedBundle,
} from './sidecar-cache.js';
