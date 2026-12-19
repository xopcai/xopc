import { resolve } from 'node:path';

import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import { queryCodeIntelligence, type CodeIntelligenceRequest, type CodeIntelligenceResult } from '../coding/code-intelligence/index.js';
import { evaluateFilePolicy } from '../sandbox/exec-policy.js';

const CodeIntelligenceSchema = Type.Object({
  action: Type.Union([
    Type.Literal('symbols'),
    Type.Literal('definition'),
    Type.Literal('references'),
    Type.Literal('hover'),
    Type.Literal('diagnostics'),
  ], {
    description: 'symbols (file outline or workspace search), definition, references, hover (type/docs), or diagnostics (fast file-level or project errors).',
  }),
  path: Type.Optional(Type.String({ description: 'Workspace-relative file path.' })),
  paths: Type.Optional(Type.Array(Type.String(), { description: 'Multiple workspace-relative file paths for incremental diagnostics.' })),
  line: Type.Optional(Type.Number({ description: '1-based line number.' })),
  column: Type.Optional(Type.Number({ description: '1-based column number (optional when symbol is provided).' })),
  symbol: Type.Optional(Type.String({ description: 'Symbol name to search or locate in path.' })),
  project: Type.Optional(Type.String({ description: 'Optional tsconfig path relative to workspace.' })),
  limit: Type.Optional(Type.Number({ description: 'Max results (default 80, max 200).' })),
});

function formatIntelligenceText(result: CodeIntelligenceResult): string {
  const header = `[${result.engine}] ${result.action}`;
  const note = result.note ? `\nNote: ${result.note}` : '';
  const trunc = result.truncated ? '\n[results truncated; narrow query or raise limit]' : '';

  if (result.action === 'symbols') {
    const items = result.symbols ?? [];
    if (items.length === 0) return `${header}: no symbols found.${note}`;
    const lines = items.map(s => {
      const range = s.endLine && s.endLine > s.line ? `${s.line}-${s.endLine}` : `${s.line}`;
      const owner = s.container ? ` (${s.container})` : '';
      return `- ${s.kind} \`${s.name}\`${owner} — ${s.path}:${range}`;
    });
    return `${header} (${items.length}):\n${lines.join('\n')}${note}${trunc}`;
  }

  if (result.action === 'definition' || result.action === 'references') {
    const locs = result.locations ?? [];
    if (locs.length === 0) return `${header}: no locations found.${note}`;
    const lines = locs.map(l => {
      const tag = l.isDefinition ? ' [def]' : l.isWriteAccess ? ' [write]' : '';
      const preview = l.preview ? `  \`${l.preview}\`` : '';
      return `- ${l.path}:${l.line}:${l.column}${tag}${preview}`;
    });
    return `${header} (${locs.length}):\n${lines.join('\n')}${note}${trunc}`;
  }

  if (result.action === 'hover') {
    if (!result.hover) return `${header}: no hover info at this position.${note}`;
    const docs = result.hover.documentation ? `\n\n${result.hover.documentation}` : '';
    return `${header} (${result.hover.path}:${result.hover.line}:${result.hover.column}):\n\`\`\`\n${result.hover.signature}\n\`\`\`${docs}${note}`;
  }

  const diags = result.diagnostics ?? [];
  if (diags.length === 0) return `${header}: 0 errors.${note}`;
  const lines = diags.map(d => `- ${d.file}:${d.line}:${d.column} [${d.code}] ${d.message}`);
  return `${header} (${diags.length} error${diags.length === 1 ? '' : 's'}):\n${lines.join('\n')}${note}${trunc}`;
}

export function createCodeIntelligenceTool(workspace: string): AgentTool {
  return {
    name: 'code_intelligence',
    label: '🧭 Code Intelligence',
    description:
      'Semantic code navigation and fast diagnostics via persistent TypeScript LanguageService, installed LSP servers (pyright/gopls/rust-analyzer), or structural outline fallback. Prefer this over blind grep for symbols, go-to-definition, find-references, type hover, and incremental file diagnostics.',
    parameters: CodeIntelligenceSchema,
    supportsParallel: true,
    idempotent: true,

    async execute(
      _toolCallId: string,
      params: CodeIntelligenceRequest,
    ): Promise<AgentToolResult<CodeIntelligenceResult & { status: string }>> {
      const checkReadable = (relPath: string) => {
        const policy = evaluateFilePolicy({
          operation: 'read',
          workspaceRoot: workspace,
          path: resolve(workspace, relPath),
        });
        if (!policy.allowed) {
          throw new Error(policy.reason ?? `Access denied: ${relPath}`);
        }
      };

      if (params.path) checkReadable(params.path);
      if (params.paths) {
        for (const p of params.paths) checkReadable(p);
      }

      const result = await queryCodeIntelligence(workspace, params);
      const isAllowedResultPath = (relPath: string): boolean => {
        if (!params.path?.includes('node_modules') && /(?:^|\/)node_modules\//.test(relPath)) return false;
        return evaluateFilePolicy({
          operation: 'read',
          workspaceRoot: workspace,
          path: resolve(workspace, relPath),
        }).allowed;
      };
      const filtered: CodeIntelligenceResult = {
        ...result,
        ...(result.symbols ? { symbols: result.symbols.filter(s => isAllowedResultPath(s.path)) } : {}),
        ...(result.locations ? { locations: result.locations.filter(l => isAllowedResultPath(l.path)) } : {}),
      };
      return {
        content: [{ type: 'text', text: formatIntelligenceText(filtered) }],
        details: { ...filtered, status: 'success' },
      };
    },
  } as AgentTool;
}
