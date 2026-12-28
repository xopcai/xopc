import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { USER_MODEL_PRINCIPAL_ID } from './domain.js';

export type UserProfileField = 'callName' | 'role' | 'pronouns' | 'timezone' | 'locale';
export type UserProfilePatch = Partial<Record<UserProfileField, string>>;
export type UserProfileSnapshot = Partial<Record<UserProfileField, string>>;

export interface UserProfileContextEntry {
  field: UserProfileField;
  predicate: string;
  value: string;
  observedAt: number;
  updatedAt: number;
}

export const USER_PROFILE_IDENTITY_RULE = 'Use confirmed profile data or explicit user self-identification for identity. A preferred callName is not necessarily a legal name. Current explicit corrections take priority. Assistant guesses, examples and user questions about a name are not confirmation. Missing details are unknown: consult permitted memory/history before answering, preserve uncertainty and never invent an identity.';

const PROFILE_FIELD_ORDER: readonly UserProfileField[] = ['callName', 'role', 'pronouns', 'timezone', 'locale'];

const PROFILE_PREDICATES: Record<UserProfileField, string> = {
  callName: 'identity.call_name',
  role: 'identity.role',
  pronouns: 'identity.pronouns',
  timezone: 'preference.timezone',
  locale: 'preference.locale',
};

type ProfileFieldRow = {
  field: UserProfileField;
  value: string;
  observed_at: number;
  updated_at: number;
};

function listProfileRows(principalId = USER_MODEL_PRINCIPAL_ID): ProfileFieldRow[] {
  return getSqliteDatabase()
    .prepare('SELECT field, value, observed_at, updated_at FROM user_profile_fields WHERE principal_id = ?')
    .all(principalId) as ProfileFieldRow[];
}

export function getUserProfileSnapshot(principalId = USER_MODEL_PRINCIPAL_ID): UserProfileSnapshot {
  const byField = new Map(listProfileRows(principalId).map((row) => [row.field, row.value]));
  const snapshot: UserProfileSnapshot = {};
  for (const field of PROFILE_FIELD_ORDER) {
    const value = byField.get(field);
    if (value) snapshot[field] = value;
  }
  return snapshot;
}

export function getUserTimezone(principalId = USER_MODEL_PRINCIPAL_ID): string | undefined {
  const row = getSqliteDatabase()
    .prepare("SELECT value FROM user_profile_fields WHERE principal_id = ? AND field = 'timezone'")
    .get(principalId) as { value: string } | undefined;
  const value = row?.value.trim();
  return value ? value : undefined;
}

/** Confirmed owner profile data shared by text and voice; UI snapshots are not model authorization. */
export function getUserProfileContext(principalId = USER_MODEL_PRINCIPAL_ID): UserProfileContextEntry[] {
  const byField = new Map(listProfileRows(principalId).map((row) => [row.field, row]));
  return PROFILE_FIELD_ORDER.flatMap((field) => {
    const row = byField.get(field);
    if (!row?.value) return [];
    return [{
      field,
      predicate: PROFILE_PREDICATES[field],
      value: row.value,
      observedAt: row.observed_at,
      updatedAt: row.updated_at,
    }];
  });
}

export function applyUserProfilePatch(
  input: UserProfilePatch,
  now = Date.now(),
  principalId = USER_MODEL_PRINCIPAL_ID,
): UserProfileSnapshot {
  runSqliteWriteTransaction((db) => {
    for (const [key, rawValue] of Object.entries(input) as Array<[UserProfileField, string]>) {
      if (!(key in PROFILE_PREDICATES)) continue;
      const value = rawValue.trim();
      if (!value) {
        db.prepare('DELETE FROM user_profile_fields WHERE principal_id = ? AND field = ?')
          .run(principalId, key);
        continue;
      }
      db.prepare(`INSERT INTO user_profile_fields (principal_id, field, value, observed_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(principal_id, field) DO UPDATE SET
          value = excluded.value,
          observed_at = excluded.observed_at,
          updated_at = excluded.updated_at`).run(principalId, key, value, now, now);
    }
  });
  return getUserProfileSnapshot(principalId);
}
