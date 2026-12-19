import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import {
  createWorkspaceCheckpoint,
  diffWorkspaceCheckpoint,
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
} from '../coding/workspace-checkpoint.js';

const WorkspaceCheckpointSchema = Type.Object({
  action: Type.Union([
    Type.Literal('create'),
    Type.Literal('list'),
    Type.Literal('diff'),
    Type.Literal('restore'),
  ], {
    description: 'create (save clean snapshot before risky edits), list, diff (compare checkpoint to current workspace), or restore (rollback; auto-creates a safety pre-restore checkpoint).',
  }),
  label: Type.Optional(Type.String({ description: 'Short human label when creating a checkpoint.' })),
  checkpointId: Type.Optional(Type.String({ description: 'Checkpoint ID (required for diff and restore).' })),
});

export function createWorkspaceCheckpointTool(workspace: string): AgentTool {
  return {
    name: 'workspace_checkpoint',
    label: '🔖 Workspace Checkpoint',
    description:
      'Create, list, diff, or restore lightweight workspace checkpoints without touching Git history, HEAD, or git stash. Use before risky multi-file refactors so failed experiments can be rolled back cleanly.',
    parameters: WorkspaceCheckpointSchema,
    supportsParallel: false,
    idempotent: false,
    requiresExclusiveWorkspaceLock: true,

    async execute(
      _toolCallId: string,
      params: { action: 'create' | 'list' | 'diff' | 'restore'; label?: string; checkpointId?: string },
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      if (params.action === 'create') {
        const record = await createWorkspaceCheckpoint(workspace, params.label ?? 'manual');
        return {
          content: [{
            type: 'text',
            text: `Created checkpoint ${record.id} ("${record.label}", ${record.fileCount} files, ${record.kind}${record.treeSha ? ` ${record.treeSha.slice(0, 12)}` : ''}).`,
          }],
          details: { status: 'success', action: 'create', checkpoint: record },
        };
      }

      if (params.action === 'list') {
        const checkpoints = await listWorkspaceCheckpoints(workspace);
        if (checkpoints.length === 0) {
          return {
            content: [{ type: 'text', text: 'No checkpoints recorded for this workspace.' }],
            details: { status: 'success', action: 'list', checkpoints: [] },
          };
        }
        const lines = checkpoints.map(cp =>
          `- ${cp.id} "${cp.label}" (${cp.fileCount} files, ${new Date(cp.createdAt).toISOString()})`,
        );
        return {
          content: [{ type: 'text', text: `Checkpoints (${checkpoints.length}):\n${lines.join('\n')}` }],
          details: { status: 'success', action: 'list', checkpoints },
        };
      }

      if (!params.checkpointId?.trim()) {
        throw new Error(`workspace_checkpoint(action="${params.action}") requires checkpointId.`);
      }

      if (params.action === 'diff') {
        const { checkpoint, diff, truncated } = await diffWorkspaceCheckpoint(workspace, params.checkpointId);
        return {
          content: [{
            type: 'text',
            text: diff
              ? `Diff from ${checkpoint.id} ("${checkpoint.label}") to current workspace:\n${diff}${truncated ? '\n[diff truncated]' : ''}`
              : `Workspace is identical to checkpoint ${checkpoint.id} ("${checkpoint.label}").`,
          }],
          details: { status: 'success', action: 'diff', checkpoint, truncated },
        };
      }

      const { restored, safetyCheckpoint, removedFiles } = await restoreWorkspaceCheckpoint(
        workspace,
        params.checkpointId,
      );
      const removedNote = removedFiles.length > 0
        ? ` Removed ${removedFiles.length} post-checkpoint file(s).`
        : '';
      return {
        content: [{
          type: 'text',
          text: `Restored workspace to checkpoint ${restored.id} ("${restored.label}").${removedNote} Safety checkpoint saved as ${safetyCheckpoint.id}.`,
        }],
        details: {
          status: 'success',
          action: 'restore',
          restored,
          safetyCheckpoint,
          removedFiles,
        },
      };
    },
  } as AgentTool;
}
