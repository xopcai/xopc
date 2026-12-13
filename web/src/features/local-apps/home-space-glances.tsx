import { ArrowUpRight, Layers } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Skeleton } from '@/components/ui/skeleton';

import { getSpaceGlances } from './api';

export function HomeSpaceGlances({ language }: { language: 'zh' | 'en' }) {
  const zh = language === 'zh';
  const { data, isLoading, mutate } = useSWR('/api/spaces/glances', getSpaceGlances, {
    revalidateOnFocus: true,
    dedupingInterval: 10_000,
  });

  useEffect(() => {
    const refresh = () => {
      void mutate();
    };
    window.addEventListener('spaces-surfacing-updated', refresh);
    window.addEventListener('local_app-records-delta', refresh);
    window.addEventListener('local_app-decision_pack-updated', refresh);
    return () => {
      window.removeEventListener('spaces-surfacing-updated', refresh);
      window.removeEventListener('local_app-records-delta', refresh);
      window.removeEventListener('local_app-decision_pack-updated', refresh);
    };
  }, [mutate]);

  if (isLoading) {
    return (
      <section className="space-y-2" aria-label={zh ? '我的活空间' : 'Living Spaces'}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      </section>
    );
  }

  const glances = data?.glances ?? [];
  if (glances.length === 0) return null;

  return (
    <section className="space-y-2.5" aria-labelledby="home-spaces-glances-title">
      <div className="flex items-center justify-between px-1">
        <h2 id="home-spaces-glances-title" className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-fg-muted">
          <Layers className="size-3.5" aria-hidden />
          <span>{zh ? '我的活空间' : 'Living Spaces'}</span>
        </h2>
        <Link to="/local-apps" className="text-xs text-fg-muted hover:text-fg transition-colors">
          {zh ? '管理全部' : 'Manage all'}
        </Link>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {glances.slice(0, 4).map((card) => (
          <Link
            key={card.appId}
            to={card.href}
            className="group flex flex-col justify-between rounded-2xl border border-edge-subtle bg-surface-card p-3.5 transition-colors hover:border-edge"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex items-center gap-2">
                {card.icon ? <span className="text-base leading-none" aria-hidden>{card.icon}</span> : null}
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-fg">{card.title}</div>
                  {card.metricText ? (
                    <div className="text-[11px] text-fg-muted">{card.metricText}</div>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {card.reasonBadge ? (
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
                    {card.reasonBadge}
                  </span>
                ) : null}
                <ArrowUpRight className="size-3.5 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden />
              </div>
            </div>
            {card.previewItems.length > 0 ? (
              <ul className="mt-2.5 space-y-1 border-t border-edge-subtle pt-2 text-xs text-fg-muted">
                {card.previewItems.slice(0, 3).map((item) => (
                  <li key={item.recordId} className="truncate">
                    {item.done === true ? '✓ ' : '· '}
                    {item.title}
                  </li>
                ))}
              </ul>
            ) : null}
          </Link>
        ))}
      </div>
    </section>
  );
}
