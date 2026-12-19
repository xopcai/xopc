export type CodeIntelligenceAction =
  | 'symbols'
  | 'definition'
  | 'references'
  | 'hover'
  | 'diagnostics';

export interface CodeSymbol {
  name: string;
  kind: string;
  path: string;
  line: number;
  endLine?: number;
  column?: number;
  container?: string;
  detail?: string;
}

export interface CodeLocation {
  path: string;
  line: number;
  column: number;
  endLine?: number;
  preview?: string;
  isDefinition?: boolean;
  isWriteAccess?: boolean;
}

export interface CodeHover {
  path: string;
  line: number;
  column: number;
  signature: string;
  documentation?: string;
}

export interface CodeDiagnostic {
  file: string;
  line: number;
  column: number;
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface CodeIntelligenceRequest {
  action: CodeIntelligenceAction;
  /** File path relative to workspace (required for definition, hover; optional for symbols, references, diagnostics). */
  path?: string;
  /** Multiple relative file paths (for incremental diagnostics). */
  paths?: string[];
  /** 1-based line number (for definition, references, hover). */
  line?: number;
  /** 1-based column number (optional; auto-resolved from `symbol` or line content if omitted). */
  column?: number;
  /** Symbol name query (for workspace symbols, or to locate a symbol within `path` without manual column math). */
  symbol?: string;
  /** Optional tsconfig path relative to workspace (defaults to tsconfig.json). */
  project?: string;
  /** Maximum results to return. */
  limit?: number;
}

export interface CodeIntelligenceResult {
  engine: 'typescript' | 'lsp' | 'outline';
  action: CodeIntelligenceAction;
  symbols?: CodeSymbol[];
  locations?: CodeLocation[];
  hover?: CodeHover | null;
  diagnostics?: CodeDiagnostic[];
  truncated?: boolean;
  note?: string;
}
