import { collectIncrementalDiagnostics, type CodeDiagnostic } from '../coding/code-intelligence/index.js';
import { runPostEditRepoHooks, type RepoHookExecutionResult, type RepoHooksTrustOptions } from '../coding/repo-hooks.js';

export interface PostEditDiagnosticsResult {
  engine?: 'typescript' | 'lsp';
  diagnostics: CodeDiagnostic[];
  hookResults: RepoHookExecutionResult[];
  truncated: boolean;
  text: string;
}

/**
 * Run fast, bounded incremental diagnostics and opt-in repo postEdit hooks (trusted workspaces only)
 * on modified files, formatting a concise inline block only when errors or hook failures occur.
 */
export async function collectPostEditFeedback(
  workspace: string,
  modifiedPaths: readonly string[],
  options: { timeoutMs?: number; maxDiagnostics?: number; trust?: RepoHooksTrustOptions } = {},
): Promise<PostEditDiagnosticsResult> {
  const [{ engine, diagnostics, truncated }, hookResults] = await Promise.all([
    collectIncrementalDiagnostics(workspace, modifiedPaths, options),
    runPostEditRepoHooks(workspace, modifiedPaths, options.trust),
  ]);

  const sections: string[] = [];
  if (diagnostics.length > 0) {
    const lines = diagnostics.map(d => `- ${d.file}:${d.line}:${d.column} [${d.code}] ${d.message}`);
    const tail = truncated ? '\n- (...more errors truncated; run language_diagnostics for full list)' : '';
    sections.push(`[Post-edit diagnostics (${engine ?? 'check'}, ${diagnostics.length} error${diagnostics.length === 1 ? '' : 's'})]\n${lines.join('\n')}${tail}`);
  }

  for (const hook of hookResults) {
    if (hook.ok) continue;
    const reason = hook.blockedReason
      ? `blocked (${hook.blockedReason})`
      : `exit ${hook.exitCode}${hook.output ? `\n${hook.output}` : ''}`;
    sections.push(`[Post-edit hook failed: ${hook.name}] ${reason}`);
  }

  return {
    engine,
    diagnostics,
    hookResults,
    truncated,
    text: sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '',
  };
}
