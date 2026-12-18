import { MessageSquarePlus, Search, X } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';

import type { ProjectSession } from '@/features/projects/api';
import type { messages } from '@/i18n/messages';

import { formatDate, interpolate, projectSessionSource, type TabId } from './project-detail-shared';

export function ProjectSessionsTab({
  sessions,
  pm,
  onProjectTabLinkClick,
}: {
  sessions: ProjectSession[];
  pm: ReturnType<typeof messages>['projectDetailPage'];
  onProjectTabLinkClick: (tab: TabId) => (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [sessionSearchQuery, setSessionSearchQuery] = useState('');
  const messageCount = (count: number) => interpolate(pm.common.messages, { count });
  const sessionSearchNeedle = sessionSearchQuery.trim().toLowerCase();
  const visibleSessions = sessionSearchNeedle
    ? sessions.filter((session) => {
        const updatedAt = formatDate(session.updatedAt);
        const agentLabel = session.routing?.agentId || session.agentId || pm.common.agent;
        const title = session.name?.trim() || pm.sessions.fallbackTitle;
        const messagesLabel = messageCount(session.messageCount ?? 0);
        const sourceLabel = projectSessionSource(session);
        return [title, session.key, agentLabel, sourceLabel, updatedAt, messagesLabel]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(sessionSearchNeedle);
      })
    : sessions;
  const sessionsSearchMiss = sessions.length > 0 && visibleSessions.length === 0;

  return (
    <section id="project-panel-sessions" role="tabpanel" aria-labelledby="project-primary-tab-sessions" className="grid min-h-full content-start gap-3">
      {sessions.length ? (
        <label className="relative flex min-h-9 w-full max-w-lg cursor-text items-center rounded-lg bg-surface-panel py-1.5 pl-9 pr-9 shadow-surface">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-disabled" aria-hidden />
          <input
            type="search"
            enterKeyHint="search"
            value={sessionSearchQuery}
            onChange={(event) => setSessionSearchQuery(event.currentTarget.value)}
            placeholder={pm.sessions.searchPlaceholder}
            aria-label={pm.sessions.searchPlaceholder}
            className="min-w-0 flex-1 appearance-none border-0 bg-transparent py-0.5 text-sm leading-normal text-fg caret-current placeholder:text-fg-disabled focus:border-0 focus:shadow-none focus:outline-none focus:ring-0 focus-visible:outline-none"
          />
          {sessionSearchQuery ? (
            <button
              type="button"
              className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              aria-label={pm.sessions.clearSearch}
              onClick={() => setSessionSearchQuery('')}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </label>
      ) : null}
      {visibleSessions.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visibleSessions.map((session) => {
            const updatedAt = formatDate(session.updatedAt);
            const agentLabel = session.routing?.agentId || session.agentId || pm.common.agent;
            const sourceLabel = projectSessionSource(session);
            const title = session.name?.trim() || pm.sessions.fallbackTitle;
            const messagesLabel = messageCount(session.messageCount ?? 0);
            return (
              <Link
                key={session.key}
                to={`/chat/${encodeURIComponent(session.key)}`}
                onClick={onProjectTabLinkClick('sessions')}
                className="group flex min-h-[8.75rem] min-w-0 flex-col rounded-lg bg-surface-panel p-4 shadow-surface transition-colors hover:bg-surface-hover/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-base text-fg-muted">
                    <MessageSquarePlus className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{title}</h3>
                      {sourceLabel ? (
                        <span className="shrink-0 rounded-md bg-surface-base px-2 py-0.5 text-[11px] font-medium leading-5 text-fg-muted">
                          {sourceLabel}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
                <div className="mt-auto grid gap-2 pt-4 text-xs text-fg-muted">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 max-w-full truncate rounded-md bg-surface-base px-2 py-1">
                      {pm.sessions.agent}: {agentLabel}
                    </span>
                    <span className="rounded-md bg-surface-base px-2 py-1">{messagesLabel}</span>
                  </div>
                  {updatedAt ? (
                    <span className="truncate rounded-md bg-surface-base px-2 py-1">
                      {pm.sessions.updated}: {updatedAt}
                    </span>
                  ) : null}
                </div>
              </Link>
            );
          })}
        </div>
      ) : sessionsSearchMiss ? (
        <div className="grid gap-1 rounded-lg bg-surface-panel px-4 py-8 text-center shadow-surface">
          <h3 className="text-sm font-semibold text-fg">{pm.sessions.noMatches}</h3>
        </div>
      ) : (
        <div className="grid gap-1 rounded-lg bg-surface-panel px-4 py-8 text-center shadow-surface">
          <div>
            <h3 className="text-sm font-semibold text-fg">{pm.sessions.emptyTitle}</h3>
            <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-fg-muted">{pm.sessions.emptyDescription}</p>
          </div>
        </div>
      )}
    </section>
  );
}
