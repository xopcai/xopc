export interface ClarificationChannelContext {
  channel: string;
  chatId: string;
  accountId?: string;
}

export type ClarificationChannelRuntime = {
  answerChoice(
    requestId: string,
    choiceIndex: number,
    idempotencyKey: string,
    channelContext?: ClarificationChannelContext,
  ): boolean;
  answerDecision(
    requestId: string,
    decision: 'approve' | 'deny',
    idempotencyKey: string,
    channelContext?: ClarificationChannelContext,
  ): boolean;
  answerText(conversationId: string, text: string, idempotencyKey: string): boolean;
};

interface ClarifyRuntimeState {
  runtime: ClarificationChannelRuntime | null;
}

const CLARIFY_RUNTIME_KEY = Symbol.for('xopc.clarifyRuntime');

function getState(): ClarifyRuntimeState {
  const g = globalThis as Record<symbol, unknown>;
  let state = g[CLARIFY_RUNTIME_KEY] as ClarifyRuntimeState | undefined;
  if (!state) {
    state = { runtime: null };
    g[CLARIFY_RUNTIME_KEY] = state;
  }
  return state;
}

export function registerClarificationChannelRuntime(next: ClarificationChannelRuntime | null): void {
  getState().runtime = next;
}

export function answerClarificationChoiceFromChannel(
  requestId: string,
  choiceIndex: number,
  idempotencyKey: string,
  channelContext?: ClarificationChannelContext,
): boolean {
  return channelContext
    ? (getState().runtime?.answerChoice(requestId, choiceIndex, idempotencyKey, channelContext) ?? false)
    : (getState().runtime?.answerChoice(requestId, choiceIndex, idempotencyKey) ?? false);
}

export function answerClarificationTextFromChannel(
  conversationId: string,
  text: string,
  idempotencyKey: string,
): boolean {
  return getState().runtime?.answerText(conversationId, text, idempotencyKey) ?? false;
}

export function answerClarificationDecisionFromChannel(
  requestId: string,
  decision: 'approve' | 'deny',
  idempotencyKey: string,
  channelContext?: ClarificationChannelContext,
): boolean {
  return channelContext
    ? (getState().runtime?.answerDecision(requestId, decision, idempotencyKey, channelContext) ?? false)
    : (getState().runtime?.answerDecision(requestId, decision, idempotencyKey) ?? false);
}
