import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import {
  applyWorktreeDelivery,
  discardWorktreeDelivery,
  inspectWorktreeDelivery,
} from '../coding/worktree-delivery.js';
import { collectPostEditFeedback } from './post-edit-diagnostics.js';

const WorktreeDeliverySchema = Type.Object({
  action: Type.Union([
    Type.Literal('inspect'),
    Type.Literal('apply'),
    Type.Literal('discard'),
  ], {
    description: 'inspect (review complete diff + test integrity), apply (conflict-check, auto-checkpoint parent, apply changes, optionally clean up worktree), or discard (delete worktree without applying).',
  }),
  environmentId: Type.String({ description: 'Managed worktree environmentId returned by delegate_subagent(mode="implement").' }),
  cleanup: Type.Optional(Type.Boolean({ description: 'When action="apply", remove the temporary worktree after applying (default true).' })),
});

export function createWorktreeDeliveryTool(
  workspace: string,
  options?: { isWorkspaceTrusted?: (path: string) => boolean | null | undefined },
): AgentTool {
  return {
    name: 'worktree_delivery',
    label: '🌿 Worktree Delivery',
    description:
      'Review, safely integrate, or discard changes from an isolated worktree created by delegate_subagent(mode="implement"). Automatically checks patch conflicts, creates a rollback checkpoint before applying, checks test integrity, and cleans up the worktree.',
    parameters: WorktreeDeliverySchema,
    supportsParallel: false,
    idempotent: false,
    requiresExclusiveWorkspaceLock: true,
    finalGuardRelevant: true,

    async execute(
      _toolCallId: string,
      params: { action: 'inspect' | 'apply' | 'discard'; environmentId: string; cleanup?: boolean },
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (params.action === 'inspect') {
        const res = await inspectWorktreeDelivery(workspace, params.environmentId);
        const integrity = res.testIntegrity.suspicious ? `\n\n${res.testIntegrity.summary}` : '';
        const text = res.changedFiles.length === 0
          ? `Worktree ${res.environmentId} has no changes against base ${res.baseSha.slice(0, 12)}.`
          : [
              `Worktree ${res.environmentId} (${res.changedFiles.length} changed file${res.changedFiles.length === 1 ? '' : 's'} vs ${res.baseSha.slice(0, 12)}):`,
              res.changedFiles.map(f => `- ${f}`).join('\n'),
              '',
              res.diff,
              res.truncated ? '[diff truncated]' : '',
            ].filter(Boolean).join('\n') + integrity;
        return {
          content: [{ type: 'text', text }],
          details: { status: 'success', action: 'inspect', ...res },
        };
      }

      if (params.action === 'discard') {
        const res = await discardWorktreeDelivery(workspace, params.environmentId);
        return {
          content: [{ type: 'text', text: `Discarded worktree ${res.environmentId}.` }],
          details: { status: 'success', action: 'discard', ...res },
        };
      }

      const res = await applyWorktreeDelivery(workspace, params.environmentId, {
        cleanup: params.cleanup ?? true,
      });
      if (res.conflictDetail) {
        return {
          content: [{
            type: 'text',
            text: `Cannot apply worktree ${res.environmentId} cleanly (parent workspace unchanged):\n${res.conflictDetail}\nInspect the diff with worktree_delivery(action="inspect") or resolve manually.`,
          }],
          details: { status: 'failed', action: 'apply', ...res },
        };
      }
      if (!res.applied) {
        return {
          content: [{
            type: 'text',
            text: `Worktree ${res.environmentId} had no changes to apply.${res.cleanedUp ? ' Worktree cleaned up.' : ''}`,
          }],
          details: { status: 'success', action: 'apply', ...res },
        };
      }

      const postEdit = await collectPostEditFeedback(workspace, res.changedFiles, {
        trust: { isWorkspaceTrusted: options?.isWorkspaceTrusted },
      });
      const integrity = res.testIntegrity.suspicious ? `\n\n${res.testIntegrity.summary}` : '';
      const text = [
        `Applied ${res.changedFiles.length} file(s) from worktree ${res.environmentId}: ${res.changedFiles.join(', ')}.`,
        res.safetyCheckpoint ? `Safety checkpoint saved as ${res.safetyCheckpoint.id} (use workspace_checkpoint restore to undo).` : '',
        res.cleanedUp ? 'Temporary worktree removed.' : 'Temporary worktree retained.',
        'Run verification in the parent workspace before claiming completion.',
      ].filter(Boolean).join(' ') + postEdit.text + integrity;

      return {
        content: [{ type: 'text', text }],
        details: {
          status: 'success',
          action: 'apply',
          ...res,
          ...(postEdit.diagnostics.length > 0 ? { postEditDiagnostics: postEdit.diagnostics } : {}),
        },
      };
    },
  } as AgentTool;
}
