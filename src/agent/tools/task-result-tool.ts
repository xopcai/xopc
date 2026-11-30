import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from '@sinclair/typebox';

import { submitTaskResearchResult, type TaskResearchSubmission } from '../../tasks/task-research-result.js';

const id = Type.String({ minLength: 1, maxLength: 120 });
const schema = Type.Object({
  followUp: Type.Optional(Type.Union([
    Type.Object({ state: Type.Literal('next_step'), nextStep: Type.String({ minLength: 1, maxLength: 1000 }), reason: Type.String({ minLength: 1, maxLength: 1000 }) }, { additionalProperties: false }),
    Type.Object({ state: Type.Literal('waiting'), waitingFor: Type.String({ minLength: 1, maxLength: 1000 }), nextStep: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })) }, { additionalProperties: false }),
    Type.Object({ state: Type.Literal('review_goal'), reason: Type.String({ minLength: 1, maxLength: 1000 }) }, { additionalProperties: false }),
  ], { description: 'For continuing-goal steps only: propose next_step, report waitingFor input, or request review_goal.' })),
  finalText: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 16_000,
    description: 'User-facing chat summary/deliverable. Keep to 1–2 concise sentences (50–100 Chinese chars) stating only the core conclusion and any material limitation when delivering alongside report/document artifacts; expand only for text-only answers or explicit full-text requests.',
  })),
  finalArtifactIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
    maxItems: 50,
    uniqueItems: true,
    description: 'Artifact IDs from publish_artifacts / image_generate to deliver ([] selects text-only; omit to auto-select latest published deliverables).',
  })),
  replacementArtifactIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 50, uniqueItems: true })),
  mode: Type.Optional(Type.Union([Type.Literal('replace'), Type.Literal('amend')])),
  retireClaimIds: Type.Optional(Type.Array(id, { maxItems: 40 })),
  sources: Type.Optional(Type.Array(Type.Object({
    id,
    toolCallId: Type.Optional(Type.String()),
    excerpt: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
    excerptRange: Type.Optional(Type.Object({ start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }) }, { additionalProperties: false })),
    url: Type.Optional(Type.String()),
  }, {
    additionalProperties: false,
    oneOf: [
      { required: ['excerpt'], not: { required: ['excerptRange'] } },
      { required: ['toolCallId', 'excerptRange'], not: { required: ['excerpt'] } },
    ],
  }), { maxItems: 40 })),
  claims: Type.Optional(Type.Array(Type.Object({
    id,
    statement: Type.String({ minLength: 1, maxLength: 2000 }),
    kind: Type.Union([Type.Literal('fact'), Type.Literal('inference'), Type.Literal('recommendation')]),
    sourceIds: Type.Array(id, { minItems: 1, maxItems: 8 }),
  }, { additionalProperties: false }), { maxItems: 40 })),
}, { additionalProperties: false });

export function createTaskResultTool(getConversationId: () => string | undefined): AgentTool {
  return {
    name: 'publish_task_result',
    label: 'Publish task result',
    parameters: schema,
    description: 'Finalize a Task deliverable selection or submit explicit research claims for criterion verification. The host automatically captures tool provenance from successful reads. Supply finalArtifactIds to pick exact published deliverables ([] for text-only), finalText when a chat answer is the deliverable, followUp for continuing-goal steps, and optional sources/claims only when explicit per-criterion claim auditing is needed.',
    supportsParallel: false,
    mutationScope: 'none',
    idempotent: false,
    async execute(toolCallId: string, input: TaskResearchSubmission, signal?: AbortSignal) {
      const conversationId = getConversationId();
      if (!conversationId) throw new Error('Task conversation is required');
      const research = await submitTaskResearchResult(conversationId, toolCallId, input, signal);
      const readyForCompletion = research.checks.length > 0
        && research.checks.every(check => check.status === 'passed')
        && (research.instructionChecks ?? []).every(check => check.status === 'passed')
        && research.claims.every(claim => claim.support === 'supported');
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            saved: true,
            readyForCompletion,
            ...(readyForCompletion ? {} : {
              nextAction: 'Address any failed or unverified criteria before finishing, or report remaining material limitations honestly.',
            }),
            review: research.review,
            finalArtifactIds: research.finalArtifactIds,
            claims: research.claims,
            checks: research.checks,
            instructionChecks: research.instructionChecks,
          }),
        }],
        details: { research },
      };
    },
  } as AgentTool;
}
