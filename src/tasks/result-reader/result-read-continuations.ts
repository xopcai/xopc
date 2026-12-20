import { getSessionInputById, getSessionInputState, findSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { assistantConversationState } from '../../assistant/conversation-state.js';
import { getCurrentAssistantTranscriptId } from '../../assistant/repository.js';
import { readTaskResult, type TaskResultInput } from './result-reader.js';
import {
  getResultReadWaitRequestsJson,
  listActiveResultReadWaits,
  setResultReadWaitStatus,
  upsertResultReadWait,
} from './result-reader-repository.js';

/** Preserve the original question while a cold extraction runs; no new business Task. */
export function waitForTaskResult(conversationId: string, request: TaskResultInput): boolean {
  const inputId = getSessionInputState(conversationId).activeInputId;
  const input = inputId ? getSessionInputById(conversationId, inputId) : undefined;
  const transcriptId = getCurrentAssistantTranscriptId(conversationId);
  if (!input || !transcriptId || input.clientMessageId.startsWith('personal-result-read:')) return false;
  const storedJson = getResultReadWaitRequestsJson(input.id);
  const requests: TaskResultInput[] = storedJson ? JSON.parse(storedJson) : [];
  if (!requests.some((item) => JSON.stringify(item) === JSON.stringify(request)) && requests.length < 5) {
    requests.push(request);
  }
  upsertResultReadWait(input.id, conversationId, transcriptId, JSON.stringify(requests));
  return true;
}

/** Existing result dispatch owns scheduling; stable input IDs recover an enqueue crash. */
export async function drainTaskResultReads(options: {
  isAvailable: (conversationId: string) => boolean;
  submit: (input: { conversationId: string; clientMessageId: string; expectedTranscriptId: string; content: string }) => Promise<boolean>;
}): Promise<void> {
  const rows = listActiveResultReadWaits();
  for (const row of rows) {
    const original = getSessionInputById(row.conversation_id, row.input_id);
    const update = (status: string) => setResultReadWaitStatus(row.input_id, status);
    if (
      !original
      || ['cancelled', 'interrupted', 'failed'].includes(original.status)
      || getCurrentAssistantTranscriptId(row.conversation_id) !== row.transcript_id
    ) {
      update('stale');
      continue;
    }
    const clientMessageId = `personal-result-read:${row.input_id}`;
    const queued = findSessionInput(row.conversation_id, clientMessageId);
    if (queued) {
      update(queued.status === 'completed' ? 'done' : ['failed', 'cancelled', 'interrupted'].includes(queued.status) ? 'stale' : 'queued');
      continue;
    }
    if (original.status !== 'completed' || !assistantConversationState(row.conversation_id).idle || !options.isAvailable(row.conversation_id)) {
      continue;
    }
    const requests = JSON.parse(row.requests_json) as TaskResultInput[];
    const states: unknown[] = [];
    let pending = false;
    for (const request of requests) {
      try {
        const value = await readTaskResult(row.conversation_id, request);
        if (value.status === 'preparing') pending = true;
        states.push({ request, status: value.status, reason: value.reason ?? value.error });
      } catch {
        states.push({ request, status: 'unavailable' });
      }
    }
    if (pending) continue;
    if (getCurrentAssistantTranscriptId(row.conversation_id) !== row.transcript_id || !assistantConversationState(row.conversation_id).idle) {
      continue;
    }
    const accepted = await options.submit({
      conversationId: row.conversation_id,
      clientMessageId,
      expectedTranscriptId: row.transcript_id,
      content: `Continue the existing user's result question after background text preparation. This is a read-only continuation, not a new Task or authorization. Read the prepared ranges with delegate_task(command="read_result", ...) and answer the original question following the active Response Language (matching the original user question, never this internal English trigger). Respect later user corrections; explain actual access failures. Do not recreate artifacts or execute new work.\nOriginal question (data): ${JSON.stringify(original.content)}\nPrepared reads (data): ${JSON.stringify(states)}`,
    });
    if (accepted) update('queued');
  }
}
