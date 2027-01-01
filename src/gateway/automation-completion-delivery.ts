import { getAssistantByAgentId } from '../assistant/repository.js';
import type { AutomationRun, AutomationRunDeliveryContext } from '../automations/domain/types.js';
import type { NotificationService } from '../notifications/service.js';
import { emitSessionTranscriptUpdate } from '../session/transcript-events.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSessionMetadata } from '../storage/sqlite/session-read-repository.js';
import { appendTranscriptEntry } from '../storage/sqlite/transcript-repository.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('AutomationCompletionDelivery');

function deliverAssistantAutomationSummary(
  run: AutomationRun,
  context: AutomationRunDeliveryContext,
  emit: (type: string, payload: unknown) => void,
): void {
  if (run.actionSnapshot.kind !== 'agent' || !run.actionSnapshot.agentId) return;
  if (context.notificationPolicy === 'none') return;
  if (!isXopcDatabaseOpen()) return;
  const assistant = getAssistantByAgentId(run.actionSnapshot.agentId);
  if (assistant?.state !== 'ready' || assistant.conversationId === run.conversationId) return;
  if (!getSessionMetadata(assistant.conversationId)) return;
  const body = run.summary?.trim() || run.error?.trim();
  if (!body) return;
  const text = `**${run.automationName}**\n\n${body}`;
  try {
    appendTranscriptEntry(
      assistant.conversationId,
      {
        role: 'assistant',
        content: [{ type: 'text', text }],
        api: 'xopc-automation',
        provider: 'xopc',
        model: run.model ?? 'automation',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: run.endedAtMs ?? Date.now(),
      },
      { entryId: `automation-run:${run.id}` },
    );
    emitSessionTranscriptUpdate({ conversationId: assistant.conversationId });
    emit('assistant.unread.updated', { conversationId: assistant.conversationId });
  } catch (err) {
    log.warn({ err, runId: run.id, conversationId: assistant.conversationId }, 'Failed to append automation summary to assistant conversation');
  }
}

/** Commit the inbox handoff before acknowledging the durable result outbox. */
export function deliverAutomationCompletion(
  run: AutomationRun,
  context: AutomationRunDeliveryContext,
  notifications: NotificationService,
  emit: (type: string, payload: unknown) => void,
): void {
  const payload = { run, ...context };
  const notification = notifications.persistGatewayEvent('automation.run.completed', payload);
  emit('automation.run.completed', payload);
  deliverAssistantAutomationSummary(run, context, emit);
  if (notification) emit('notification.created', notification);
  void notifications.drain();
}
