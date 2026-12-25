import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import { isChromePreviewPaused, type BrowserPreviewStatus } from './managed-browser-control';

export const browserSourceLabels = {
  desktop: ['内置浏览器', 'Built-in browser'],
  playwright: ['内置浏览器', 'Built-in browser'],
  cdp: ['已连接的浏览器', 'Connected browser'],
  remote: ['云浏览器', 'Cloud browser'],
  device: ['另一台设备上的浏览器', 'Browser on another device'],
  unknown: ['浏览器', 'Browser'],
} as const;

export function localizeActionLabel(raw: string | undefined, zh: boolean): string | undefined {
  if (!raw?.trim()) return undefined;
  const label = raw.trim();
  if (!zh) return label;
  if (label.startsWith('Opening ')) return `正在打开 ${label.slice(8)}`;
  if (label.startsWith('Searching ')) return `正在搜索 ${label.slice(10)}`;
  if (label.startsWith('Running ')) return `正在调用 ${label.slice(8)}`;
  if (label.startsWith('Pressing ')) return `正在按键 ${label.slice(9)}`;
  const map: Record<string, string> = {
    'Opening page': '正在打开网页',
    'Inspecting page': '正在查看页面',
    'Reading page': '正在读取页面内容',
    'Reading page data': '正在提取页面数据',
    'Inspecting network': '正在查看网络响应',
    'Working on page': '正在操作网页',
    'Clicking element': '正在点击元素',
    'Hovering element': '正在悬停查看',
    'Filling saved login': '正在填入已保存的账号',
    'Filling field': '正在填写表单',
    'Choosing option': '正在选择选项',
    'Unchecking option': '正在取消勾选',
    'Checking option': '正在勾选选项',
    'Scrolling up': '正在向上滚动',
    'Scrolling down': '正在向下滚动',
    'Waiting for page': '正在等待页面加载',
    'Going back': '正在返回上一页',
    'Going forward': '正在前往下一页',
    'Reloading page': '正在刷新页面',
    'Uploading file': '正在上传文件',
    'Opening new tab': '正在打开新标签页',
    'Switching tab': '正在切换标签页',
    'Managing tabs': '正在管理标签页',
  };
  return map[label] ?? label;
}

export function resolveBrowserDriver(
  target: BrowserPreviewStatus | undefined,
  fallbackDriver?: BrowserActivityDriver,
): BrowserActivityDriver | undefined {
  if (target?.handoffBrowser === 'embedded') return 'desktop';
  return target?.driver
    ?? fallbackDriver
    ?? (target?.mode === 'extension' ? 'extension' : target?.mode === 'managed' ? 'playwright' : undefined);
}

export function resolveBrowserSourceLabel(driver: BrowserActivityDriver | undefined, zh: boolean): string {
  if (driver === 'extension') return 'Chrome';
  return browserSourceLabels[driver ?? 'unknown'][zh ? 0 : 1];
}

const TECHNICAL_SUBDOMAIN_PREFIXES = new Set([
  'www',
  'm',
  'mobile',
  'wap',
  'h5',
  'kyfw',
  'passport',
  'login',
  'auth',
  'accounts',
  'account',
  'sso',
  'id',
  'web',
]);

/** Normalize a URL or hostname into a concise display site by stripping noisy technical prefixes. */
export function formatDisplayBrowserSite(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  let host = trimmed;
  try {
    const parsed = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`https://${trimmed}`);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      host = parsed.hostname;
    }
  } catch {
    // Keep trimmed raw value when URL parsing fails.
  }
  const labels = host.toLowerCase().split('.').filter(Boolean);
  while (labels.length > 2 && TECHNICAL_SUBDOMAIN_PREFIXES.has(labels[0] ?? '')) {
    labels.shift();
  }
  return labels.length > 0 ? labels.join('.') : host;
}

export function resolveBrowserSite(target: BrowserPreviewStatus | undefined, fallbackSite?: string): string | undefined {
  const parsed = target?.url ? URL.parse(target.url) : null;
  const host = parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.hostname : undefined;
  return formatDisplayBrowserSite(host || fallbackSite);
}

export type DeterministicBrowserCardPhase = 'starting' | 'working' | 'needs_user' | 'completed' | 'stopped';

/**
 * Cap card summary status to 5 deterministic phases (starting / working / needs_user /
 * completed / stopped) so rapid internal script actions do not cause noisy card flicker.
 */
export function resolveDeterministicBrowserCardState(
  target: BrowserPreviewStatus | undefined,
  zh: boolean,
): { phase: DeterministicBrowserCardPhase; label: string } {
  if (!target) {
    return { phase: 'starting', label: zh ? '正在启动浏览器' : 'Starting browser' };
  }
  if (target.stopped) {
    return { phase: 'stopped', label: zh ? '已停止' : 'Stopped' };
  }
  if (target.status === 'ended') {
    return { phase: 'completed', label: zh ? '已完成' : 'Completed' };
  }
  if (
    target.status === 'needs_user'
    || target.status === 'human'
    || target.approvalPending
    || target.takeoverPending
  ) {
    return { phase: 'needs_user', label: zh ? '需要你操作' : 'Action needed' };
  }
  const hasUrl = Boolean(target.url && target.url !== 'about:blank');
  if (!hasUrl && !target.actionLabel) {
    return { phase: 'starting', label: zh ? '正在启动浏览器' : 'Starting browser' };
  }
  return { phase: 'working', label: zh ? '正在操作网页' : 'Operating browser' };
}

