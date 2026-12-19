export {
  clearCodeIntelligenceCaches,
  collectIncrementalDiagnostics,
  queryCodeIntelligence,
} from './service.js';
export {
  extractOutlineSymbolsForFile,
  extractOutlineSymbolsFromText,
  resolvePositionInText,
} from './outline-fallback.js';
export {
  canUseTypeScriptEngine,
  clearTypeScriptIntelligenceCache,
  isTypeScriptFamilyFile,
  runTypeScriptIntelligence,
} from './ts-engine.js';
export {
  clearLspIntelligenceSessions,
  detectLspServerForFile,
  runLspIntelligence,
} from './lsp-client.js';
export type {
  CodeDiagnostic,
  CodeHover,
  CodeIntelligenceAction,
  CodeIntelligenceRequest,
  CodeIntelligenceResult,
  CodeLocation,
  CodeSymbol,
} from './types.js';
