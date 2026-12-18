import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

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
}: {
  projectId: string;
  pm: ReturnType<typeof messages>['projectDetailPage'];
  onError: (message: string | null) => void;
}) {
  const [projectActivity, setProjectActivity] = useState<ProjectActivityEvent[]>([]);
  const [projectActivityTotal, setProjectActivityTotal] = useState(0);
  const [projectActivityLoading, setProjectActivityLoading] = useState(false);
  const [projectActivityIncludeRelated, setProjectActivityIncludeRelated] = useState(false);

  const refreshProjectActivity = useCallback(async () => {
    setProjectActivityLoading(true);
    onError(null);
    try {
      const result = await fetchProjectActivity(projectId, {
        includeRelated: projectActivityIncludeRelated,
        limit: 100,
      });
      setProjectActivity(result.items);
      setProjectActivityTotal(result.total);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setProjectActivityLoading(false);
    }
  }, [onError, projectActivityIncludeRelated, projectId]);

  useEffect(() => {
    void refreshProjectActivity();
  }, [refreshProjectActivity]);

  return (
    <section id="project-panel-progress" role="tabpanel" aria-labelledby="project-primary-tab-progress" className="grid min-h-full content-start gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-fg">{pm.progress.title}</h2>
          <p className="mt-1 text-sm text-fg-muted">
            {interpolate(pm.progress.count, { count: projectActivityTotal })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-surface-panel px-3 text-sm text-fg-muted shadow-surface">
            <input
              type="checkbox"
              checked={projectActivityIncludeRelated}
              onChange={(event) => setProjectActivityIncludeRelated(event.currentTarget.checked)}
              className="size-4 rounded border-edge text-accent focus:ring-accent/30"
            />
            {pm.progress.includeRelated}
          </label>
          <Button type="button" variant="secondary" className="h-9 rounded-lg px-3" onClick={() => void refreshProjectActivity()} disabled={projectActivityLoading}>
            <RotateCcw className={cn('size-4', projectActivityLoading && 'animate-spin')} aria-hidden />
            {pm.common.refresh}
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg bg-surface-panel shadow-surface">
        {projectActivityLoading && projectActivity.length === 0 ? (
          <div className="space-y-3 p-4" aria-busy="true" aria-label={pm.progress.loading}>
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : projectActivity.length ? (
          <div className="divide-y divide-edge">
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
                    <span className="rounded-md bg-surface-base px-2 py-1">
                      {pm.progress.actor}: {activityActorLabel(activity)}
                    </span>
                    <span className="max-w-full truncate rounded-md bg-surface-base px-2 py-1">
                      {pm.progress.source}: {activitySourceLabel(activity)}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="px-4 py-8 text-sm text-fg-muted">{pm.progress.empty}</div>
        )}
      </div>
    </section>
  );
}
