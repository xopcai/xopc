import { z } from 'zod';
import { assertClarificationSize, clarificationAnswersSchema, clarificationQuestionsSchema, normalizeQuestionAnswers } from './clarification-questions.js';
export * from './clarification-questions.js';

export type ClarificationKind = 'input' | 'approval';
export type ClarificationStatus =
  | 'open'
  | 'queued'
  | 'resolved'
  | 'expired'
  | 'cancelled'
  | 'superseded';
export type ClarificationResolution = 'answered' | 'agent_decide' | 'cancelled';

export type DeviceInteractionCheckpoint = {
  actorPrincipalId: string;
  endpointId: string;
  principalId: string;
  toolName: string;
  providerDigest: string;
};

export type DeviceGrantRequestCheckpoint = {
  actorPrincipalId: string;
  targetEndpointId: string;
  targetPrincipalId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  /** True when paused waiting for the target device to enter foreground (auto-resumes on foreground). */
  waitForForeground?: boolean;
  /** True when one-time owner approval was already granted before waiting for foreground. */
  preApproved?: boolean;
};

export type ClarificationCheckpoint = {
  transcriptEntryId?: string;
  objectiveSummary: string;
  completedSteps: string[];
  pendingSteps: string[];
  originalRequestAt: number;
};

export type ClarificationWait = ClarificationPresentation & {
  id: string;
  principalId: string;
  conversationId: string;
  transcriptId: string;
  objectiveId: string;
  objectiveRevision: number;
  originRunId: string;
  originInputId: string;
  originToolCallId: string;
  taskRunId?: string;
  kind: ClarificationKind;
  status: ClarificationStatus;
  question: string;
  checkpoint: ClarificationCheckpoint;
  deviceInteraction?: DeviceInteractionCheckpoint;
  deviceGrantRequest?: DeviceGrantRequestCheckpoint;
  answer?: string;
  response?: ClarificationAnswer;
  decision?: ClarificationDecision;
  resolution?: ClarificationResolution;
  expiresAt?: number;
  approvalKey?: string;
  approvalConsumedAt?: number;
  responseIdempotencyKey?: string;
  responseIdentity?: string;
  resumeInputId?: string;
  answers?: import('./clarification-questions.js').ClarificationQuestionAnswer[];
  version: number;
  createdAt: number;
  updatedAt: number;
  resolvedAt?: number;
};

export type ClarificationWaitSnapshot = {
  transcriptId: string;
  revision: number;
  serverTime: number;
  clarification: ClarificationWait | null;
};

export type ClarificationResponseAction = 'answer' | 'agent_decide' | 'cancel';

export const CLARIFICATION_ANSWER_LIMIT = 8_000;
export const approvalCommandActionKindSchema = z.enum(['read', 'write', 'delete', 'network', 'exec']);
export type ApprovalCommandActionKind = z.infer<typeof approvalCommandActionKindSchema>;
const approvalCommandSchema = z.object({
  text: z.string().min(1).max(8_000),
  workingDirectory: z.string().max(2_000).optional(),
  removalTargets: z.array(z.string().min(1).max(500)).max(5).optional(),
  mayAccessNetwork: z.boolean().optional(),
  outsideWorkspace: z.boolean().optional(),
  truncated: z.boolean().optional(),
  actionKind: approvalCommandActionKindSchema.optional(),
  shell: z.string().min(1).max(64).optional(),
  summary: z.string().min(1).max(500).optional(),
  accessedPaths: z.array(z.string().min(1).max(500)).max(8).optional(),
}).strict();
export type ApprovalCommand = z.infer<typeof approvalCommandSchema>;

