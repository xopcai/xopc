import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  A2uiServerMessageSchema,
  UI_SURFACE_MAX_COMPONENTS,
  type A2uiProtocolVersion,
  type A2uiServerMessage,
} from '@xopcai/gateway-contract';

export type A2uiJsonValue =
  | string
  | number
  | boolean
  | null
  | A2uiJsonValue[]
  | { [key: string]: A2uiJsonValue };

export type A2uiJsonObject = { [key: string]: A2uiJsonValue };

export interface A2uiComponentRecord {
  id: string;
  component: string;
  [key: string]: A2uiJsonValue;
}

export interface A2uiSurfaceState {
  surfaceId: string;
  protocolVersion: A2uiProtocolVersion;
  catalogId: string;
  components: Map<string, A2uiComponentRecord>;
  dataModel: A2uiJsonValue;
  closed: boolean;
  revision: number;
}

export interface CreateA2uiSurfaceStateOptions {
  surfaceId: string;
  protocolVersion?: A2uiProtocolVersion;
  catalogId?: string;
  dataModel?: A2uiJsonValue;
  messages?: readonly unknown[];
}

export interface A2uiTreeValidationOptions {
  rootId?: string;
  requireAllReachable?: boolean;
}

export interface A2uiTreeValidationResult {
  valid: boolean;
  rootId: string | null;
  reachableIds: Set<string>;
  unreachableIds: string[];
  missingChildIds: string[];
  error?: string;
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ARRAY_INDEX_RE = /^(0|[1-9][0-9]*)$/;
export const MAX_A2UI_ARRAY_LENGTH = 500;

export function isA2uiPlainObject(value: unknown): value is A2uiJsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function cloneA2uiJson<T extends A2uiJsonValue>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(cloneA2uiJson) as T;
  }
  if (isA2uiPlainObject(value)) {
    const next: A2uiJsonObject = {};
    for (const [key, entry] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      next[key] = cloneA2uiJson(entry);
    }
    return next as T;
  }
  return value;
}

export function escapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Parses an RFC 6901 JSON Pointer (`/` or `/a/b/0`) into unescaped segments.
 * Returns `null` if the pointer is malformed or contains prototype-pollution keys.
 */
export function parseJsonPointer(pointer: string): string[] | null {
  if (pointer === '' || pointer === '/') {
    return [];
  }
  if (!pointer.startsWith('/')) {
    return null;
  }
  const rawSegments = pointer.slice(1).split('/');
  const segments: string[] = [];
  for (const raw of rawSegments) {
    const decoded = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (UNSAFE_OBJECT_KEYS.has(decoded)) {
      return null;
    }
    segments.push(decoded);
  }
  return segments;
}

/** Resolves an RFC 6901 JSON Pointer against `dataModel`. */
export function getA2uiDataPointer(
  dataModel: A2uiJsonValue,
  pointer: string,
): A2uiJsonValue | undefined {
  const segments = parseJsonPointer(pointer);
  if (segments === null) return undefined;
  let current: A2uiJsonValue = dataModel;

  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_RE.test(segment)) return undefined;
      const index = Number(segment);
      if (index < 0 || index >= current.length) return undefined;
      current = current[index]!;
      continue;
    }
    if (isA2uiPlainObject(current)) {
      if (!Object.hasOwn(current, segment)) return undefined;
      current = current[segment]!;
      continue;
    }
    return undefined;
  }

  return current;
}

function setPointerRecursive(
  current: A2uiJsonValue | undefined,
  segments: readonly string[],
  depth: number,
  value: A2uiJsonValue,
): A2uiJsonValue {
  if (depth >= segments.length) {
    return cloneA2uiJson(value);
  }

  const segment = segments[depth];
  if (segment === undefined || UNSAFE_OBJECT_KEYS.has(segment)) {
    return current ?? {};
  }

  if (Array.isArray(current)) {
    if (segment === '-') {
      if (current.length >= MAX_A2UI_ARRAY_LENGTH) {
        return current;
      }
      const next = current.slice();
      next.push(setPointerRecursive(undefined, segments, depth + 1, value));
      return next;
    }
    if (ARRAY_INDEX_RE.test(segment)) {
      const index = Number(segment);
      if (index >= MAX_A2UI_ARRAY_LENGTH || index > Math.min(current.length, MAX_A2UI_ARRAY_LENGTH)) {
        return current;
      }
      const next = current.slice();
      next[index] = setPointerRecursive(next[index], segments, depth + 1, value);
      return next;
    }
    // Non-numeric key on an array falls back to object container at this path.
  }

  const base: A2uiJsonObject = isA2uiPlainObject(current) ? { ...current } : {};
  const existingChild = Object.hasOwn(base, segment) ? base[segment] : undefined;
  base[segment] = setPointerRecursive(existingChild, segments, depth + 1, value);
  return base;
}

