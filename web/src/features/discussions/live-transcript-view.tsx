import { useLayoutEffect, useRef, useState } from 'react';

import type { LiveInterimUtterance } from './live-stream-client';

/** Follow incoming speech until the reader scrolls back or selects text. */
export function LiveTranscriptView({
  text,
  interimUtterances = [],
  placeholder,
  zh,
  tall = false,
}: {
  text: string;
  interimUtterances?: LiveInterimUtterance[];
  placeholder: string;
  zh: boolean;
  tall?: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [snapshot, setSnapshot] = useState(text);
  const displayed = following ? text : snapshot;
  const pending = !following && text !== snapshot;
  const activeInterims = following ? interimUtterances.filter((u) => u.text.trim().length > 0) : [];

  useLayoutEffect(() => {
    if (following && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [displayed, activeInterims.length, activeInterims.map((u) => u.text).join('|'), following]);

  function pause() { setSnapshot(displayed); setFollowing(false); }

  const hasContent = Boolean(displayed || activeInterims.length > 0);

  return <div className="relative">
    <div ref={viewport} tabIndex={0} aria-label={zh ? '实时文字' : 'Live transcript'}
      className={`${tall ? 'h-32' : 'h-20'} overflow-y-auto whitespace-pre-wrap text-xs leading-5 text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent`}
      onScroll={event => {
        const node = event.currentTarget;
        if (following && node.scrollHeight - node.scrollTop - node.clientHeight > 24) pause();
      }}
      onPointerDown={pause} onKeyDown={event => { if (event.key !== 'Tab') pause(); }}>
      {hasContent ? (
        <>
          {displayed}
          {activeInterims.map((item) => (
            <div
              key={`${item.track}:${item.utteranceId}`}
              className="mt-1 italic text-fg-muted"
            >
              {item.speakerLabel ? <span className="mr-1 font-medium not-italic text-accent-fg">{item.speakerLabel}:</span> : null}
              {item.text}
            </div>
          ))}
        </>
      ) : (
        <span className="text-fg-muted">{placeholder}</span>
      )}
    </div>
    {!following ? (
      <div className="mt-1 flex justify-end">
        <button
          type="button"
          className="inline-flex h-6 items-center rounded-full border border-edge bg-surface-panel px-2.5 text-[11px] font-medium text-accent-fg shadow-xs hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => setFollowing(true)}
        >
          {pending ? (zh ? '有新文字 · 回到最新' : 'New text · Latest') : (zh ? '回到最新' : 'Latest')}
        </button>
      </div>
    ) : null}
  </div>;
}
