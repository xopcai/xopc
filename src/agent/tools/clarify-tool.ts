import type { ClarificationPresentation } from '@xopcai/gateway-contract';
import { clarifyToolInputV2Schema, normalizeClarificationQuestion } from '@xopcai/gateway-contract';
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

const ChoiceSchema = Type.Object({
  id: Type.String(),
  label: Type.String({ description: 'Short label (1–4 words).' }),
  description: Type.Optional(Type.String()),
}, { additionalProperties: false });

const QuestionSchema = Type.Object({
  id: Type.String(),
  header: Type.String({ description: '1–3 word topic header.' }),
  question: Type.String({ description: 'One crisp sentence; do not repeat choices.' }),
  type: Type.Unsafe<'single_choice' | 'multi_choice' | 'text'>(
    Type.String({ enum: ['single_choice', 'multi_choice', 'text'] }),
  ),
  choices: Type.Optional(Type.Array(ChoiceSchema, { minItems: 2, maxItems: 10, description: 'For choice types (2–4 options; omit "Other/Custom").' })),
  recommendedChoiceId: Type.Optional(Type.String()),
  recommendedChoiceIds: Type.Optional(Type.Array(Type.String(), { minItems: 1, maxItems: 10 })),
}, { additionalProperties: false });

const ClarifySchema = Type.Object({
  questions: Type.Array(QuestionSchema, { minItems: 1, maxItems: 3 }),
}, { additionalProperties: false });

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

export function createClarifyTool(deps: ClarifyToolDeps): AgentTool {
  return {
    name: 'clarify',
    label: '❓ Clarify',
    description:
      'Ask 1–3 blocking clarifying questions and pause until answered (never for approvals). '
      + 'Use only for genuine ambiguity, missing critical premises on high-impact deliverables, or confirming destructive actions; '
      + 'skip when inferable, trivial, or user asked for a card/form/chart/HTML preview. '
      + 'Use single_choice/multi_choice/text (no "Other/Custom"—UI adds it), set recommendedChoiceId when clear, and keep prose <= 1 sentence.',
    parameters: ClarifySchema,
    supportsParallel: false,
    executionMode: 'sequential',

    async execute(
      toolCallId: string,
      params: any,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<{ answer: string; waitId?: string; status?: 'waiting' }>> {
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

      const batch = clarifyToolInputV2Schema.parse({ questions: params?.questions, schemaVersion: 2 });
      const payload: ClarifyRequestPayload = normalizeClarificationQuestion({
        ...batch,
        question: batch.questions.map(q => q.header).join(' / '),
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
