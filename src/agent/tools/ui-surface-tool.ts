import { randomUUID } from 'node:crypto';

import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Type } from '@sinclair/typebox';
import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  PRODUCT_DELIVERY_VERSION,
  UI_SURFACE_MAX_COMPONENTS,
  UI_SURFACE_MAX_FALLBACK_CHARS,
  UI_SURFACE_MAX_MESSAGES,
  UiSurfaceActionBindingsMapSchema,
  UiSurfaceDisplayModeSchema,
  UiSurfaceIdSchema,
  UiSurfaceStatusSchema,
  type A2uiV1ServerMessage,
  type AgentStreamUiSurfacePayload,
  type ProductDeliveryEnvelope,
  type UiSurfaceDisplayMode,
  type UiSurfaceStatus,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import {
  appendUiSurfaceDataPatches,
  getUiSurface,
  supersedeUiSurface,
  updateUiSurfaceState,
} from '../../storage/sqlite/ui-surface-repository.js';
import { projectA2uiV1MessagesToV09 } from '../../ui-surface/a2ui-projection.js';
import { persistA2uiSurface } from '../../ui-surface/surface-service.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('UiSurfaceTool');

type JsonValue = z.infer<ReturnType<typeof z.json>>;
type JsonObject = Record<string, JsonValue>;

const JsonObjectSchema = z.record(z.string(), z.json());
const CatalogIdSchema = z.string().trim().url().max(256);
const ComponentIdSchema = z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/);
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface UiSurfaceToolDeps {
  getConversationId: () => string | undefined;
  getTranscriptId: () => string | undefined;
  emitStreamEvent?: (payload: AgentStreamUiSurfacePayload) => void;
}

export type EmitA2uiSurfaceToolDetails =
  | { surfaceId: string; delivery: ProductDeliveryEnvelope }
  | { ok: false; error: string };

export type UpdateA2uiSurfaceToolDetails =
  | { ok: true; surfaceId: string; revision: number; status: UiSurfaceStatus }
  | { ok: false; error: string };

const EmitA2uiSurfaceToolSchema = Type.Object({
  title: Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'Concise user-facing title for the interactive surface (1-120 chars).',
  }),
  surfaceId: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Optional stable surface identifier (alphanumeric plus . _ : -). Auto-generated if omitted.',
  })),
  catalogId: Type.Optional(Type.String({
    maxLength: 256,
    description: `Optional A2UI catalog URI. Defaults to ${A2UI_V1_BASIC_CATALOG_ID}.`,
  })),
  preferredDisplayMode: Type.Optional(Type.Union([
    Type.Literal('inline'),
    Type.Literal('sidepane'),
    Type.Literal('modal'),
  ], {
    description: 'Preferred host placement: inline (default), sidepane, or modal.',
  })),
  components: Type.Array(Type.Record(Type.String(), Type.Unknown()), {
    minItems: 1,
    maxItems: UI_SURFACE_MAX_COMPONENTS,
    description: `Flat list of 1-${UI_SURFACE_MAX_COMPONENTS} A2UI v1.0 component objects. Must include a component with id "root".`,
  }),
  dataModel: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
    description: 'Optional initial JSON data model referenced by { "@path": "/..." } bindings.',
  })),
  replacesSurfaceId: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Optional ID of an earlier active surface in this conversation to mark superseded when issuing a revised replacement card.',
  })),
  actionBindings: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
    description:
      'Optional allowlisted action bindings keyed by Button action name. Each entry must be ' +
      '{ kind: "agent_turn", intent, lockOnSubmit?, supersedeOnUserMessage?, summaryTemplate? } or ' +
      '{ kind: "host_effect", effect }. Decision/form agent_turn actions lock the surface after one submission by default (once_per_surface) and remain active across follow-up questions unless supersedeOnUserMessage is true.',
  })),
  fallbackMarkdown: Type.String({
    minLength: 1,
    maxLength: UI_SURFACE_MAX_FALLBACK_CHARS,
    description: 'Concise readable Markdown fallback for non-A2UI clients (TUI, IM channels, share links).',
  }),
});