/**
 * Immutably sets a value at an RFC 6901 JSON Pointer inside `dataModel`.
 * Supports `/` root replacement, nested object creation, and array indexing / `-` append.
 */
export function setA2uiDataPointer(
  dataModel: A2uiJsonValue,
  pointer: string,
  value: A2uiJsonValue,
): A2uiJsonValue {
  const segments = parseJsonPointer(pointer);
  if (segments === null) {
    return dataModel;
  }
  if (segments.length === 0) {
    return cloneA2uiJson(value);
  }
  return setPointerRecursive(dataModel, segments, 0, value);
}

/**
 * Extracts a data binding pointer from either A2UI v1.0 (`{ '@path': '/foo' }`)
 * or v0.9 (`{ path: '/foo' }`). Returns `null` if the value is not a binding.
 */
export function extractA2uiBindingPath(value: unknown): string | null {
  if (!isA2uiPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  const key = keys[0];
  if (key === '@path' && typeof value['@path'] === 'string') {
    return value['@path'];
  }
  if (key === 'path' && typeof value.path === 'string') {
    return value.path;
  }
  return null;
}

export function resolvePointerWithScope(pointer: string, scopePath?: string): string {
  if (pointer === '' || pointer.startsWith('/')) {
    return pointer || '/';
  }
  if (!scopePath || scopePath === '/') {
    return `/${pointer}`;
  }
  const normalizedScope = scopePath.endsWith('/') ? scopePath.slice(0, -1) : scopePath;
  return `${normalizedScope}/${pointer}`;
}

/**
 * Resolves a literal value, v1.0 `{ '@path': ... }` binding, v0.9 `{ path: ... }` binding,
 * or composite array/object containing bindings against `dataModel`.
 */
export function resolveA2uiValue(
  value: unknown,
  dataModel: A2uiJsonValue,
  scopePath?: string,
): A2uiJsonValue | undefined {
  if (value === undefined) return undefined;
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  const bindingPath = extractA2uiBindingPath(value);
  if (bindingPath !== null) {
    const absolutePath = resolvePointerWithScope(bindingPath, scopePath);
    return getA2uiDataPointer(dataModel, absolutePath);
  }

  if (Array.isArray(value)) {
    const resolved: A2uiJsonValue[] = [];
    for (const item of value) {
      const entry = resolveA2uiValue(item, dataModel, scopePath);
      if (entry !== undefined) {
        resolved.push(entry);
      }
    }
    return resolved;
  }

  if (isA2uiPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1) {
      const onlyKey = keys[0];
      if (onlyKey === 'literalString' && typeof value.literalString === 'string') {
        return value.literalString;
      }
      if (onlyKey === 'literalNumber' && typeof value.literalNumber === 'number') {
        return value.literalNumber;
      }
      if (onlyKey === 'literalBoolean' && typeof value.literalBoolean === 'boolean') {
        return value.literalBoolean;
      }
      if (onlyKey === 'literalArray' && Array.isArray(value.literalArray)) {
        return cloneA2uiJson(value.literalArray);
      }
    }

    const resolved: A2uiJsonObject = {};
    for (const [key, entry] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      const resolvedEntry = resolveA2uiValue(entry, dataModel, scopePath);
      if (resolvedEntry !== undefined) {
        resolved[key] = resolvedEntry;
      }
    }
    return resolved;
  }

  return undefined;
}

/**
 * Resolves an A2UI action context specification (either a key-value map or an array of
 * `{ key, value }` entries) into a flat JSON object ready for `A2uiClientActionEnvelope`.
 */
export function resolveA2uiActionContext(
  contextSpec: unknown,
  dataModel: A2uiJsonValue,
  scopePath?: string,
): A2uiJsonObject {
  const result: A2uiJsonObject = {};
  if (contextSpec === undefined || contextSpec === null) {
    return result;
  }

  if (Array.isArray(contextSpec)) {
    for (const item of contextSpec) {
      if (!isA2uiPlainObject(item) || typeof item.key !== 'string' || !item.key) continue;
      if (UNSAFE_OBJECT_KEYS.has(item.key)) continue;
      const resolved = resolveA2uiValue(item.value, dataModel, scopePath);
      if (resolved !== undefined) {
        result[item.key] = resolved;
      }
    }
    return result;
  }

  if (isA2uiPlainObject(contextSpec)) {
    for (const [key, rawValue] of Object.entries(contextSpec)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      const resolved = resolveA2uiValue(rawValue, dataModel, scopePath);
      if (resolved !== undefined) {
        result[key] = resolved;
      }
    }
  }

  return result;
}

