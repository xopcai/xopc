import { relative, resolve, sep } from 'node:path';
import { access } from 'node:fs/promises';

import { Type } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { createExecCommandTool, type CreateExecCommandToolOptions } from './exec-command.js';
import { queryCodeIntelligence } from '../coding/code-intelligence/index.js';
import { readWorkspaceRevision } from '../coding/workspace-revision.js';

export interface LanguageDiagnostic { file: string; line: number; column: number; code: string; message: string }
export function parseTypeScriptDiagnostics(output: string): LanguageDiagnostic[] {
  return [...output.matchAll(/^(.+)\((\d+),(\d+)\): error (TS\d+): (.+)$/gm)].slice(0, 200).map(match => ({
    file: match[1]!, line: Number(match[2]), column: Number(match[3]), code: match[4]!, message: match[5]!,
  }));
}
function quote(value: string): string {
  if (process.platform === 'win32') {
    if (/[%!"\r\n]/.test(value)) throw new Error('Unsupported character in diagnostic path');
    return `"${value}"`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function createLanguageDiagnosticsTool(workspace: string, options?: CreateExecCommandToolOptions): AgentTool {
  const exec = createExecCommandTool(workspace, { ...options, yieldOnSteer: false });
  return {
    name: 'language_diagnostics', label: 'TypeScript diagnostics',
    description: 'Run TypeScript diagnostics without emitting code. Pass `paths` for fast incremental file-level checks via the persistent LanguageService, or omit `paths` for a full repository `tsc --noEmit` check.',
    parameters: Type.Object({
      project: Type.Optional(Type.String({ description: 'tsconfig path relative to the workspace; defaults to tsconfig.json' })),
      paths: Type.Optional(Type.Array(Type.String(), { description: 'Optional workspace-relative file paths for fast incremental file-level diagnostics.' })),
    }),
    supportsParallel: false, idempotent: false,
    async execute(id, input: { project?: string; paths?: string[] }, signal, onUpdate) {
      const project = resolve(workspace, input.project ?? 'tsconfig.json');
      const projectRelative = relative(workspace, project);
      if (projectRelative === '..' || projectRelative.startsWith(`..${sep}`)) throw new Error('Project must be inside the workspace');
      await access(project);
      const isolated = options?.getCommandIsolation?.()?.mode === 'docker';

      if (input.paths?.length && !isolated) {
        const startedAt = Date.now();
        const startRevision = await readWorkspaceRevision(workspace);
        const res = await queryCodeIntelligence(workspace, {
          action: 'diagnostics',
          paths: input.paths,
          project: input.project,
          limit: 200,
        });
        const endRevision = await readWorkspaceRevision(workspace);
        const diagnostics: LanguageDiagnostic[] = (res.diagnostics ?? []).map(d => ({
          file: d.file, line: d.line, column: d.column, code: d.code, message: d.message,
        }));
        const exitCode = diagnostics.length === 0 ? 0 : 1;
        const summary = diagnostics.length === 0
          ? `Incremental TypeScript diagnostics passed (0 errors across ${input.paths.length} file${input.paths.length === 1 ? '' : 's'}).`
          : diagnostics.map(d => `${d.file}(${d.line},${d.column}): error ${d.code}: ${d.message}`).join('\n');
        return {
          content: [{ type: 'text', text: summary }],
          details: {
            status: exitCode === 0 ? 'success' : 'failed',
            exitCode,
            command: `language_diagnostics(${input.paths.join(',')})`,
            durationMs: Date.now() - startedAt,
            startRevision,
            endRevision,
            diagnosticEngine: 'typescript',
            incremental: true,
            diagnostics,
          },
        };
      }

      let compiler: string;
      try { compiler = resolve(workspace, 'node_modules/typescript/lib/tsc.js'); await access(compiler); }
      catch { throw new Error('This workspace has no installed TypeScript compiler. Install its declared dependencies first.'); }
      const compilerPath = isolated ? relative(workspace, compiler).split(sep).join('/') : compiler;
      if (isolated && compilerPath.startsWith('../')) throw new Error('Container diagnostics require TypeScript installed inside the workspace.');
      const result = await exec.execute(id, {
        cmd: `${quote(isolated ? 'node' : process.execPath)} ${quote(compilerPath)} --project ${quote(projectRelative)} --noEmit --pretty false`,
        timeoutMs: 120_000,
      }, signal, onUpdate);
      return { ...result, details: { ...result.details, diagnosticEngine: 'typescript',
        diagnostics: parseTypeScriptDiagnostics(String(result.details.aggregatedOutput ?? '')) } };
    },
  } as AgentTool;
}