const UpdateA2uiSurfaceToolSchema = Type.Object({
  surfaceId: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Identifier of an existing A2UI surface owned by the current conversation.',
  }),
  dataPatches: Type.Optional(Type.Array(Type.Object({
    path: Type.String({
      minLength: 1,
      maxLength: 512,
      description: 'RFC 6901 JSON Pointer path starting with "/" (e.g. "/progress" or "/steps/0/status").',
    }),
    value: Type.Unknown({
      description: 'JSON-serializable value to write at the given pointer path.',
    }),
  }), {
    minItems: 1,
    maxItems: UI_SURFACE_MAX_MESSAGES,
    description: 'Optional list of data model patches applied via A2UI updateDataModel.',
  })),
  components: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), {
    minItems: 1,
    maxItems: UI_SURFACE_MAX_COMPONENTS,
    description: 'Optional A2UI v1.0 component definitions to upsert into the surface via updateComponents.',
  })),
  status: Type.Optional(Type.Union([
    Type.Literal('active'),
    Type.Literal('submitted'),
    Type.Literal('closed'),
  ], {
    description: 'Optional lifecycle status update: active, submitted, or closed.',
  })),
  title: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'Optional updated surface title.',
  })),
  fallbackMarkdown: Type.Optional(Type.String({
    minLength: 1,
    maxLength: UI_SURFACE_MAX_FALLBACK_CHARS,
    description: 'Optional updated readable Markdown fallback.',
  })),
});

interface EmitA2uiSurfaceInput {
  title: string;
  surfaceId?: string;
  replacesSurfaceId?: string;
  catalogId?: string;
  preferredDisplayMode?: UiSurfaceDisplayMode;
  components: unknown[];
  dataModel?: unknown;
  actionBindings?: unknown;
  fallbackMarkdown: string;
}

interface UpdateA2uiSurfaceInput {
  surfaceId: string;
  dataPatches?: Array<{ path: string; value: unknown }>;
  components?: unknown[];
  status?: UiSurfaceStatus;
  title?: string;
  fallbackMarkdown?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasUnsafeObjectKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasUnsafeObjectKey);
  }
  if (!isPlainObject(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) return true;
    if (hasUnsafeObjectKey(value[key])) return true;
  }
  return false;
}

function isValidJsonPointer(pointer: string): boolean {
  if (pointer === '/') return true;
  if (!pointer.startsWith('/') || pointer.length > 512) return false;
  const rawSegments = pointer.slice(1).split('/');
  for (const raw of rawSegments) {
    const decoded = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (UNSAFE_OBJECT_KEYS.has(decoded)) {
      return false;
    }
  }
  return true;
}

function extractChildIds(node: JsonObject): string[] {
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
  } else if (isPlainObject(children)) {
    if (Array.isArray(children.explicitList)) {
      for (const childId of children.explicitList) {
        if (typeof childId === 'string' && childId.length > 0) {
          ids.push(childId);
        }
      }
    }
    if (isPlainObject(children.template) && typeof children.template.componentId === 'string' && children.template.componentId.length > 0) {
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
      if (!isPlainObject(tab)) continue;
      if (typeof tab.child === 'string' && tab.child.length > 0) {
        ids.push(tab.child);
      } else if (typeof tab.contentChild === 'string' && tab.contentChild.length > 0) {
        ids.push(tab.contentChild);
      }
    }
  }

  return ids;
}

