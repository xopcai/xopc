import {
  Bookmark,
  Loader2,
  Mic,
  MonitorSpeaker,
  Pause,
  Play,
  Quote,
  Search,
  Send,
  Sparkles,
  Square,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { isElectron } from '@/lib/electron-env';

import { isSystemAudioMixSupported } from './audio-capture-mixer';
import { askDiscussionLiveCopilot, type DiscussionLiveAskResponse } from './discussion-api';
import { useLiveCaptureStore } from './live-capture-store';
import { NetworkTierPill } from './network-tier-pill';

const clock = (ms: number) => {
  const sec = Math.max(0, Math.floor(ms / 1_000));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
};

type RightTab = 'transcript' | 'chapters' | 'ask';

interface QnaItem {
  id: string;
  question: string;
  result?: DiscussionLiveAskResponse;
  error?: string;
  loading?: boolean;
}

export function RecordingWorkbench({
  noteTitle,
  personalNotes,
  onInsertQuote,
  zh,
}: {
  noteTitle?: ReactNode;
  personalNotes?: ReactNode;
  onInsertQuote?: (quoteMarkdown: string) => void;
  zh: boolean;
}) {
  const active = useLiveCaptureStore((s) => s.active);
  const discussionId = useLiveCaptureStore((s) => s.discussionId);
  const phase = useLiveCaptureStore((s) => s.phase);
  const elapsedMs = useLiveCaptureStore((s) => s.elapsedMs);
  const audioMode = useLiveCaptureStore((s) => s.audioMode);
  const networkTier = useLiveCaptureStore((s) => s.networkTier);
  const waveformHistory = useLiveCaptureStore((s) => s.waveformHistory);
  const interimByTrack = useLiveCaptureStore((s) => s.interimByTrack);
  const rollingChapters = useLiveCaptureStore((s) => s.rollingChapters);
  const segments = useLiveCaptureStore((s) => s.segments);
  const controls = useLiveCaptureStore((s) => s.controls);

  const [rightTab, setRightTab] = useState<RightTab>('transcript');
  const [searchQuery, setSearchQuery] = useState('');
  const [following, setFollowing] = useState(true);
  const [question, setQuestion] = useState('');
  const [qnaList, setQnaList] = useState<QnaItem[]>([]);
  const [asking, setAsking] = useState(false);

  const transcriptListRef = useRef<HTMLDivElement>(null);
  const interims = useMemo(
    () => Object.values(interimByTrack).filter((u) => u.text.trim().length > 0),
    [interimByTrack],
  );

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter(
      (seg) =>
        (seg.displayText ?? seg.rawText ?? '').toLowerCase().includes(q)
        || (seg.speakerLabel ?? '').toLowerCase().includes(q),
    );
  }, [searchQuery, segments]);

  useEffect(() => {
    if (following && rightTab === 'transcript' && transcriptListRef.current) {
      transcriptListRef.current.scrollTop = transcriptListRef.current.scrollHeight;
    }
  }, [filteredSegments.length, interims, following, rightTab]);

  if (!active) return null;

  const isPaused = phase === 'paused';
  const waveformBars = waveformHistory.length >= 24
    ? waveformHistory.slice(-24)
    : [...Array.from({ length: 24 - waveformHistory.length }, () => 0.08), ...waveformHistory];

  const submitQuestion = async (rawQuestion?: string) => {
    const prompt = (rawQuestion ?? question).trim();
    if (!prompt || !discussionId || asking) return;
    setAsking(true);
    setQuestion('');
    const id = `${Date.now()}-${Math.random()}`;
    setQnaList((prev) => [...prev, { id, question: prompt, loading: true }]);
    try {
      const result = await askDiscussionLiveCopilot(discussionId, prompt);
      setQnaList((prev) => prev.map((item) => (item.id === id ? { ...item, loading: false, result } : item)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setQnaList((prev) => prev.map((item) => (item.id === id ? { ...item, loading: false, error: msg } : item)));
    } finally {
      setAsking(false);
    }
  };

  const quickPrompts = zh
    ? ['刚才 5 分钟说了什么？', '目前提到哪些待办？', '有哪些还没定下来的问题？']
    : ['Summarize the last 5 minutes', 'What action items came up?', 'Any open questions so far?'];

  return (
    <section
      aria-label={zh ? '沉浸式录音工作台' : 'Live recording workbench'}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-panel text-fg"
    >
      {/* Unified Live Control Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-edge-subtle bg-surface-inset/45 px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            className={`size-2.5 shrink-0 rounded-full ${isPaused ? 'bg-warning' : 'animate-pulse bg-danger'}`}
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            {noteTitle ?? <h2 className="truncate text-base font-semibold">{zh ? '录音笔记' : 'Voice note'}</h2>}
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-semibold tabular-nums text-fg">{clock(elapsedMs)}</span>
              <div className="flex h-4 items-center gap-[2px]" aria-hidden>
                {waveformBars.map((level, idx) => (
                  <span
                    key={idx}
                    className={`w-[2px] rounded-full transition-[height] duration-100 ${
                      !isPaused && level > 0.16 ? 'bg-accent' : 'bg-surface-active'
                    }`}
                    style={{ height: `${Math.round(3 + level * 13)}px` }}
                  />
                ))}
              </div>
              <NetworkTierPill tier={networkTier} zh={zh} />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isSystemAudioMixSupported() && controls ? (
            <div className="inline-flex rounded-lg border border-edge bg-surface-panel p-0.5 text-xs">
              <button
                type="button"
                onClick={() => controls.selectAudioMode('microphone')}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 ${
                  audioMode === 'microphone' ? 'bg-surface-inset font-medium text-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <Mic className="size-3" aria-hidden />
                <span>{zh ? '仅麦克风' : 'Mic'}</span>
              </button>
              <button
                type="button"
                onClick={() => controls.selectAudioMode('meeting_mix')}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 ${
                  audioMode === 'meeting_mix' ? 'bg-surface-inset font-medium text-accent-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <MonitorSpeaker className="size-3" aria-hidden />
                <span>{isElectron() ? (zh ? '电脑声+麦' : 'Sys+Mic') : (zh ? '标签页+麦' : 'Tab+Mic')}</span>
              </button>
            </div>
          ) : null}

          {controls ? (
            <>
              {!isPaused ? (
                <Button variant="ghost" className="h-8 gap-1 px-2.5 text-xs" onClick={controls.mark}>
                  <Bookmark className="size-3.5" aria-hidden />
                  <span>{zh ? '标重点' : 'Highlight'}</span>
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="h-8 gap-1 px-2.5 text-xs"
                onClick={isPaused ? controls.resume : controls.pause}
              >
                {isPaused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
                <span>{isPaused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause')}</span>
              </Button>
              <Button variant="primary" className="h-8 gap-1 px-3 text-xs" onClick={controls.stop}>
                <Square className="size-3" aria-hidden />
                <span>{zh ? '结束并出纪要' : 'Finish'}</span>
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {/* Dual-Column Immersive Workspace: Left = Freehand Notes, Right = Live Stream & Copilot */}
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-edge-subtle lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* Left: Personal Markdown Notes (Granola-style) */}
        <div className="flex min-h-0 flex-col overflow-hidden lg:col-span-7">
          <div className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-4 py-2 text-xs text-fg-muted">
            <span className="font-medium text-fg">{zh ? '我的笔记（结束后自动与逐字稿融合）' : 'My notes (auto-fused with transcript)'}</span>
            <span className="text-[11px]">{zh ? '右侧悬停原话可一键引用' : 'Hover transcript lines to quote'}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {personalNotes ?? (
              <div className="p-5 text-sm text-fg-muted">
                {zh ? '笔记编辑器加载中…' : 'Loading note editor…'}
              </div>
            )}
          </div>
        </div>

        {/* Right: Live Transcript / Rolling Chapters / Live Ask AI */}
        <aside className="flex min-h-0 flex-col overflow-hidden bg-surface-inset/25 lg:col-span-5">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-3 py-2">
            <div className="inline-flex rounded-lg bg-surface-inset p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setRightTab('transcript')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  rightTab === 'transcript' ? 'bg-surface-panel font-medium text-fg shadow-2xs' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {zh ? '实时逐字稿' : 'Live transcript'}
              </button>
              <button
                type="button"
                onClick={() => setRightTab('chapters')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                  rightTab === 'chapters' ? 'bg-surface-panel font-medium text-fg shadow-2xs' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <span>{zh ? '滚动要点' : 'Chapters'}</span>
                {rollingChapters.length > 0 ? (
                  <span className="rounded-full bg-accent-soft px-1.5 text-[10px] font-semibold text-accent-fg">
                    {rollingChapters.length}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => setRightTab('ask')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                  rightTab === 'ask' ? 'bg-surface-panel font-medium text-accent-fg shadow-2xs' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <Sparkles className="size-3" aria-hidden />
                <span>{zh ? '问 AI' : 'Ask AI'}</span>
              </button>
            </div>
          </div>

          {rightTab === 'transcript' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 items-center gap-2 border-b border-edge-subtle px-3 py-1.5">
                <Search className="size-3.5 text-fg-muted" aria-hidden />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={zh ? '搜索已说内容…' : 'Search live transcript…'}
                  className="w-full bg-transparent text-xs text-fg outline-none placeholder:text-fg-muted"
                />
                {!following ? (
                  <button
                    type="button"
                    onClick={() => setFollowing(true)}
                    className="shrink-0 rounded-full border border-edge bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-accent-fg hover:bg-surface-hover"
                  >
                    {zh ? '跟随最新' : 'Latest'}
                  </button>
                ) : null}
              </div>

              <div
                ref={transcriptListRef}
                onScroll={(event) => {
                  const el = event.currentTarget;
                  if (following && el.scrollHeight - el.scrollTop - el.clientHeight > 36) {
                    setFollowing(false);
                  }
                }}
                className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3"
              >
                {filteredSegments.length === 0 && interims.length === 0 ? (
                  <p className="py-8 text-center text-xs text-fg-muted">
                    {networkTier === 'tier3_offline'
                      ? (zh ? '离线安全录制中，联网后将自动补齐转写文字' : 'Recording safely offline; transcript will sync when online')
                      : (zh ? '正在倾听语音，说话后文字将实时出现…' : 'Listening… live transcript will appear as you speak')}
                  </p>
                ) : null}

                {filteredSegments.map((seg) => {
                  const text = seg.displayText ?? seg.rawText ?? '';
                  if (!text.trim()) return null;
                  const isMe = seg.track === 'mic' || seg.speakerLabel === '我' || seg.speakerLabel === 'Me';
                  return (
                    <article
                      key={seg.sequence}
                      className="group rounded-xl border border-edge-subtle bg-surface-panel p-2.5 text-xs transition-colors hover:border-edge"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-fg-muted">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`size-1.5 rounded-full ${isMe ? 'bg-accent' : 'bg-purple-500'}`}
                            aria-hidden
                          />
                          <span className="font-medium text-fg">
                            {seg.speakerLabel ?? (isMe ? (zh ? '我' : 'Me') : (zh ? '发言' : 'Speaker'))}
                          </span>
                          <span className="tabular-nums">{clock(seg.startedAtMs)}</span>
                        </div>
                        {onInsertQuote ? (
                          <button
                            type="button"
                            onClick={() =>
                              onInsertQuote(
                                `> [${clock(seg.startedAtMs)}${seg.speakerLabel ? ` · ${seg.speakerLabel}` : ''}] ${text}`,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent-fg opacity-0 transition-opacity hover:bg-accent-soft group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            <Quote className="size-3" aria-hidden />
                            <span>{zh ? '引用到笔记' : 'Quote'}</span>
                          </button>
                        ) : null}
                      </div>
                      <p className="whitespace-pre-wrap leading-5 text-fg">{text}</p>
                    </article>
                  );
                })}

                {interims.map((item) => (
                  <article
                    key={`interim-${item.track}-${item.utteranceId}`}
                    className="rounded-xl border border-dashed border-accent/35 bg-accent-soft/25 p-2.5 text-xs"
                  >
                    <div className="mb-1 flex items-center gap-1.5 text-[11px] text-accent-fg">
                      <span className="font-medium">{item.speakerLabel ?? (zh ? '识别中' : 'Live')}</span>
                      <span className="tabular-nums">{clock(item.startedAtMs)}</span>
                      <span className="text-[10px] opacity-80">{zh ? '· 实时识别中' : '· Recognizing'}</span>
                    </div>
                    <p className="whitespace-pre-wrap italic leading-5 text-fg-muted">{item.text}</p>
                  </article>
                ))}
              </div>
            </div>
          ) : rightTab === 'chapters' ? (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
              {rollingChapters.length === 0 ? (
                <p className="py-8 text-center text-xs leading-5 text-fg-muted">
                  {zh
                    ? '录音每满 5–10 分钟将自动提炼阶段性章节要点与候选待办，结束后即可秒出完整纪要。'
                    : 'Every 5–10 minutes, live chapter summaries and candidate actions will appear here automatically.'}
                </p>
              ) : (
                rollingChapters.map((chapter) => (
                  <article key={chapter.chapterIndex} className="space-y-2 rounded-xl border border-edge-subtle bg-surface-panel p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-semibold text-fg">{chapter.title}</h4>
                      <span className="shrink-0 tabular-nums text-[11px] text-fg-muted">
                        {clock(chapter.startedAtMs)}–{clock(chapter.endedAtMs)}
                      </span>
                    </div>
                    <p className="leading-5 text-fg-muted">{chapter.summary}</p>
                    {chapter.keyPoints.length > 0 ? (
                      <ul className="list-disc space-y-1 pl-4 text-fg">
                        {chapter.keyPoints.map((pt, i) => <li key={i}>{pt}</li>)}
                      </ul>
                    ) : null}
                    {chapter.candidateActions.length > 0 ? (
                      <div className="space-y-1 border-t border-edge-subtle pt-2">
                        <p className="text-[11px] font-medium text-accent-fg">{zh ? '候选待办' : 'Candidate actions'}</p>
                        {chapter.candidateActions.map((act, i) => (
                          <p key={i} className="text-fg">
                            • {act.title}{act.owner ? ` (${act.owner})` : ''}
                          </p>
                        ))}
                      </div>
                    ) : null}
                  </article>
                ))
              )}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                {qnaList.length === 0 ? (
                  <div className="space-y-2 pt-4">
                    <p className="text-xs text-fg-muted">
                      {zh ? '随时针对当前录音提问，AI 会基于已转写内容与你的笔记即时作答：' : 'Ask anything about the live recording so far:'}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {quickPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={asking || !discussionId}
                          onClick={() => void submitQuestion(prompt)}
                          className="rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-hover disabled:opacity-50"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  qnaList.map((item) => (
                    <div key={item.id} className="space-y-1.5 text-xs">
                      <div className="ml-6 rounded-xl bg-accent-soft px-3 py-2 text-fg">{item.question}</div>
                      <div className="mr-4 rounded-xl border border-edge-subtle bg-surface-panel px-3 py-2 leading-5 text-fg">
                        {item.loading ? (
                          <span className="inline-flex items-center gap-1.5 text-fg-muted">
                            <Loader2 className="size-3.5 animate-spin" aria-hidden />
                            {zh ? '正在检索刚才的讨论…' : 'Checking recent transcript…'}
                          </span>
                        ) : item.error ? (
                          <span className="text-danger">{item.error}</span>
                        ) : (
                          <p className="whitespace-pre-wrap">{item.result?.answer}</p>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitQuestion();
                }}
                className="flex shrink-0 items-center gap-1.5 border-t border-edge-subtle bg-surface-panel p-2"
              >
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  disabled={asking || !discussionId}
                  placeholder={zh ? '问问 AI 刚才聊了什么…' : 'Ask AI about what was discussed…'}
                  className="min-w-0 flex-1 rounded-lg border border-edge bg-surface-inset px-2.5 py-1.5 text-xs text-fg outline-none focus:border-accent"
                />
                <Button type="submit" variant="primary" disabled={asking || !question.trim() || !discussionId} className="h-8 px-2.5">
                  <Send className="size-3.5" aria-hidden />
                </Button>
              </form>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
