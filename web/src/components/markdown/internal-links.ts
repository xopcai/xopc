const KNOWN_FILE_EXT =
  'png|jpe?g|gif|webp|bmp|ico|avif|heic|heif|svg|pdf|docx?|xlsx?|pptx?|csv|tsv|txt|log|md|markdown|mdx|json|jsonc|json5|html?|css|scss|less|mjs?|cjs|jsx|js|tsx|ts|yaml|yml|toml|xml|ini|conf|sh|bash|zsh|py|go|rs|java|kt|swift|rb|php|sql|vue|svelte|zip|mp3|wav|ogg|m4a|aac|flac|mp4|mov|webm|mkv';

const FILE_NAME_CHARS = String.raw`[\p{L}\p{N}_.()（）【】-]`;

// Start once per path/name. Retrying a greedy Unicode match at each character
// makes ordinary long paragraphs quadratic, including during streamed Markdown.
const HAS_FILE_EXTENSION = new RegExp(String.raw`\.(?:${KNOWN_FILE_EXT})`, 'i');
const WORKSPACE_RELATIVE_FILE_RE = new RegExp(
  String.raw`(?<!${FILE_NAME_CHARS})(?<!${FILE_NAME_CHARS}\/)((?:\.\/)?(?:${FILE_NAME_CHARS}+\/)+${FILE_NAME_CHARS}+\.(?:${KNOWN_FILE_EXT})(?::\d+|#L\d+)?)`,
  'giu',
);
const UNIX_ABSOLUTE_FILE_RE = new RegExp(
  String.raw`((?:~|\/(?:Users|usr|var|opt|tmp|home|root|System|private|dev|media|mnt|Volumes|data))\/[^\s"'<>()|*?\n]+?\.(?:${KNOWN_FILE_EXT})(?::\d+|#L\d+)?)`,
  'gi',
);
const WIN_ABSOLUTE_FILE_RE = new RegExp(
  String.raw`([A-Za-z]:[\\/][^"'<>()\n|*?=]+?\.(?:${KNOWN_FILE_EXT})(?::\d+|#L\d+)?)`,
  'gi',
);
const BARE_FILE_RE = new RegExp(
  String.raw`(?<!${FILE_NAME_CHARS})(${FILE_NAME_CHARS}+\.(?:${KNOWN_FILE_EXT})(?::\d+|#L\d+)?)`,
  'giu',
);

export type WorkspaceFileLinkTarget = {
  path: string;
  line?: number;
  kind: 'workspace-relative' | 'absolute';
};

export function xopcWorkspaceFileUrlToHref(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'xopc:' || u.hostname !== 'workspace' || u.pathname !== '/file') return null;
    if (!u.searchParams.get('path')?.trim()) return null;
    return `/xopc/workspace/file${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

export function rewriteWorkspaceFileLinksInMarkdown(markdown: string, normalizeLinkedPaths = true, normalizeImagePaths = false): string {
  const xopcUrlPattern = String.raw`xopc:\/\/workspace\/file[^\s[\]()<>"']*`;
  const bareUrlPattern = new RegExp(xopcUrlPattern, 'gi');
  const linkPattern = normalizeImagePaths ? /\[([^\]\n]*)\]\(([^)\n]+)\)/g : /(?<!!)\[([^\]\n]*)\]\(([^)\n]+)\)/g;
  const rewrittenLinks = normalizeLinkedPaths
    ? markdown.replace(linkPattern, (match, label: string, raw: string) => {
        const unwrapped = raw.trim().replace(/^<|>$/g, '');
        const target = parseWorkspaceFileLinkTarget(unwrapped);
        if (!target) return match;
        const normalizedLabel = /^xopc:\/\//i.test(label.trim()) ? 'Open in xopc' : label;
        const params = new URLSearchParams({ path: target.path });
        if (target.line) params.set('line', String(target.line));
        return `[${normalizedLabel}](/xopc/workspace/file?${params.toString()})`;
      })
    : markdown;
  return rewrittenLinks.replace(bareUrlPattern, (raw) => xopcWorkspaceFileUrlToHref(raw) ?? raw);
}

export function parseWorkspaceFileLinkTarget(raw: string): WorkspaceFileLinkTarget | null {
  let path = raw.trim();
  if (!path) return null;

  if (path.startsWith('xopc://workspace/file') || path.startsWith('/xopc/workspace/file')) {
    try {
      const u = path.startsWith('/xopc/')
        ? new URL(path, 'https://xopc.local')
        : new URL(path);
      const paramPath = u.searchParams.get('path')?.trim() ?? '';
      if (!paramPath) return null;
      path = paramPath;
      const lineParam = Number(u.searchParams.get('line') ?? '');
      const fromParam = Number.isFinite(lineParam) && lineParam > 0 ? Math.floor(lineParam) : undefined;
      const absolute = normalizeAbsoluteFilePath(path, false);
      return absolute
        ? { ...absolute, ...(fromParam ? { line: fromParam } : {}) }
        : normalizeWorkspaceFilePath(path, fromParam, false);
    } catch {
      return null;
    }
  }

  const isExplicitFileUrl = /^file:/i.test(path);
  const decodedPath = decodeFileLinkPath(path);
  if (!decodedPath) return null;
  path = decodedPath;

  const absolute = normalizeAbsoluteFilePath(path, !isExplicitFileUrl);
  if (absolute) return absolute;

  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (path.startsWith('/') || path.startsWith('\\')) return null;
  return normalizeWorkspaceFilePath(path, undefined, !isExplicitFileUrl);
}

