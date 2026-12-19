import { existsSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

import { createLogger } from '../../../utils/logger.js';
import {
  clearLspIntelligenceSessions,
  detectLspServerForFile,
  runLspIntelligence,
} from './lsp-client.js';
import { extractOutlineSymbolsForFile } from './outline-fallback.js';
import {
  canUseTypeScriptEngine,
  clearTypeScriptIntelligenceCache,
  isTypeScriptFamilyFile,
  runTypeScriptIntelligence,
} from './ts-engine.js';
import type {
  CodeDiagnostic,
  CodeIntelligenceRequest,
  CodeIntelligenceResult,
} from './types.js';

const log = createLogger('CodeIntelligence');

function assertInsideWorkspace(workspace: string, filePath: string): string {
  const abs = resolve(workspace, filePath);
  const rel = relative(workspace, abs);
  if (rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error(`Path must be inside workspace: ${filePath}`);
  }
  return abs;
}

export async function queryCodeIntelligence(
  workspace: string,
  request: CodeIntelligenceRequest,
  options: { timeoutMs?: number } = {},
): Promise<CodeIntelligenceResult> {
  if (request.path) assertInsideWorkspace(workspace, request.path);
  if (request.paths) {
    for (const p of request.paths) assertInsideWorkspace(workspace, p);
  }
  const targetPath = request.path ?? request.paths?.[0];

  // 1. Prefer persistent TypeScript LanguageService for TS/JS files or TS workspaces.
  if (canUseTypeScriptEngine(workspace, targetPath)) {
    const tsResult = runTypeScriptIntelligence(workspace, request);
    if (tsResult) return tsResult;
  }

  // 2. Try installed stdio LSP server for Python / Go / Rust files.
  if (targetPath && detectLspServerForFile(targetPath)) {
    try {
      const lspResult = await runLspIntelligence(workspace, request, options.timeoutMs);
      if (lspResult) return lspResult;
    } catch (error) {
      log.warn({ err: error, targetPath, action: request.action }, 'LSP intelligence query failed; falling back');
    }
  }

  // 3. Zero-dependency structural outline fallback for `symbols`.
  if (request.action === 'symbols' && request.path) {
    const symbols = await extractOutlineSymbolsForFile(workspace, request.path, request.limit ?? 100);
    return {
      engine: 'outline',
      action: 'symbols',
      symbols,
      note: 'Structural outline fallback (no active TypeScript/LSP server for this file).',
    };
  }

  throw new Error(
    `No code intelligence engine available for action "${request.action}"${targetPath ? ` on ${targetPath}` : ''}. `
    + 'TypeScript/JavaScript projects are supported automatically; for Python/Go/Rust, install pyright-langserver/gopls/rust-analyzer.',
  );
}

/**
 * Fast, bounded post-edit incremental diagnostics for modified source files.
 * Never throws or blocks an edit; returns an empty list when no engine applies or timeout expires.
 */
export async function collectIncrementalDiagnostics(
  workspace: string,
  modifiedPaths: readonly string[],
  options: { timeoutMs?: number; maxDiagnostics?: number } = {},
): Promise<{ engine?: 'typescript' | 'lsp'; diagnostics: CodeDiagnostic[]; truncated: boolean }> {
  const timeoutMs = options.timeoutMs ?? 1800;
  const maxDiagnostics = options.maxDiagnostics ?? 12;
  const existing = modifiedPaths
    .map(p => {
      try {
        const abs = assertInsideWorkspace(workspace, p);
        return existsSync(abs) ? relative(workspace, abs) : undefined;
      } catch {
        return undefined;
      }
    })
    .filter((p): p is string => Boolean(p));

  if (existing.length === 0) {
    return { diagnostics: [], truncated: false };
  }

  const tsPaths = existing.filter(isTypeScriptFamilyFile);
  if (tsPaths.length > 0 && canUseTypeScriptEngine(workspace, tsPaths[0])) {
    try {
      // Only run inline diagnostics if a tsconfig/jsconfig exists so standalone scratch files don't emit false module errors.
      if (existsSync(resolve(workspace, 'tsconfig.json')) || existsSync(resolve(workspace, 'jsconfig.json'))) {
        const res = runTypeScriptIntelligence(workspace, {
          action: 'diagnostics',
          paths: tsPaths,
          limit: maxDiagnostics,
        });
        if (res) {
          return {
            engine: 'typescript',
            diagnostics: res.diagnostics ?? [],
            truncated: Boolean(res.truncated),
          };
        }
      }
    } catch (error) {
      log.debug({ err: error, tsPaths }, 'Inline TS post-edit diagnostics skipped');
    }
  }

  const lspPaths = existing.filter(p => !isTypeScriptFamilyFile(p) && detectLspServerForFile(p));
  if (lspPaths.length > 0) {
    try {
      const result = await Promise.race([
        runLspIntelligence(workspace, {
          action: 'diagnostics',
          paths: lspPaths,
          limit: maxDiagnostics,
        }, timeoutMs),
        new Promise<undefined>(r => setTimeout(() => r(undefined), timeoutMs)),
      ]);
      if (result) {
        return {
          engine: 'lsp',
          diagnostics: result.diagnostics ?? [],
          truncated: Boolean(result.truncated),
        };
      }
    } catch (error) {
      log.debug({ err: error, lspPaths }, 'Inline LSP post-edit diagnostics skipped');
    }
  }

  return { diagnostics: [], truncated: false };
}

export function clearCodeIntelligenceCaches(): void {
  clearTypeScriptIntelligenceCache();
  clearLspIntelligenceSessions();
}
