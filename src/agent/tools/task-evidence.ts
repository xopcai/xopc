import type { AgentTool } from '@earendil-works/pi-agent-core';
import { hasTaskEvidenceContent, isTaskEvidenceTool } from '../../tasks/task-evidence-tools.js';

/** Expose host-verified toolCallId and artifact receipts cleanly without bloating worker context. */
export function withTaskEvidenceIdentity<T extends AgentTool>(tool: T): T {
  if (!isTaskEvidenceTool(tool.name)) return tool;
  return { ...tool, execute: async (...args: Parameters<T['execute']>) => {
    const result = await tool.execute(args[0], args[1], args[2], args[3]);
    if (!hasTaskEvidenceContent(tool.name, result.details as Parameters<typeof hasTaskEvidenceContent>[1])) return result;
    if (tool.name === 'task_collaboration' && !(result.details as { taskSourceRead?: unknown })?.taskSourceRead) return result;
    const artifacts = (result.details as { artifacts?: Array<{ artifactId: string; title: string; availability: string }> })?.artifacts;
    const receipt = artifacts ? [{
      type: 'text' as const,
      text: JSON.stringify({
        publishedArtifacts: artifacts.map(({ artifactId, title, availability }) => ({ artifactId, title, availability })),
      }),
    }] : [];
    return {
      ...result,
      content: [...result.content, ...receipt, { type: 'text' as const, text: `Task source toolCallId: ${args[0]}` }],
    };
  } } as T;
}
