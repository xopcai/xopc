import type {
  ExternalLinkProvider,
  SessionContextItem,
  SessionContextItemCategory,
} from '@xopcai/gateway-contract';

export interface ParsedExternalLink {
  normalizedUrl: string;
  url: string;
  provider: ExternalLinkProvider;
  category: SessionContextItemCategory;
  title: string;
  subtitle?: string;
}

const TRACKING_PARAM_PREFIXES = ['utm_', 'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref_src', 'spm'];
const NOISE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|css|js|mjs|cjs|map|mp4|webm|mp3|wav|json|xml|xsd|dtd|wasm|zip|tar|gz|tgz)$/i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);
const PLACEHOLDER_HOSTS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'foo.com',
  'bar.com',
  'your-domain.com',
  'yourdomain.com',
  'domain.com',
  'my-app.com',
]);
const NOISE_HOSTS = new Set([
  'w3.org',
  'schemas.openxmlformats.org',
  'json-schema.org',
  'img.shields.io',
  'shields.io',
  'badges.gitter.im',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'avatars.githubusercontent.com',
  'user-images.githubusercontent.com',
  'private-user-images.githubusercontent.com',
]);
const PRIVATE_IPV4_RE = /^(?:10\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[0-1])\.\d+\.\d+)$/;
const TEMPLATE_URL_RE = /(?:\{[^}]*\}|%7b[^%]*%7d|<[^>]+>|\$\{[^}]+\})/i;
const NOISE_LINE_RE = /^\s*(?:at\s+\S+\s+\(|(?:curl|wget|httpie)\s+|(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+https?:\/\/|(?:Error|TypeError|FetchError|AxiosError|HTTPError|RequestError)\b)/i;

const MARKDOWN_LINK_RE = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)<>]+)\)/g;
const RAW_URL_RE = /https?:\/\/[^\s<>()[\]"'`]+/g;

function stripTrailingPunctuation(raw: string): string {
  let value = raw.trim();
  while (value.length > 0) {
    const last = value[value.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':' || last === '!' || last === '?' || last === '。' || last === '，' || last === '；' || last === '、') {
      value = value.slice(0, -1);
      continue;
    }
    if (last === ')' && (value.match(/\(/g)?.length ?? 0) < (value.match(/\)/g)?.length ?? 0)) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === ']' && (value.match(/\[/g)?.length ?? 0) < (value.match(/\]/g)?.length ?? 0)) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

function isMeaningfulLabel(label: string | undefined, url: string): label is string {
  if (!label) return false;
  const trimmed = label.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2) return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  if (trimmed.toLowerCase() === 'link' || trimmed.toLowerCase() === 'here' || trimmed === '链接') return false;
  return trimmed !== url;
}

function humanizeSlug(segment: string): string {
  const decoded = (() => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  })();
  return decoded.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}

