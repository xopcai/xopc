import { ChevronDown, History, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchProjectActivity, type ProjectActivityEvent } from '@/features/projects/api';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import {
  activityActorLabel,
  activityObjectLabel,
  activityPayloadPreview,
  activitySourceLabel,
  formatDate,
  interpolate,
} from './project-detail-shared';

export function ProjectProgressTab({
  projectId,
  pm,
  onError,
  embedded = false,
  defaultExpanded = false,
}: {
  projectId: string;
  pm: ReturnType<typeof messages>['projectDetailPage'];
  onError: (message: string | null) => void;
  embedded?: boolean;
  defaultExpanded?: boolean;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const requestSeqRef = useRef(0);
  const defaultExpandedRef = useRef(defaultExpanded);
  defaultExpandedRef.current = defaultExpanded;
  const [expanded, setExpanded] = useState(!embedded || defaultExpanded);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [projectActivity, setProjectActivity] = useState<ProjectActivityEvent[]>([]);
  const [projectActivityTotal, setProjectActivityTotal] = useState(0);
  const [projectActivityLoading, setProjectActivityLoading] = useState(false);
  const [projectActivityIncludeRelated, setProjectActivityIncludeRelated] = useState(false);

  useEffect(() => {
    requestSeqRef.current += 1;
    setHasLoaded(false);
    setProjectActivity([]);
    setProjectActivityTotal(0);
    setProjectActivityLoading(false);
    setExpanded(!embedded || defaultExpandedRef.current);
  }, [embedded, projectId]);

  useEffect(() => {
    if (!defaultExpanded) return;
    setExpanded(true);
  }, [defaultExpanded]);

  useEffect(() => {
    if (!defaultExpanded || !expanded) return;
    const rafId = window.requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [defaultExpanded, expanded]);

  const refreshProjectActivity = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setProjectActivityLoading(true);
    onError(null);
    try {
      const result = await fetchProjectActivity(projectId, {
        includeRelated: projectActivityIncludeRelated,
        limit: 100,
      });
      if (seq !== requestSeqRef.current) return;
      setProjectActivity(result.items);
      setProjectActivityTotal(result.total);
      setHasLoaded(true);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeqRef.current) {
        setProjectActivityLoading(false);
      }
    }
  }, [onError, projectActivityIncludeRelated, projectId]);

  useEffect(() => {
    if (!expanded) return;
    void refreshProjectActivity();
  }, [expanded, refreshProjectActivity]);

  const body = (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-fg-muted">
          {hasLoaded ? interpolate(pm.progress.count, { count: projectActivityTotal }) : pm.progress.title}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-8 items-center gap-2 rounded-lg bg-surface-base px-2.5 text-xs text-fg-muted">
            <input
              type="checkbox"
              checked={projectActivityIncludeRelated}
              onChange={(event) => setProjectActivityIncludeRelated(event.currentTarget.checked)}
              className="size-3.5 rounded border-edge text-accent focus:ring-accent/30"
            />
            {pm.progress.includeRelated}
          </label>
          <Button type="button" variant="secondary" className="h-8 rounded-lg px-2.5 text-xs" onClick={() => void refreshProjectActivity()} disabled={projectActivityLoading}>
            <RotateCcw className={cn('size-3.5', projectActivityLoading && 'animate-spin')} aria-hidden />
            {pm.common.refresh}
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-edge-subtle bg-surface-base">
        {projectActivityLoading && projectActivity.length === 0 ? (
          <div className="space-y-3 p-4" aria-busy="true" aria-label={pm.progress.loading}>
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : projectActivity.length ? (
          <div className="divide-y divide-edge-subtle">
            {projectActivity.map((activity) => {
              const typeLabel = pm.progress.types[activity.type as keyof typeof pm.progress.types] ?? activity.type;
              const objectKind = pm.progress.objectKinds[activity.primaryObject.kind] ?? activity.primaryObject.kind;
              const payloadPreview = activityPayloadPreview(activity);
              const isRelatedOnly = activity.relatedProjects.length > 0
                && !activity.scopes.some((scope) => scope.scopeKind === 'project' && scope.scopeId === projectId);
              return (
                <article key={activity.id} className="grid gap-2 px-4 py-3">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 truncate text-sm font-medium text-fg">{typeLabel}</span>
                        {isRelatedOnly ? (
                          <span className="rounded-full bg-surface-inset px-2 py-0.5 text-xs font-medium text-fg-muted">
                            {pm.progress.related}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 min-w-0 truncate text-sm text-fg-muted">
                        {objectKind}: {activityObjectLabel(activity)}
                      </p>
                    </div>
                    <time className="shrink-0 text-xs text-fg-subtle" dateTime={new Date(activity.createdAt).toISOString()}>
                      {formatDate(activity.createdAt)}
                    </time>
                  </div>
                  {payloadPreview ? (
                    <p className="line-clamp-2 text-sm leading-5 text-fg-muted">{payloadPreview}</p>
                  ) : null}
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-fg-subtle">
                    <span className="rounded-md bg-surface-panel px-2 py-1">
                      {pm.progress.actor}: {activityActorLabel(activity)}
                    </span>
                    <span className="max-w-full truncate rounded-md bg-surface-panel px-2 py-1">
                      {pm.progress.source}: {activitySourceLabel(activity)}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="px-4 py-6 text-sm text-fg-muted">{pm.progress.empty}</div>
        )}
      </div>
    </div>
  );

  if (embedded) {
    return (
      <section ref={sectionRef} id="project-overview-progress" className="min-w-0 overflow-hidden rounded-xl bg-surface-panel">
        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
          className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-fg">
            <History className="size-4 shrink-0 text-fg-muted" aria-hidden />
            <span className="truncate">{pm.progress.title}</span>
            {hasLoaded ? (
              <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                {projectActivityTotal}
              </span>
            ) : null}
          </span>
          <ChevronDown
            className={cn('size-4 shrink-0 text-fg-muted transition-transform duration-150', expanded && 'rotate-180')}
            aria-hidden
          />
        </button>
        {expanded ? (
          <div className="border-t border-edge-subtle px-5 py-4">
            {body}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section ref={sectionRef} id="project-overview-progress" className="grid min-h-full content-start gap-3">
      {body}
    </section>
  );
}
