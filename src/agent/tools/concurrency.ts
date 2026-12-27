import { AsyncLocalStorage } from 'node:async_hooks';

import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getToolMetadata, type XopcToolMetadata } from './metadata.js';

export type ToolLockMode = 'none' | 'exclusive';

export function resolveToolLockMode(tool: AgentTool<any, any>, params?: unknown): ToolLockMode {
  const customResolver = (tool as XopcToolMetadata).resolveLockMode;
  if (typeof customResolver === 'function' && params !== undefined) {
    return customResolver(params);
  }
  const meta = getToolMetadata(tool);
  if (meta.supportsParallel && !meta.mutatesWorkspace && meta.mutationScope === 'none') {
    return 'none';
  }
  const explicitLock = (tool as XopcToolMetadata).requiresExclusiveWorkspaceLock;
  if (explicitLock === false && meta.mutationScope === 'external') {
    return 'none';
  }
  return 'exclusive';
}

export class ToolConcurrencyController {
  private tail: Promise<void> = Promise.resolve();
  private readonly current = new AsyncLocalStorage<{ active: boolean; nested?: ToolConcurrencyController }>();

  run<T>(mode: ToolLockMode, fn: () => Promise<T>): Promise<T> {
    if (mode === 'none') {
      return fn();
    }
    const lease = this.current.getStore();
    if (lease?.active) {
      // A delegated tool can retain the parent's protection wrapper. Serialize nested calls
      // within the held lease so the parent can await them without blocking unrelated callers.
      lease.nested ??= new ToolConcurrencyController();
      return lease.nested.run(mode, fn);
    }
    return this.runExclusive(fn);
  }

  private async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    const lease = { active: true };
    try {
      return await this.current.run(lease, fn);
    } finally {
      lease.active = false;
      release();
    }
  }
}