/** Normalize and classify an HTTP(S) external URL into structured provider/category/title metadata. */
export function parseExternalLink(rawUrl: string, markdownLabel?: string): ParsedExternalLink | null {
  const cleaned = stripTrailingPunctuation(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const host = cleanHostname(parsed.hostname);
  if (!host) return null;

  // Strip common tracking query parameters while keeping meaningful ones (e.g. thread_ts, cid, tab).
  const normalized = new URL(parsed.toString());
  for (const key of [...normalized.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAM_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix))) {
      normalized.searchParams.delete(key);
    }
  }
  // Remove trailing slash on non-root paths for clean deduplication.
  if (normalized.pathname.length > 1 && normalized.pathname.endsWith('/')) {
    normalized.pathname = normalized.pathname.replace(/\/+$/, '');
  }

  const normalizedUrl = normalized.toString();
  const pathSegments = normalized.pathname.split('/').filter(Boolean);
  const hash = normalized.hash;
  const label = isMeaningfulLabel(markdownLabel, cleaned) ? markdownLabel.trim().replace(/\s+/g, ' ').slice(0, 140) : undefined;

  // GitHub
  if (host === 'github.com' || host.endsWith('.github.com')) {
    const [owner, repo, section, id, sub] = pathSegments;
    const repoFull = owner && repo ? `${owner}/${repo}` : undefined;
    if (repoFull && section === 'pull' && id && /^\d+$/.test(id)) {
      const isReview = Boolean(
        sub === 'files'
        || sub === 'changes'
        || hash.startsWith('#discussion_r')
        || hash.startsWith('#pullrequestreview-')
        || hash.startsWith('#issuecomment-')
        || hash.startsWith('#r'),
      );
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'github',
        category: isReview ? 'pr_review' : 'pr',
        title: label ?? (isReview ? `PR #${id} Review` : `PR #${id}`),
        subtitle: repoFull,
      };
    }
    if (repoFull && section === 'issues' && id && /^\d+$/.test(id)) {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'github',
        category: 'issue',
        title: label ?? `Issue #${id}`,
        subtitle: repoFull,
      };
    }
    if (repoFull && section === 'commit' && id) {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'github',
        category: 'code',
        title: label ?? `Commit ${id.slice(0, 7)}`,
        subtitle: repoFull,
      };
    }
    if (repoFull && section === 'actions') {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'github',
        category: 'alert',
        title: label ?? (id === 'runs' && sub ? `Actions #${sub}` : 'GitHub Actions'),
        subtitle: repoFull,
      };
    }
    if (repoFull && (section === 'blob' || section === 'tree') && id) {
      const fileName = pathSegments[pathSegments.length - 1];
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'github',
        category: 'code',
        title: label ?? (fileName || repoFull),
        subtitle: repoFull,
      };
    }
    if (repoFull) {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'github',
        category: 'repo',
        title: label ?? repoFull,
        subtitle: 'github.com',
      };
    }
  }

  // GitLab
  if (host === 'gitlab.com' || host.includes('gitlab.')) {
    const dashIndex = pathSegments.indexOf('-');
    const repoPath = dashIndex > 0 ? pathSegments.slice(0, dashIndex).join('/') : pathSegments.slice(0, 2).join('/');
    const kindSeg = dashIndex >= 0 ? pathSegments[dashIndex + 1] : undefined;
    const itemId = dashIndex >= 0 ? pathSegments[dashIndex + 2] : undefined;
    if (kindSeg === 'merge_requests' && itemId && /^\d+$/.test(itemId)) {
      const isReview = hash.startsWith('#note_') || pathSegments[dashIndex + 3] === 'diffs';
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'gitlab',
        category: isReview ? 'pr_review' : 'pr',
        title: label ?? (isReview ? `MR !${itemId} Review` : `MR !${itemId}`),
        subtitle: repoPath || host,
      };
    }
    if (kindSeg === 'issues' && itemId && /^\d+$/.test(itemId)) {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'gitlab',
        category: 'issue',
        title: label ?? `Issue #${itemId}`,
        subtitle: repoPath || host,
      };
    }
    if (repoPath) {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'gitlab',
        category: 'repo',
        title: label ?? repoPath,
        subtitle: host,
      };
    }
  }

  // Slack
  if (host === 'slack.com' || host.endsWith('.slack.com')) {
    const workspace = host.endsWith('.slack.com') ? host.slice(0, -'.slack.com'.length) : undefined;
    const isArchive = pathSegments[0] === 'archives' && pathSegments[1];
    const isThread = Boolean(normalized.searchParams.get('thread_ts') || pathSegments[2]?.startsWith('p'));
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'slack',
      category: 'discussion',
      title: label ?? (isThread ? 'Slack thread' : isArchive ? `Slack #${pathSegments[1]}` : 'Slack'),
      subtitle: workspace ? `${workspace}.slack.com` : 'slack.com',
    };
  }

  // Linear
  if (host === 'linear.app') {
    const issueIdx = pathSegments.indexOf('issue');
    const issueKey = issueIdx >= 0 ? pathSegments[issueIdx + 1] : undefined;
    const slug = issueIdx >= 0 ? pathSegments[issueIdx + 2] : undefined;
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'linear',
      category: 'issue',
      title: label ?? (issueKey ? (slug ? `${issueKey} · ${humanizeSlug(slug).slice(0, 60)}` : issueKey) : 'Linear'),
      subtitle: pathSegments[0] ? `linear.app/${pathSegments[0]}` : 'linear.app',
    };
  }

  // Jira / Confluence (Atlassian)
  if (host.endsWith('.atlassian.net')) {
    if (pathSegments[0] === 'browse' && pathSegments[1]) {
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'jira',
        category: 'issue',
        title: label ?? pathSegments[1],
        subtitle: host,
      };
    }
    if (pathSegments[0] === 'wiki') {
      const last = pathSegments[pathSegments.length - 1];
      return {
        normalizedUrl,
        url: normalizedUrl,
        provider: 'confluence',
        category: 'doc',
        title: label ?? (last && !/^\d+$/.test(last) ? humanizeSlug(last).slice(0, 80) : 'Confluence doc'),
        subtitle: host,
      };
    }
  }

  // Figma
  if (host === 'figma.com' || host.endsWith('.figma.com')) {
    const fileSlug = pathSegments[2];
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'figma',
      category: 'design',
      title: label ?? (fileSlug ? humanizeSlug(fileSlug).slice(0, 80) : 'Figma design'),
      subtitle: 'figma.com',
    };
  }

  // Notion
  if (host === 'notion.so' || host.endsWith('.notion.so') || host.endsWith('.notion.site')) {
    const rawSlug = pathSegments[pathSegments.length - 1] ?? '';
    const withoutId = rawSlug.replace(/-[a-f0-9]{32}$/i, '');
    const title = withoutId && !/^[a-f0-9]{32}$/i.test(withoutId) ? humanizeSlug(withoutId).slice(0, 80) : 'Notion doc';
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'notion',
      category: 'doc',
      title: label ?? title,
      subtitle: host,
    };
  }

  // Feishu / Lark
  if (host.endsWith('.feishu.cn') || host === 'feishu.cn' || host.endsWith('.larksuite.com') || host.endsWith('.larkoffice.com')) {
    const kindMap: Record<string, string> = {
      docx: '飞书文档',
      docs: '飞书文档',
      wiki: '飞书知识库',
      sheets: '飞书表格',
      base: '多维表格',
      slides: '飞书演示',
      minutes: '飞书妙记',
    };
    const kindTitle = kindMap[pathSegments[0] ?? ''] ?? '飞书链接';
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'feishu',
      category: pathSegments[0] === 'minutes' ? 'discussion' : 'doc',
      title: label ?? kindTitle,
      subtitle: host,
    };
  }

  // DingTalk docs
  if (host.endsWith('.dingtalk.com') || host === 'dingtalk.com') {
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'dingtalk',
      category: 'doc',
      title: label ?? '钉钉文档',
      subtitle: host,
    };
  }

  // Google Docs / Sheets / Slides
  if (host === 'docs.google.com') {
    const docType = pathSegments[0] === 'spreadsheets' ? 'Google Sheets'
      : pathSegments[0] === 'presentation' ? 'Google Slides'
        : 'Google Docs';
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'google_docs',
      category: 'doc',
      title: label ?? docType,
      subtitle: 'docs.google.com',
    };
  }

  // Sentry
  if (host === 'sentry.io' || host.endsWith('.sentry.io')) {
    const issuesIdx = pathSegments.indexOf('issues');
    const issueId = issuesIdx >= 0 ? pathSegments[issuesIdx + 1] : undefined;
    return {
      normalizedUrl,
      url: normalizedUrl,
      provider: 'sentry',
      category: 'alert',
      title: label ?? (issueId ? `Sentry #${issueId}` : 'Sentry alert'),
      subtitle: host,
    };
  }

  // Generic HTTP(S) web link
  const lastSeg = pathSegments[pathSegments.length - 1];
  const fallbackTitle = lastSeg && lastSeg.length <= 80 && !/^[a-f0-9-]{24,}$/i.test(lastSeg)
    ? `${host} / ${humanizeSlug(lastSeg).slice(0, 60)}`
    : host;
  return {
    normalizedUrl,
    url: normalizedUrl,
    provider: 'web',
    category: 'other',
    title: label ?? fallbackTitle,
    subtitle: label ? host : (pathSegments.length > 1 ? `${host}/${pathSegments[0]}` : host),
  };
}

