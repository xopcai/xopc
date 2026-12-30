import type { AgentMessage } from '@earendil-works/pi-agent-core';

export const COMPACTED_ARTIFACT_INDEX_OPEN = '<compacted_artifact_index>';
export const COMPACTED_ARTIFACT_INDEX_CLOSE = '</compacted_artifact_index>';

const MAX_ARTIFACT_ENTRIES = 16;
const MAX_ARTIFACT_INDEX_CHARS = 1_200;
const MAX_SINGLE_ENTRY_CHARS = 240;

const STRIP_INDEX_RE = /<compacted_artifact_index>[\s\S]*?<\/compacted_artifact_index>/gi;

/** Matches explicit workspace/xopc/storage/file URIs in text. */
const ARTIFACT_URI_RE = /\b(?:xopc:\/\/(?:workspace\/file\?[^\s"'`<>()[\]{}]+|open\?[^\s"'`<>()[\]{}]+)|storage:\/\/[^\s"'`<>()[\]{},;]+|file:\/\/\/[^\s"'`<>()[\]{},;]+)/g;

/** Matches absolute POSIX/Windows paths or workspace-relative file paths (requiring extension or >=2 segments for prose safety). */
const FILE_PATH_RE = /(?:^|[\s"'`(\[:=])((?:\/(?:workspace|Users|home|tmp|var|opt|srv|app)\/[^\s"'`<>()[\]{},;]+|[A-Za-z]:\\[^\s"'`<>()[\]{},;]+|(?:\.\.?\/)?(?:src|docs|packages|apps|evals|scripts|artifacts|web|electron|reports|outputs|deliverables)\/(?:[^\s"'`<>()[\]{},;]+\/[^\s"'`<>()[\]{},;]+|[^\s"'`<>()[\]{},;]+\.[A-Za-z0-9]{1,10})))/g;

const SAFE_XOPC_URI_PARAMS = new Set(['path', 'kind', 'id']);

const PATH_ARG_KEYS = new Set([
  'path',
  'filePath',
  'file_path',
  'outputPath',
  'output_path',
  'targetPath',
  'target_path',
  'dest',
  'destination',
  'artifactPath',
  'artifact_path',
  'downloadPath',
  'download_path',
  'uri',
]);

const PATH_ARRAY_KEYS = new Set([
  'files',
  'paths',
  'filePaths',
  'file_paths',
  'artifacts',
  'publishedFiles',
  'outputFiles',
]);

const IGNORED_PATH_SEGMENTS_RE = /(?:^|\/)(?:node_modules|\.git|\.pnpm-store|\.vite|__pycache__)(?:\/|$)/i;

function sanitizeUriCandidate(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'xopc:') {
      const safeParams = new URLSearchParams();
      for (const [k, v] of parsed.searchParams.entries()) {
        if (SAFE_XOPC_URI_PARAMS.has(k)) safeParams.append(k, v);
      }
      const query = safeParams.toString();
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}${query ? `?${query}` : ''}`;
    }
    if (protocol === 'storage:' || protocol === 'file:') {
      // Never retain presigned tokens, signatures, or query secrets in compacted summaries.
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    }
    return null;
  } catch {
    return null;
  }
}

function cleanCandidate(raw: string): string | null {
  let candidate = raw.trim().replace(/[.,;:!?)'"`\]}]+$/g, '');
  if (!candidate || candidate.length < 3 || candidate.length > MAX_SINGLE_ENTRY_CHARS) return null;
  if (/[\r\n\t\0]/.test(candidate)) return null;
  if (IGNORED_PATH_SEGMENTS_RE.test(candidate.replace(/\\/g, '/'))) return null;

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    const sanitized = sanitizeUriCandidate(candidate);
    if (!sanitized || sanitized.length > MAX_SINGLE_ENTRY_CHARS) return null;
    return sanitized;
  }

  // Support both POSIX and Windows (`C:\...`) paths.
  const normalizedSlashes = candidate.replace(/\\/g, '/').replace(/\/+$/g, '');
  if (!normalizedSlashes.includes('/')) return null;
  const base = normalizedSlashes.slice(normalizedSlashes.lastIndexOf('/') + 1);
  if (!base || base === '.' || base === '..') return null;
  return candidate.replace(/[\\/]+$/g, '');
}

function recordCandidate(mruOrder: string[], raw: string): void {
  const cleaned = cleanCandidate(raw);
  if (!cleaned) return;
  const existingIdx = mruOrder.indexOf(cleaned);
  if (existingIdx !== -1) {
    mruOrder.splice(existingIdx, 1);
  }
  mruOrder.push(cleaned);
}