function detectComponentGraphCycle(byId: ReadonlyMap<string, JsonObject>): string | undefined {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  let cycleError: string | undefined;

  const visit = (id: string): boolean => {
    if (visiting.has(id)) {
      cycleError = `Cycle detected involving component "${id}"`;
      return false;
    }
    const node = byId.get(id);
    if (!node || visited.has(id)) {
      return true;
    }
    visiting.add(id);
    for (const childId of extractChildIds(node)) {
      if (!visit(childId)) {
        return false;
      }
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };

  if (byId.has('root')) {
    visit('root');
  }
  if (!cycleError) {
    for (const id of byId.keys()) {
      if (!visited.has(id) && !visit(id)) {
        break;
      }
    }
  }

  return cycleError;
}

function collectComponentsFromMessages(
  messages: unknown,
  byId: Map<string, JsonObject>,
): void {
  if (!Array.isArray(messages)) return;
  for (const msg of messages) {
    if (!isPlainObject(msg)) continue;
    let components: unknown;
    if (isPlainObject(msg.createSurface) && Array.isArray(msg.createSurface.components)) {
      components = msg.createSurface.components;
    } else if (isPlainObject(msg.updateComponents) && Array.isArray(msg.updateComponents.components)) {
      components = msg.updateComponents.components;
    }
    if (!Array.isArray(components)) continue;
    for (const comp of components) {
      if (isPlainObject(comp) && typeof comp.id === 'string' && comp.id.length > 0) {
        byId.set(comp.id, comp as JsonObject);
      }
    }
  }
}

function validateComponents(
  rawComponents: unknown,
  options: { requireRoot: boolean },
): { ok: true; components: JsonObject[] } | { ok: false; error: string } {
  if (!Array.isArray(rawComponents) || rawComponents.length === 0) {
    return { ok: false, error: 'components must be a non-empty array of A2UI component objects' };
  }
  if (rawComponents.length > UI_SURFACE_MAX_COMPONENTS) {
    return {
      ok: false,
      error: `components exceeds maximum limit of ${UI_SURFACE_MAX_COMPONENTS} (received ${rawComponents.length})`,
    };
  }

  const normalized: JsonObject[] = [];
  const byId = new Map<string, JsonObject>();

  for (let index = 0; index < rawComponents.length; index += 1) {
    const raw = rawComponents[index];
    if (!isPlainObject(raw)) {
      return { ok: false, error: `components[${index}] must be a plain object` };
    }
    if (hasUnsafeObjectKey(raw)) {
      return { ok: false, error: `components[${index}] contains a disallowed object key` };
    }
    const parsedJson = JsonObjectSchema.safeParse(raw);
    if (!parsedJson.success) {
      return {
        ok: false,
        error: `components[${index}] must contain only JSON-serializable values: ${parsedJson.error.issues[0]?.message ?? 'invalid JSON'}`,
      };
    }

    const record = parsedJson.data;
    const rawId = record.id;
    const parsedId = ComponentIdSchema.safeParse(rawId);
    if (!parsedId.success || UNSAFE_OBJECT_KEYS.has(parsedId.data)) {
      return {
        ok: false,
        error: `components[${index}].id must be a valid non-empty component ID matching /^[a-zA-Z0-9._:-]+$/`,
      };
    }
    if (byId.has(parsedId.data)) {
      return { ok: false, error: `Duplicate component id "${parsedId.data}"` };
    }

    const rawComponent = record.component;
    if (typeof rawComponent !== 'string' || !rawComponent.trim() || rawComponent.trim().length > 128) {
      return {
        ok: false,
        error: `components[${index}].component must be a non-empty component type name (1-128 chars)`,
      };
    }

    const cleanRecord: JsonObject = {
      ...record,
      id: parsedId.data,
      component: rawComponent.trim(),
    };
    byId.set(parsedId.data, cleanRecord);
    normalized.push(cleanRecord);
  }

  if (options.requireRoot) {
    if (!byId.has('root')) {
      return { ok: false, error: 'components must include a root component with id "root"' };
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const missingChildren = new Set<string>();
    let cycleError: string | undefined;

    const visit = (id: string, fromRoot: boolean): boolean => {
      if (visiting.has(id)) {
        cycleError = `Cycle detected involving component "${id}"`;
        return false;
      }
      const node = byId.get(id);
      if (!node) {
        if (fromRoot) missingChildren.add(id);
        return true;
      }
      if (visited.has(id)) {
        return true;
      }
      visiting.add(id);
      for (const childId of extractChildIds(node)) {
        if (!visit(childId, fromRoot)) {
          return false;
        }
      }
      visiting.delete(id);
      visited.add(id);
      return true;
    };

    visit('root', true);
    if (!cycleError) {
      for (const id of byId.keys()) {
        if (!visited.has(id) && !visit(id, false)) {
          break;
        }
      }
    }

    if (cycleError) {
      return { ok: false, error: cycleError };
    }
    if (missingChildren.size > 0) {
      return {
        ok: false,
        error: `Missing referenced component(s): ${[...missingChildren].join(', ')}`,
      };
    }
  }

  return { ok: true, components: normalized };
}

function errorResult(error: string): AgentToolResult<{ ok: false; error: string }> {
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error }) }],
    details: { ok: false, error },
  };
}

