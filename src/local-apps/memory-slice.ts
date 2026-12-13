import {
  SpaceMemorySliceKeySchema,
  type SpaceMemorySliceKey,
  type SpaceMemorySliceResponse,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../storage/sqlite/index.js';

const SLICE_KEYWORDS: Record<SpaceMemorySliceKey, RegExp> = {
  'profile.locale_city': /城市|常驻|居住|时区|city|timezone|location|locale/i,
  'preferences.diet': /饮食|忌口|过敏|素食|咖啡|diet|allergy|food|coffee/i,
  'preferences.schedule': /作息|工作时间|起床|睡眠|日程|schedule|work hours|morning|evening/i,
  'finance.currency': /货币|币种|预算|记账|currency|budget|CNY|USD|JPY|EUR/i,
  'interests.topics': /兴趣|关注|阅读|领域|话题|topic|interest|reading|tech|ai/i,
};

/**
 * Returns strictly scoped, read-only summary slices of user memory for a Space.
 * Never returns raw conversations, credentials, or unrequested domains.
 */
export function readScopedSpaceMemorySlices(params: {
  appId: string;
  extensionId: string;
  requestedSlices: readonly string[];
  grantedSlices?: readonly SpaceMemorySliceKey[];
}): SpaceMemorySliceResponse {
  const validRequested: SpaceMemorySliceKey[] = [];
  for (const raw of params.requestedSlices) {
    const parsed = SpaceMemorySliceKeySchema.safeParse(raw);
    if (parsed.success && !validRequested.includes(parsed.data)) {
      validRequested.push(parsed.data);
    }
  }

  const allowedSet = new Set<SpaceMemorySliceKey>(params.grantedSlices ?? validRequested);
  const effectiveSlices = validRequested.filter((key) => allowedSet.has(key));
  const slices: Record<string, unknown> = {};

  let rows: Array<{ clean_text: string; section_title: string }> = [];
  try {
    const db = getSqliteDatabase();
    rows = db.prepare(`
      SELECT e.clean_text, e.section_title
      FROM memory_entries e
      INNER JOIN memory_docs d ON d.doc_id = e.doc_id
      WHERE d.kind IN ('profile', 'topic')
      ORDER BY e.pinned DESC, e.updated_at DESC
      LIMIT 120
    `).all() as Array<{ clean_text: string; section_title: string }>;
  } catch {
    rows = [];
  }

  for (const key of effectiveSlices) {
    const pattern = SLICE_KEYWORDS[key];
    const matched = rows
      .filter((row) => pattern.test(row.section_title) || pattern.test(row.clean_text))
      .slice(0, 5)
      .map((row) => row.clean_text.trim().slice(0, 160));
    slices[key] = matched;
  }

  return {
    appId: params.appId,
    extensionId: params.extensionId,
    grantedSlices: effectiveSlices,
    slices: slices as SpaceMemorySliceResponse['slices'],
  };
}