export function resolveLiveBrowserTitle(target: BrowserPreviewStatus, zh: boolean): string {
  const needsUser = target.status === 'needs_user';
  const human = target.status === 'human';
  const resuming = target.assistanceStatus === 'queued' || target.assistanceStatus === 'resuming';
  const chromePreviewPaused = isChromePreviewPaused(target);
  const liveNarration = localizeActionLabel(target.actionLabel, zh);

  if (target.stopped) return zh ? '已停止' : 'Stopped';
  if (target.approvalPending) return zh ? '需要确认' : 'Approval required';
  if (target.takeoverPending) return zh ? '正在接管…' : 'Taking control…';
  if (human) return zh ? '你正在接管' : "You're in control";
  if (needsUser && !resuming) return zh ? '需要你操作' : 'Action required';
  if (resuming) return zh ? '正在继续…' : 'Resuming…';
  if (chromePreviewPaused) return zh ? 'Chrome 预览已暂停' : 'Chrome preview paused';
  return liveNarration || (zh ? '正在操作' : 'Working');
}

export function resolveMuseHeaderStatus(
  target: BrowserPreviewStatus | null | undefined,
  zh: boolean,
): { heading: string; subtitle: string; tone: 'needs_user' | 'human' | 'running' | 'ended' } {
  const site = resolveBrowserSite(target ?? undefined);
  if (!target || target.status === 'ended' || target.stopped) {
    return {
      heading: target?.stopped ? (zh ? '已停止' : 'Stopped') : (zh ? '已完成' : 'Done'),
      subtitle: site || (zh ? '浏览器会话已结束' : 'Browser session ended'),
      tone: 'ended',
    };
  }
  const resuming = target.assistanceStatus === 'queued' || target.assistanceStatus === 'resuming';
  if (target.privacyPaused) {
    return {
      heading: zh ? '画面已保护' : 'Preview hidden',
      subtitle: zh
        ? `${target.controlOwner || '另一台设备'} 正在操作`
        : `${target.controlOwner || 'Another device'} is in control`,
      tone: 'ended',
    };
  }
  if (target.status === 'human') {
    return {
      heading: zh ? '由你操作中' : "You're in control",
      subtitle: [zh ? '助手已暂停' : 'Assistant paused', site].filter(Boolean).join(' · '),
      tone: 'human',
    };
  }
  if (target.approvalPending) {
    return {
      heading: zh ? '等待你确认' : 'Approval required',
      subtitle: site || (zh ? '确认后继续' : 'Confirm to continue'),
      tone: 'needs_user',
    };
  }
  if (target.takeoverPending) {
    return {
      heading: zh ? '正在切换控制' : 'Switching control',
      subtitle: site || (zh ? '请稍候…' : 'One moment…'),
      tone: 'human',
    };
  }
  if (resuming) {
    return {
      heading: zh ? '正在继续处理' : 'Resuming',
      subtitle: site || (zh ? '已交还给助手' : 'Handed back'),
      tone: 'running',
    };
  }
  if (target.status === 'needs_user') {
    return {
      heading: zh ? '等待你操作' : 'Action needed',
      subtitle: site || (zh ? '完成后自动继续' : 'Resumes automatically'),
      tone: 'needs_user',
    };
  }
  const liveNarration = localizeActionLabel(target.actionLabel, zh);
  return {
    heading: zh ? '助手正在浏览' : 'Working',
    subtitle: [liveNarration || undefined, site].filter(Boolean).join(' · ') || (zh ? '正在处理网页' : 'Browsing'),
    tone: 'running',
  };
}

export function resolveBrowserOpenAction(
  target: BrowserPreviewStatus | undefined,
  zh: boolean,
): string {
  const needsUser = target?.status === 'needs_user';
  const human = target?.status === 'human';
  const resuming = target?.assistanceStatus === 'queued' || target?.assistanceStatus === 'resuming';
  const blocking = Boolean(target?.approvalPending || target?.takeoverPending || resuming);
  const chromePreviewPaused = isChromePreviewPaused(target);

  if (needsUser && target.handoffBrowser === 'embedded') return zh ? '打开当前网页' : 'Open page';
  if (needsUser && target.mode === 'extension') return zh ? '前往 Chrome' : 'Open Chrome';
  if (needsUser && !blocking) {
    if (target.assistanceCategory === 'login') return zh ? '去登录' : 'Sign in';
    if (target.assistanceCategory === 'form') return zh ? '去填写' : 'Fill out';
    return zh ? '我来操作' : 'Take over';
  }
  if (human) return zh ? '查看页面' : 'View page';
  if (chromePreviewPaused) return zh ? '查看说明' : 'View details';
  if (target?.mode === 'extension') return zh ? '查看 Chrome' : 'View Chrome';
  return zh ? '查看页面' : 'View page';
}

export function isActiveBrowserPreview(
  data: BrowserPreviewStatus | undefined,
  live: boolean,
): data is BrowserPreviewStatus {
  if (!data?.available || data.stopped || data.status === 'ended') return false;
  if (data.mode === 'extension' && data.status !== 'needs_user' && !live) return false;
  return true;
}
