import { resultReferenceId, resultReferenceVersion } from '@xopcai/gateway-contract';
import { Archive, ArrowUpRight, Check, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';

import type { Message } from '@/features/chat/messages/messages.types';
import { SpaceArtifactLink, SpaceTaskResultLink } from '@/features/space/space-artifact-link';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

export function ClarificationChoiceSummary({
  choiceData,
  language,
}: {
  choiceData: NonNullable<Message['clarificationChoice']>;
  language: StoredLanguage;
}) {
  return (
    <section className="w-full max-w-[var(--max-width-chat-reading)] self-start rounded-xl border border-edge-subtle bg-surface-base p-3 text-sm">
      <p className="mb-2 break-words font-medium text-fg">{choiceData.question}</p>
      <ul className="space-y-1.5">
        {choiceData.choices.map((choice) => {
          const selected = choice.id === choiceData.choiceId || Boolean(choiceData.choiceIds?.includes(choice.id));
          return (
            <li
              key={choice.id}
              className={cn(
                'flex items-center justify-between gap-2 rounded-lg border px-3 py-2',
                selected ? 'border-accent bg-accent-soft text-fg' : 'border-edge-subtle text-fg-muted',
              )}
            >
              <span className="min-w-0 break-words">{choice.label}</span>
              {selected ? (
                <>
                  <span className="sr-only">{language === 'zh' ? '已选择' : 'Selected'}</span>
                  <Check className="size-4 shrink-0 text-accent-fg" aria-hidden />
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AssistantSpaceDeliverables({
  message,
  personal,
  spaceId,
  savedNoteHref,
  conversationId,
  language,
  readonly,
  isStreaming,
  excludeArtifactIds,
}: {
  message: Message;
  personal: boolean;
  spaceId?: string;
  savedNoteHref?: string;
  conversationId?: string | null;
  language: StoredLanguage;
  readonly: boolean;
  isStreaming: boolean;
  excludeArtifactIds?: string[];
}) {
  const spaceDeliverables = (
    message.taskResultDelivery?.outcome.deliverables ?? message.outcome?.deliverables
  )?.filter((file) => file.availability === 'available' && file.uri?.startsWith('media://outbound/')
    && !excludeArtifactIds?.includes(file.artifactId));

  const showLinks = Boolean(spaceId || savedNoteHref || message.taskResultDelivery || spaceDeliverables?.length);
  const showFollowUp = Boolean(!personal && message.taskResultDelivery && conversationId);

  if (!showLinks && !showFollowUp) return null;

  return (
    <>
      {showLinks ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {spaceId ? (
            <Link
              to={`/space?item=${encodeURIComponent(spaceId)}`}
              data-saved-space-link
              className="inline-flex items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-grouped px-2.5 py-1 text-xs font-medium text-accent-fg transition-colors hover:border-edge hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Archive className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span>{language === 'zh' ? '已存到资料库 · 查看' : 'Saved to Space · View'}</span>
              <ArrowUpRight className="size-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
            </Link>
          ) : null}
          {savedNoteHref ? (
            <Link
              to={savedNoteHref}
              data-saved-note-link
              className="inline-flex items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-grouped px-2.5 py-1 text-xs font-medium text-accent-fg transition-colors hover:border-edge hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <FileText className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span>{language === 'zh' ? '已存为笔记 · 查看' : 'Saved as note · View'}</span>
              <ArrowUpRight className="size-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
            </Link>
          ) : null}
          {message.taskResultDelivery && !spaceDeliverables?.length ? (
            <SpaceTaskResultLink
              deliveryId={message.taskResultDelivery.deliveryId}
              title={message.taskResultDelivery.taskTitle}
              zh={language === 'zh'}
            />
          ) : null}
          {spaceDeliverables?.slice(0, 8).map((file) => (
            <SpaceArtifactLink
              key={file.artifactId}
              file={file}
              zh={language === 'zh'}
              readonly={readonly || isStreaming}
            />
          ))}
        </div>
      ) : null}

      {showFollowUp && message.taskResultDelivery && conversationId ? (
        <div className="flex flex-wrap items-center gap-2" data-result-follow-up>
          {message.taskResultDelivery.resultRevision ? (
            <span className="text-xs text-fg-muted" data-result-revision>
              {language === 'zh' ? '成果版本' : 'Result version'}{' '}
              {message.taskResultDelivery.resultRevision}
            </span>
          ) : null}
          {[
            { sourceId: 'body', title: message.taskResultDelivery.taskTitle },
            ...message.taskResultDelivery.outcome.deliverables
              .filter((item) => item.availability === 'available')
              .map((item) => ({ sourceId: item.artifactId, title: item.title })),
          ].map((source) => (
            <button
              key={source.sourceId}
              type="button"
              className="max-w-64 truncate rounded-md border border-edge-subtle px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
              onClick={() => {
                const delivery = message.taskResultDelivery!;
                window.dispatchEvent(
                  new CustomEvent('chat-result-reference', {
                    detail: {
                      conversationId,
                      reference: {
                        kind: 'result',
                        sourceId: resultReferenceId(
                          delivery.deliveryId.replace(/^reply:/, ''),
                          source.sourceId,
                        ),
                        expectedVersion: resultReferenceVersion(delivery),
                        title: source.title,
                      },
                    },
                  }),
                );
              }}
            >
              {language === 'zh' ? '询问：' : 'Ask about: '}
              {source.title}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
