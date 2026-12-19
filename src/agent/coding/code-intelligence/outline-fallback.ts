import { readFile } from 'node:fs/promises';
import { extname, relative, resolve } from 'node:path';

import type { CodeSymbol } from './types.js';

interface PatternRule {
  kind: string;
  regex: RegExp;
}

const TS_JS_RULES: readonly PatternRule[] = [
  { kind: 'class', regex: /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'interface', regex: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'type', regex: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<|=)/ },
  { kind: 'enum', regex: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'function', regex: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'const', regex: /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/ },
];

const PYTHON_RULES: readonly PatternRule[] = [
  { kind: 'class', regex: /^\s*class\s+([A-Za-z_]\w*)/ },
  { kind: 'function', regex: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ },
];

const GO_RULES: readonly PatternRule[] = [
  { kind: 'type', regex: /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/ },
  { kind: 'type', regex: /^type\s+([A-Za-z_]\w*)\b/ },
  { kind: 'method', regex: /^func\s+\([^)]+\)\s+([A-Za-z_]\w*)\s*\(/ },
  { kind: 'function', regex: /^func\s+([A-Za-z_]\w*)\s*(?:\[|\()/ },
];

const RUST_RULES: readonly PatternRule[] = [
  { kind: 'struct', regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/ },
  { kind: 'enum', regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/ },
  { kind: 'trait', regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)/ },
  { kind: 'impl', regex: /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+([A-Za-z_][\w:<>,\s]*?)\s*\{/ },
  { kind: 'function', regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/ },
  { kind: 'mod', regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/ },
];

const JVM_SWIFT_RULES: readonly PatternRule[] = [
  { kind: 'class', regex: /^\s*(?:(?:public|private|protected|internal|open|final|abstract|sealed|data)\s+)*(?:class|actor|struct|protocol|interface|enum|object)\s+([A-Za-z_]\w*)/ },
  { kind: 'function', regex: /^\s*(?:(?:public|private|protected|internal|open|override|static|suspend|final|mutating)\s+)*(?:func|fun)\s+([A-Za-z_]\w*)/ },
];

function selectRules(ext: string): readonly PatternRule[] {
  switch (ext) {
    case '.ts':
    case '.tsx':
    case '.mts':
    case '.cts':
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return TS_JS_RULES;
    case '.py':
    case '.pyi':
      return PYTHON_RULES;
    case '.go':
      return GO_RULES;
    case '.rs':
      return RUST_RULES;
    case '.swift':
    case '.kt':
    case '.kts':
    case '.java':
      return JVM_SWIFT_RULES;
    default:
      return [...TS_JS_RULES, ...PYTHON_RULES, ...GO_RULES, ...RUST_RULES];
  }
}

export function extractOutlineSymbolsFromText(
  text: string,
  displayPath: string,
  limit = 100,
): CodeSymbol[] {
  const rules = selectRules(extname(displayPath).toLowerCase());
  const lines = text.split(/\r?\n/);
  const symbols: CodeSymbol[] = [];
  for (let idx = 0; idx < lines.length && symbols.length < limit; idx += 1) {
    const rawLine = lines[idx]!;
    for (const rule of rules) {
      const match = rule.regex.exec(rawLine);
      if (!match?.[1]) continue;
      const name = match[1].trim();
      symbols.push({
        name,
        kind: rule.kind,
        path: displayPath,
        line: idx + 1,
        column: rawLine.indexOf(name) + 1,
        detail: rawLine.trim().slice(0, 140),
      });
      break;
    }
  }
  return symbols;
}

export async function extractOutlineSymbolsForFile(
  workspace: string,
  filePath: string,
  limit = 100,
): Promise<CodeSymbol[]> {
  const absolute = resolve(workspace, filePath);
  const displayPath = relative(workspace, absolute);
  const content = await readFile(absolute, 'utf8');
  return extractOutlineSymbolsFromText(content, displayPath, limit);
}

/**
 * Locate a 1-based (line, column) position in file text when a caller provides
 * a `symbol` name (optionally anchored near `line`) or omits `column`.
 */
export function resolvePositionInText(
  text: string,
  options: { line?: number; column?: number; symbol?: string },
): { line: number; column: number } | undefined {
  const lines = text.split(/\r?\n/);
  if (options.line !== undefined) {
    const lineIdx = Math.max(0, Math.min(lines.length - 1, options.line - 1));
    const lineText = lines[lineIdx] ?? '';
    if (options.column !== undefined && options.column >= 1) {
      return { line: lineIdx + 1, column: options.column };
    }
    if (options.symbol) {
      const exactIdx = findIdentifierIndex(lineText, options.symbol);
      if (exactIdx >= 0) return { line: lineIdx + 1, column: exactIdx + 1 };
    }
    const firstWord = /\S/.exec(lineText);
    return { line: lineIdx + 1, column: firstWord ? firstWord.index + 1 : 1 };
  }
  if (options.symbol) {
    for (let i = 0; i < lines.length; i += 1) {
      const col = findIdentifierIndex(lines[i]!, options.symbol);
      if (col >= 0) return { line: i + 1, column: col + 1 };
    }
  }
  return undefined;
}

function findIdentifierIndex(line: string, symbol: string): number {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordMatch = new RegExp(`\\b${escaped}\\b`).exec(line);
  if (wordMatch) return wordMatch.index;
  return line.indexOf(symbol);
}
