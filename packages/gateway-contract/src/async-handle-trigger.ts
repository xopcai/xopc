export type AsyncHandleTriggerKind = 'command' | 'subagent';

export type AsyncHandleTriggerStatus =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'interrupted';

/**
 * Visible provenance for a detached background command or sub-agent completion
 * that woke an idle session; never sent back as model input.
 */
export interface AsyncHandleTrigger {
  handleId: string;
  kind: AsyncHandleTriggerKind;
  status: AsyncHandleTriggerStatus;
  label: string;
  durationSec?: number;
  output?: string;
}

const VALID_KINDS = new Set<string>(['command', 'subagent']);
const VALID_STATUSES = new Set<string>(['completed', 'failed', 'cancelled', 'timed_out', 'interrupted']);
const MAX_TRIGGER_LABEL_CHARS = 500;
const MAX_TRIGGER_OUTPUT_CHARS = 4_000;

const ENVELOPE_RE =
  /^(?:\[[^\]]+\]\s*)?<async_handle_completed\s+id="([^"]+)"\s+kind="(command|subagent)"\s+status="(completed|failed|cancelled|timed_out|interrupted)"(?:\s+duration_s="([^"]*)")?\s*>\r?\n([\s\S]*?)\r?\n<\/async_handle_completed>$/;

export function normalizeAsyncHandleTrigger(value: unknown): AsyncHandleTrigger | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const handleId = typeof row.handleId === 'string' ? row.handleId.trim() : '';
  const kind = typeof row.kind === 'string' ? row.kind : '';
  const status = typeof row.status === 'string' ? row.status : '';
  const label = typeof row.label === 'string' ? row.label.trim() : '';
  if (!handleId || !VALID_KINDS.has(kind) || !VALID_STATUSES.has(status) || !label) {
    return null;
  }
  const durationSec = typeof row.durationSec === 'number' && Number.isFinite(row.durationSec) && row.durationSec >= 0
    ? row.durationSec
    : undefined;
  const rawOutput = typeof row.output === 'string' ? row.output.trim() : '';
  const output = rawOutput
    ? (rawOutput.length > MAX_TRIGGER_OUTPUT_CHARS ? `${rawOutput.slice(0, MAX_TRIGGER_OUTPUT_CHARS)}…` : rawOutput)
    : undefined;
  return {
    handleId,
    kind: kind as AsyncHandleTriggerKind,
    status: status as AsyncHandleTriggerStatus,
    label: label.length > MAX_TRIGGER_LABEL_CHARS ? `${label.slice(0, MAX_TRIGGER_LABEL_CHARS)}…` : label,
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(output ? { output } : {}),
  };
}

/**
 * Parse a `<async_handle_completed ...>...</async_handle_completed>` envelope
 * produced by `formatAsyncHandleCompletionMessage` into structured UI metadata.
 */
export function parseAsyncHandleCompletionMessage(text: string): AsyncHandleTrigger | null {
  const trimmed = text.trim();
  if (!trimmed.includes('<async_handle_completed')) return null;
  const match = ENVELOPE_RE.exec(trimmed);
  if (!match) return null;

  const [, handleId, kind, status, durationRaw, inner] = match;
  if (!handleId || inner === undefined) return null;
  const lines = inner.split(/\r?\n/);
  const firstLine = lines[0] ?? '';
  let label = '';
  let bodyLines: string[];
  if (firstLine.startsWith('Label:')) {
    label = firstLine.slice('Label:'.length).trim();
    bodyLines = lines.slice(1);
  } else {
    label = handleId;
    bodyLines = lines;
  }

  const parsedDuration = durationRaw !== undefined && durationRaw !== '' ? Number(durationRaw) : NaN;
  const durationSec = Number.isFinite(parsedDuration) && parsedDuration >= 0 ? parsedDuration : undefined;
  const output = bodyLines.join('\n').trim();

  return normalizeAsyncHandleTrigger({
    handleId,
    kind,
    status,
    label: label || handleId,
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(output ? { output } : {}),
  });
}

export function isAsyncHandleClientMessageId(clientMessageId: unknown): boolean {
  return typeof clientMessageId === 'string' && clientMessageId.startsWith('async-handle:') && clientMessageId.length > 'async-handle:'.length;
}
