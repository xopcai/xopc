import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';

import { FilePreview } from '@/features/preview-runtime/file-preview';
import { useFilePreviewExpanded } from '@/features/preview-runtime/use-file-preview-expanded';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { PPTX_PREVIEW_MAX_CHARS } from '@/features/chat/attachments/attachment-utils-core';
import {
  BINARY_PREVIEW_MAX_BYTES,
  detectPreviewFileType,
  inferPreviewMimeType,
  readModeForPreviewType,
  TEXT_PREVIEW_MAX_BYTES,
  type PreviewFileDescriptor,
  type PreviewRuntimeRenderProps,
} from '@/features/preview-runtime';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

interface ShareMeta {
  kind: 'file' | 'directory';
  fileName: string;
  fileSize: number;
  mimeType: string;
  description: string | null;
  expiresAt: string;
  remainingViews: number | null;
  valid: boolean;
}

type SharePreviewLoad = {
  textContent: string | null;
  binaryBuffer: ArrayBuffer | null;
  extractedText: string | null;
  extractedTextTruncated: boolean;
};

function emptyLoad(): SharePreviewLoad {
  return { textContent: null, binaryBuffer: null, extractedText: null, extractedTextTruncated: false };
}

function SharedFilePreview({ subtitle, openInlineUrl, landingUrl, ...source }: PreviewRuntimeRenderProps & {
  subtitle: ReactNode;
  openInlineUrl: string;
  landingUrl: string;
}) {
  const { expanded, setExpanded } = useFilePreviewExpanded();
  const m = messages(source.language);
  const copyShareLink = async () => {
    const copied = await copyTextToClipboard(window.location.href);
    showComposerNotification(copied ? 'success' : 'warning', copied ? m.sharesSettings.copied : m.clipboard.copyFailed);
  };
  return (
    <div className={cn(
      'mx-auto flex h-full min-h-0 w-full max-w-[var(--max-width-app-main)] flex-col bg-surface-panel',
      expanded && 'fixed inset-0 z-[65] h-[100dvh] max-w-none',
    )}>
      <FilePreview
        {...source}
        header={{
          subtitle,
          expanded,
          onToggleExpanded: !source.loading && !source.loadError ? () => setExpanded((value) => !value) : undefined,
          onClose: () => window.location.assign(landingUrl),
          share: { onClick: () => void copyShareLink(), disabled: source.loading || Boolean(source.loadError) },
          openInBrowser: { href: openInlineUrl },
        }}
      />
    </div>
  );
}

