export type ToolActivityCategory =
  | 'memory'
  | 'web'
  | 'code'
  | 'file'
  | 'command'
  | 'navigation'
  | 'planning'
  | 'other';

export type ToolActivityAction =
  | 'search'
  | 'read'
  | 'list'
  | 'write'
  | 'edit'
  | 'execute'
  | 'open'
  | 'plan'
  | 'use';

export type ToolActivityStatus = 'running' | 'completed' | 'empty' | 'failed';
export type ToolActivitySource = 'memory' | 'internet' | 'workspace' | 'runtime' | 'unknown';

export type ToolActivity = {
  category: ToolActivityCategory;
  action: ToolActivityAction;
  status: ToolActivityStatus;
  source: ToolActivitySource;
  sensitivity: 'normal' | 'private';
  purpose?: 'user_context';
  count?: number;
  /** Redacted, human-readable step label for work agents (Layer-2). */
  label?: string;
  /** Calmer, de-technicalized step label for personal assistant Ada (Layer-1). Omitted when identical to label. */
  ambientLabel?: string;
  /** Optional redacted target object (e.g. safe filename, host, search query, or concise sanitized command). */
  target?: string;
  /** Compact redacted outcome detail on failure/timeout (e.g. "已超时", "退出码 2"). */
  detail?: string;
  /** Execution duration in milliseconds when completed. */
  durationMs?: number;
  /** True for internal preparation/discovery tools hidden from user step drawers. */
  internal?: boolean;
};

type ToolActivityDefinition = Omit<ToolActivity, 'status' | 'count'>;

const OTHER_ACTIVITY: ToolActivityDefinition = {
  category: 'other',
  action: 'use',
  source: 'unknown',
  sensitivity: 'normal',
};

const TOOL_ACTIVITY_CATALOG: Readonly<Record<string, ToolActivityDefinition>> = {
  memory_search: {
    category: 'memory', action: 'search', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  memory_read: {
    category: 'memory', action: 'read', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  memory_write: {
    category: 'memory', action: 'write', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  memory_get: {
    category: 'memory', action: 'read', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  knowledge_search: {
    category: 'memory', action: 'search', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  knowledge_get: {
    category: 'memory', action: 'read', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  knowledge_write: {
    category: 'memory', action: 'write', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  user_context_search: {
    category: 'memory', action: 'search', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  user_context_get: {
    category: 'memory', action: 'read', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  user_context_update: {
    category: 'memory', action: 'edit', source: 'memory', sensitivity: 'private', purpose: 'user_context',
  },
  web_search: { category: 'web', action: 'search', source: 'internet', sensitivity: 'normal' },
  brave_search: { category: 'web', action: 'search', source: 'internet', sensitivity: 'normal' },
  image_query: { category: 'web', action: 'search', source: 'internet', sensitivity: 'normal' },
  web_fetch: { category: 'web', action: 'read', source: 'internet', sensitivity: 'normal' },
  fetch_url: { category: 'web', action: 'read', source: 'internet', sensitivity: 'normal' },
  open_url: { category: 'navigation', action: 'open', source: 'internet', sensitivity: 'normal' },
  browser: { category: 'navigation', action: 'open', source: 'internet', sensitivity: 'normal' },
  browser_request_input: { category: 'navigation', action: 'use', source: 'internet', sensitivity: 'private' },
  browser_takeover: { category: 'navigation', action: 'use', source: 'internet', sensitivity: 'normal' },
  browser_use: { category: 'navigation', action: 'open', source: 'internet', sensitivity: 'normal' },
  xopc_browser_read: { category: 'navigation', action: 'open', source: 'internet', sensitivity: 'normal' },
  xopc_browser_act: { category: 'navigation', action: 'open', source: 'internet', sensitivity: 'normal' },
  grep: { category: 'code', action: 'search', source: 'workspace', sensitivity: 'normal' },
  find: { category: 'code', action: 'search', source: 'workspace', sensitivity: 'normal' },
  glob: { category: 'code', action: 'search', source: 'workspace', sensitivity: 'normal' },
  find_files: { category: 'code', action: 'search', source: 'workspace', sensitivity: 'normal' },
  search_files: { category: 'code', action: 'search', source: 'workspace', sensitivity: 'normal' },
  session_search: { category: 'other', action: 'search', source: 'runtime', sensitivity: 'normal' },
  search: { category: 'other', action: 'search', source: 'unknown', sensitivity: 'normal' },
  read_file: { category: 'file', action: 'read', source: 'workspace', sensitivity: 'normal' },
  notebookread: { category: 'file', action: 'read', source: 'workspace', sensitivity: 'normal' },
  'review.prepare_diff': { category: 'file', action: 'read', source: 'workspace', sensitivity: 'normal' },
  list_dir: { category: 'file', action: 'list', source: 'workspace', sensitivity: 'normal' },
  list_directory: { category: 'file', action: 'list', source: 'workspace', sensitivity: 'normal' },
  ls: { category: 'file', action: 'list', source: 'workspace', sensitivity: 'normal' },
  write_file: { category: 'file', action: 'write', source: 'workspace', sensitivity: 'normal' },
  apply_patch: { category: 'file', action: 'edit', source: 'workspace', sensitivity: 'normal' },
  exec_command: { category: 'command', action: 'execute', source: 'runtime', sensitivity: 'normal' },
  run_command: { category: 'command', action: 'execute', source: 'runtime', sensitivity: 'normal' },
  update_plan: { category: 'planning', action: 'plan', source: 'runtime', sensitivity: 'normal' },
};

export function toolActivityId(name: string): string {
  const normalized = name.trim().toLowerCase().replace(/-/g, '_');
  const namespaced = normalized.split('__').at(-1) ?? normalized;
  return namespaced.split('.').at(-1) ?? namespaced;
}

export function isBrowserToolActivityId(name: string): boolean {
  const normalized = name.trim().toLowerCase().replace(/-/g, '_');
  const namespaced = normalized.split('__').at(-1) ?? normalized;
  const tail = namespaced.split('.').at(-1) ?? namespaced;
  return tail === 'browser'
    || tail === 'browser_request_input'
    || tail === 'browser_takeover'
    || tail === 'browser_use'
    || tail === 'xopc_browser_read'
    || tail === 'xopc_browser_act'
    || namespaced === 'xopc.browser.read'
    || namespaced === 'xopc.browser.act';
}

function resolveToolActivityDefinition(name: string): ToolActivityDefinition {
  const normalized = name.trim().toLowerCase().replace(/-/g, '_');
  return TOOL_ACTIVITY_CATALOG[normalized] ?? TOOL_ACTIVITY_CATALOG[toolActivityId(normalized)] ?? OTHER_ACTIVITY;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function resultCount(result: unknown): number | undefined {
  const record = asRecord(result);
  const details = asRecord(record?.details);
  const results = details?.results ?? record?.results;
  return Array.isArray(results) ? results.length : undefined;
}

function resultHasError(result: unknown): boolean {
  const record = asRecord(result);
  const details = asRecord(record?.details);
  return typeof (details?.error ?? record?.error) === 'string';
}

export function resolveToolActivity(
  name: string,
  status: ToolActivityStatus,
  result?: unknown,
): ToolActivity {
  const definition = resolveToolActivityDefinition(name);
  const count = resultCount(result);
  const resolvedStatus = status === 'completed' && resultHasError(result)
    ? 'failed'
    : status === 'completed' && count === 0
      ? 'empty'
      : status;
  return {
    ...definition,
    status: resolvedStatus,
    ...(count === undefined ? {} : { count }),
  };
}
