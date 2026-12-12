import { z } from 'zod';

import { DurableState } from '../storage/sqlite/durable-state.js';

export const ATTENTION_SYNC_NAMESPACE = 'proactive.consumed-items';
const RETENTION_MS = 14 * 86_400_000;

export const AttentionSyncSurfaceSchema = z.enum(['mobile_starter', 'workbench', 'ada_chat', 'push', 'system']);
export type AttentionSyncSurface = z.infer<typeof AttentionSyncSurfaceSchema>;

export const AttentionSyncActionSchema = z.enum(['consumed', 'done', 'snoozed', 'muted']);
export type AttentionSyncAction = z.infer<typeof AttentionSyncActionSchema>;

export const AttentionConsumptionReceiptSchema = z.object({
  itemKey: z.string().trim().min(1).max(240),
  surface: AttentionSyncSurfaceSchema,
  action: AttentionSyncActionSchema,
  untilMs: z.number().int().positive().optional(),
  consumedAt: z.number().int().nonnegative(),
}).strict();
export type AttentionConsumptionReceipt = z.infer<typeof AttentionConsumptionReceiptSchema>;

export const ConsumeAttentionInputSchema = z.object({
  itemKey: z.string().trim().min(1).max(240),
  surface: AttentionSyncSurfaceSchema.default('mobile_starter'),
  action: AttentionSyncActionSchema.default('consumed'),
  untilMs: z.number().int().positive().optional(),
}).strict();
export type ConsumeAttentionInput = z.infer<typeof ConsumeAttentionInputSchema>;

function storeFor(ownerId: string): DurableState<AttentionConsumptionReceipt> {
  return new DurableState<AttentionConsumptionReceipt>(ATTENTION_SYNC_NAMESPACE, ownerId);
}

/**
 * Records a cross-surface consumption receipt so an item acted on in PC Workbench,
 * Ada Chat, or Mobile New-Chat Starters is suppressed across all other clients immediately.
 */
export function recordAttentionConsumption(
  ownerId: string,
  rawInput: ConsumeAttentionInput,
  now = Date.now(),
): AttentionConsumptionReceipt {
  const input = ConsumeAttentionInputSchema.parse(rawInput);
  const receipt: AttentionConsumptionReceipt = {
    itemKey: input.itemKey,
    surface: input.surface,
    action: input.action,
    ...(input.untilMs ? { untilMs: input.untilMs } : {}),
    consumedAt: now,
  };
  const store = storeFor(ownerId);
  store.set(input.itemKey, receipt);
  for (const [key, entry] of store.entries()) {
    if (entry && typeof entry.consumedAt === 'number' && entry.consumedAt < now - RETENTION_MS) {
      store.delete(key);
    }
  }
  return receipt;
}

export function clearAttentionConsumption(ownerId: string, itemKey: string): boolean {
  try {
    const store = storeFor(ownerId);
    if (!store.get(itemKey)) return false;
    store.delete(itemKey);
    return true;
  } catch {
    return false;
  }
}

export function listActiveConsumedAttentionKeys(ownerId: string, now = Date.now()): Set<string> {
  const active = new Set<string>();
  try {
    for (const [, raw] of storeFor(ownerId).entries()) {
      const parsed = AttentionConsumptionReceiptSchema.safeParse(raw);
      if (!parsed.success) continue;
      const receipt = parsed.data;
      if (receipt.action === 'snoozed' && receipt.untilMs && receipt.untilMs <= now) {
        continue;
      }
      active.add(receipt.itemKey);
    }
  } catch {
    // Ignore when database is uninitialized in isolated unit tests.
  }
  return active;
}

export function countAttentionConsumptions(ownerId: string, sinceMs = 0): number {
  try {
    let count = 0;
    for (const [, raw] of storeFor(ownerId).entries()) {
      const parsed = AttentionConsumptionReceiptSchema.safeParse(raw);
      if (parsed.success && parsed.data.consumedAt >= sinceMs) {
        count += 1;
      }
    }
    return count;
  } catch {
    return 0;
  }
}
