import {
  PRODUCT_DELIVERY_VERSION,
  type ProductDeliveryEnvelope,
  type ProductReference,
} from '@xopcai/gateway-contract';

import type { SelfConfigChangeReceipt } from '../../self-config/index.js';
import type { XopcUseMode } from './xopc-use-tool.js';

export function deliveryForSelfConfigReceipt(
  receipt: SelfConfigChangeReceipt | undefined,
): ProductDeliveryEnvelope | undefined {
  if (!receipt) return undefined;
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation: 'updated',
    primary: {
      kind: 'settings',
      id: receipt.settingsSection,
      title: receipt.title,
      summary: receipt.summary,
      capabilities: receipt.canRollback ? ['open', 'rollback'] : ['open'],
    },
    presentation: {
      kind: 'config_change',
      changeId: receipt.changeId,
      tier: receipt.tier,
      target: receipt.target,
      title: receipt.title,
      canRollback: receipt.canRollback,
      changes: receipt.changes.slice(0, 20),
    },
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function deliveryText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function deliveryRevision(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return deliveryText(value);
}

function deliverySummary(...values: unknown[]): string | undefined {
  const value = values.map(deliveryText).find(Boolean);
  if (!value) return undefined;
  return value.length > 180 ? `${value.slice(0, 177)}…` : value;
}

export function deliveryForXopcResult(
  mode: XopcUseMode,
  command: string,
  result: unknown,
  dryRun: boolean,
): ProductDeliveryEnvelope | undefined {
  if (dryRun || command === 'delete') return undefined;
  const resultRecord = record(result);
  if (!resultRecord || resultRecord.ok === false) return undefined;
  if (command === 'list') {
    const rows = resultRecord.items ?? resultRecord.activations ?? resultRecord.apps;
    if (!Array.isArray(rows) || !['task', 'note', 'project', 'automation', 'local_app'].includes(mode)) return undefined;
    const field = mode === 'local_app' ? 'app' : mode;
    const items = rows.slice(0, 50).flatMap(row => {
      const reference = deliveryForXopcResult(mode, 'get', { [field]: row }, false)?.primary;
      return reference ? [{ ...reference, capabilities: ['open' as const] }] : [];
    });
    return {
      version: PRODUCT_DELIVERY_VERSION,
      operation: 'opened',
      presentation: {
        kind: 'table',
        items,
        truncated: rows.length > 50 || Boolean(resultRecord.nextCursor) || (typeof resultRecord.total === 'number' && resultRecord.total > items.length),
      },
    };
  }
  if (mode === 'note' && command === 'preview_edit') {
    const patch = record(resultRecord.patch);
    if (!patch || !Array.isArray(patch.operations)) return undefined;
    let remaining = 16000;
    let truncated = patch.operations.length > 20;
    const edits = patch.operations.slice(0, 20).flatMap(value => {
      const edit = record(value);
      if (!edit || edit.type !== 'replaceRange' || !Number.isSafeInteger(edit.from) || !Number.isSafeInteger(edit.to)
        || (edit.from as number) < 0 || (edit.to as number) < (edit.from as number) || typeof edit.markdown !== 'string') return [];
      const text = edit.markdown.slice(0, remaining);
      truncated ||= text.length < edit.markdown.length;
      remaining -= text.length;
      return [{ from: edit.from as number, to: edit.to as number, text }];
    });
    return {
      version: PRODUCT_DELIVERY_VERSION,
      operation: 'opened',
      presentation: { kind: 'diff', title: String(patch.summary ?? '').slice(0, 2000), edits, truncated },
    };
  }

  let source: Record<string, unknown> | undefined;
  let primary: ProductReference | undefined;
  if (mode === 'agent' && command === 'create' && resultRecord.ok === true) {
    source = record(resultRecord.agent);
    const id = deliveryText(source?.id);
    const profile = record(source?.profile);
    if (id) {
      primary = {
        kind: 'agent',
        id,
        title: deliveryText(profile?.name) ?? id,
        summary: deliverySummary(profile?.description),
        capabilities: ['open', 'edit'],
      };
    }
  } else if (mode === 'project') {
    const match = record(resultRecord.match);
    source = record(resultRecord.project) ?? record(match?.project) ?? match;
    const id = deliveryText(source?.id);
    if (id) {
      primary = {
        kind: 'project',
        id,
        title: deliveryText(source?.name) ?? 'Project',
        summary: deliverySummary(source?.description, source?.brief),
        status: deliveryText(source?.status),
        revision: deliveryRevision(source?.version),
        capabilities: ['open', 'edit', 'continue_in_chat'],
      };
    }
  } else if (mode === 'automation') {
    source = record(resultRecord.automation);
    const id = deliveryText(source?.id);
    if (id) {
      const enabled = source?.enabled === true;
      primary = {
        kind: 'automation',
        id,
        title: deliveryText(source?.name) ?? 'Automation',
        runId: deliveryText(record(resultRecord.run)?.id),
        summary: deliverySummary(source?.description),
        status: enabled ? 'enabled' : 'paused',
        revision: deliveryRevision(source?.updatedAtMs),
        projectId: deliveryText(source?.projectId),
        capabilities: ['open', 'edit', 'continue_in_chat', 'run', enabled ? 'pause' : 'resume'],
      };
    }
  } else if (mode === 'note') {
    source = record(resultRecord.note);
    const id = deliveryText(source?.id);
    if (id) {
      primary = {
        kind: 'note',
        id,
        title: deliveryText(source?.title) ?? 'Untitled note',
        summary: deliverySummary(source?.markdown),
        status: deliveryText(source?.status),
        revision: deliveryRevision(source?.remoteVersion ?? 1),
        projectId: deliveryText(resultRecord.projectId),
        capabilities: ['open', 'preview', 'edit', 'continue_in_chat', 'share'],
      };
    }
  } else if (mode === 'task') {
    source = record(resultRecord.task);
    const id = deliveryText(source?.id);
    if (id) {
      const phase = deliveryText(source?.phase);
      const operationalState = deliveryText(resultRecord.operationalState);
      const runCapability: ProductReference['capabilities'][number] | undefined =
        phase === 'ready' && (!operationalState || operationalState === 'idle') ? 'run' : undefined;
      primary = {
        kind: 'task',
        id,
        title: deliveryText(source?.title) ?? 'Task',
        status: operationalState ? `${phase}/${operationalState}` : phase,
        revision: deliveryRevision(source?.version) ?? deliveryRevision(source?.updatedAt),
        projectId: deliveryText(source?.projectId),
        capabilities: ['open', 'edit', 'continue_in_chat', ...(runCapability ? [runCapability] : [])],
      };
    }
  } else if (mode === 'task_run') {
    const run = record(resultRecord.run);
    const model = record(resultRecord.model);
    source = record(model?.task);
    const taskId = deliveryText(source?.id) ?? deliveryText(run?.taskId);
    if (taskId) {
      primary = {
        kind: 'task',
        id: taskId,
        title: deliveryText(source?.title) ?? 'Task',
        status: deliveryText(run?.status),
        revision: deliveryRevision(run?.version),
        projectId: deliveryText(source?.projectId),
        capabilities: ['open', 'continue_in_chat'],
      };
    }
  } else if (mode === 'local_app') {
    source = record(resultRecord.app);
    const snapshot = record(resultRecord.snapshot);
    const id = deliveryText(source?.id);
    if (id) {
      primary = {
        kind: 'local_app',
        id,
        title: deliveryText(source?.name) ?? 'Local app',
        summary: deliverySummary(source?.description, source?.idea),
        status: deliveryText(source?.installationState) ?? deliveryText(source?.status),
        revision: deliveryText(snapshot?.sourceHash),
        projectId: deliveryText(source?.projectId),
        capabilities: ['open', 'preview', 'edit', 'continue_in_chat', 'fix', 'run'],
      };
    }
  } else if (mode === 'chat_preview') {
    source = record(resultRecord.preview);
    const revision = record(resultRecord.revision);
    const id = deliveryText(source?.id);
    const sourceHash = deliveryText(revision?.sourceHash) ?? deliveryText(source?.latestRevision);
    if (id && sourceHash) {
      primary = {
        kind: 'chat_preview',
        id,
        title: deliveryText(source?.title) ?? 'Preview',
        status: 'preview_ready',
        revision: sourceHash,
        capabilities: ['preview', 'edit', 'continue_in_chat', 'fix'],
      };
    }
  } else if (mode === 'settings') {
    source = record(resultRecord.settings);
    const id = deliveryText(source?.section);
    if (id) {
      primary = {
        kind: 'settings',
        id,
        title: deliveryText(source?.title) ?? 'Settings',
        summary: deliverySummary(source?.summary),
        capabilities: ['open', 'configure', 'continue_in_chat'],
      };
    }
  }

  if (!primary) return undefined;
  const localAppSnapshotHash = mode === 'local_app'
    ? deliveryText(record(resultRecord.snapshot)?.sourceHash)
    : undefined;
  if (mode === 'local_app' && !localAppSnapshotHash) return undefined;
  const chatPreviewSourceHash = mode === 'chat_preview'
    ? deliveryText(record(resultRecord.revision)?.sourceHash) ?? deliveryText(record(resultRecord.preview)?.latestRevision)
    : undefined;
  if (mode === 'chat_preview' && !chatPreviewSourceHash) return undefined;
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation: (mode === 'task' && deliveryText(resultRecord.runId))
      || (mode === 'automation' && (command === 'run' || command === 'rerun'))
      ? 'started'
      : command === 'create'
        ? 'created'
        : command === 'get' || command === 'resolve_workspace' || mode === 'settings'
          ? 'opened'
          : command === 'validate'
            ? 'completed'
            : 'updated',
    primary,
    ...(mode === 'local_app' ? {
      presentation: {
        kind: 'inline_app' as const,
        reference: primary,
        snapshot: { sourceHash: localAppSnapshotHash! },
        preferredHeight: 480,
      },
    } : {}),
    ...(mode === 'chat_preview' ? {
      presentation: {
        kind: 'inline_preview' as const,
        reference: primary,
        sourceHash: chatPreviewSourceHash!,
        preferredHeight: Number(source?.preferredHeight) || 480,
      },
    } : {}),
  };
}
