import { PersonalProactivitySettingsSchema, type PersonalProactivitySettings } from '@xopcai/gateway-contract';

import { DurableState } from '../../storage/sqlite/durable-state.js';
import { runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { getUserProfileSnapshot } from '../../user-model/profile.js';

export function getProactivitySettings(ownerId: string): PersonalProactivitySettings {
  const saved = new DurableState('personal-proactivity', ownerId).get('settings');
  const timezone = getUserProfileSnapshot().timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return PersonalProactivitySettingsSchema.parse(saved ?? { timezone });
}

export function patchProactivitySettings(ownerId: string, input: PersonalProactivitySettings): PersonalProactivitySettings {
  return runSqliteWriteTransaction(() => {
    const current = getProactivitySettings(ownerId);
    if (input.revision !== current.revision) throw new Error('Proactivity settings changed');
    const next = PersonalProactivitySettingsSchema.parse({ ...input, revision: current.revision + 1 });
    new DurableState('personal-proactivity', ownerId).set('settings', next);
    return next;
  });
}

export function localDay(now: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function isQuiet(now: number, settings: PersonalProactivitySettings): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: settings.timezone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const { quietStart: start, quietEnd: end } = settings;
  return start === end ? false : start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function reserveModelCall(ownerId: string, now: number): boolean {
  return runSqliteWriteTransaction(() => {
    const settings = getProactivitySettings(ownerId);
    const state = new DurableState<number>('personal-proactivity-budget', ownerId);
    const key = localDay(now, settings.timezone);
    const calls = state.get(key) ?? 0;
    if (calls >= settings.dailyModelCalls) return false;
    state.set(key, calls + 1);
    for (const [old] of state.entries()) if (old !== key) state.delete(old);
    return true;
  });
}
