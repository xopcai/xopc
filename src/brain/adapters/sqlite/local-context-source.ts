import { RepositoryInstructions } from '../../../agent/coding/repository-instructions.js';
import { readWorkspaceRevision } from '../../../agent/coding/workspace-revision.js';
import type { ScopedInstructionReader, WorkspaceContextSource } from '../../context-source.js';

export function createLocalFsWorkspaceContextSource(): WorkspaceContextSource {
  return {
    openInstructions(
      workspaceDir: string,
      options?: { isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined },
    ): Promise<ScopedInstructionReader> {
      return RepositoryInstructions.open(workspaceDir, {
        isWorkspaceTrusted: options?.isWorkspaceTrusted,
      });
    },
    readWorkspaceRevision(workspaceDir: string): Promise<string | undefined> {
      return readWorkspaceRevision(workspaceDir);
    },
  };
}
