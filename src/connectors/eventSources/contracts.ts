import { z } from 'zod';

export const connectorScope = z.record(
  z.string(),
  z.union([z.string().min(1).max(256), z.array(z.string().max(64)).min(1).max(8)]),
);
export type Scope = z.infer<typeof connectorScope>;
export type Action = { id: string; fields: string[] };
export type ReadAction = (action: Action, args: Record<string, unknown>) => Promise<unknown>;
export type SnapshotItem = { id: string; version: string; text: string; timestamp?: number; partial?: boolean };
export type Snapshot = { identity: string; items: SnapshotItem[]; watermark?: string };
export interface PollDefinition {
  id: string;
  type: string;
  version: number;
  toolkit: string;
  example: Scope;
  managedChannel?(scope: Scope): string | undefined;
  normalize(scope: Scope): { resource: string; scope: Scope };
  actions(scope: Scope): Action[];
  read(scope: Scope, call: ReadAction, watermark?: string): Promise<Snapshot>;
}
export const factSchema = z.strictObject({
  itemId: z.string().min(1).max(256),
  version: z.string().min(1).max(256),
  text: z.string().max(3000),
  partial: z.boolean().optional(),
});
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid action response');
  return value as Record<string, unknown>;
}
export function list(value: unknown) {
  if (!Array.isArray(value) || value.length > 500) throw new Error('Incomplete action response');
  return value.map(object);
}
export function identifier(value: unknown) {
  if (
    (typeof value !== 'string' && !Number.isSafeInteger(value)) ||
    !String(value).trim() ||
    String(value).length > 220
  )
    throw new Error('Missing item identity');
  return String(value);
}
export const excerpt = (value: unknown) => (typeof value === 'string' ? value.slice(0, 3000) : '');
