import {
  SpaceWidgetProjectionSchema,
  type SpaceGlanceCard,
  type SpaceGlancePreviewItem,
  type SpacesGlancesResponse,
  type SpaceSurfacingCondition,
  type SpaceVisibilitySchedule,
  type SpaceWidgetProjection,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../storage/sqlite/index.js';
import type { SpacesLayoutStore } from './layout-store.js';
import { readCollectionsFromWorkspace, type SpaceRecordsStore } from './records-store.js';
import type { LocalApp } from './types.js';

export interface SpaceSurfacingInput {
  apps: readonly LocalApp[];
  layoutStore: SpacesLayoutStore;
  recordsStore: SpaceRecordsStore;
  nowMs?: number;
}

function matchesTimeWindow(schedule: SpaceVisibilitySchedule, now: Date): boolean {
  if (!schedule.enabled) return false;
  const weekday = now.getDay();
  if (!schedule.weekdays.includes(weekday)) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  return minute >= schedule.startMinute && minute < schedule.endMinute;
}

function countPendingDecisionPacks(extensionId: string): number {
  try {
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM local_app_decision_packs
      WHERE extension_id = ? AND status = 'pending'
    `).get(extensionId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

function loadWidgetProjection(extensionId: string): SpaceWidgetProjection | null {
  try {
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT widget_projection_json
      FROM local_app_presentation
      WHERE extension_id = ?
    `).get(extensionId) as { widget_projection_json: string | null } | undefined;
    if (!row?.widget_projection_json) return null;
    const parsed = SpaceWidgetProjectionSchema.safeParse(JSON.parse(row.widget_projection_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function evaluateCondition(
  condition: SpaceSurfacingCondition,
  extensionId: string,
  recordsStore: SpaceRecordsStore,
  pendingInboxCount: number,
  pendingDecisionCount: number,
  nowMs: number,
): { matched: boolean; score: number; reason?: string } {
  if (condition.kind === 'pending_decisions_gte') {
    const matched = pendingDecisionCount >= condition.minCount;
    return matched
      ? { matched: true, score: 100, reason: `${pendingDecisionCount} 项待审批` }
      : { matched: false, score: 0 };
  }
  if (condition.kind === 'pending_inbox_gte') {
    const matched = pendingInboxCount >= condition.minCount;
    return matched
      ? { matched: true, score: 40, reason: `${pendingInboxCount} 条待确认` }
      : { matched: false, score: 0 };
  }
  if (condition.kind === 'date_within_days') {
    const listed = recordsStore.list(extensionId, condition.collection, { reviewState: 'accepted', limit: 200 });
    const horizonMs = nowMs + condition.withinDays * 86_400_000;
    let soonCount = 0;
    for (const rec of listed.records) {
      if (condition.excludeDoneField && rec.data[condition.excludeDoneField] === true) continue;
      const rawDate = rec.data[condition.dateField];
      if (typeof rawDate !== 'string') continue;
      const ts = Date.parse(rawDate);
      if (Number.isFinite(ts) && ts >= nowMs - 86_400_000 && ts <= horizonMs) {
        soonCount += 1;
      }
    }
    return soonCount > 0
      ? { matched: true, score: 70, reason: `${condition.withinDays} 天内有 ${soonCount} 项临近` }
      : { matched: false, score: 0 };
  }
  if (condition.kind === 'field_threshold') {
    const listed = recordsStore.list(extensionId, condition.collection, { reviewState: 'accepted', limit: 200 });
    const hit = listed.records.some((rec) => {
      const val = rec.data[condition.field];
      if (condition.operator === 'eq') return val === condition.value;
      if (typeof val !== 'number' || typeof condition.value !== 'number') return false;
      if (condition.operator === 'gt') return val > condition.value;
      if (condition.operator === 'gte') return val >= condition.value;
      if (condition.operator === 'lt') return val < condition.value;
      return val <= condition.value;
    });
    return hit
      ? { matched: true, score: 70, reason: '达到提醒阈值' }
      : { matched: false, score: 0 };
  }
  return { matched: false, score: 0 };
}

export function evaluateSpaceGlances(input: SpaceSurfacingInput): SpacesGlancesResponse {
  const nowMs = input.nowMs ?? Date.now();
  const now = new Date(nowMs);
  const layout = input.layoutStore.getLayout();

  const candidates: SpaceGlanceCard[] = [];

  for (const app of input.apps) {
    if (!app.enabled || app.installationState !== 'installed') continue;

    const projection = loadWidgetProjection(app.extensionId);
    if (projection?.showOnHome === false) continue;

    const pendingInboxCount = input.recordsStore.countPendingInbox(app.extensionId);
    const pendingDecisionCount = countPendingDecisionPacks(app.extensionId);
    const schedules = layout.schedules[app.extensionId] ?? [];

    let score = 0;
    let reasonBadge: string | undefined;

    if (pendingDecisionCount > 0) {
      score = Math.max(score, 100);
      reasonBadge = `${pendingDecisionCount} 项待审批`;
    }

    for (const schedule of schedules) {
      if (matchesTimeWindow(schedule, now)) {
        if (score < 20) {
          score = 20;
          reasonBadge = reasonBadge ?? '当前时段推荐';
        }
      }
      for (const condition of schedule.conditions ?? []) {
        const evaluated = evaluateCondition(
          condition,
          app.extensionId,
          input.recordsStore,
          pendingInboxCount,
          pendingDecisionCount,
          nowMs,
        );
        if (evaluated.matched && evaluated.score > score) {
          score = evaluated.score;
          reasonBadge = evaluated.reason;
        }
      }
    }

    if (pendingInboxCount > 0 && score < 40) {
      score = 40;
      reasonBadge = `${pendingInboxCount} 条待确认`;
    }

    if (layout.desktopPins.includes(app.extensionId)) {
      score += 5;
    }

    const declaredCollections = readCollectionsFromWorkspace(app.workspaceRoot);
    const targetCollection =
      projection?.collection
      ?? declaredCollections[0]?.name
      ?? input.recordsStore.listCollectionNames(app.extensionId)[0];

    const previewItems: SpaceGlancePreviewItem[] = [];
    let metricText: string | undefined;

    if (targetCollection) {
      const listed = input.recordsStore.list(app.extensionId, targetCollection, {
        reviewState: 'accepted',
        limit: projection?.maxItems ?? 3,
      });
      const titleField = projection?.titleField ?? declaredCollections.find((c) => c.name === targetCollection)?.fields[0]?.key ?? 'title';
      const doneField = projection?.doneField;

      for (const rec of listed.records) {
        const rawTitle = rec.data[titleField] ?? rec.data.title ?? rec.data.name ?? rec.recordId;
        const title = String(rawTitle).trim().slice(0, 160) || rec.recordId;
        previewItems.push({
          recordId: rec.recordId,
          title,
          ...(doneField && typeof rec.data[doneField] === 'boolean' ? { done: rec.data[doneField] as boolean } : {}),
        });
      }

      if (projection?.metricLabel) {
        metricText = `${projection.metricLabel} · ${listed.total ?? listed.records.length}`;
      } else if ((listed.total ?? 0) > 0) {
        metricText = `${listed.total} 条记录`;
      }
    }

    candidates.push({
      appId: app.id,
      extensionId: app.extensionId,
      title: app.name,
      ...(app.icon ? { icon: app.icon } : {}),
      href: `/extensions/${encodeURIComponent(app.extensionId)}`,
      priorityScore: score,
      ...(reasonBadge ? { reasonBadge } : {}),
      ...(metricText ? { metricText } : {}),
      pendingInboxCount,
      pendingDecisionCount,
      previewItems,
      updatedAtMs: app.updatedAt,
    });
  }

  candidates.sort((a, b) => b.priorityScore - a.priorityScore || b.updatedAtMs - a.updatedAtMs);
  const topGlances = candidates.slice(0, 12);
  const dynamicCandidate = topGlances.find((item) => item.priorityScore >= 20) ?? topGlances[0] ?? null;

  return {
    glances: topGlances,
    recommendedMobileDynamicAppId: dynamicCandidate ? dynamicCandidate.appId : null,
    evaluatedAtMs: nowMs,
  };
}
