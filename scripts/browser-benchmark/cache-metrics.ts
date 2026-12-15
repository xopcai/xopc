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
