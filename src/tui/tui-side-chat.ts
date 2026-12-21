import { buildTuiSidePromptWithHistory, formatTuiSideHistory, type TuiSideChatMessage } from './side-chat-store.js';
import type { TuiBackend } from './tui-backend.js';

export function createTuiSideChat(context: {
  client: Pick<TuiBackend, 'sideQuery' | 'getSideHistory' | 'clearSideHistory'>;
  conversationId: () => string;
  sessionVersion?: () => number;
  input: (title: string) => Promise<string | undefined>;
  stream?: (read: () => string, cancel: () => void) => void;
  show: (answer: string, followUp: () => void) => void;
  notice: (message: string) => void;
}) {
  let generation = 0;
  let active: AbortController | undefined;
  return async (initialQuestion?: string): Promise<void> => {
    active?.abort();
    const conversationId = context.conversationId();
    const sessionVersion = context.sessionVersion?.();
    const version = ++generation;
    const current = () => version === generation && conversationId === context.conversationId()
      && sessionVersion === context.sessionVersion?.();
    const trimmedInitial = initialQuestion?.trim() ?? '';

    if (trimmedInitial === 'clear' || trimmedInitial === 'reset') {
      if (typeof context.client.clearSideHistory === 'function') {
        try {
          await context.client.clearSideHistory(conversationId);
          if (current()) context.notice('Cleared saved side conversation for this session.');
        } catch (error) {
          if (current()) context.notice(`Side history clear failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else if (current()) {
        context.notice('Cleared side conversation.');
      }
      return;
    }

    const hasBackendPersistence = typeof context.client.getSideHistory === 'function';
    const localHistory: TuiSideChatMessage[] = [];

    const ask = async (question?: string): Promise<void> => {
      question = question?.trim() || await context.input('Side question · main conversation is unchanged');
      if (!question?.trim() || !current()) return;
      const prompt = hasBackendPersistence
        ? question
        : buildTuiSidePromptWithHistory(localHistory, question);
      const controller = new AbortController();
      active = controller;
      let streamed = '';
      context.stream?.(() => streamed || 'Waiting for the side answer… · Escape cancels', () => controller.abort());
      if (!context.stream) context.notice('Side question running…');
      try {
        const answer = await context.client.sideQuery(conversationId, prompt, {
          signal: controller.signal,
          persist: hasBackendPersistence,
          onDelta: (delta) => {
            if (!current()) {
              controller.abort();
              return;
            }
            streamed = (streamed + delta).slice(-1_000_000);
          },
        });
        if (!current() || controller.signal.aborted) return;
        if (answer.error) throw new Error(answer.error);
        const now = Date.now();
        localHistory.push(
          { role: 'user', text: question, createdAt: now },
          { role: 'assistant', text: answer.text, createdAt: now + 1 },
        );
        if (localHistory.length > 20) localHistory.splice(0, localHistory.length - 20);
        context.show(answer.text, () => { void ask(); });
      } catch (error) {
        if (current() && !controller.signal.aborted) {
          context.notice(`Side question failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      } finally {
        if (active === controller) active = undefined;
      }
    };

    if (trimmedInitial === 'history') {
      try {
        const saved = hasBackendPersistence
          ? await context.client.getSideHistory!(conversationId)
          : localHistory;
        if (!current()) return;
        context.show(formatTuiSideHistory(saved), () => { void ask(); });
      } catch (error) {
        if (current()) context.notice(`Side history failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }

    await ask(initialQuestion);
  };
}