/** Creates the `emit_a2ui_surface` tool for persisting and emitting an interactive A2UI v1.0 surface. */
export function createEmitA2uiSurfaceTool(
  deps: UiSurfaceToolDeps,
): AgentTool<typeof EmitA2uiSurfaceToolSchema, EmitA2uiSurfaceToolDetails> {
  return {
    name: 'emit_a2ui_surface',
    label: '✨ Interactive UI Surface',
    description:
      'Emit a persistent, interactive A2UI v1.0 surface card in the current conversation (forms, comparison cards, progress boards, KPI + XopcChart dashboards). ' +
      'Prefer plain Markdown for normal answers, and use a lightweight L0 fenced ```chart JSON block (chat-charts) — NOT emit_a2ui_surface — for a standalone line/bar chart without KPI tiles or interactive controls. ' +
      'Emit at most 1 primary interactive surface per turn, always provide concise fallbackMarkdown, bind interactive button actions in actionBindings (e.g. agent_turn or host_effect), ' +
      'and keep surrounding chat prose to 1–2 short sentences without repeating card fields, prices, options, or metrics.',
    parameters: EmitA2uiSurfaceToolSchema,
    async execute(_toolCallId, rawParams) {
      const params = rawParams as EmitA2uiSurfaceInput;

      const conversationId = deps.getConversationId()?.trim();
      const transcriptId = deps.getTranscriptId()?.trim();
      if (!conversationId || !transcriptId) {
        return errorResult('Cannot emit A2UI surface: missing active conversation or transcript context');
      }

      const title = typeof params.title === 'string' ? params.title.trim() : '';
      if (!title || title.length > 120) {
        return errorResult('title must be a non-empty string between 1 and 120 characters');
      }

      let surfaceId: string;
      if (params.surfaceId !== undefined) {
        const parsedId = UiSurfaceIdSchema.safeParse(params.surfaceId);
        if (!parsedId.success) {
          return errorResult(
            `Invalid surfaceId: must be 1-128 characters matching /^[a-zA-Z0-9._:-]+$/`,
          );
        }
        surfaceId = parsedId.data;
      } else {
        surfaceId = `surface_${randomUUID()}`;
      }

      let catalogId: string = A2UI_V1_BASIC_CATALOG_ID;
      if (params.catalogId !== undefined) {
        const parsedCatalog = CatalogIdSchema.safeParse(params.catalogId);
        if (!parsedCatalog.success) {
          return errorResult('catalogId must be a valid URL (max 256 chars)');
        }
        catalogId = parsedCatalog.data;
      }

      const parsedDisplayMode = UiSurfaceDisplayModeSchema.safeParse(
        params.preferredDisplayMode ?? 'inline',
      );
      if (!parsedDisplayMode.success) {
        return errorResult('preferredDisplayMode must be one of "inline", "sidepane", or "modal"');
      }

      const fallbackMarkdown = typeof params.fallbackMarkdown === 'string' ? params.fallbackMarkdown.trim() : '';
      if (!fallbackMarkdown || fallbackMarkdown.length > UI_SURFACE_MAX_FALLBACK_CHARS) {
        return errorResult(
          `fallbackMarkdown must be a non-empty string (max ${UI_SURFACE_MAX_FALLBACK_CHARS} chars)`,
        );
      }

      const componentCheck = validateComponents(params.components, { requireRoot: true });
      if (!componentCheck.ok) {
        return errorResult(componentCheck.error);
      }

      let dataModel: JsonObject | undefined;
      if (params.dataModel !== undefined) {
        if (!isPlainObject(params.dataModel) || hasUnsafeObjectKey(params.dataModel)) {
          return errorResult('dataModel must be a plain JSON object without disallowed keys');
        }
        const parsedDataModel = JsonObjectSchema.safeParse(params.dataModel);
        if (!parsedDataModel.success) {
          return errorResult(
            `dataModel must contain only JSON-serializable values: ${parsedDataModel.error.issues[0]?.message ?? 'invalid JSON'}`,
          );
        }
        dataModel = parsedDataModel.data;
      }

      const parsedBindings = UiSurfaceActionBindingsMapSchema.safeParse(params.actionBindings ?? {});
      if (!parsedBindings.success) {
        const issue = parsedBindings.error.issues[0];
        const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
        return errorResult(`Invalid actionBindings: ${path}${issue?.message ?? 'malformed binding'}`);
      }

      for (const [actionName, binding] of Object.entries(parsedBindings.data)) {
        if (binding.kind === 'direct_capability') {
          return errorResult(
            `Action "${actionName}" cannot use direct_capability in LLM-emitted surfaces; only "agent_turn" and "host_effect" bindings are allowed`,
          );
        }
      }

      const messagesV1: A2uiV1ServerMessage[] = [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId,
            components: componentCheck.components,
            ...(dataModel !== undefined ? { dataModel } : {}),
          },
        },
      ];

      try {
        const { surface, presentation } = persistA2uiSurface({
          surfaceId,
          conversationId,
          transcriptId,
          title,
          catalogId,
          preferredDisplayMode: parsedDisplayMode.data,
          messagesV1,
          actionBindings: parsedBindings.data,
          fallbackMarkdown,
        });

        if (params.replacesSurfaceId !== undefined) {
          const parsedReplaced = UiSurfaceIdSchema.safeParse(params.replacesSurfaceId);
          if (parsedReplaced.success && parsedReplaced.data !== surface.surfaceId) {
            const superseded = supersedeUiSurface(parsedReplaced.data, conversationId);
            if (superseded) {
              deps.emitStreamEvent?.({
                surfaceId: superseded.surfaceId,
                kind: 'a2ui_surface',
                operation: 'close',
                revision: superseded.revision,
                title: superseded.title,
                status: 'closed',
                closeReason: 'superseded',
              });
            }
          }
        }

        const delivery: ProductDeliveryEnvelope = {
          version: PRODUCT_DELIVERY_VERSION,
          operation: 'created',
          presentation,
        };

        deps.emitStreamEvent?.({
          surfaceId: surface.surfaceId,
          kind: 'a2ui_surface',
          operation: 'open',
          revision: surface.revision,
          title: surface.title,
          status: surface.status,
          messagesV1: presentation.messagesV1,
          ...(presentation.messagesV09 ? { messagesV09: presentation.messagesV09 } : {}),
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                surfaceId: surface.surfaceId,
                revision: surface.revision,
                displayMode: surface.preferredDisplayMode,
              }),
            },
          ],
          details: {
            surfaceId: surface.surfaceId,
            delivery,
          },
        };
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.warn(
          { err, surfaceId, conversationId, phase: 'emit_a2ui_surface' },
          `Failed to persist A2UI surface: ${errorMessage}`,
        );
        return errorResult(`Failed to emit A2UI surface: ${errorMessage}`);
      }
    },
  };
}

