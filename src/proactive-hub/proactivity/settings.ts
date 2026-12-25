import { ProactivitySettingsSchema, type ProactivitySettings } from '@xopcai/gateway-contract';

import { DurableState } from '../../storage/sqlite/durable-state.js';
import { runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { getUserProfileSnapshot } from '../../user-model/profile.js';

export function getProactivitySettings(ownerId: string): ProactivitySettings {
  const saved = new DurableState('proactivity', ownerId).get('settings');
  const timezone = getUserProfileSnapshot().timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return ProactivitySettingsSchema.parse(saved ?? { timezone });
}

export function patchProactivitySettings(ownerId: string, input: ProactivitySettings): ProactivitySettings {
  return runSqliteWriteTransaction(() => {
    const current = getProactivitySettings(ownerId);
    if (input.revision !== current.revision) throw new Error('Proactivity settings changed');
    const next = ProactivitySettingsSchema.parse({ ...input, revision: current.revision + 1 });
    new DurableState('proactivity', ownerId).set('settings', next);
    return next;
  });
}

export function localDay(now: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
}

export function isQuiet(now: number, settings: ProactivitySettings): boolean {
  let hour: number;
  try {
    hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: settings.timezone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  } catch {
    hour = new Date(now).getUTCHours();
  }
  const { quietStart: start, quietEnd: end } = settings;
  return start === end ? false : start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

function readModelCallBudget(ownerId: string, now: number, settings: ProactivitySettings) {
  const state = new DurableState<number>('proactivity-budget', ownerId);
  const key = localDay(now, settings.timezone);
  const calls = state.get(key) ?? 0;
  return { state, key, calls, available: calls < settings.dailyModelCalls };
}

export function hasModelCallBudget(ownerId: string, now: number, settings: ProactivitySettings): boolean {
  return readModelCallBudget(ownerId, now, settings).available;
}

export function reserveModelCall(ownerId: string, now: number): boolean {
  return runSqliteWriteTransaction(() => {
    const { state, key, calls, available } = readModelCallBudget(ownerId, now, getProactivitySettings(ownerId));
    if (!available) return false;
    state.set(key, calls + 1);
    for (const [old] of state.entries()) if (old !== key) state.delete(old);
    return true;
  });
}
