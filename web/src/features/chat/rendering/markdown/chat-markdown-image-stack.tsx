import type { Element } from 'hast';
import { ImageOff } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { parseWorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { useImageLightbox, type LightboxImage } from '@/components/ui/image-lightbox';
import { ImageStack } from '@/components/ui/image-stack';
import { Skeleton } from '@/components/ui/skeleton';
import { parseGatewayChatImageSource } from '@/features/chat/rendering/markdown/chat-media-image';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

type MarkdownImageEntry = {
  src: string;
  alt: string;
};

function MarkdownStackCard({
  src,
  alt,
  loadImage,
  loadMediaImage,
}: {
  src: string;
  alt: string;
  loadImage?: (target: WorkspaceFileLinkTarget) => Promise<Blob>;
  loadMediaImage?: (source: string) => Promise<Blob>;
}) {
  const labels = messages(useLocaleStore((s) => s.language)).chat;
  const mediaSource = parseGatewayChatImageSource(src);
  const target = mediaSource ? null : parseWorkspaceFileLinkTarget(src);
  const path = target?.path;
  const line = target?.line;
  const kind = target?.kind;
  const needsLoader = Boolean(mediaSource || (path && kind));

  const [attempt, setAttempt] = useState(0);
  const [resolved, setResolved] = useState<{ src: string; url: string; attempt: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!needsLoader) return;
    let active = true;
    let url: string | undefined;
    const promise = mediaSource
      ? loadMediaImage
        ? loadMediaImage(mediaSource)
        : Promise.reject(new Error('Image unavailable'))
      : path && kind && loadImage
        ? loadImage({ path, line, kind })
        : Promise.reject(new Error('Image unavailable'));

    void promise
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setResolved({ src, url, attempt });
      })
      .catch(() => {
        if (active) setFailed(src);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, kind, line, loadImage, loadMediaImage, mediaSource, needsLoader, path, src]);

  const resolvedSrc = needsLoader
    ? resolved?.src === src && resolved.attempt === attempt
      ? resolved.url
      : undefined
    : src;
  const hasError = failed === src || (!needsLoader && !src.trim());
  const renderKey = `${src}:${attempt}`;
  const ready = loadedKey === renderKey;

  if (hasError) {
    return (
      <span
        className="flex size-full flex-col items-center justify-center gap-1.5 bg-surface-hover px-3 text-center text-xs text-fg-muted"
        data-chat-media-source={src}
        role="status"
      >
        <ImageOff className="size-5 shrink-0" strokeWidth={1.5} aria-hidden />
        <span className="line-clamp-2">
          {labels.attachmentPreviewLoadError}
          {alt ? ` · ${alt}` : ''}
        </span>
        <button
          type="button"
          className="relative z-20 rounded-md px-2 py-1 text-accent-fg hover:bg-surface-active focus-visible:outline-2 focus-visible:outline-accent"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setFailed(null);
            setLoadedKey(null);
            setAttempt((n) => n + 1);
          }}
        >
          {labels.userMessageRetry}
        </button>
      </span>
    );
  }

  return (
    <span className="relative block size-full" data-chat-media-source={src}>
      {!ready ? <Skeleton as="span" className="pointer-events-none absolute inset-0 rounded-none" /> : null}
      {resolvedSrc ? (
        <img
          key={renderKey}
          src={resolvedSrc}
          alt={alt}
          draggable={false}
          loading="lazy"
          decoding="async"
          data-chat-image-source={src}
          className="size-full object-cover object-top"
          onLoad={() => setLoadedKey(renderKey)}
          onError={() => setFailed(src)}
        />
      ) : null}
    </span>
  );
}

export function ChatMarkdownImageStack({
  node,
  loadImage,
  loadMediaImage,
}: {
  node: Element;
  loadImage?: (target: WorkspaceFileLinkTarget) => Promise<Blob>;
  loadMediaImage?: (source: string) => Promise<Blob>;
}) {
  const { openGallery } = useImageLightbox();
  const previewLabel = messages(useLocaleStore((s) => s.language)).chat.attachmentPreviewImage;

  const items = useMemo<MarkdownImageEntry[]>(() => {
    const out: MarkdownImageEntry[] = [];
    for (const child of node.children) {
      if (child.type !== 'element' || child.tagName !== 'img') continue;
      const src = typeof child.properties.src === 'string' ? child.properties.src : '';
      if (!src.trim()) continue;
      const alt = typeof child.properties.alt === 'string' ? child.properties.alt : '';
      out.push({ src, alt });
    }
    return out;
  }, [node.children]);

  const getKey = useCallback((item: MarkdownImageEntry, index: number) => `${item.src}-${index}`, []);
  const getLabel = useCallback(
    (item: MarkdownImageEntry) => (item.alt ? `${previewLabel}: ${item.alt}` : previewLabel),
    [previewLabel],
  );
  const renderCard = useCallback(
    (item: MarkdownImageEntry) => (
      <MarkdownStackCard
        src={item.src}
        alt={item.alt}
        loadImage={loadImage}
        loadMediaImage={loadMediaImage}
      />
    ),
    [loadImage, loadMediaImage],
  );
  const handleOpen = useCallback(
    (_item: MarkdownImageEntry, index: number) => {
      const galleryItems: LightboxImage[] = items.map((entry) => {
        const mediaSource = parseGatewayChatImageSource(entry.src);
        const target = mediaSource ? null : parseWorkspaceFileLinkTarget(entry.src);
        const load = mediaSource
          ? () => {
              if (!loadMediaImage) return Promise.reject(new Error('Image unavailable'));
              return loadMediaImage(mediaSource);
            }
          : target
            ? () => {
                if (!loadImage) return Promise.reject(new Error('Image unavailable'));
                return loadImage(target);
              }
            : undefined;
        return { src: entry.src, alt: entry.alt, load };
      });
      openGallery(galleryItems, index);
    },
    [items, loadImage, loadMediaImage, openGallery],
  );

  if (!items.length) return null;

  return (
    <div data-chat-media="true" className="my-2">
      <ImageStack
        items={items}
        getKey={getKey}
        getLabel={getLabel}
        renderCard={renderCard}
        onOpen={handleOpen}
      />
    </div>
  );
}