function scanTextForArtifacts(text: string, mruOrder: string[]): void {
  if (!text) return;

  ARTIFACT_URI_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ARTIFACT_URI_RE.exec(text)) !== null) {
    if (match[0]) recordCandidate(mruOrder, match[0]);
  }

  FILE_PATH_RE.lastIndex = 0;
  while ((match = FILE_PATH_RE.exec(text)) !== null) {
    if (match[1]) recordCandidate(mruOrder, match[1]);
  }
}

function scanStructuredObject(value: unknown, mruOrder: string[], depth = 0): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    scanTextForArtifacts(value, mruOrder);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 32)) {
      scanStructuredObject(item, mruOrder, depth + 1);
    }
    return;
  }
  if (typeof value !== 'object') return;

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (PATH_ARG_KEYS.has(key) && typeof entry === 'string') {
      recordCandidate(mruOrder, entry);
      continue;
    }
    if (PATH_ARRAY_KEYS.has(key) && Array.isArray(entry)) {
      for (const item of entry.slice(0, 24)) {
        if (typeof item === 'string') {
          recordCandidate(mruOrder, item);
        } else if (item && typeof item === 'object') {
          scanStructuredObject(item, mruOrder, depth + 1);
        }
      }
      continue;
    }
    if (typeof entry === 'string') {
      scanTextForArtifacts(entry, mruOrder);
    } else if (entry && typeof entry === 'object') {
      scanStructuredObject(entry, mruOrder, depth + 1);
    }
  }
}

/** Extract entries from an existing `<compacted_artifact_index>` block so multi-generation compactions retain them. */
export function parseCompactedArtifactIndex(text: string | undefined): string[] {
  if (!text) return [];
  const results: string[] = [];
  STRIP_INDEX_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = STRIP_INDEX_RE.exec(text)) !== null) {
    const inner = match[0]
      .replace(/^<compacted_artifact_index>/i, '')
      .replace(/<\/compacted_artifact_index>$/i, '');
    for (const line of inner.split(/\r?\n/)) {
      const stripped = line.trim().replace(/^[-*]\s+/, '').replace(/^`(.+)`$/, '$1');
      if (stripped) recordCandidate(results, stripped);
    }
  }
  return results;
}

/** Remove any model-parroted `<compacted_artifact_index>` blocks before appending the authoritative mechanical index. */
export function stripCompactedArtifactIndex(text: string): string {
  return text.replace(STRIP_INDEX_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Deterministically builds a bounded `<compacted_artifact_index>` ledger from compacted
 * transcript messages and any inherited prior compaction index.
 *
 * Entries are ordered by most-recent reference and evicted strictly from the oldest end
 * so paths and URIs are never truncated mid-string.
 */
export function buildCompactedArtifactIndex(
  messages: readonly AgentMessage[],
  previousSummary?: string,
): string {
  const mruOrder: string[] = [];

  for (const inherited of parseCompactedArtifactIndex(previousSummary)) {
    recordCandidate(mruOrder, inherited);
  }

  for (const message of messages) {
    const rec = message as unknown as Record<string, unknown>;
    const content = rec.content;
    if (typeof content === 'string') {
      scanTextForArtifacts(content, mruOrder);
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') {
          scanTextForArtifacts(b.text, mruOrder);
        } else if (b.type === 'toolCall') {
          scanStructuredObject(b.arguments ?? b.input, mruOrder);
        }
      }
    }
    if (rec.details && typeof rec.details === 'object') {
      scanStructuredObject(rec.details, mruOrder);
    }
  }

  if (mruOrder.length === 0) return '';

  // Keep the most recent entries within both count and character budgets, never truncating an entry mid-string.
  const recentCandidates = mruOrder.slice(-MAX_ARTIFACT_ENTRIES);
  const selected: string[] = [];
  const overhead = COMPACTED_ARTIFACT_INDEX_OPEN.length + COMPACTED_ARTIFACT_INDEX_CLOSE.length + 2;
  let usedChars = overhead;

  for (let i = recentCandidates.length - 1; i >= 0; i -= 1) {
    const entry = recentCandidates[i]!;
    const line = `- ${entry}`;
    const addition = line.length + (selected.length > 0 ? 1 : 0);
    if (usedChars + addition > MAX_ARTIFACT_INDEX_CHARS) break;
    usedChars += addition;
    selected.push(line);
  }

  if (selected.length === 0) return '';
  selected.reverse();

  return [
    COMPACTED_ARTIFACT_INDEX_OPEN,
    ...selected,
    COMPACTED_ARTIFACT_INDEX_CLOSE,
  ].join('\n');
}
