import type { DatabaseSync } from 'node:sqlite';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

export type AssistantOnboardingRow = {
  step: string;
  draft_json: string;
  completed_at: number | null;
  welcome_finished_at: number | null;
};

export function findAssistantOnboardingRow(
  ownerId: string,
  db: DatabaseSync = getSqliteDatabase(),
): AssistantOnboardingRow | undefined {
  return db.prepare(
    `SELECT step, draft_json, completed_at, welcome_finished_at
     FROM assistant_onboarding WHERE owner_id = ?`,
  ).get(ownerId) as AssistantOnboardingRow | undefined;
}

export function upsertAssistantOnboardingDraft(
  ownerId: string,
  step: string,
  draftJson: string,
  now = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO assistant_onboarding
     (owner_id, step, draft_json, completed_at, updated_at) VALUES (?, ?, ?, NULL, ?)
     ON CONFLICT(owner_id) DO UPDATE SET step = excluded.step, draft_json = excluded.draft_json,
       updated_at = excluded.updated_at WHERE completed_at IS NULL`,
  ).run(ownerId, step, draftJson, now);
}

export function markAssistantOnboardingCompleted(
  ownerId: string,
  now = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO assistant_onboarding
     (owner_id, step, draft_json, completed_at, updated_at) VALUES (?, 'connections', '{}', ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET completed_at = COALESCE(completed_at, excluded.completed_at),
       updated_at = excluded.updated_at`,
  ).run(ownerId, now, now);
}

export function markAssistantWelcomeFinished(
  ownerId: string,
  now = Date.now(),
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE assistant_onboarding
     SET welcome_finished_at = COALESCE(welcome_finished_at, ?), updated_at = ? WHERE owner_id = ?`,
  ).run(now, now, ownerId);
}
