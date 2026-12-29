import { TaskResultDeliveryRepository } from '../tasks/task-result-delivery-repository.js';

export interface EngineeredDelegateReceipt {
  taskId: string;
  title?: string;
  action: 'submit' | 'follow_up';
}

/**
 * Determine whether the runtime should synthesize a short localized first-person opening
 * when Ada dispatches a delegated task without emitting any visible assistant text.
 * Cancels the opening if a fast terminal result was already delivered to this conversation.
 */
export function shouldEmitEngineeredOpening(input: {
  enabled: boolean;
  firstTextSeen: boolean;
  receipt: EngineeredDelegateReceipt | undefined;
  conversationId: string;
}): boolean {
  if (!input.enabled || input.firstTextSeen || !input.receipt) return false;
  try {
    const deliveries = new TaskResultDeliveryRepository();
    const state = deliveries.fileDeliveryState(input.receipt.taskId, input.conversationId);
    if (state.status === 'delivered') return false;
  } catch {
    // Non-fatal if DB lookup unavailable; proceed with opening.
  }
  return true;
}

/** Build a natural, concise first-person opening acknowledgement without leaking internal delegation jargon. */
export function buildEngineeredDelegateOpening(input: {
  receipt: EngineeredDelegateReceipt;
  zh: boolean;
}): string {
  const title = input.receipt.title?.trim();
  if (input.receipt.action === 'follow_up') {
    if (input.zh) {
      return title
        ? `好的，我按这个更新继续推进「${title}」，有进展或完成后第一时间告诉你。`
        : '好的，我按你的最新要求继续处理，有进展或完成后第一时间告诉你。';
    }
    return title
      ? `Got it — I’ll update "${title}" with that direction and let you know once it’s ready.`
      : 'Got it — I’ll apply that update and let you know as soon as there’s an outcome.';
  }
  if (input.zh) {
    return title
      ? `好的，我这就开始处理「${title}」，完成后第一时间把结果同步给你。`
      : '好的，我这就开始处理这件事，完成后第一时间告诉你结果。';
  }
  return title
    ? `On it — I’m starting on "${title}" now and will share the result as soon as it’s ready.`
    : 'On it — I’m getting started on this now and will let you know once it’s ready.';
}