function extractPowerShellInnerCommand(command: string): string | undefined {
  const match = /^\s*(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b.*?\s-(?:Command|c)\s+("([\s\S]*)"|'([\s\S]*)')\s*$/i.exec(command);
  if (!match) return undefined;
  return (match[2] ?? match[3] ?? '').trim();
}

function readPowerShellRemovalTargets(script: string): string[] | undefined {
  const match = /^\s*(?:Remove-Item|ri|del|erase|rd|rmdir)\b/i.exec(script);
  if (!match) return undefined;
  const rest = script.slice(match[0].length);
  const targets: string[] = [];
  const tokenPattern = /[ \t,]+(?:'([^'\n]+)'|"([^"$`\n]+)"|([^\s;|&<>$"'`*?[\]{}()]+))/gy;
  let index = 0;
  let skipNextValue = false;
  for (let token = tokenPattern.exec(rest); token; token = tokenPattern.exec(rest)) {
    index = tokenPattern.lastIndex;
    const raw = token[1] ?? token[2] ?? token[3]!;
    if (skipNextValue) { skipNextValue = false; continue; }
    if (/^-(?:LiteralPath|Path)$/i.test(raw)) continue;
    if (/^-(?:Filter|Include|Exclude|Credential)$/i.test(raw)) { skipNextValue = true; continue; }
    if (raw.startsWith('-')) continue;
    if (targets.length >= 5 || raw.length > 500) return [];
    targets.push(raw);
  }
  return /^\s*(?:[;|&<>\n]|$)/.test(rest.slice(index)) ? targets : [];
}

/** Recognize a leading rm or PowerShell Remove-Item and list only literal arguments from its first command. */
export function readApprovalRemovalTargets(command: string): string[] | undefined {
  const innerPs = extractPowerShellInnerCommand(command);
  if (innerPs) {
    return readPowerShellRemovalTargets(innerPs);
  }
  if (/^\s*Remove-Item(?:\s|$)/i.test(command)) {
    return readPowerShellRemovalTargets(command);
  }
  if (!/^\s*(?:(?:\/usr)?\/bin\/)?rm(?:\s|$)/.test(command)) return undefined;
  const literal = /[ \t]+(?:"([^"$`\\\n]+)"|'([^'\n]+)'|([^\s;|&<>$"'\\`*?[\]{}()~]+))/gy;
  literal.lastIndex = /^\s*(?:(?:\/usr)?\/bin\/)?rm/.exec(command)![0].length;
  const targets: string[] = [];
  let index = literal.lastIndex;
  let options = true;
  for (let word = literal.exec(command); word; word = literal.exec(command)) {
    index = literal.lastIndex;
    if (!/^(?:\s|[;|&<>\n]|$)/.test(command.slice(index))) return [];
    const value = word[1] ?? word[2] ?? word[3]!;
    if (options && value === '--') { options = false; continue; }
    if (options && value.startsWith('-')) continue;
    if (targets.length >= 5 || value.length > 500) return [];
    targets.push(value);
  }
  return /^\s*(?:[;|&<>\n]|$)/.test(command.slice(index)) ? targets : [];
}

export const clarificationPresentationSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  questions: clarificationQuestionsSchema.optional(),
  interactionMode: z.enum(['quick', 'compose']).optional(),
  choiceDetails: z.array(z.object({
    id: z.string().min(1).max(160),
    label: z.string().trim().min(1).max(1_000),
    description: z.string().max(2_000).optional(),
  }).strict()).min(1).max(10).optional(),
  recommendedChoiceId: z.string().min(1).max(160).optional(),
  approval: z.object({
    operation: z.string().min(1).max(1_000),
    target: z.string().max(2_000).optional(),
    impact: z.string().max(4_000).optional(),
    argumentsPreview: z.record(z.string(), z.unknown()).optional(),
    command: approvalCommandSchema.optional(),
    riskTier: z.enum(['tier2', 'tier3']).optional(),
    rationale: z.string().max(1_000).optional(),
    allowedDecisions: z.array(z.enum(['approve', 'approve_session', 'deny'])).min(1).max(3).optional(),
    rememberScope: z.object({
      signature: z.string().min(1).max(256),
      label: z.string().min(1).max(200),
    }).strict().optional(),
  }).strict().optional(),
});
export type ClarificationPresentation = z.infer<typeof clarificationPresentationSchema>;
export const clarificationChoiceReceiptSchema = z.object({
  question: z.string(),
  choiceId: z.string().optional(),
  choiceIds: z.array(z.string().min(1)).min(1).optional(),
  choices: clarificationPresentationSchema.shape.choiceDetails.unwrap(),
}).refine(
  (data) => Boolean(data.choiceId) || Boolean(data.choiceIds?.length),
  { message: 'choiceId or choiceIds is required' },
);
export type ClarificationChoiceReceipt = z.infer<typeof clarificationChoiceReceiptSchema>;

export function clarificationChoiceReceipt(
  prompt: ClarificationPresentation & { question: string; kind: ClarificationKind },
  submission: ClarificationSubmission | undefined,
): ClarificationChoiceReceipt | undefined {
  if (prompt.kind !== 'input') return undefined;
  const question = prompt.schemaVersion === 2 && prompt.questions?.length === 1 ? prompt.questions[0] : undefined;
  if (prompt.schemaVersion === 2 && question?.type !== 'single_choice' && question?.type !== 'multi_choice') return undefined;
  const response = question ? submission?.answers?.find(answer => answer.questionId === question.id) : submission?.response;
  const choices = question && (question.type === 'single_choice' || question.type === 'multi_choice')
    ? question.choices
    : prompt.choiceDetails;
  if (!choices || response?.text?.trim()) return undefined;
  if (question?.type === 'multi_choice') {
    const multiResponse = response as { choiceIds?: string[] } | undefined;
    const choiceIds = multiResponse?.choiceIds;
    if (!choiceIds?.length || choiceIds.some(choiceId => !choices.some(choice => choice.id === choiceId))) return undefined;
    return { question: question.question, choiceIds, choices };
  }
  if (!response?.choiceId || !choices.some(choice => choice.id === response.choiceId)) return undefined;
  return { question: question?.question ?? prompt.question, choiceId: response.choiceId, choices };
}