function decodeFileLinkPath(raw: string): string | null {
  let path = raw.trim();
  if (!path) return null;

  if (/^file:/i.test(path)) {
    try {
      const url = new URL(path);
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
      path = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
      if (url.hash) path += url.hash;
    } catch {
      return null;
    }
  } else {
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep malformed percent sequences as-is; normal path validation still applies.
    }
  }

  return path;
}

export function findWorkspaceRelativeFileMentions(text: string): WorkspaceFileLinkTarget[] {
  return collectFileMentionMatches(text).map((m) => m.target);
}

function normalizeWorkspaceFilePath(raw: string, lineFromParam?: number, requireKnownExt = true): WorkspaceFileLinkTarget | null {
  let path = raw.trim().replace(/\\/g, '/');
  if (!path) return null;

  let line = lineFromParam;
  const hashLine = path.match(/#L(\d+)$/i);
  if (hashLine?.[1]) {
    line = Number(hashLine[1]);
    path = path.slice(0, -hashLine[0].length);
  } else {
    const colonLine = path.match(/:(\d+)$/);
    if (colonLine?.[1]) {
      line = Number(colonLine[1]);
      path = path.slice(0, -colonLine[0].length);
    }
  }

  path = path.replace(/^\.\//, '');
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  if (requireKnownExt && !new RegExp(String.raw`\.(?:${KNOWN_FILE_EXT})$`, 'i').test(path)) return null;
  return {
    path,
    line: Number.isFinite(line) && line && line > 0 ? Math.floor(line) : undefined,
    kind: 'workspace-relative',
  };
}

function normalizeAbsoluteFilePath(raw: string, requireKnownExt = true): WorkspaceFileLinkTarget | null {
  let path = raw.trim().replace(/\\/g, '/');
  if (!path) return null;
  if (/^[A-Za-z]:\/{2,}/.test(path)) return null;
  if (path.startsWith('/api/') || path.startsWith('/xopc/') || path.includes('?')) return null;
  const isAbs = path.startsWith('~/') || path.startsWith('/') || /^[A-Za-z]:\//.test(path);
  if (!isAbs) return null;

  let line: number | undefined;
  const hashLine = path.match(/#L(\d+)$/i);
  if (hashLine?.[1]) {
    line = Number(hashLine[1]);
    path = path.slice(0, -hashLine[0].length);
  } else {
    const colonLine = path.match(/:(\d+)$/);
    if (colonLine?.[1]) {
      line = Number(colonLine[1]);
      path = path.slice(0, -colonLine[0].length);
    }
  }

  if (requireKnownExt && !new RegExp(String.raw`\.(?:${KNOWN_FILE_EXT})$`, 'i').test(path)) return null;
  return {
    path,
    line: Number.isFinite(line) && line && line > 0 ? Math.floor(line) : undefined,
    kind: 'absolute',
  };
}

export type FileMentionMatch = {
  raw: string;
  start: number;
  end: number;
  target: WorkspaceFileLinkTarget;
};

export function collectFileMentionMatches(text: string): FileMentionMatch[] {
  if (!HAS_FILE_EXTENSION.test(text)) return [];
  const candidates: FileMentionMatch[] = [];
  const patterns = [UNIX_ABSOLUTE_FILE_RE, WIN_ABSOLUTE_FILE_RE, WORKSPACE_RELATIVE_FILE_RE, BARE_FILE_RE];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const raw = m[1];
      if (!raw) continue;
      const start = m.index;
      const end = start + raw.length;
      const before = text[start - 1] ?? '';
      if (before === ':' || before === '@') continue;
      const after = text[end] ?? '';
      if (after && /[\p{L}\p{N}_]/u.test(after)) continue;
      const target = parseWorkspaceFileLinkTarget(raw);
      if (!target) continue;
      if (target.kind === 'workspace-relative' && before === '/') continue;
      candidates.push({ raw, start, end, target });
    }
  }

  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: FileMentionMatch[] = [];
  let coveredUntil = -1;
  for (const candidate of candidates) {
    if (candidate.start < coveredUntil) continue;
    out.push(candidate);
    coveredUntil = candidate.end;
  }
  return out;
}

function shouldSkipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(parent.closest('a, code, pre, kbd, samp, textarea, script, style, [data-xopc-math], [data-xopc-inline-file]'));
}

export function linkWorkspaceFileMentions(root: HTMLElement): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!(node instanceof Text)) return NodeFilter.FILTER_REJECT;
      if (shouldSkipTextNode(node)) return NodeFilter.FILTER_REJECT;
      return collectFileMentionMatches(node.data).length > 0
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });

  const nodes: Text[] = [];
  let next: Node | null;
  while ((next = walker.nextNode())) {
    nodes.push(next as Text);
  }

  for (const node of nodes) {
    const text = node.data;
    const matches = collectFileMentionMatches(text);
    if (matches.length === 0) continue;
    const frag = doc.createDocumentFragment();
    let cursor = 0;
    for (const match of matches) {
      if (match.start > cursor) {
        frag.appendChild(doc.createTextNode(text.slice(cursor, match.start)));
      }
      const a = doc.createElement('a');
      a.href = '#';
      a.className = 'markdown-file-link';
      a.dataset.xopcFilePath = match.target.path;
      a.dataset.xopcFileKind = match.target.kind;
      if (match.target.line) a.dataset.xopcLine = String(match.target.line);
      a.textContent = match.raw;
      frag.appendChild(a);
      cursor = match.end;
    }
    if (cursor === 0) continue;
    if (cursor < text.length) {
      frag.appendChild(doc.createTextNode(text.slice(cursor)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
}
