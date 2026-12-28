export interface XopcMessageLink { kind: string; page: string; itemId: string; path: string; }

const PRODUCT_PAGES: Record<string, string> = {
  'session': 'chat', 'note': 'notes', 'task': 'tasks', 'project': 'projects', 'automation': 'automations',
  'file': 'files', 'settings': 'settings'
};

const SETTINGS_SECTIONS: string[] = ['', 'language', 'appearance', 'notifications', 'about'];
const LOCAL_FILE_EXT: RegExp = /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|svg|heic|heif|pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|markdown|json|jsonc|json5|html?|css|scss|less|mjs?|cjs|jsx|js|tsx|ts|yaml|yml|toml|xml|zip|mp3|wav|ogg|opus|m4a|aac|flac|mp4|mov|webm|mkv|log|py|go|rs|java|kt|swift|ets|sh|sql)$/i;

function validRelativeSegments(value: string): boolean {
  if (!value || value.startsWith('/') || value.endsWith('/') || /[\u0000-\u001f\u007f\\]/.test(value)) return false;
  return !value.split('/').some((part: string): boolean => !part || part === '.' || part === '..');
}

function validSingleId(value: string): boolean {
  return !!value && value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f\\/]/.test(value);
}

function normalizeLocalFilePath(rawPath: string, allowWindowsLeadingSlash: boolean): string | undefined {
  let decoded = '';
  try {
    decoded = decodeURIComponent(rawPath);
  } catch (_) {
    return undefined;
  }
  if (!decoded || /[\u0000-\u001f\u007f\\]/.test(decoded)) return undefined;
  let normalized = allowWindowsLeadingSlash && /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
  normalized = normalized.replace(/:[1-9]\d*$/, '');
  if (normalized.startsWith('/api/') || normalized.startsWith('/xopc/') || normalized.endsWith('/')) return undefined;
  const body = /^[A-Za-z]:\//.test(normalized) ? normalized.slice(3)
    : normalized.startsWith('~/') ? normalized.slice(2)
    : normalized.startsWith('/') ? normalized.slice(1) : '';
  if (!body || !validRelativeSegments(body) || !LOCAL_FILE_EXT.test(normalized)) return undefined;
  return normalized;
}

