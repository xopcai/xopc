import { randomUUID } from 'node:crypto';

import type { ZodObject } from 'zod';

import { registerBusinessEvent } from '../automations/events/event-catalog.js';

export const shadowMode = () => process.env.XOPC_EVENT_CENTER === 'shadow';
export const eventCenterEnabled = () => (process.env.XOPC_EVENT_CENTER ?? '1') === '1' || shadowMode();

export interface SourceChange {
  nativeId: string;
  occurredAtMs?: number;
  version?: number;
  type?: string;
  resource: string;
  partition?: string;
  payload: Record<string, unknown>;
}

export interface EventSource {
  id: string;
  type: string;
  version: number;
  schema: ZodObject;
  /** Only for full state snapshots with a strictly increasing, native sequence field. */
  snapshotOrderField?: string;
  resource?: string;
  /** Static aliases require a fixed resource. Resolve variable resources separately. */
  aliases?: readonly string[];
  aliasesFor?: (resource: string) => readonly string[];
  /** Local authorization check, called before reading, routing or adopting a resource. */
  canRead?: (resource: string) => boolean;
  watch?: (push: (item: SourceChange) => void, signal: AbortSignal) => void;
  read?: (cursor: string | undefined, signal: AbortSignal) => Promise<{ cursor: string; items: SourceChange[] }>;
}

export const sources = new Map<string, { grant: string; spec: EventSource }>();

export function registerEventSource(extension: string, spec: EventSource, hostGrant?: string) {
  return registerInstance(`extension:${extension}:${spec.id}`, extension, spec, hostGrant);
}

export function registerConnectedSource(source: string, spec: EventSource, grant: string) {
  if (!/^connected:[a-f0-9]{64}$/.test(source)) throw new Error('Invalid connected source');
  return registerInstance(source, 'connected', spec, grant);
}

function registerInstance(source: string, extension: string, spec: EventSource, hostGrant?: string) {
  if (
    sources.has(source) ||
    !extension ||
    extension.includes(':') ||
    (spec.aliases?.length && !spec.resource) ||
    (spec.resource !== undefined && (!spec.resource.trim() || spec.resource.trim() !== spec.resource)) ||
    (spec.canRead !== undefined && typeof spec.canRead !== 'function') ||
    (spec.aliasesFor !== undefined && typeof spec.aliasesFor !== 'function') ||
    (spec.watch !== undefined && typeof spec.watch !== 'function') ||
    (spec.read !== undefined && typeof spec.read !== 'function') ||
    (spec.snapshotOrderField !== undefined && !Object.hasOwn(spec.schema.shape, spec.snapshotOrderField)) ||
    !/^[\w.-]+$/.test(spec.id) ||
    !/^[\w.-]+$/.test(spec.type) ||
    !Number.isSafeInteger(spec.version) ||
    spec.version < 1 ||
    (!spec.read && !spec.watch && !source.startsWith('connected:'))
  ) {
    throw new Error('Invalid or duplicate event source');
  }
  const item = {
    grant: hostGrant ?? randomUUID(),
    spec: Object.freeze({
      ...spec,
      aliases: spec.aliases ? Object.freeze([...spec.aliases]) : undefined,
      schema: spec.schema.strict(),
    }),
  };
  const release = registerBusinessEvent({
    source,
    type: spec.type,
    schemaVersion: spec.version,
    defaultTrust: 'connector',
    subjectKind: 'resource',
    payloadSchema: item.spec.schema,
    description: spec.id,
  });
  sources.set(source, item);
  return () => {
    if (sources.get(source) === item) {
      sources.delete(source);
      release();
    }
  };
}

export function sourceGrant(source: string, type: string) {
  if (source === 'tasks' && type === 'task.changed.v2') return 'tasks-v2';
  const item = sources.get(source);
  return item?.spec.type === type ? item.grant : undefined;
}

export function readable(source: string, resource: string) {
  const spec = sources.get(source)?.spec;
  if (!spec || (spec.resource && spec.resource !== resource)) return false;
  try {
    return !spec.canRead || spec.canRead(resource) === true;
  } catch {
    return false;
  }
}

export function availableSources() {
  return [
    { source: 'tasks', type: 'task.changed.v2', version: 1, push: true, pull: false, ordered: false },
    ...Array.from(sources)
      .filter(
        ([source, { spec }]) => !source.startsWith('connected:') && (!spec.resource || readable(source, spec.resource)),
      )
      .map(([source, item]) => ({
        source,
        type: item.spec.type,
        version: item.spec.version,
        push: !!item.spec.watch,
        pull: !!item.spec.read,
        ordered: !!item.spec.snapshotOrderField,
        fields: Object.keys(item.spec.schema.shape),
        ...(item.spec.resource ? { resource: item.spec.resource } : {}),
      })),
  ];
}
