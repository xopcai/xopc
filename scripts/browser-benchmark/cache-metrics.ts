import type { ChildModelTiming } from '../../src/agent/child-agent-factory.js';

function tokenCount(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

/** Weight by prompt tokens. Keep missing counters out of both sides of the ratio. */
export function summarizePromptCache(requests: readonly ChildModelTiming[]) {
  let reported = 0;
  let inputTokens = 0;
  let cacheRead = 0;
  let writeReports = 0;
  let cacheWrite = 0;
  for (const request of requests) {
    if (tokenCount(request.cacheWrite)) {
      cacheWrite += request.cacheWrite;
      writeReports++;
    }
    if (!tokenCount(request.inputTokens) || !tokenCount(request.cacheRead)
      || request.cacheRead > request.inputTokens) continue;
    reported++;
    inputTokens += request.inputTokens;
    cacheRead += request.cacheRead;
  }
  return {
    requests: requests.length, reported, writeReports,
    cacheWrite: writeReports ? cacheWrite : null,
    inputTokens: reported ? inputTokens : null,
    cacheRead: reported ? cacheRead : null,
    nonCachedInputTokens: reported ? inputTokens - cacheRead : null,
    hitRate: inputTokens ? cacheRead / inputTokens : null,
  };
}

export function summarizeBrowserCache(tasks: readonly { modelTimings?: ChildModelTiming[] }[]) {
  const timed = tasks.flatMap(task => task.modelTimings?.length ? [task.modelTimings] : []);
  return {
    tasks: tasks.length, trackedTasks: timed.length,
    all: summarizePromptCache(timed.flat()),
    first: summarizePromptCache(timed.map(requests => requests[0]!)),
    continuation: summarizePromptCache(timed.flatMap(requests => requests.slice(1))),
  };
}

/** Retries or missing usage callbacks can break positional alignment. Exclude the entire task in that case. */
export function summarizeRequestDiffs(tasks: readonly {
  modelTimings?: ChildModelTiming[];
  requestDiffs?: import('./request-prefix.js').RequestDiff[];
}[]) {
  const groups = new Map<string, ChildModelTiming[]>();
  let captured = 0;
  let paired = 0;
  let routingKeyChanges = 0;
  for (const { requestDiffs: diffs, modelTimings } of tasks) {
    if (!diffs?.length) continue;
    captured += diffs.length;
    routingKeyChanges += diffs.filter(d => d.routingKeyChanged).length;
    if (diffs.length !== modelTimings?.length) continue;
    paired += modelTimings.length;
    for (const [index, diff] of diffs.entries()) {
      const label = diff.routingKeyChanged ? 'routing_key' : diff.folded ? 'folded_tool' : diff.firstChange;
      const group = groups.get(label) ?? [];
      group.push(modelTimings[index]!);
      groups.set(label, group);
    }
  }
  return { captured, paired, routingKeyChanges,
    byFirstChange: Object.fromEntries([...groups].map(([key, timings]) => [key, summarizePromptCache(timings)])) };
}
