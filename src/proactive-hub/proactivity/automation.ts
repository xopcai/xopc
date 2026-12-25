import type { AutomationService } from '../../automations/index.js';

const PULSE_FLUSH_INTERVAL_MS = 4 * 3_600_000;

/** A quiet SQL admission tick; model work is owned by the Personal worker. */
export async function reconcileProactivityAutomation(service: AutomationService): Promise<void> {
  const id = 'system-proactivity';
  const current = await service.get(id);
  const definition = {
    name: 'Personal AI attention checks', description: 'Check due attention and resume pending Personal messages.',
    enabled: current?.enabled ?? true,
    trigger: current?.trigger ?? { kind: 'schedule' as const, schedule: { kind: 'interval' as const, everyMs: 60_000 } },
    action: { kind: 'system' as const, capability: 'proactivity.tick' as const },
    safety: { mode: 'auto_apply' as const }, conversationMode: 'continuous' as const,
    delivery: { notificationPolicy: 'none' as const, destinations: [] },
    management: { owner: 'proactivity', editable: ['enabled', 'trigger'] as Array<'enabled' | 'trigger'>,
      runnable: true, deletable: false },
  };
  if (!current) await service.create({ id, ...definition });
  else if (JSON.stringify(current.action) !== JSON.stringify(definition.action)
    || current.delivery.notificationPolicy !== 'none') await service.update(id, definition);

  const pulseId = 'system-proactive-pulse';
  const currentPulse = await service.get(pulseId);
  const pulseDefinition = {
    name: 'Proactive pulse digest flush',
    description: 'Aggregate buffered non-urgent proactive updates into a periodic Pulse digest.',
    enabled: currentPulse?.enabled ?? true,
    trigger: currentPulse?.trigger ?? { kind: 'schedule' as const, schedule: { kind: 'interval' as const, everyMs: PULSE_FLUSH_INTERVAL_MS } },
    action: { kind: 'system' as const, capability: 'proactive.pulse.flush' as const },
    safety: { mode: 'auto_apply' as const }, conversationMode: 'continuous' as const,
    delivery: { notificationPolicy: 'none' as const, destinations: [] },
    management: { owner: 'proactivity', editable: ['enabled', 'trigger'] as Array<'enabled' | 'trigger'>,
      runnable: true, deletable: false },
  };
  if (!currentPulse) await service.create({ id: pulseId, ...pulseDefinition });
  else if (JSON.stringify(currentPulse.action) !== JSON.stringify(pulseDefinition.action)
    || currentPulse.delivery.notificationPolicy !== 'none') await service.update(pulseId, pulseDefinition);
}