function normalizeComponentRecord(raw: unknown): A2uiComponentRecord | null {
  if (!isA2uiPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (typeof raw.component !== 'string' || raw.component.length === 0) return null;
  return cloneA2uiJson(raw) as A2uiComponentRecord;
}

function getMessageSurfaceId(message: A2uiServerMessage): string {
  if ('createSurface' in message) return message.createSurface.surfaceId;
  if ('updateComponents' in message) return message.updateComponents.surfaceId;
  if ('updateDataModel' in message) return message.updateDataModel.surfaceId;
  return message.deleteSurface.surfaceId;
}

/** Creates an initial A2UI surface state and optionally applies initial wire messages. */
export function createA2uiSurfaceState(options: CreateA2uiSurfaceStateOptions): A2uiSurfaceState {
  const initial: A2uiSurfaceState = {
    surfaceId: options.surfaceId,
    protocolVersion: options.protocolVersion ?? A2UI_PROTOCOL_V1,
    catalogId: options.catalogId ?? A2UI_V1_BASIC_CATALOG_ID,
    components: new Map(),
    dataModel: options.dataModel !== undefined ? cloneA2uiJson(options.dataModel) : {},
    closed: false,
    revision: 0,
  };

  if (options.messages && options.messages.length > 0) {
    return applyA2uiMessages(initial, options.messages);
  }
  return initial;
}

/**
 * Applies a batch of A2UI v1.0 / v0.9 server messages immutably onto `state`.
 * Ignores invalid messages or messages addressed to a different `surfaceId`.
 */
export function applyA2uiMessages(
  state: A2uiSurfaceState,
  rawMessages: readonly unknown[],
): A2uiSurfaceState {
  if (rawMessages.length === 0) return state;

  let surfaceId = state.surfaceId;
  let protocolVersion = state.protocolVersion;
  let catalogId = state.catalogId;
  let components: Map<string, A2uiComponentRecord> | null = null;
  let dataModel = state.dataModel;
  let closed = state.closed;
  let revision = state.revision;
  let changed = false;

  const ensureComponents = () => {
    if (!components) {
      components = new Map(state.components);
    }
    return components;
  };

  for (const raw of rawMessages) {
    const parsed = A2uiServerMessageSchema.safeParse(raw);
    if (!parsed.success) continue;
    const message = parsed.data;
    const msgSurfaceId = getMessageSurfaceId(message);

    if (surfaceId && msgSurfaceId !== surfaceId) {
      continue;
    }
    if (!surfaceId) {
      surfaceId = msgSurfaceId;
    }

    if ('createSurface' in message) {
      protocolVersion = message.version;
      catalogId = message.createSurface.catalogId;
      closed = false;

      if (message.version === A2UI_PROTOCOL_V1) {
        if (message.createSurface.components !== undefined) {
          const nextMap = new Map<string, A2uiComponentRecord>();
          for (const rawComp of message.createSurface.components) {
            const comp = normalizeComponentRecord(rawComp);
            if (!comp) continue;
            if (!nextMap.has(comp.id) && nextMap.size >= UI_SURFACE_MAX_COMPONENTS) break;
            nextMap.set(comp.id, comp);
          }
          components = nextMap;
        }
        if (message.createSurface.dataModel !== undefined) {
          dataModel = cloneA2uiJson(message.createSurface.dataModel as A2uiJsonValue);
        }
      }

      revision += 1;
      changed = true;
      continue;
    }

    if ('updateComponents' in message) {
      const target = ensureComponents();
      for (const rawComp of message.updateComponents.components) {
        const comp = normalizeComponentRecord(rawComp);
        if (!comp) continue;
        if (!target.has(comp.id) && target.size >= UI_SURFACE_MAX_COMPONENTS) break;
        target.set(comp.id, comp);
      }
      revision += 1;
      changed = true;
      continue;
    }

    if ('updateDataModel' in message) {
      dataModel = setA2uiDataPointer(
        dataModel,
        message.updateDataModel.path,
        message.updateDataModel.value,
      );
      revision += 1;
      changed = true;
      continue;
    }

    if ('deleteSurface' in message) {
      closed = true;
      revision += 1;
      changed = true;
    }
  }

  if (!changed) return state;

  return {
    surfaceId,
    protocolVersion,
    catalogId,
    components: components ?? state.components,
    dataModel,
    closed,
    revision,
  };
}

/** Extracts direct child component IDs from an A2UI component node for graph traversal. */
export function extractA2uiChildIds(node: A2uiComponentRecord): string[] {
  const ids: string[] = [];

  if (typeof node.child === 'string' && node.child.length > 0) {
    ids.push(node.child);
  }

  if (typeof node.contentChild === 'string' && node.contentChild.length > 0) {
    ids.push(node.contentChild);
  }

  if (typeof node.entryPointChild === 'string' && node.entryPointChild.length > 0) {
    ids.push(node.entryPointChild);
  }

  const children = node.children;
  if (Array.isArray(children)) {
    for (const childId of children) {
      if (typeof childId === 'string' && childId.length > 0) {
        ids.push(childId);
      }
    }
  } else if (isA2uiPlainObject(children)) {
    if (Array.isArray(children.explicitList)) {
      for (const childId of children.explicitList) {
        if (typeof childId === 'string' && childId.length > 0) {
          ids.push(childId);
        }
      }
    }
    if (isA2uiPlainObject(children.template) && typeof children.template.componentId === 'string') {
      ids.push(children.template.componentId);
    }
  }

  const tabItems = Array.isArray(node.tabItems)
    ? node.tabItems
    : Array.isArray(node.tabs)
      ? node.tabs
      : null;

  if (tabItems) {
    for (const tab of tabItems) {
      if (!isA2uiPlainObject(tab)) continue;
      if (typeof tab.child === 'string' && tab.child.length > 0) {
        ids.push(tab.child);
      } else if (typeof tab.contentChild === 'string' && tab.contentChild.length > 0) {
        ids.push(tab.contentChild);
      }
    }
  }

  return ids;
}

/**
 * Validates the component adjacency list for:
 * - component count cap (`UI_SURFACE_MAX_COMPONENTS` = 120)
 * - presence of the root component (`'root'` by default)
 * - cycle freedom across the entire component graph (3-color DFS)
 * - missing child references reachable from root
 * - root reachability reporting (`reachableIds` & `unreachableIds`)
 */
export function validateA2uiTree(
  components: Map<string, A2uiComponentRecord>,
  options: A2uiTreeValidationOptions = {},
): A2uiTreeValidationResult {
  const rootId = options.rootId ?? 'root';

  if (components.size === 0) {
    return {
      valid: false,
      rootId: null,
      reachableIds: new Set(),
      unreachableIds: [],
      missingChildIds: [],
      error: 'Surface contains no components',
    };
  }

  if (components.size > UI_SURFACE_MAX_COMPONENTS) {
    return {
      valid: false,
      rootId: null,
      reachableIds: new Set(),
      unreachableIds: [],
      missingChildIds: [],
      error: `Surface exceeds maximum component limit (${UI_SURFACE_MAX_COMPONENTS})`,
    };
  }

  if (!components.has(rootId)) {
    return {
      valid: false,
      rootId: null,
      reachableIds: new Set(),
      unreachableIds: [...components.keys()],
      missingChildIds: [],
      error: `Missing root component "${rootId}"`,
    };
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const reachableIds = new Set<string>();
  const missingChildSet = new Set<string>();
  let cycleError: string | undefined;

  const visit = (id: string, fromRoot: boolean): boolean => {
    if (visiting.has(id)) {
      cycleError = `Cycle detected involving component "${id}"`;
      return false;
    }
    const node = components.get(id);
    if (!node) {
      if (fromRoot) missingChildSet.add(id);
      return true;
    }
    if (fromRoot) {
      reachableIds.add(id);
    }
    if (visited.has(id)) {
      return true;
    }

    visiting.add(id);
    const childIds = extractA2uiChildIds(node);
    for (const childId of childIds) {
      if (!visit(childId, fromRoot)) {
        return false;
      }
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };

  // Traverse from root first to establish reachability and detect cycles / missing refs.
  visit(rootId, true);

  // Also scan any unvisited components to ensure disconnected cycles are rejected.
  if (!cycleError) {
    for (const id of components.keys()) {
      if (!visited.has(id)) {
        if (!visit(id, false)) break;
      }
    }
  }

  const unreachableIds = [...components.keys()].filter((id) => !reachableIds.has(id));
  const missingChildIds = [...missingChildSet];

  if (cycleError) {
    return {
      valid: false,
      rootId,
      reachableIds,
      unreachableIds,
      missingChildIds,
      error: cycleError,
    };
  }

  if (missingChildIds.length > 0) {
    return {
      valid: false,
      rootId,
      reachableIds,
      unreachableIds,
      missingChildIds,
      error: `Missing referenced component(s): ${missingChildIds.join(', ')}`,
    };
  }

  if (options.requireAllReachable && unreachableIds.length > 0) {
    return {
      valid: false,
      rootId,
      reachableIds,
      unreachableIds,
      missingChildIds,
      error: `Unreachable component(s): ${unreachableIds.join(', ')}`,
    };
  }

  return {
    valid: true,
    rootId,
    reachableIds,
    unreachableIds,
    missingChildIds,
  };
}
