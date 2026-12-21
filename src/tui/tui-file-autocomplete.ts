import type { TuiAutocompleteProvider } from '../extensions/types/tui.js';
import type { TuiWorkspaceFileSearchEntry } from './tui-backend.js';

const FILE_PATH_CHAR_CLASS = String.raw`a-zA-Z0-9_./\-\p{L}\p{N}`;
const UNQUOTED_ONLY = new RegExp(`^[${FILE_PATH_CHAR_CLASS}]+$`, 'u');
const LINE_ANCHOR_RE = /(#L?\d+(?:-L?\d+)?|:\d+(?:-\d+)?)$/i;

function formatFilePathForWire(path: string): string {
  if (UNQUOTED_ONLY.test(path)) return path;
  const body = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${body}"`;
}

/**
 * Splits a file query like `src/app.ts#L10-L25` or `src/app.ts:10-25` into
 * base path query + normalized `#L10-L25` anchor suffix.
 */
export function splitFileQueryAnchor(rawQuery: string): { pathQuery: string; anchor: string } {
  const match = LINE_ANCHOR_RE.exec(rawQuery);
  if (!match) return { pathQuery: rawQuery, anchor: '' };
  const rawAnchor = match[1]!;
  const pathQuery = rawQuery.slice(0, match.index);
  if (rawAnchor.startsWith(':')) {
    const parts = rawAnchor.slice(1).split('-');
    const normalized = parts.length === 2 ? `#L${parts[0]}-L${parts[1]}` : `#L${parts[0]}`;
    return { pathQuery, anchor: normalized };
  }
  const body = rawAnchor.slice(1);
  const normalized = body.startsWith('L') || body.startsWith('l')
    ? `#${body.replace(/l/g, 'L')}`
    : `#L${body}`;
  return { pathQuery, anchor: normalized };
}

export function createTuiFileAutocompleteProvider(
  searchWorkspaceFiles: (
    conversationId: string,
    query: string,
    options?: { limit?: number },
  ) => Promise<TuiWorkspaceFileSearchEntry[]>,
): TuiAutocompleteProvider {
  return async (query, { conversationId }) => {
    const trimmed = query.trim();
    if (/^(skill|doc|url|symbol):/i.test(trimmed)) {
      return [];
    }
    const rawFileQuery = trimmed.replace(/^file:/i, '');
    const { pathQuery, anchor } = splitFileQueryAnchor(rawFileQuery);
    const entries = await searchWorkspaceFiles(conversationId, pathQuery, { limit: 15 });
    return entries.map((entry) => {
      const path = entry.isDirectory && !entry.path.endsWith('/') ? `${entry.path}/` : entry.path;
      const suffix = !entry.isDirectory && anchor ? anchor : '';
      const wire = `@file:${formatFilePathForWire(path)}${suffix}`;
      return {
        name: `${path}${suffix}`,
        value: wire,
        label: `${entry.name}${entry.isDirectory ? '/' : ''}${suffix}`,
        description: `${entry.path}${suffix}`,
      };
    });
  };
}

/**
 * Autocomplete provider for `@skill:<id>` references based on currently loaded startup skills.
 */
export function createTuiSkillAutocompleteProvider(
  getSkills: () => readonly string[],
): TuiAutocompleteProvider {
  return async (query) => {
    const trimmed = query.trim();
    if (!/^skill:/i.test(trimmed)) return [];
    const needle = trimmed.slice('skill:'.length).toLowerCase();
    const results = getSkills()
      .map((name) => name.trim())
      .filter((name) => Boolean(name) && (!needle || name.toLowerCase().includes(needle)))
      .slice(0, 15);
    return results.map((skill) => ({
      name: `skill:${skill}`,
      value: `@skill:${skill}`,
      label: skill,
      description: 'Inject skill instructions into this turn',
    }));
  };
}
