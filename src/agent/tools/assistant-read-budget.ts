import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

export const DEFAULT_ASSISTANT_DIRECT_READ_BUDGET = 3;

export const ASSISTANT_FOREGROUND_READ_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'list_dir',
  'find',
  'grep',
  'web_search',
  'web_fetch',
  'memory_search',
  'memory_read',
  'product_search',
  'session_search',
]);

const MAX_TRACKED_RUNS = 64;

function appendBudgetNudge(
  result: AgentToolResult<any>,
  count: number,
  budget: number,
): AgentToolResult<any> {
  const hint =
    `[Foreground budget hint: ${count} direct read/search calls used in this turn (recommended direct limit: ${budget}). `
    + 'If this requires deeper multi-step investigation, edits, commands, or a report/artifact, delegate now via `delegate_task(command="submit")` '
    + 'or parallel `delegate_subagent` calls instead of continuing foreground probing; completed checks are passed automatically.]';
  return {
    ...result,
    content: [
      ...(Array.isArray(result.content) ? result.content : []),
      { type: 'text', text: hint },
    ],
  };
}

/**
 * Adds a non-blocking per-run nudge to Ada's foreground read/search tools once a turn
 * exceeds `maxDirectReads`, steering multi-step investigation toward delegation without
 * breaking quick single-step local lookups.
 */
export function withAssistantReadBudgetNudge(
  tools: AgentTool<any, any>[],
  options: {
    getRunId: () => string | undefined;
    maxDirectReads?: number;
  },
): AgentTool<any, any>[] {
  const limit = Math.max(1, Math.floor(options.maxDirectReads ?? DEFAULT_ASSISTANT_DIRECT_READ_BUDGET));
  const countsByRun = new Map<string, number>();

  const nextCount = (runId: string): number => {
    const count = (countsByRun.get(runId) ?? 0) + 1;
    countsByRun.set(runId, count);
    if (countsByRun.size > MAX_TRACKED_RUNS) {
      const oldest = countsByRun.keys().next().value;
      if (oldest !== undefined) countsByRun.delete(oldest);
    }
    return count;
  };

  return tools.map((tool) => {
    if (!ASSISTANT_FOREGROUND_READ_TOOLS.has(tool.name.trim().toLowerCase())) {
      return tool;
    }
    return {
      ...tool,
      async execute(toolCallId, params, signal, onUpdate) {
        const result = await tool.execute(toolCallId, params, signal, onUpdate);
        const runId = options.getRunId();
        if (!runId) return result;
        const count = nextCount(runId);
        return count > limit ? appendBudgetNudge(result, count, limit) : result;
      },
    };
  });
}