function isNoisyHost(host: string): boolean {
  if (LOCAL_HOSTS.has(host) || PLACEHOLDER_HOSTS.has(host) || NOISE_HOSTS.has(host)) return true;
  if (PRIVATE_IPV4_RE.test(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost') || host.endsWith('.example')) return true;
  return false;
}

function shouldSkipAutoExtractedUrl(parsed: ParsedExternalLink): boolean {
  try {
    const url = new URL(parsed.url);
    const host = cleanHostname(url.hostname);
    if (!host || !host.includes('.') || isNoisyHost(host)) return true;
    if (NOISE_EXTENSIONS.test(url.pathname)) return true;
    if (TEMPLATE_URL_RE.test(parsed.url)) return true;
    // Skip bare domain homepages with no path when auto-extracting generic web links unless it's a known provider.
    if (parsed.provider === 'web' && (url.pathname === '/' || url.pathname === '') && !url.search && !url.hash) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function stripCodeAndNoiseLines(text: string): string {
  const withoutFenced = text.replace(/```[\s\S]*?```/g, '\n');
  const withoutInlineCode = withoutFenced.replace(/`[^`\n]+`/g, ' ');
  return withoutInlineCode
    .split('\n')
    .filter((line) => !NOISE_LINE_RE.test(line))
    .join('\n');
}

export interface ExtractMessageInput {
  id: string;
  role: string;
  text: string;
  createdAt: number;
}

/** Extract deduplicated external links from recent conversation messages (newest first). */
export function extractExternalLinksFromMessages(
  messages: readonly ExtractMessageInput[],
  limit = 20,
  excludedUrls?: ReadonlySet<string>,
): SessionContextItem[] {
  const seen = new Map<string, SessionContextItem>();
  // Iterate newest first so the most recent mention wins on recency, while upgrading title if an earlier/later mention has a better label.
  const ordered = [...messages].sort((a, b) => b.createdAt - a.createdAt);

  for (const msg of ordered) {
    if (!msg.text || !msg.text.includes('http')) continue;
    const cleanedText = stripCodeAndNoiseLines(msg.text);
    const markdownLabels = new Map<string, string>();

    for (const match of cleanedText.matchAll(MARKDOWN_LINK_RE)) {
      const label = match[1];
      const rawUrl = stripTrailingPunctuation(match[2] ?? '');
      if (rawUrl && isMeaningfulLabel(label, rawUrl)) {
        markdownLabels.set(rawUrl, label);
      }
    }

    for (const match of cleanedText.matchAll(RAW_URL_RE)) {
      const rawUrl = stripTrailingPunctuation(match[0] ?? '');
      if (!rawUrl) continue;
      const parsed = parseExternalLink(rawUrl, markdownLabels.get(rawUrl));
      if (!parsed || shouldSkipAutoExtractedUrl(parsed)) continue;
      if (excludedUrls?.has(parsed.normalizedUrl)) continue;

      const existing = seen.get(parsed.normalizedUrl);
      if (existing) {
        if (markdownLabels.has(rawUrl) && existing.title !== parsed.title) {
          existing.title = parsed.title;
        }
        continue;
      }

      seen.set(parsed.normalizedUrl, {
        id: `extracted:${parsed.normalizedUrl}`,
        kind: 'link',
        category: parsed.category,
        scope: 'session',
        origin: 'extracted',
        title: parsed.title,
        subtitle: parsed.subtitle,
        target: parsed.normalizedUrl,
        url: parsed.url,
        provider: parsed.provider,
        mentionedInSession: true,
        updatedAt: msg.createdAt,
      });

      if (seen.size >= limit) return [...seen.values()];
    }
  }

  return [...seen.values()];
}

/** Convert a git remote URL (SSH or HTTPS) into a safe browsable HTTPS repository URL. */
export function parseGitRemoteToHttpsUrl(remoteUrl: string | undefined): string | undefined {
  const trimmed = remoteUrl?.trim();
  if (!trimmed) return undefined;

  // scp-like SSH syntax: git@github.com:org/repo.git
  const scpMatch = /^git@([^:/\s]+):([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(trimmed);
  if (scpMatch) {
    const [, host, path] = scpMatch;
    return `https://${host}/${path}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'ssh:' || parsed.protocol === 'git:' || parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      const host = parsed.hostname;
      if (!host || LOCAL_HOSTS.has(host.toLowerCase())) return undefined;
      const path = parsed.pathname.replace(/\.git\/?$/, '').replace(/\/+$/, '');
      if (!path || path === '/') return undefined;
      return `https://${host}${path}`;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
