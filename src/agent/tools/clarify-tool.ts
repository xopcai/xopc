import type { ClarificationPresentation } from '@xopcai/gateway-contract';
import { clarifyToolInputV2Schema, normalizeClarificationQuestion } from '@xopcai/gateway-contract';
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

const ChoiceSchema = Type.Object({
  id: Type.String(),
  label: Type.String({ description: 'Short title (2–10 chars / 1–4 words).' }),
  description: Type.Optional(Type.String({ description: 'Optional 1-phrase nuance if ambiguous.' })),
}, { additionalProperties: false });

const QuestionSchema = Type.Object({
  id: Type.String(),
  header: Type.String({ description: '1–3 word topic header (2–6 Chinese chars).' }),
  question: Type.String({ description: 'One crisp sentence (<=35 Chinese chars / <=18 words); do not repeat choices.' }),
  type: Type.Union([Type.Literal('single_choice'), Type.Literal('multi_choice'), Type.Literal('text')]),
  choices: Type.Optional(Type.Array(ChoiceSchema, { minItems: 2, maxItems: 10, description: 'Required for single_choice/multi_choice (2–4 distinct options; never add "Other/Custom").' })),
  recommendedChoiceId: Type.Optional(Type.String()),
  recommendedChoiceIds: Type.Optional(Type.Array(Type.String(), { minItems: 1, maxItems: 10 })),
}, { additionalProperties: false });

const ClarifySchema = Type.Object({
  schemaVersion: Type.Optional(Type.Literal(2)),
  questions: Type.Optional(Type.Array(QuestionSchema, {
    minItems: 1,
    maxItems: 3,
    description: 'Preferred: 1–3 independent blocking decisions answered together (set schemaVersion=2). Never use for approvals.',
  })),
  question: Type.Optional(Type.String({ description: 'Legacy single-question shorthand (prefer `questions`).' })),
  interactionMode: Type.Optional(Type.Union([Type.Literal('quick'), Type.Literal('compose')])),
  choiceDetails: Type.Optional(Type.Array(ChoiceSchema, { minItems: 2, maxItems: 10 })),
  recommendedChoiceId: Type.Optional(Type.String()),
}, { additionalProperties: false, anyOf: [{ required: ['questions'] }, { required: ['question'] }] });

export type ClarifyRequestPayload = ClarificationPresentation & {
  kind?: 'approval';
  question: string;

  /** Stable hash of the exact operation guarded by an approval. */
  approvalKey?: string;
  deviceInteraction?: import('@xopcai/gateway-contract').DeviceInteractionCheckpoint;
  deviceGrantRequest?: import('@xopcai/gateway-contract').DeviceGrantRequestCheckpoint;
};

export type ClarifyRequestResult =
  | { status: 'answered'; answer: string }
  | { status: 'waiting'; waitId: string; expiresAt?: number };

export type GatewayClarifyRequestFn = (
  context: { conversationId: string; runId: string; toolCallId: string },
  request: ClarifyRequestPayload,
) => Promise<ClarifyRequestResult>;

export interface ClarifyToolDeps {
  /** Resolve a per-turn callback; returns null when clarification is unavailable. */
  resolveAskUser: (
    toolCallId: string,
  ) => ((request: ClarifyRequestPayload) => Promise<ClarifyRequestResult>) | null;
}

function waitForAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (!signal) {
      return;
    }
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

type ClarifyParams = Omit<ClarifyRequestPayload, 'kind' | 'approval' | 'approvalKey'>;

export function createClarifyTool(deps: ClarifyToolDeps): AgentTool {
  return {
    name: 'clarify',
    label: '❓ Clarify',
    description:
      'Ask the user 1–3 blocking clarifying questions and pause until they answer.\n' +
      'Use when instructions are genuinely ambiguous, critical premises are missing for high-impact deliverables (e.g. architecture/vendor selection/executive deck where guessing produces placeholders), or confirming destructive actions.\n' +
      'Skip when answerable from context, trivial, user opted out on low-stakes defaults, or user asked directly for a comparison card/form/chart/HTML preview.\n' +
      'Rules: prefer `schemaVersion: 2` + `questions` (`single_choice` for mutually exclusive branches, `multi_choice` for multi-select, `text` for free-form input—never fake choices that just say "Provide X"); never include an "Other/Custom" choice (UI adds it); set `recommendedChoiceId` when a clear default exists; keep accompanying prose <= 1 short sentence without repeating the card.',
    parameters: ClarifySchema,
    supportsParallel: false,
    executionMode: 'sequential',

    async execute(
      toolCallId: string,
      params: any,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<{ answer: string; waitId?: string; status?: 'waiting' }>> {
      const p = params as ClarifyParams;
      const askUser = deps.resolveAskUser(toolCallId);
      if (!askUser) {
        return {
          content: [
            {
              type: 'text',
              text: 'Clarification is not available in this environment. Proceed with the best safe assumption or explain what is missing.',
            },
          ],
          details: { answer: '' },
        };
      }

      const batch = (params?.schemaVersion === 2 || Array.isArray(params?.questions))
        ? clarifyToolInputV2Schema.parse({ ...params, schemaVersion: 2 })
        : undefined;
      const payload: ClarifyRequestPayload = normalizeClarificationQuestion(batch ? {
        ...batch, question: batch.questions.map(q => q.header).join(' / '),
      } : {
        interactionMode: p.interactionMode,
        choiceDetails: p.choiceDetails,
        recommendedChoiceId: p.recommendedChoiceId,
        question: p.question,
      });

      try {
        const result = await Promise.race([
          askUser(payload),
          waitForAbort(signal),
        ]);

        if (result.status === 'waiting') {
          return {
            content: [{ type: 'text', text: 'Waiting for the user to answer this clarification. End the current run now.' }],
            details: { answer: '', waitId: result.waitId, status: result.status },
          };
        }

        return {
          content: [{ type: 'text', text: `User answered: ${result.answer}` }],
          details: { answer: result.answer },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (message === 'aborted') {
          return {
            content: [{ type: 'text', text: 'Clarification cancelled (run aborted).' }],
            details: { answer: '' },
          };
        }

        return {
          content: [{ type: 'text', text: `Could not get clarification: ${message}` }],
          details: { answer: '' },
        };
      }
    },
  } as any;
}
