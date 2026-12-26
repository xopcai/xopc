/**
 * Minimal scoped workspace instruction reader consumed by embedded turn execution.
 * Structurally compatible with `RepositoryInstructions` while allowing diskless
 * Cloud Brain runtimes to serve cached summaries without touching `node:fs`.
 */
export interface ScopedInstructionReader {
  load(path: string, directory: boolean): Promise<string>;
  forTool(name: string, input: unknown): Promise<string>;
  acknowledge(): void;
}

export interface WorkspaceContextSource {
  openInstructions(
    workspaceDir: string,
    options?: {
      isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined;
    },
  ): Promise<ScopedInstructionReader>;
  readWorkspaceRevision?(workspaceDir: string): Promise<string | undefined>;
}

export interface DisklessWorkspaceContextOptions {
  /** Optional static or Endpoint-cached root instruction text (e.g. from <= 16 KiB workspace summary). */
  rootInstructions?: string;
  /** Optional static workspace revision token. */
  workspaceRevision?: string;
}

/**
 * Diskless workspace context source for Cloud Brain workers (ADR 0004 Invariant 1).
 * Never accesses the host filesystem or spawns git subprocesses during prompt assembly.
 */
export class DisklessWorkspaceContextSource implements WorkspaceContextSource {
  private readonly rootInstructions: string;
  private readonly workspaceRevision?: string;

  constructor(options: DisklessWorkspaceContextOptions = {}) {
    this.rootInstructions = options.rootInstructions?.trim() ?? '';
    this.workspaceRevision = options.workspaceRevision;
  }

  async openInstructions(): Promise<ScopedInstructionReader> {
    const rootText = this.rootInstructions;
    let deliveredRoot = false;
    return {
      async load(path: string, directory: boolean): Promise<string> {
        if (deliveredRoot || !rootText) return '';
        if (directory && (path === '.' || path === '' || path === '/')) {
          deliveredRoot = true;
          return rootText;
        }
        return '';
      },
      async forTool(): Promise<string> {
        return '';
      },
      acknowledge(): void {
        /* no-op for static cached summary */
      },
    };
  }

  async readWorkspaceRevision(): Promise<string | undefined> {
    return this.workspaceRevision;
  }
}