export const clarificationSubmissionSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  answers: clarificationAnswersSchema.optional(),
  response: z.object({
    choiceId: z.string().min(1).max(160).optional(),
    text: z.string().trim().max(CLARIFICATION_ANSWER_LIMIT).optional(),
  }).strict().optional(),
  decision: z.enum(['approve', 'approve_session', 'deny']).optional(),
}).strict();
export const clarificationResponseCommandSchema = clarificationSubmissionSchema.extend({
  action: z.enum(['answer', 'agent_decide', 'cancel']),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1).max(256),
}).strict();
export type ClarificationResponseCommand = z.infer<typeof clarificationResponseCommandSchema>;
export type ClarificationSubmission = z.infer<typeof clarificationSubmissionSchema>;
export type ClarificationAnswer = NonNullable<ClarificationSubmission['response']>;
export type ClarificationDecision = NonNullable<ClarificationSubmission['decision']>;

type Question = ClarificationPresentation & { kind?: ClarificationKind };

/** Read presentation fields from a snapshot or event envelope. */
export function readClarificationPresentation(value: unknown): ClarificationPresentation {
  const parsed = clarificationPresentationSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

/** Validate structured choices before persisting or publishing a request. */
export function normalizeClarificationQuestion<T extends Question>(question: T): T {
  if ('choices' in question || 'suggestedAnswer' in question) throw new Error('Unsupported clarification fields');
  const fields = clarificationPresentationSchema.parse(question);
  if (fields.schemaVersion === 2) {
    if (question.kind === 'approval' || fields.approval || fields.choiceDetails || fields.interactionMode || fields.recommendedChoiceId || !fields.questions) throw new Error('Invalid multi-question presentation');
    assertClarificationSize(fields);
  } else if (fields.questions !== undefined) throw new Error('Questions require schemaVersion 2');
  if (fields.choiceDetails && new Set(fields.choiceDetails.map(choice => choice.id)).size !== fields.choiceDetails.length) {
    throw new Error('Duplicate clarification choice IDs');
  }
  const next = { ...question, ...fields };
  if (fields.recommendedChoiceId && !next.choiceDetails?.some(choice => choice.id === fields.recommendedChoiceId)) {
    throw new Error('Invalid recommended choice');
  }
  if (fields.approval && question.kind !== 'approval') throw new Error('Approval metadata requires an approval');
  if (question.kind === 'approval' && !fields.approval) throw new Error('Approval details are required');
  return next;
}

/** Canonicalize answers on the host; never trust a submitted option label. */
export function normalizeClarificationSubmission(question: Question, raw: unknown): ClarificationSubmission & { answer: string } {
  const input = clarificationSubmissionSchema.parse(raw);
  if (question.schemaVersion === 2) {
    if (question.kind === 'approval' || input.schemaVersion !== 2 || input.response || input.decision || !question.questions) throw new Error('Multi-question response requires schemaVersion 2');
    return { schemaVersion: 2, ...normalizeQuestionAnswers(question.questions, input.answers) };
  }
  if (input.schemaVersion === 2 || input.answers !== undefined) throw new Error('Unexpected multi-question response');
  if (question.kind === 'approval') {
    if (!input.decision) throw new Error('An explicit approval decision is required');
    const allowedDecisions = question.approval?.allowedDecisions;
    if (allowedDecisions && !allowedDecisions.includes(input.decision)) {
      throw new Error('Disallowed approval decision');
    }
    if (input.decision === 'approve_session' && (!question.approval?.rememberScope || question.approval.riskTier === 'tier3')) {
      throw new Error('Session approval is not permitted for this action');
    }
    if (input.decision === 'deny' && input.response) {
      if (input.response.choiceId) throw new Error('Approval denial does not accept a choiceId');
      const guidance = input.response.text?.trim() ?? '';
      return {
        answer: guidance ? `deny\nUser guidance: ${guidance}` : 'deny',
        decision: 'deny',
        ...(guidance ? { response: { text: guidance } } : {}),
      };
    }
    if (input.response) throw new Error('An explicit approval decision is required');
    return { answer: input.decision, decision: input.decision };
  }
  if (input.decision || !input.response) throw new Error('A structured response is required');
  const choice = input.response.choiceId
    ? question.choiceDetails?.find(item => item.id === input.response!.choiceId) : undefined;
  if (input.response.choiceId && !choice) throw new Error('Unknown clarification choice');
  const text = input.response.text?.trim() ?? '';
  if (!choice && !text) throw new Error('Answer is required');
  const answer = choice && text ? `Choice: ${choice.label}\nAdditional information: ${text}` : choice?.label ?? text;
  return { answer, response: { ...(choice ? { choiceId: choice.id } : {}), ...(text ? { text } : {}) } };
}