export function SharePreviewPage() {
  const { token } = useParams<{ token: string }>();
  const language = useLocaleStore((s) => s.language);
  const t = language === 'zh' ? PREVIEW_LABELS_ZH : PREVIEW_LABELS_EN;

  const [meta, setMeta] = useState<ShareMeta | null>(null);
  const [load, setLoad] = useState<SharePreviewLoad>(emptyLoad);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const descriptor = useMemo((): PreviewFileDescriptor | null => {
    if (!meta || !token || meta.kind !== 'file') return null;
    const mimeType = inferPreviewMimeType(meta.fileName, meta.mimeType);
    return {
      id: `share:${token}:${meta.fileName}`,
      context: 'share',
      fileName: meta.fileName,
      mimeType,
      size: meta.fileSize,
      type: detectPreviewFileType(meta.fileName, mimeType),
      source: { kind: 'share', token },
    };
  }, [meta, token]);

  useEffect(() => {
    if (!token) {
      setError(t.invalidLink);
      setLoading(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        setLoading(true);
        setError(null);
        setMeta(null);
        setLoad(emptyLoad());
        const metaRes = await fetch(apiUrl(`/s/${encodeURIComponent(token)}/meta`));
        if (!metaRes.ok) {
          if (!cancelled) setError(metaRes.status === 404 ? t.notFound : metaRes.status === 410 ? t.expired : t.unavailable);
          return;
        }
        const m = (await metaRes.json()) as ShareMeta;
        if (cancelled) return;
        if (!m || !['file', 'directory'].includes(m.kind) || typeof m.valid !== 'boolean') throw new Error('Invalid share metadata');
        setMeta(m);
        if (!m.valid) {
          setError(t.expired);
          return;
        }
        if (m.kind !== 'file') return;

        const mimeType = inferPreviewMimeType(m.fileName, m.mimeType);
        const type = detectPreviewFileType(m.fileName, mimeType);
        const mode = readModeForPreviewType(type);
        const contentUrl = apiUrl(`/s/${encodeURIComponent(token)}?inline=1`);

        if (mode === 'text') {
          if (m.fileSize > TEXT_PREVIEW_MAX_BYTES) {
            setError(t.tooLarge);
            return;
          }
          const res = await fetch(contentUrl);
          if (!res.ok) {
            setError(res.status === 404 ? t.notFound : res.status === 410 ? t.expired : t.unavailable);
            return;
          }
          const text = await res.text();
          if (!cancelled) setLoad({ ...emptyLoad(), textContent: text });
          return;
        }

        if (mode === 'binary') {
          if (m.fileSize > BINARY_PREVIEW_MAX_BYTES) {
            setError(t.tooLarge);
            return;
          }
          const res = await fetch(contentUrl);
          if (!res.ok) {
            setError(res.status === 404 ? t.notFound : res.status === 410 ? t.expired : t.unavailable);
            return;
          }
          const binaryBuffer = await res.arrayBuffer();
          if (cancelled) return;
          if (type === 'pptx') {
            const { processPptx } = await import('@/features/chat/attachments/attachment-process-heavy');
            const { extractedText } = await processPptx(binaryBuffer, m.fileName);
            const truncated = extractedText.length > PPTX_PREVIEW_MAX_CHARS;
            setLoad({
              textContent: null,
              binaryBuffer,
              extractedText: truncated ? extractedText.slice(0, PPTX_PREVIEW_MAX_CHARS) : extractedText,
              extractedTextTruncated: truncated,
            });
            return;
          }
          setLoad({ ...emptyLoad(), binaryBuffer });
        }
      } catch {
        if (!cancelled) setError(t.unavailable);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, attempt, t.expired, t.invalidLink, t.notFound, t.tooLarge, t.unavailable]);

  const downloadUrl = token ? apiUrl(`/s/${encodeURIComponent(token)}?dl=1`) : '#';
  const openInlineUrl = token ? apiUrl(`/s/${encodeURIComponent(token)}?inline=1`) : '#';

  if (descriptor && meta && token && !error) {
    return (
      <SharedFilePreview
        language={language}
        descriptor={descriptor}
        loading={loading}
        loadError={error}
        textContent={load.textContent}
        binaryBuffer={load.binaryBuffer}
        extractedText={load.extractedText}
        extractedTextTruncated={load.extractedTextTruncated}
        subtitle={<span className="truncate">
          {formatBytes(meta.fileSize)} · {t.expiresAt}{' '}
          {new Date(meta.expiresAt).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US')}
        </span>}
        openInlineUrl={openInlineUrl}
        landingUrl={apiUrl(`/s/${encodeURIComponent(token)}`)}
        actions={{
          onDownload: () => { window.location.href = downloadUrl; },
          canDownload: !loading && !error,
        }}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface-base">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-edge px-4">
        <span className="text-lg" aria-hidden>
          #
        </span>
        <div className="min-w-0 flex-1">
          {meta ? (
            <div className="truncate text-sm font-semibold text-fg" title={meta.fileName}>
              {meta.fileName}
            </div>
          ) : loading ? (
            <Skeleton className="h-4 w-48 max-w-full" />
          ) : (
            <div className="truncate text-sm font-semibold text-fg">{t.error}</div>
          )}
          {meta ? (
            <div className="truncate text-xs text-fg-muted">
              {formatBytes(meta.fileSize)} · {t.expiresAt}{' '}
              {new Date(meta.expiresAt).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US')}
            </div>
          ) : null}
        </div>
      </header>

      <main className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto overscroll-contain px-3 py-6 sm:px-5 xl:px-6">
        {loading ? (
          <div className="flex min-h-[70vh] flex-1 flex-col overflow-hidden rounded-lg bg-surface-panel p-4 shadow-surface" aria-busy="true">
            <Skeleton className="h-5 w-56 max-w-full" />
            <div className="mt-5 grid gap-3">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-10/12" />
              <Skeleton className="h-4 w-3/4" />
            </div>
            <Skeleton className="mt-6 min-h-0 flex-1 rounded-lg" />
          </div>
        ) : error ? (
          <div role="alert" className="rounded-lg bg-surface-panel p-6 shadow-surface text-sm text-fg">
            <p className="font-medium">{t.error}</p>
            <p className="mt-1 text-fg-muted">{error}</p>
            <p className="mt-2 text-fg-muted">{t.recovery}</p>
            <Button className="mt-4" onClick={() => setAttempt((value) => value + 1)}>{t.retry}</Button>
            {meta?.kind === 'file' && error === t.tooLarge ? <a className="ml-4 text-accent hover:underline" href={downloadUrl}>{t.download}</a> : null}
          </div>
        ) : meta?.kind === 'directory' ? (
          <div className="rounded-lg bg-surface-panel p-6 shadow-surface text-sm text-fg-muted">
            {t.directoryHint}
          </div>
        ) : null}
      </main>
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1_048_576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1_073_741_824) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${(n / 1_073_741_824).toFixed(1)} GB`;
}

const PREVIEW_LABELS_ZH = {
  error: '暂时无法打开分享',
  unavailable: '分享服务暂时不可用，请稍后重试。',
  recovery: '如果链接已失效或仍无法打开，请向分享者索取新链接。',
  retry: '重试',
  download: '下载文件',
  expired: '链接已失效',
  notFound: '链接不存在',
  invalidLink: '链接无效',
  expiresAt: '有效期至',
  directoryHint: '目录分享请使用主页面浏览。',
  tooLarge: '文件过大，无法在线预览，请下载查看。',
} as const;

const PREVIEW_LABELS_EN = {
  error: 'Unable to open this share',
  unavailable: 'The sharing service is temporarily unavailable. Please try again.',
  recovery: 'If the link has expired or still cannot be opened, ask the sender for a new link.',
  retry: 'Try again',
  download: 'Download file',
  expired: 'Link no longer valid',
  notFound: 'Link not found',
  invalidLink: 'Invalid link',
  expiresAt: 'Expires',
  directoryHint: 'Directory shares are browsed from the main page.',
  tooLarge: 'This file is too large to preview here. Please download it instead.',
} as const;
