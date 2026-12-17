import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import { assistanceTitle, isChromePreviewPaused, type BrowserPreviewStatus } from './managed-browser-control';

export const browserSourceLabels = {
  desktop: ['应用内浏览器', 'In-app browser'],
  playwright: ['应用内浏览器', 'In-app browser'],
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

export function resolveBrowserSite(target: BrowserPreviewStatus | undefined, fallbackSite?: string): string | undefined {
  return (target?.url ? URL.parse(target.url)?.hostname : undefined) || fallbackSite;
}

export function resolveLiveBrowserTitle(target: BrowserPreviewStatus, zh: boolean): string {
  const needsUser = target.status === 'needs_user';
  const human = target.status === 'human';
  const resuming = target.assistanceStatus === 'queued' || target.assistanceStatus === 'resuming';
  const chromePreviewPaused = isChromePreviewPaused(target);
  const liveNarration = localizeActionLabel(target.actionLabel, zh);

  if (target.stopped) return zh ? '浏览器任务已停止' : 'Browser task stopped';
  if (target.approvalPending) return zh ? '等待你的安全授权确认' : 'Approval needed to continue';
  if (target.takeoverPending) return zh ? '正在交接控制权…' : 'Transferring control…';
  if (human) return zh ? '浏览器已由人工接管' : 'Browser under manual control';
  if (needsUser && !resuming) return assistanceTitle(target.assistanceCategory, zh);
  if (resuming) return zh ? '控制权已交还，正在自动继续…' : 'Control returned — resuming…';
  if (chromePreviewPaused) return zh ? 'Chrome 预览已暂停' : 'Chrome preview paused';
  return liveNarration || (zh ? '正在浏览网页' : 'Browsing the web');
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

  if (needsUser && target.handoffBrowser === 'embedded') return zh ? '前往原标签' : 'Open original tab';
  if (needsUser && target.mode === 'extension') return zh ? '在 Chrome 中继续' : 'Continue in Chrome';
  if (needsUser && !blocking) return zh ? '接管浏览器' : 'Take control';
  if (human) return zh ? '返回浏览器' : 'Return to browser';
  if (chromePreviewPaused) return zh ? '查看操作指引' : 'View instructions';
  if (target?.mode === 'extension') return zh ? '查看 Chrome' : 'View Chrome';
  return zh ? '打开浏览器' : 'Open browser';
}

export function isActiveBrowserPreview(
  data: BrowserPreviewStatus | undefined,
  live: boolean,
): data is BrowserPreviewStatus {
  if (!data?.available || data.stopped || data.status === 'ended') return false;
  if (data.mode === 'extension' && data.status !== 'needs_user' && !live) return false;
  return true;
}
