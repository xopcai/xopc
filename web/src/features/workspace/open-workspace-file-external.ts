import type { WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { runFileShellAction } from '@/features/workspace/run-file-shell-action';
import {
  resolveFileReferenceAction,
  resolveWorkspaceFileReference,
  type WorkspaceEditorRequestOptions,
  type WorkspaceFileReference,
} from '@/features/workspace/workspace-api';

async function openResolvedReference(
  ref: WorkspaceFileReference,
  conversationId?: string,
) {
  const shell = window.electronAPI?.shell;
  if (!shell) return undefined;
  if (ref.fileId && shell.openFileResource) {
    return shell.openFileResource(ref.fileId);
  }
  if (ref.fileRefId && ref.capabilities.includes('openExternal') && shell.openPath) {
    const actionTarget = await resolveFileReferenceAction(ref.fileRefId, 'openExternal', {
      conversationId,
    });
    return shell.openPath(actionTarget.absolutePath);
  }
  if (ref.exists && ref.absolutePath && shell.openPath) {
    return shell.openPath(ref.absolutePath);
  }
  return undefined;
}

/** Resolve a markdown workspace file link and open it directly in the OS default application. */
export async function openWorkspaceFileInDefaultApp(
  target: WorkspaceFileLinkTarget,
  options: WorkspaceEditorRequestOptions & { fallbackErrorMessage: string },
): Promise<boolean> {
  const context: WorkspaceEditorRequestOptions = {
    projectId: options.projectId?.trim() || undefined,
    conversationId: options.conversationId?.trim() || undefined,
    taskRunId: options.taskRunId,
  };
  return runFileShellAction(async () => {
    let resolved = await resolveWorkspaceFileReference(target.path, context);
    if (
      (!resolved || !resolved.exists)
      && target.kind === 'workspace-relative'
      && !context.taskRunId
      && !context.projectId
      && context.conversationId
    ) {
      const fallback = await resolveWorkspaceFileReference(target.path);
      if (fallback?.exists) resolved = fallback;
    }
    if (!resolved || !resolved.exists) return undefined;
    return openResolvedReference(resolved, context.conversationId);
  }, options.fallbackErrorMessage);
}