function localFileMessageLink(target: string): XopcMessageLink | undefined {
  const match = /^file:\/\/([^/?#]*)(\/[^?#]*)(?:#([^#]*))?$/i.exec(target);
  if (!match) return undefined;
  const host = match[1].toLowerCase();
  if (host && host !== 'localhost') return undefined;
  const fragment = match[3] ?? '';
  if (target.includes('#') && !/^L[1-9]\d*$/i.test(fragment)) return undefined;
  const normalized = normalizeLocalFilePath(match[2], true);
  return normalized ? { kind: 'file', page: '', itemId: '', path: normalized } : undefined;
}

function bareLocalFileMessageLink(target: string): XopcMessageLink | undefined {
  if (target.startsWith('#') || target.startsWith('//') || target.includes('?')) return undefined;
  if (!target.startsWith('/') && !target.startsWith('~/') && !/^[A-Za-z]:\//.test(target)) return undefined;
  const hashIndex = target.indexOf('#');
  let rawPath = target;
  if (hashIndex >= 0) {
    const fragment = target.slice(hashIndex + 1);
    if (!/^L[1-9]\d*$/i.test(fragment)) return undefined;
    rawPath = target.slice(0, hashIndex);
  }
  const normalized = normalizeLocalFilePath(rawPath, false);
  return normalized ? { kind: 'file', page: '', itemId: '', path: normalized } : undefined;
}

export function internalMessageLink(raw: string): XopcMessageLink | undefined {
  if (!raw || raw.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(raw)) return undefined;
  try {
    let target = raw.trim().replace(/&amp;/g, '&');
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
    if (/^file:\/\//i.test(target)) return localFileMessageLink(target);
    if (/^xopc:\/\/[^/?#]*[@:]/.test(target)) return undefined;
    if (target.startsWith('xopc-file:')) {
      const encoded = target.slice('xopc-file:'.length);
      if (!encoded || /[?#]/.test(encoded)) return undefined;
      const itemId = decodeURIComponent(encoded);
      return validSingleId(itemId) ? { kind: 'route', page: 'files', itemId, path: '' } : undefined;
    }
    const base = target.split(/[?#]/)[0];
    const query: Record<string, string> = {};
    const question = target.indexOf('?');
    if (question >= 0) {
      for (const pair of target.slice(question + 1).split('#')[0].split('&')) {
        const equal = pair.indexOf('=');
        if (equal >= 0) query[decodeURIComponent(pair.slice(0, equal))] = decodeURIComponent(pair.slice(equal + 1).replace(/\+/g, ' '));
      }
    }
    if (base === 'xopc://workspace/file' || base === '/xopc/workspace/file') {
      const path = (query['path'] || '').trim();
      if (!validRelativeSegments(path)) return undefined;
      return { kind: 'file', path, page: '', itemId: '' };
    }
    if (base === 'xopc://capabilities/mcp') {
      const id = query['id'] || '';
      const url = query['url'] || '';
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || url.length > 2048 || !/^https:\/\/[^\s/@?#[\]\\]+(?:\/[^\s?#\\]*)?$/.test(url)) return undefined;
      return { kind: 'route', page: 'capability-mcp-setup', itemId: id, path: url };
    }
    if (base === 'xopc://open' || base === 'xopc://open/') {
      const kind = query['kind'];
      if (kind === 'settings') {
        const section = (query['id'] ?? '').trim();
        if (section === 'capabilities' || section.startsWith('capabilities/')) {
          const sub = section.slice('capabilities'.length).replace(/^\//, '').split(':')[0] || '';
          const normalized = sub === 'connectors' ? 'connections' : sub;
          const validCapabilities = ['', 'plugins', 'skills', 'connections', 'devices', 'agents', 'channels'];
          return validCapabilities.includes(normalized)
            ? { kind: 'route', page: 'capabilities', itemId: normalized, path: '' }
            : undefined;
        }
        return SETTINGS_SECTIONS.includes(section) ? { kind: 'route', page: 'settings', itemId: section, path: '' } : undefined;
      }
      const page = kind === 'task' && query['view'] === 'detail' ? 'task-detail'
        : Object.keys(PRODUCT_PAGES).includes(kind) ? PRODUCT_PAGES[kind] : '';
      const itemId = (query['id'] || (kind === 'session' ? query['key'] : '') || '').trim();
      if (page && validRelativeSegments(itemId)) return { kind: 'route', page, itemId, path: '' };
      return undefined;
    }
    const route = target.startsWith('xopc://settings') ? target.replace(/^xopc:\/\/settings(?=\/|$|\?)/, '/settings')
      : target.startsWith('#/') ? target.slice(1) : target;
    if (route.startsWith('/') && !route.startsWith('//')) {
      const parts = route.split(/[?#]/)[0].split('/');
      const root = parts[1] || '';
      if (parts[0] === '' && ['chat', 'sessions', 'tasks', 'projects', 'notes', 'automations', 'files', 'settings'].includes(root)) {
        if (root === 'settings') {
          if (parts.length > 3) return undefined;
          const section = parts.length === 3 ? decodeURIComponent(parts[2]) : '';
          return SETTINGS_SECTIONS.includes(section) ? { kind: 'route', page: 'settings', itemId: section, path: '' } : undefined;
        }
        if (root === 'automations' && (parts.length === 2 || (parts.length === 3 && !parts[2]))) {
          if (query['run'] !== undefined) {
            return validSingleId(query['run']) ? { kind: 'route', page: 'automation-run', itemId: query['run'], path: '' } : undefined;
          }
          if (query['automation'] !== undefined) {
            return validSingleId(query['automation']) ? { kind: 'route', page: 'automations', itemId: query['automation'], path: '' } : undefined;
          }
        }
        if (parts.length !== 3) return undefined;
        const itemId = decodeURIComponent(parts[2]);
        if (!validSingleId(itemId)) return undefined;
        return { kind: 'route', page: root === 'sessions' ? 'chat' : root, itemId, path: '' };
      }
    }
    return bareLocalFileMessageLink(target);
  } catch (_) {}
  return undefined;
}