/** Creates the `update_a2ui_surface` tool for patching data, components, or status of an existing surface. */
export function createUpdateA2uiSurfaceTool(
  deps: UiSurfaceToolDeps,
): AgentTool<typeof UpdateA2uiSurfaceToolSchema, UpdateA2uiSurfaceToolDetails> {
  return {
    name: 'update_a2ui_surface',
    label: '🔄 Update UI Surface',
    description:
      'Update an existing A2UI surface owned by the current conversation by appending data model patches, ' +
      'updating/replacing components, changing lifecycle status (active/submitted/closed), or refreshing title/fallbackMarkdown.',
    parameters: UpdateA2uiSurfaceToolSchema,
    async execute(_toolCallId, rawParams) {
      const params = rawParams as UpdateA2uiSurfaceInput;

      const conversationId = deps.getConversationId()?.trim();
      if (!conversationId) {
        return errorResult('Cannot update A2UI surface: missing active conversation context');
      }

      const parsedId = UiSurfaceIdSchema.safeParse(params.surfaceId);
      if (!parsedId.success) {
        return errorResult('Invalid surfaceId: must be 1-128 characters matching /^[a-zA-Z0-9._:-]+$/');
      }
      const surfaceId = parsedId.data;

      const hasDataPatches = params.dataPatches !== undefined;
      const hasComponents = params.components !== undefined;
      const hasStatus = params.status !== undefined;
      const hasTitle = params.title !== undefined;
      const hasFallback = params.fallbackMarkdown !== undefined;

      if (!hasDataPatches && !hasComponents && !hasStatus && !hasTitle && !hasFallback) {
        return errorResult(
          'At least one update field (dataPatches, components, status, title, or fallbackMarkdown) must be provided',
        );
      }

      let nextStatus: UiSurfaceStatus | undefined;
      if (hasStatus) {
        const parsedStatus = UiSurfaceStatusSchema.safeParse(params.status);
        if (!parsedStatus.success) {
          return errorResult('status must be one of "active", "submitted", or "closed"');
        }
        nextStatus = parsedStatus.data;
      }

      let nextTitle: string | undefined;
      if (hasTitle) {
        const trimmed = typeof params.title === 'string' ? params.title.trim() : '';
        if (!trimmed || trimmed.length > 120) {
          return errorResult('title must be a non-empty string between 1 and 120 characters');
        }
        nextTitle = trimmed;
      }

      let nextFallback: string | undefined;
      if (hasFallback) {
        const trimmed = typeof params.fallbackMarkdown === 'string' ? params.fallbackMarkdown.trim() : '';
        if (!trimmed || trimmed.length > UI_SURFACE_MAX_FALLBACK_CHARS) {
          return errorResult(
            `fallbackMarkdown must be a non-empty string (max ${UI_SURFACE_MAX_FALLBACK_CHARS} chars)`,
          );
        }
        nextFallback = trimmed;
      }

      const patchesV1: A2uiV1ServerMessage[] = [];
      let incomingComponents: JsonObject[] | undefined;

      if (hasComponents) {
        const componentCheck = validateComponents(params.components, { requireRoot: false });
        if (!componentCheck.ok) {
          return errorResult(componentCheck.error);
        }
        incomingComponents = componentCheck.components;
        patchesV1.push({
          version: A2UI_PROTOCOL_V1,
          updateComponents: {
            surfaceId,
            components: componentCheck.components,
          },
        });
      }

      if (hasDataPatches) {
        if (!Array.isArray(params.dataPatches) || params.dataPatches.length === 0) {
          return errorResult('dataPatches must be a non-empty array of { path, value } objects');
        }
        const remainingBudget = UI_SURFACE_MAX_MESSAGES - patchesV1.length;
        if (params.dataPatches.length > remainingBudget) {
          return errorResult(`Too many patches: maximum ${UI_SURFACE_MAX_MESSAGES} messages per update`);
        }

        for (let index = 0; index < params.dataPatches.length; index += 1) {
          const patch = params.dataPatches[index];
          if (!isPlainObject(patch) || typeof patch.path !== 'string' || !isValidJsonPointer(patch.path)) {
            return errorResult(
              `dataPatches[${index}].path must be a valid RFC 6901 JSON Pointer starting with "/"`,
            );
          }
          if (hasUnsafeObjectKey(patch.value)) {
            return errorResult(`dataPatches[${index}].value contains a disallowed object key`);
          }
          const parsedVal = z.json().safeParse(patch.value);
          if (!parsedVal.success) {
            return errorResult(
              `dataPatches[${index}].value must be JSON-serializable: ${parsedVal.error.issues[0]?.message ?? 'invalid JSON'}`,
            );
          }
          patchesV1.push({
            version: A2UI_PROTOCOL_V1,
            updateDataModel: {
              surfaceId,
              path: patch.path,
              value: parsedVal.data,
            },
          });
        }
      }

      try {
        const existing = getUiSurface(surfaceId);
        if (!existing) {
          return errorResult(`UI surface "${surfaceId}" not found`);
        }
        if (existing.conversationId !== conversationId) {
          log.warn(
            {
              surfaceId,
              expectedConversationId: conversationId,
              actualConversationId: existing.conversationId,
              phase: 'update_a2ui_surface',
            },
            'Rejected cross-conversation A2UI surface update',
          );
          return errorResult(`UI surface "${surfaceId}" not found in the current conversation`);
        }
        if (existing.kind !== 'a2ui_surface') {
          return errorResult(`UI surface "${surfaceId}" is not an A2UI surface`);
        }

        if (incomingComponents) {
          const mergedComponents = new Map<string, JsonObject>();
          collectComponentsFromMessages(existing.spec, mergedComponents);
          collectComponentsFromMessages(existing.dataPatches, mergedComponents);
          for (const comp of incomingComponents) {
            mergedComponents.set(comp.id as string, comp);
          }
          const cycleError = detectComponentGraphCycle(mergedComponents);
          if (cycleError) {
            return errorResult(cycleError);
          }
        }

        let updated = existing;

        if (patchesV1.length > 0) {
          const patched = appendUiSurfaceDataPatches({
            surfaceId,
            patches: patchesV1,
            ...(nextStatus && !nextTitle && !nextFallback ? { status: nextStatus } : {}),
          });
          if (!patched) {
            return errorResult(`UI surface "${surfaceId}" not found`);
          }
          updated = patched;
        }

        if (nextTitle !== undefined || nextFallback !== undefined || (nextStatus !== undefined && patchesV1.length === 0)) {
          const nextState = updateUiSurfaceState({
            surfaceId,
            ...(nextTitle !== undefined ? { title: nextTitle } : {}),
            ...(nextFallback !== undefined ? { fallbackMarkdown: nextFallback } : {}),
            ...(nextStatus !== undefined ? { status: nextStatus } : {}),
          });
          if (!nextState) {
            return errorResult(`UI surface "${surfaceId}" not found`);
          }
          updated = nextState;
        }

        const operation: AgentStreamUiSurfacePayload['operation'] =
          nextStatus === 'closed'
            ? 'close'
            : hasComponents
              ? 'patch_components'
              : hasDataPatches
                ? 'patch_data'
                : 'status';

        deps.emitStreamEvent?.({
          surfaceId: updated.surfaceId,
          kind: 'a2ui_surface',
          operation,
          revision: updated.revision,
          title: updated.title,
          status: updated.status,
          ...(updated.closeReason ? { closeReason: updated.closeReason } : {}),
          ...(patchesV1.length > 0
            ? {
                messagesV1: patchesV1,
                messagesV09: projectA2uiV1MessagesToV09(patchesV1),
              }
            : {}),
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                surfaceId: updated.surfaceId,
                revision: updated.revision,
                status: updated.status,
              }),
            },
          ],
          details: {
            ok: true,
            surfaceId: updated.surfaceId,
            revision: updated.revision,
            status: updated.status,
          },
        };
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.warn(
          { err, surfaceId, conversationId, phase: 'update_a2ui_surface' },
          `Failed to update A2UI surface: ${errorMessage}`,
        );
        return errorResult(`Failed to update A2UI surface: ${errorMessage}`);
      }
    },
  };
}
