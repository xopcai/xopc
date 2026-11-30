import { DiscussionTools, DiscussionOrganizeSettings, type DiscussionNoteManagementActions } from './discussion-tools';
import { RecordingOutcomeCard, recordingOutcomeInput } from './recording-outcome-card';
import { useDiscussionReading } from './use-discussion-reading';
import { useReadingPosition } from './use-reading-position';
import { DiscussionLongReview } from './discussion-long-review';
import type { DiscussionEvidence } from '@xopcai/gateway-contract';
import * as Dialog from '@radix-ui/react-dialog';
import { Bookmark, Check, Columns2, Loader2, Play, Search, Send, Sparkles, SquarePen, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { claimNativePlayback, ownsPlayback, releasePlayback } from '@/features/media-playback/playback-coordinator';
import { taskDetailHref } from '@/features/tasks/task-detail-route';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

import { ActionConvertDialog, type ActionConvertDraft } from './action-convert-dialog';
import { DiscussionAnnotations } from './discussion-annotations';
import { newAnnotation, saveLocalAnnotation } from './discussion-annotation-store';
import { syncDiscussionAnnotations } from './discussion-annotation-sync';
import { DiscussionAudioPlayer, type DiscussionPlayerMarker } from './discussion-audio-player';
import { readReviewState, useDiscussionReviewState } from './discussion-review-state';
import { MeetingEditDialog, type MeetingEditDraft } from './meeting-edit-dialog';
import { discussionPageText } from './discussion-page-context';
import {
  askDiscussionLiveCopilot,
  getDiscussionForNote,
  getDiscussionWaveform,
  retryDiscussion,
  retryDiscussionSegment,
  skipFailedDiscussionSeal,
  type DiscussionLiveAskResponse,
} from './discussion-api';
import type { DiscussionFact, DiscussionTranscript, DiscussionTranscriptSegment, DiscussionTemplate } from './discussion-types';

const clock = (ms: number) => `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function positionPlayer(player: HTMLAudioElement, seconds: number) {
  player.currentTime = Number.isFinite(player.duration) ? Math.min(seconds, player.duration) : seconds;
}

type ActionTask = { actionId: string; taskId: string; phase?: string; resolution?: string; deleted: boolean };

function formatOrganizationMarkdown(
  organization: NonNullable<NonNullable<import('./discussion-types').DiscussionDetail['organization']>['organization']>,
  zh: boolean,
): string {
  const blocks: string[] = [];
  if (organization.summary.trim()) {
    blocks.push(`## ${zh ? '摘要' : 'Summary'}\n\n${organization.summary.trim()}`);
  }
  const points = organization.keyPointEvidence?.length
    ? organization.keyPointEvidence.map((item) => item.text.trim()).filter(Boolean)
    : organization.keyPoints.map((item) => item.trim()).filter(Boolean);
  if (points.length > 0) {
    blocks.push(`## ${zh ? '重点结论' : 'Key Points'}\n\n${points.map((point) => `- ${point}`).join('\n')}`);
  }
  const decisions = organization.decisions.filter((item) => !item.ignored && item.text.trim());
  if (decisions.length > 0) {
    blocks.push(`## ${zh ? '已决定事项' : 'Decisions'}\n\n${decisions.map((item) => `- ${item.text.trim()}`).join('\n')}`);
  }
  const actions = organization.actionItems.filter((item) => !item.ignored && item.title.trim());
  if (actions.length > 0) {
    blocks.push(
      `## ${zh ? '下一步行动' : 'Action Items'}\n\n${actions
        .map((item) => {
          const meta = [item.owner, item.dueDate].filter(Boolean).join(' · ');
          return `- [ ] ${item.title.trim()}${meta ? ` (${meta})` : ''}`;
        })
        .join('\n')}`,
    );
  }
  const questions = organization.openQuestions.filter((item) => !item.ignored && item.text.trim());
  if (questions.length > 0) {
    blocks.push(`## ${zh ? '待确认问题' : 'Open Questions'}\n\n${questions.map((item) => `- ${item.text.trim()}`).join('\n')}`);
  }
  return blocks.join('\n\n');
}

export function DiscussionNoteSections({ noteId, onPersonalNotes, onMeetingContent, onPopulateNote, personalNotes, personalNotesActive = false, noteTitle, noteActions }: { noteId: string; onPersonalNotes?: () => void; onMeetingContent?: () => void; onPopulateNote?: (markdown: string) => void; personalNotes?: ReactNode; personalNotesActive?: boolean; noteTitle?: ReactNode; noteActions?: DiscussionNoteManagementActions }) {
  const location = useLocation();
  const notesPanelId = useId();
  const zh = useLocaleStore(state => state.language) === 'zh';
  const { data: latestDetail, mutate, isLoading } = useSWR(['note-discussion-document', noteId], () => getDiscussionForNote(noteId), { refreshInterval: data => data && (['recording', 'stopping', 'sealing', 'organizing'].includes(data.discussion.status) || data.recordingJob?.state === 'queued' || data.recordingJob?.state === 'running') ? 3_000 : 0 });
  const [editing, setEditing] = useState<{ segment: DiscussionTranscriptSegment; text: string; speaker: string; applyToSpeakerGroup?: boolean } | null>(null);
  const [edit, setEdit] = useState<MeetingEditDraft | null>(null);
  const [convertingAction, setConvertingAction] = useState<ActionConvertDraft | null>(null);
  const [continuousMode, setContinuousMode] = useState(true);
  const [autoFollow, setAutoFollow] = useState(true);
  const [skipSilence, setSkipSilence] = useState(false);
  const [splitView, setSplitView] = useState(false);
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [askQuestion, setAskQuestion] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [askResult, setAskResult] = useState<DiscussionLiveAskResponse | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [userScrolledAway, setUserScrolledAway] = useState(false);
  const lastFollowedSequence = useRef<number | null>(null);
  const readingViewport = useRef<HTMLElement>(null);
  const preserveReading = useReadingPosition(readingViewport);
  const { detail, hasUpdates, publish } = useDiscussionReading(noteId,latestDetail,preserveReading,!!editing || !!edit || !!convertingAction);
  const id = detail?.discussion.id;
  const base = `/api/discussions/${encodeURIComponent(id ?? '')}`;
  const { data: tasks = [], mutate: refreshTasks } = useSWR<ActionTask[]>(id ? `${base}/actions` : null, path => fetchJson(apiUrl(path)), { refreshInterval: 10_000 });
  const waveformKey = id && detail?.discussion.audioAttachmentId && !detail.discussion.audioDeletedAt
    ? ['discussion-waveform', id, detail.discussion.audioSha256 ?? detail.discussion.audioAttachmentId]
    : null;
  const { data: waveform } = useSWR(waveformKey, () => getDiscussionWaveform(id!).catch(() => null), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const review = useDiscussionReviewState(state => readReviewState(noteId,state.notes[noteId]));
  const updateReview = useDiscussionReviewState(state => state.update);
  const tab = review.tab; const setTab = (tab: typeof review.tab) => updateReview(noteId,{ tab });
  const query = review.query; const setQuery = (query: string) => updateReview(noteId,{ query });
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (searchOpen) searchInput.current?.focus(); },[searchOpen]);
  const [template, setTemplate] = useState<DiscussionTemplate>('general');
  const evidencePanel = useRef<HTMLElement>(null);
  const evidenceOrigin = useRef<{ element: HTMLElement | null; scrollTop: number; triggerIndex: number; review: typeof review } | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [returnAvailable, setReturnAvailable] = useState(false);
  const restoreReading = useRef(false);
  const closedEvidenceTrigger = useRef<HTMLElement | null>(null);
  const lastTrigger = useRef<HTMLElement | null>(null);
  const [evidence, setEvidence] = useState<DiscussionEvidence | null>(null);
  const [showIgnored, setShowIgnored] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const page = review.page; const setPage = (page: number) => updateReview(noteId,{ page });
  const rangeEnd = useRef<number | null>(null);
  const [focused, setFocused] = useState<number[]>([]);
  const sourceGeneration = useRef(0);
  const evidenceRequest = useRef(0);
  const currentTranscriptRevision = useRef(latestDetail?.transcript.revision); currentTranscriptRevision.current = latestDetail?.transcript.revision;
  const audio = useRef<HTMLAudioElement>(null);
  const audioDeleted = useRef(latestDetail?.discussion.audioDeletedAt); audioDeleted.current = latestDetail?.discussion.audioDeletedAt;
  const pendingSeek = useRef<number | null>(null);
  const [mediaDuration, setMediaDuration] = useState<{ source: string; ms: number }>();


  useEffect(() => {
    const refresh = () => { void mutate(); void refreshTasks(); };
    const refreshNote = (event: Event) => { if ((event as CustomEvent<{ noteId?: string }>).detail?.noteId === noteId) refresh(); };
    window.addEventListener('note-updated', refreshNote);
    window.addEventListener('discussion-updated', refresh);
    window.addEventListener('discussion-segment-updated', refresh);
    return () => { window.removeEventListener('note-updated', refreshNote); window.removeEventListener('discussion-updated', refresh); window.removeEventListener('discussion-segment-updated', refresh); };
  }, [mutate, refreshTasks, noteId]);
  useEffect(() => { if (detail?.discussion.template) setTemplate(detail.discussion.template); }, [detail?.discussion.template]);

  async function operation(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError(null);
    try { await work(); const updated = await mutate(); publish(updated); await refreshTasks(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  }
  function seek(ms: number,endMs?: number) {
    if (!audio.current) return;
    const player = audio.current;
    const seconds = ms / 1000;
    rangeEnd.current = endMs ?? null;
    pendingSeek.current = player.readyState === 0 ? seconds : null;
    positionPlayer(player, seconds);
    claimNativePlayback(player);
    void player.play().catch(() => { if (player.paused) releasePlayback(player); });
  }
  function rememberReading() {
    if (evidenceOrigin.current) return;
    const element = lastTrigger.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    evidenceOrigin.current = { element, triggerIndex: Array.from(readingViewport.current?.querySelectorAll('button') ?? []).findIndex(button => button === element), scrollTop: readingViewport.current?.scrollTop ?? 0, review };
  }
  function clearEvidenceNavigation() {
    evidenceRequest.current++;
    setEvidenceLoading(false);
    setEvidence(null);
    setReturnAvailable(false);
    setFocused([]);
    evidenceOrigin.current = null;
    closedEvidenceTrigger.current = null;
  }
  function closeEvidence() {
    evidenceRequest.current++; setEvidenceLoading(false); setEvidence(null);
    closedEvidenceTrigger.current = evidenceOrigin.current?.element ?? null;
    if (!returnAvailable) evidenceOrigin.current = null;
  }
  function returnToConclusion() {
    const origin = evidenceOrigin.current; if (!origin) return;
    const { tab, query, page, anchor, anchorRevision } = origin.review;
    updateReview(noteId,{ tab, query, page, anchor, anchorRevision }); setFocused([]); setEvidence(null); setReturnAvailable(false); restoreReading.current = true;
  }
  useLayoutEffect(() => {
    if (!evidence && !evidenceLoading && closedEvidenceTrigger.current) {
      closedEvidenceTrigger.current.focus({ preventScroll: true }); closedEvidenceTrigger.current = null;
    }
    if (!restoreReading.current) return;
    restoreReading.current = false;
    const origin = evidenceOrigin.current;
    if (origin && readingViewport.current) readingViewport.current.scrollTop = origin.scrollTop;
    const trigger = origin?.element?.isConnected ? origin.element : origin && origin.triggerIndex >= 0 ? readingViewport.current?.querySelectorAll('button')[origin.triggerIndex] : null;
    trigger?.focus({ preventScroll: true }); evidenceOrigin.current = null;
  });
  useEffect(() => {
    if (evidence || evidenceLoading) evidencePanel.current?.focus({ preventScroll: true });
  },[evidence,evidenceLoading]);
  function showEvidence(value: DiscussionEvidence) {
    if (personalNotesActive) onMeetingContent?.();
    rememberReading();
    const stale = value.stale || value.transcriptRevision !== currentTranscriptRevision.current;
    const safe = audioDeleted.current ? { ...value, audioAvailable: false, timingVerified: false, segments: value.segments.map(segment => ({ ...segment, playback: [] })) } : value;
    setEvidence({ ...safe,stale }); if (!stale) setFocused(value.segments.map(segment => segment.sequence));
  }
  async function cite(refs: number[], revision?: number) {
    if (!detail) return;
    const generation = sourceGeneration.current; const request = ++evidenceRequest.current;
    if (personalNotesActive) onMeetingContent?.();
    rememberReading(); setEvidenceLoading(true); setEvidence(null); setError(null);
    try {
      const result = await fetchJson<DiscussionEvidence>(apiUrl(`${base}/evidence?revision=${revision ?? detail.organization?.transcriptRevision ?? detail.transcript.revision}&segments=${refs.join(',')}`));
      if (generation !== sourceGeneration.current || request !== evidenceRequest.current) return;
      showEvidence(result);
    } catch (caught) {
      if (generation === sourceGeneration.current && request === evidenceRequest.current) { setError(caught instanceof Error ? caught.message : String(caught)); closeEvidence(); }
    } finally { if (request === evidenceRequest.current) setEvidenceLoading(false); }
  }
  async function playTranscriptSegment(segment: DiscussionTranscriptSegment) {
    if (!detail || audioDeleted.current || !audio.current) return;
    if (evidence || evidenceLoading || returnAvailable) clearEvidenceNavigation();
    setUserScrolledAway(false);
    const generation = sourceGeneration.current;
    const request = ++evidenceRequest.current;
    setError(null);
    if (detail.discussion.mimeType?.split(';')[0] === 'audio/wav' && segment.endedAtMs > segment.startedAtMs) {
      seek(segment.startedAtMs, continuousMode ? undefined : segment.endedAtMs);
      return;
    }
    try {
      const result = await fetchJson<DiscussionEvidence>(apiUrl(`${base}/evidence?revision=${detail.transcript.revision}&segments=${segment.sequence}`));
      if (generation !== sourceGeneration.current || request !== evidenceRequest.current || audioDeleted.current) return;
      const range = result.segments.find(item => item.sequence === segment.sequence)?.playback[0];
      if (!range) {
        setError(zh ? '这段录音暂无法定位' : 'This segment cannot be located yet');
        return;
      }
      setFocused([]);
      seek(range.startedAtMs, continuousMode ? undefined : range.endedAtMs);
    } catch (caught) {
      if (generation === sourceGeneration.current && request === evidenceRequest.current) setError(caught instanceof Error ? caught.message : String(caught));
    }
  }
  async function markSegment(segment: DiscussionTranscriptSegment) {
    if (!detail) return;
    await operation(async () => {
      await saveLocalAnnotation(detail.discussion.clientRequestId,newAnnotation({ type: 'transcript',capturedAt: Date.now(),transcriptRevision: detail.transcript.revision,segmentIds: [segment.sequence] }));
      setTab('marks');
      void syncDiscussionAnnotations(detail.discussion.clientRequestId,detail.discussion.id).catch(error => setError(String(error)));
    });
  }
  useEffect(() => {
    sourceGeneration.current++; evidenceRequest.current++; evidenceOrigin.current = null; setReturnAvailable(false); setEvidenceLoading(false); setEvidence(null); setFocused([]); setEditing(null); setEdit(null); setConvertingAction(null); setUserScrolledAway(false); lastFollowedSequence.current = null; setSelected([]); setError(null); rangeEnd.current = null;
    return () => { sourceGeneration.current++; };
  },[noteId]);
  useEffect(() => {
    const source = detail?.discussion.audioSha256 ?? detail?.discussion.audioAttachmentId;
    if (!source) return;
    const saved = readReviewState(noteId,useDiscussionReviewState.getState().notes[noteId]);
    if (saved.source && saved.source !== source) { sourceGeneration.current++; evidenceRequest.current++; setEvidenceLoading(false); setEvidence(null); setFocused([]); audio.current?.pause(); updateReview(noteId,{ positionMs: 0,source }); pendingSeek.current = 0; rangeEnd.current = null; }
    else updateReview(noteId,{ source });
  },[noteId,detail?.discussion.audioSha256,detail?.discussion.audioAttachmentId,updateReview]);
  useEffect(() => {
    if (detail?.discussion.audioDeletedAt) { audio.current?.pause(); pendingSeek.current = null; rangeEnd.current = null;
      setEvidence(previous => previous ? { ...previous,audioAvailable: false,timingVerified: false,segments: previous.segments.map(segment => ({ ...segment,playback: [] })) } : null); }
  },[detail?.discussion.audioDeletedAt]);
  useEffect(() => {
    if (review.tab === 'transcript' && review.anchor !== undefined && review.anchorRevision === detail?.transcript.revision) window.setTimeout(() => document.getElementById(`discussion-segment-${review.anchor}`)?.scrollIntoView?.({ block: 'center' }),0);
  },[review.tab,review.anchor,review.anchorRevision,detail?.transcript.revision]);
  useEffect(() => {
    setFocused([]);
    setEvidence(previous => previous && previous.transcriptRevision !== latestDetail?.transcript.revision ? { ...previous,stale: true } : previous);
  },[latestDetail?.transcript.revision]);
  function sourceLink(refs: number[], revision?: number, label = zh ? '原话' : 'Source') {
    const current = detail && (revision ?? detail.organization?.transcriptRevision ?? detail.transcript.revision) === detail.transcript.revision;
    const segment = current ? detail.transcript.segments.find(item => item.sequence === refs[0]) : undefined;
    return <button type="button" className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs text-accent-fg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
      aria-label={segment ? `${label} · ${clock(segment.startedAtMs)}` : undefined}
      onClick={() => void cite(refs, revision)}>
      {segment ? <span className="tabular-nums">{clock(segment.startedAtMs)}</span> : label}
    </button>;
  }

  const facts = (title: string, items: DiscussionFact[], kind: 'decisions' | 'risks' | 'openQuestions') => items.some(item => showIgnored || !item.ignored) ? <section className="space-y-2"><h3 className="font-semibold text-fg">{title}</h3>{items.filter(item => showIgnored || !item.ignored).map(item => <div data-reading-anchor={`fact:${item.id}`} key={item.id} className="flex items-start gap-3 text-sm"><p className="flex-1 whitespace-pre-wrap">{item.text}{item.supersededBy || item.disputedBy ? <span className="ml-2 text-xs text-fg-muted">{zh ? '有后续变更' : 'Later changes'}</span> : null}{item.editedByUser ? <span className="ml-2 text-xs text-fg-muted">{zh ? (item.ignored ? '已忽略' : '人工编辑') : (item.ignored ? 'Ignored' : 'Edited')}</span> : null}</p><button className="text-xs text-fg-muted" disabled={busy || hasUpdates} onClick={() => setEdit({ kind, itemId: item.id, text: item.text, ignored: item.ignored })}>{zh ? '编辑' : 'Edit'}</button>{item.evidenceSegmentIds.length ? sourceLink(item.evidenceSegmentIds, item.evidenceRevision) : <span className="text-xs text-fg-muted">{zh ? '暂无定位' : 'No source timing'}</span>}</div>)}</section> : null;

  const speakerStats = useMemo(() => {
    const segs = detail?.transcript.segments ?? [];
    const totals = new Map<string, number>();
    let totalMs = 0;
    for (const seg of segs) {
      if (seg.status !== 'confirmed' || seg.isGapPlaceholder) continue;
      const label = seg.speakerLabel?.trim();
      if (!label) continue;
      const dur = Math.max(500, seg.endedAtMs - seg.startedAtMs);
      totals.set(label, (totals.get(label) ?? 0) + dur);
      totalMs += dur;
    }
    if (totals.size < 2 || totalMs <= 0) return [];
    const palette = ['bg-accent', 'bg-fg-muted', 'bg-fg-disabled', 'bg-fg', 'bg-fg-subtle'];
    return [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([speaker, ms], idx) => ({
        speaker,
        ms,
        pct: Math.max(1, Math.round((ms / totalMs) * 100)),
        colorClass: palette[idx % palette.length],
      }));
  }, [detail?.transcript.segments]);

  if (isLoading) return <Skeleton className="h-48 w-full" />;
  if (!detail) return null;
  const { discussion, transcript, organization: record } = detail;
  const organization = record?.organization;
  const displayTitle = !detail.note.title || /^Discussion · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(detail.note.title)
    ? (zh ? '录音笔记' : 'Voice note')
    : detail.note.title;
  const createdAt = discussion.recordingStartedAt ?? detail.note.createdAt;
  const created = createdAt ? new Date(createdAt).toLocaleDateString(zh ? 'zh-CN' : 'en', { month: 'short', day: 'numeric' }) : null;
  const audioSource = discussion.audioSha256 ?? discussion.audioAttachmentId ?? '';
  const durationMs = mediaDuration?.source === audioSource ? mediaDuration.ms : (discussion.durationMs ?? 0);
  const audioAvailable = !!discussion.audioAttachmentId && !discussion.audioDeletedAt;
  const processing = ['stopping', 'sealing', 'organizing'].includes(discussion.status);
  const editable = !hasUpdates && ['recording', 'completed', 'needs_attention'].includes(discussion.status);
  const evidenceDrawerOpen = !!evidence || evidenceLoading;
  const filtered = transcript.segments.filter(segment => {
    if (speakerFilter && (segment.speakerLabel?.trim() ?? '') !== speakerFilter) return false;
    return (segment.displayText ?? segment.rawText ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase())
      || segment.speakerLabel?.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  });
  const activePlayingSegment = review.positionMs > 0
    ? transcript.segments.find(seg => review.positionMs >= seg.startedAtMs && review.positionMs < seg.endedAtMs)
    : undefined;
  const playerMarkers: DiscussionPlayerMarker[] = (organization?.chapters ?? [])
    .map((chapter, idx) => ({
      id: `chapter-${idx}-${chapter.title}`,
      label: chapter.title,
      atMs: chapter.startedAtMs,
      kind: 'chapter' as const,
    }))
    .filter((m) => m.atMs >= 0 && m.label);
  const pageText = personalNotesActive ? detail.note.markdown : tab === 'marks' || query.trim() ? '' : discussionPageText(detail, tab, { query, page, showIgnored });
  return <section className="@container/discussion relative flex h-full min-h-0 min-w-0 w-full flex-col text-fg" onClickCapture={event => { lastTrigger.current = event.target instanceof Element ? event.target.closest('button') : null; }} onKeyDown={event => {
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.key === 'f') {
      event.preventDefault();
      if (personalNotesActive && readingViewport.current && getComputedStyle(readingViewport.current).visibility === 'hidden') onMeetingContent?.();
      if (searchOpen) window.requestAnimationFrame(() => searchInput.current?.focus());
      else setSearchOpen(true);
    }
  }}>
    <header className="flex shrink-0 flex-wrap items-start gap-x-4 gap-y-1 px-5 pb-2.5 pt-5 sm:px-7">
      <div className="min-w-40 flex-1">
        {noteTitle ?? <h2 className="break-words text-2xl font-semibold leading-snug tracking-tight">{displayTitle}</h2>}
        <p className="mt-1 text-xs tabular-nums text-fg-muted">{[created, clock(durationMs)].filter(Boolean).join(' · ')}</p>
      </div>
      <DiscussionTools noteActions={noteActions} detail={detail} zh={zh} busy={busy} processing={processing} pageText={pageText} editing={!!edit || !!editing} />
    </header>
    {audioAvailable ? (
      <DiscussionAudioPlayer
        audioRef={audio}
        audioSourceKey={audioSource}
        src={apiUrl(`${base}/audio`)}
        title={displayTitle}
        zh={zh}
        positionMs={review.positionMs}
        durationMs={durationMs}
        segments={transcript.segments}
        markers={playerMarkers}
        waveformPeaks={waveform?.peaks}
        silenceRanges={waveform?.silenceRanges}
        skipSilence={skipSilence}
        onToggleSkipSilence={() => setSkipSilence(prev => !prev)}
        continuousMode={continuousMode}
        onToggleContinuousMode={() => {
          rangeEnd.current = null;
          setContinuousMode(prev => !prev);
        }}
        autoFollow={autoFollow}
        onToggleAutoFollow={() => {
          setAutoFollow(prev => !prev);
          setUserScrolledAway(false);
        }}
        onUserScrub={ms => {
          if (!audio.current) return;
          rangeEnd.current = null;
          setUserScrolledAway(false);
          positionPlayer(audio.current, ms / 1000);
          updateReview(noteId, { positionMs: ms });
        }}
        onDurationChange={event => {
          const seconds = event.currentTarget.duration;
          setMediaDuration(Number.isFinite(seconds) && seconds > 0 ? { source: audioSource, ms: Math.floor(seconds * 1000) } : undefined);
        }}
        onTimeUpdate={event => {
          const current = event.currentTarget.currentTime * 1000;
          updateReview(noteId, { positionMs: current });
          if (rangeEnd.current !== null && current >= rangeEnd.current) {
            event.currentTarget.pause();
            rangeEnd.current = null;
          }
          if (autoFollow && !userScrolledAway && !personalNotesActive && tab === 'transcript' && !event.currentTarget.paused) {
            const currentSeg = transcript.segments.find(s => current >= s.startedAtMs && current < s.endedAtMs);
            if (currentSeg && lastFollowedSequence.current !== currentSeg.sequence) {
              lastFollowedSequence.current = currentSeg.sequence;
              document.getElementById(`discussion-segment-${currentSeg.sequence}`)?.scrollIntoView?.({ block: 'nearest' });
            }
          }
        }}
        onLoadedMetadata={event => {
          const player = event.currentTarget;
          if (pendingSeek.current !== null) {
            positionPlayer(player, pendingSeek.current);
            pendingSeek.current = null;
            if (ownsPlayback(player)) void player.play().catch(() => { if (player.paused) releasePlayback(player); });
          } else positionPlayer(player, review.source === audioSource ? review.positionMs / 1000 : 0);
        }}
        onError={() => setError(zh ? '录音暂不可播放' : 'Recording unavailable')}
      />
    ) : null}
    <div className="mx-5 mb-2 flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-edge-subtle pb-2 sm:mx-7">
      <nav aria-label={zh ? '录音内容' : 'Recording content'} className="inline-flex items-center rounded-xl bg-surface-inset px-1">
        {personalNotes ? (
          <button
            type="button"
            aria-pressed={personalNotesActive}
            aria-controls={notesPanelId}
            onClick={() => {
              clearEvidenceNavigation();
              onPersonalNotes?.();
            }}
            className="group relative isolate inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3.5 text-sm text-fg-muted aria-pressed:font-medium aria-pressed:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span aria-hidden className="absolute inset-x-0 inset-y-1 -z-10 rounded-lg group-aria-pressed:bg-surface-panel group-aria-pressed:shadow-sm" />
            <span>{zh ? '笔记' : 'Note'}</span>
            {detail.note.markdown.trim() ? <span className="size-1.5 rounded-full bg-accent" aria-hidden /> : null}
          </button>
        ) : null}
        {(['summary','transcript'] as const).map(value => {
          const active = !personalNotesActive && (tab === value || (value === 'transcript' && tab === 'marks'));
          return <button key={value} type="button" aria-pressed={active} className="group relative isolate min-h-9 rounded-lg px-3.5 text-sm text-fg-muted aria-pressed:font-medium aria-pressed:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={() => {
              if (personalNotesActive) onMeetingContent?.();
              clearEvidenceNavigation();
              setTab(value);
            }}>
            <span aria-hidden className="absolute inset-x-0 inset-y-1 -z-10 rounded-lg group-aria-pressed:bg-surface-panel group-aria-pressed:shadow-sm" />
            {value === 'summary' ? (zh ? '纪要' : 'Summary') : (zh ? '转写' : 'Transcript')}
          </button>;
        })}
      </nav>
      <div className="ml-auto flex items-center gap-1">
        {!personalNotesActive && organization && transcript.segments.length > 0 ? (
          <button
            type="button"
            aria-pressed={splitView}
            onClick={() => setSplitView(v => !v)}
            title={zh ? '宽屏分栏对照：左侧纪要、右侧同步逐字稿' : 'Split view: Summary + Transcript side by side'}
            className={`hidden h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-accent @min-[62rem]/discussion:inline-flex ${
              splitView ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg'
            }`}
          >
            <Columns2 className="size-3.5" aria-hidden />
            <span>{zh ? '分栏对照' : 'Split'}</span>
          </button>
        ) : null}
        {transcript.segments.length > 0 ? (
          <button
            type="button"
            aria-pressed={askOpen}
            onClick={() => setAskOpen(v => !v)}
            title={zh ? '针对本次录音提问 AI' : 'Ask AI about this recording'}
            className={`inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
              askOpen ? 'bg-accent-soft font-medium text-accent-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg'
            }`}
          >
            <Sparkles className="size-3.5" aria-hidden />
            <span className="hidden sm:inline">{zh ? '问 AI' : 'Ask AI'}</span>
          </button>
        ) : null}
        {!personalNotesActive ? (
          <button type="button" aria-label={zh ? '搜索' : 'Search'} aria-expanded={searchOpen || !!query}
            onClick={() => { setSearchOpen(open => !open); if (searchOpen) setQuery(''); }}
            className="inline-flex size-9 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent">
            <Search className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
    {error ? <details role="alert" className="px-4 py-2 text-sm text-danger"><summary>{zh ? '操作未完成，可以稍后重试' : 'Action incomplete. Try again later'}</summary><p className="mt-2 break-words text-xs text-fg-muted">{error}</p></details> : null}

    {(searchOpen || query) ? <label className={`mx-5 mb-2 shrink-0 items-center gap-2 rounded-xl bg-surface-inset px-3 sm:mx-7 ${personalNotesActive ? 'hidden @min-[58rem]/discussion:flex' : 'flex'}`}><Search className="size-4 text-fg-muted" /><input ref={searchInput} aria-label={zh ? '搜索录音内容' : 'Search recording'} className="min-h-11 min-w-0 w-full bg-transparent text-sm outline-none" maxLength={200} placeholder={zh ? '搜索录音内容' : 'Search recording'} value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /><button className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:ring-accent" aria-label={zh ? '关闭搜索' : 'Close search'} onClick={() => { setQuery(''); setSearchOpen(false); }}><X className="size-4" /></button></label> : null}
    {askOpen && id ? (
      <div className="mx-5 mb-2 shrink-0 space-y-2 rounded-xl border border-accent/25 bg-surface-inset/70 p-3 sm:mx-7">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const q = askQuestion.trim();
            if (!q || askBusy) return;
            setAskBusy(true);
            setAskError(null);
            void askDiscussionLiveCopilot(id, q)
              .then((res) => { setAskResult(res); })
              .catch((err) => { setAskError(err instanceof Error ? err.message : String(err)); })
              .finally(() => { setAskBusy(false); });
          }}
          className="flex items-center gap-2"
        >
          <Sparkles className="size-4 shrink-0 text-accent-fg" aria-hidden />
          <input
            type="text"
            value={askQuestion}
            onChange={(e) => setAskQuestion(e.target.value)}
            disabled={askBusy}
            placeholder={zh ? '针对本次录音提问（例如：关于排期和预算怎么定的？）' : 'Ask anything about this recording…'}
            className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
          />
          <Button type="submit" variant="primary" disabled={askBusy || !askQuestion.trim()} className="h-8 gap-1 px-3 text-xs">
            {askBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Send className="size-3.5" aria-hidden />}
            <span>{zh ? '提问' : 'Ask'}</span>
          </Button>
          <button type="button" aria-label={zh ? '关闭问答' : 'Close Ask AI'} onClick={() => setAskOpen(false)} className="rounded p-1 text-fg-muted hover:bg-surface-hover hover:text-fg">
            <X className="size-4" aria-hidden />
          </button>
        </form>
        {askError ? <p className="text-xs text-danger">{askError}</p> : null}
        {askResult ? (
          <div className="space-y-1.5 rounded-lg border border-edge-subtle bg-surface-panel p-2.5 text-xs leading-5 text-fg">
            <p className="whitespace-pre-wrap">{askResult.answer}</p>
            {askResult.evidenceSegmentIds.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-fg-muted">{zh ? '依据原话：' : 'Sources:'}</span>
                {askResult.evidenceSegmentIds.slice(0, 6).map((seq) => {
                  const seg = transcript.segments.find((s) => s.sequence === seq);
                  return (
                    <button
                      key={seq}
                      type="button"
                      onClick={() => void cite([seq])}
                      className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-accent-fg hover:underline"
                    >
                      {seg ? clock(seg.startedAtMs) : `#${seq}`}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    ) : null}
    {returnAvailable ? <div className="flex shrink-0 items-center px-5 pb-2 text-xs text-fg-muted sm:px-7"><Button variant="ghost" onClick={returnToConclusion}>{evidenceOrigin.current?.review.tab === 'summary' ? (zh ? '返回结论' : 'Back to conclusion') : (zh ? '返回阅读位置' : 'Back to reading')}</Button></div> : null}
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
    {tab === 'transcript' && userScrolledAway && activePlayingSegment && audio.current && !audio.current.paused ? (
      <button
        type="button"
        onClick={() => {
          setUserScrolledAway(false);
          document.getElementById(`discussion-segment-${activePlayingSegment.sequence}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        }}
        className="absolute bottom-3 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-accent/40 bg-surface-overlay px-3 py-1.5 text-xs font-medium text-accent-fg shadow-popover hover:bg-accent-soft"
      >
        <Play className="size-3" aria-hidden />
        <span>{zh ? `回到播放位置 · ${clock(activePlayingSegment.startedAtMs)}` : `Jump to playback · ${clock(activePlayingSegment.startedAtMs)}`}</span>
      </button>
    ) : null}
    <main ref={readingViewport} onWheel={() => { if (audio.current && !audio.current.paused && tab === 'transcript') setUserScrolledAway(true); }} onTouchMove={() => { if (audio.current && !audio.current.paused && tab === 'transcript') setUserScrolledAway(true); }} className={`min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pb-6 pt-3 sm:px-7 ${personalNotesActive ? 'hidden' : evidenceDrawerOpen ? 'invisible @min-[58rem]/discussion:visible flex' : 'flex'}`}>
      {tab !== 'summary' && !query.trim() ? <div className="mx-auto flex w-full max-w-[46rem] items-center justify-end gap-1.5">{editable && transcript.segments.length >= 2 ? <Button variant="ghost" disabled={busy || processing} onClick={() => void operation(() => fetchJson(apiUrl(`${base}/diarize`), { method: 'POST' }))} className="min-h-11 text-xs text-fg-muted hover:text-fg">{zh ? '识别说话人' : 'Identify speakers'}</Button> : null}<Button variant="ghost" aria-pressed={tab === 'marks'} onClick={() => setTab(tab === 'marks' ? 'transcript' : 'marks')} className="min-h-11 gap-1.5 aria-pressed:bg-surface-inset"><Bookmark className="size-4" aria-hidden />{zh ? '我的标记' : 'My highlights'}</Button></div> : null}
      {(discussion.status !== 'completed' || !organization || record?.transcriptRevision !== transcript.revision) && (discussion.status !== 'recording' || detail.recordingJob) ? (
        <div className="mx-auto w-full max-w-[46rem] space-y-2">
          {(discussion.status === 'sealing' || (discussion.status === 'needs_attention' && discussion.failureStage === 'transcript_sealing')) && detail.processing && detail.processing.completedChunks > 0 && durationMs > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-edge bg-surface-inset px-3.5 py-2.5 text-xs">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-fg">
                  <span className="font-medium">
                    {zh
                      ? `转写进度 ${Math.min(100, Math.round((detail.processing.transcribedMs / durationMs) * 100))}%（${clock(detail.processing.transcribedMs)} / ${clock(durationMs)}）`
                      : `Transcription ${Math.min(100, Math.round((detail.processing.transcribedMs / durationMs) * 100))}% (${clock(detail.processing.transcribedMs)} / ${clock(durationMs)})`}
                  </span>
                  {detail.processing.failedChunks ? (
                    <span className="text-danger">
                      {zh ? `${detail.processing.failedChunks} 段重试中` : `${detail.processing.failedChunks} chunk(s) retrying`}
                    </span>
                  ) : null}
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-hover">
                  <div
                    className="h-full bg-accent transition-[width]"
                    style={{ width: `${Math.min(100, Math.round((detail.processing.transcribedMs / durationMs) * 100))}%` }}
                  />
                </div>
              </div>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => void operation(() => skipFailedDiscussionSeal(discussion.id))}
                className="shrink-0 text-xs text-accent-fg"
              >
                {zh ? '跳过剩余卡点，立即生成纪要' : 'Skip remaining gaps & summarize'}
              </Button>
            </div>
          ) : null}
          <RecordingOutcomeCard context="note" nextAttemptAt={detail.processing?.nextAttemptAt} input={recordingOutcomeInput(detail)} zh={zh} busy={busy} onRetry={mode => void operation(() => mode === 'analyze' ? fetchJson(apiUrl(`${base}/organize`), { method: 'POST', body: JSON.stringify({ template }) }) : retryDiscussion(discussion.id, mode === 'regenerate' ? 'from_audio' : 'resume'))} />
        </div>
      ) : null}
      <div className="mx-auto w-full max-w-[46rem]" hidden={!!query.trim()}>
      {tab === 'marks' ? <DiscussionAnnotations key={discussion.id} recordingId={discussion.clientRequestId} discussionId={discussion.id} zh={zh} onEvidence={showEvidence} onPlay={range => seek(range.startedAtMs,range.endedAtMs)} /> : tab === 'summary' ? organization ? <div className="mx-auto w-full max-w-[46rem] space-y-6">
        {detail.note.markdown.trim() ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/25 bg-accent-soft/45 px-3.5 py-2 text-xs text-fg">
            <span className="text-fg-muted">
              {zh ? '笔记成稿已包含手写内容，可与逐字稿融合更新纪要' : 'Personal note content detected — fuse with transcript'}
            </span>
            <div className="flex items-center gap-3">
              {personalNotes ? (
                <button
                  type="button"
                  onClick={() => onPersonalNotes?.()}
                  className="font-medium text-fg hover:underline"
                >
                  {zh ? '查看笔记' : 'Open note'}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy || processing || hasUpdates}
                onClick={() => void operation(() => fetchJson(apiUrl(`${base}/organize`), { method: 'POST', body: JSON.stringify({ template }) }))}
                className="font-medium text-accent-fg hover:underline disabled:opacity-50"
              >
                {zh ? '融合更新纪要' : 'Fuse into summary'}
              </button>
            </div>
          </div>
        ) : onPopulateNote ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-edge-subtle bg-surface-inset/70 px-3.5 py-2 text-xs text-fg">
            <span className="text-fg-muted">
              {zh ? '可将当前 AI 纪要一键转为可自由编辑的 Markdown 笔记成稿' : 'Turn this AI summary into an editable Markdown note'}
            </span>
            <button
              type="button"
              onClick={() => onPopulateNote(formatOrganizationMarkdown(organization, zh))}
              className="inline-flex items-center gap-1 font-medium text-accent-fg hover:underline"
            >
              <SquarePen className="size-3.5" aria-hidden />
              <span>{zh ? '转为笔记正文' : 'Edit as note'}</span>
            </button>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3"><h3 className="text-base font-medium">{zh ? '摘要' : 'Summary'}</h3><div className="flex items-center gap-1"><DiscussionOrganizeSettings detail={detail} template={template} onTemplate={setTemplate} zh={zh} busy={busy} processing={processing}
        onOrganize={() => void operation(() => fetchJson(apiUrl(`${base}/organize`),{ method: 'POST',body: JSON.stringify({ template }) }))}
        onRegenerate={() => void operation(() => retryDiscussion(discussion.id,'from_audio'))}
        onDiarize={editable && transcript.segments.length >= 2 ? () => void operation(() => fetchJson(apiUrl(`${base}/diarize`), { method: 'POST' })) : undefined} /><button className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent" aria-label={zh ? '编辑概要' : 'Edit overview'} title={zh ? '编辑概要' : 'Edit overview'} disabled={busy || processing || hasUpdates} onClick={() => setEdit({ kind: 'summary', itemId: 'summary', text: organization.summary })}><SquarePen className="size-4" aria-hidden /></button></div></div>
        <p data-reading-anchor="summary" className="whitespace-pre-wrap text-[15px] leading-7">{organization.summary}</p>{organization.summaryEditedByUser ? <p className="text-xs text-fg-muted">{zh ? '已由你编辑' : 'Edited by you'}</p> : null}
        {organization.summaryEvidenceSegmentIds?.length ? Array.from({ length: Math.ceil(organization.summaryEvidenceSegmentIds.length / 100) },(_,index) => <Button key={index} onClick={() => void cite(organization.summaryEvidenceSegmentIds!.slice(index * 100,(index + 1) * 100))}>{zh ? '查看原话' : 'View source'}{organization.summaryEvidenceSegmentIds!.length > 100 ? ` · ${index + 1}` : ''}</Button>) : null}
        {organization.keyPointEvidence?.length ? <section className="space-y-2"><h3>{zh ? '重点结论' : 'Key points'}</h3>{organization.keyPointEvidence.map(point => <div key={point.id} className="flex gap-2 text-sm"><p className="flex-1">{point.text}</p>{sourceLink(point.evidenceSegmentIds, point.evidenceRevision)}</div>)}</section> : organization.keyPoints.length ? <section className="space-y-3"><h3 className="text-base font-medium">{zh ? '重点结论' : 'Key points'}</h3><ul className="list-disc space-y-2 pl-5 text-[15px] leading-7">{organization.keyPoints.map((point,index) => <li key={`${index}:${point}`}>{point}</li>)}</ul></section> : null}
        {[...organization.decisions,...organization.actionItems,...organization.risks,...organization.openQuestions].some(item => item.ignored) ? <label className="flex items-center gap-2 text-xs text-fg-muted"><input type="checkbox" className="ui-checkbox" checked={showIgnored} onChange={event => setShowIgnored(event.target.checked)} />{zh ? '显示已忽略项' : 'Show ignored items'}</label> : null}
        {selected.length ? <Button disabled={busy || hasUpdates} onClick={() => void operation(async () => {
          for (const actionId of selected) await fetchJson(apiUrl(`${base}/actions/${encodeURIComponent(actionId)}/convert`), { method: 'POST', body: JSON.stringify({ organizationRevision: record.revision }) });
          setSelected([]);
        })}>{zh ? `加入所选 ${selected.length} 项任务` : `Add ${selected.length} selected tasks`}</Button> : null}
        {facts(zh ? '已决定事项' : 'Decisions', organization.decisions, 'decisions')}
        {organization.actionItems.length ? <section className="space-y-3"><h3 className="font-semibold">{zh ? '下一步行动' : 'Next actions'}</h3>{organization.actionItems.filter(item => showIgnored || !item.ignored).map(item => {
          const task = tasks.find(candidate => candidate.actionId === item.id);
          const evidencePreview = item.evidenceSegmentIds.length
            ? transcript.segments
                .filter(seg => item.evidenceSegmentIds.includes(seg.sequence))
                .map(seg => `[${clock(seg.startedAtMs)}] ${seg.displayText ?? seg.rawText ?? ''}`)
                .join('\n')
            : undefined;
          return <article data-reading-anchor={`action:${item.id}`} key={item.id} className="rounded-lg border border-edge-subtle p-3"><div className="flex items-start gap-2">{!task && !item.ignored && (!(item.supersededBy || item.disputedBy) || item.reviewedChangeId === (item.supersededBy ?? item.disputedBy)) ? <input type="checkbox" aria-label={`${zh ? '选择行动' : 'Select action'}: ${item.title}`} className="ui-checkbox" checked={selected.includes(item.id)} onChange={event => setSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} /> : null}<p className="flex-1 text-sm font-medium">{item.title}{item.supersededBy || item.disputedBy ? <span className="ml-2 text-xs text-fg-muted">{zh ? '有后续变更，请复核' : 'Review later changes'}</span> : null}{item.editedByUser ? <span className="ml-2 text-xs text-fg-muted">{zh ? (item.ignored ? '已忽略' : '人工编辑') : (item.ignored ? 'Ignored' : 'Edited')}</span> : null}</p><button className="text-xs text-fg-muted" disabled={busy || processing || hasUpdates} onClick={() => setEdit({ kind: 'actionItems', itemId: item.id, text: item.title, owner: item.owner, dueDate: item.dueDate, ignored: item.ignored })}>{zh ? '编辑' : 'Edit'}</button></div><p className="mt-1 text-xs text-fg-muted">{item.owner ?? (zh ? '负责人未明确' : 'Owner unspecified')} · {item.dueDate ?? (zh ? '期限未明确' : 'Date unspecified')}</p><div className="mt-3 flex flex-wrap items-center gap-3 text-xs">{item.evidenceSegmentIds.length ? sourceLink(item.evidenceSegmentIds, item.evidenceRevision, zh ? '查看原话' : 'Source') : null}{task ? task.deleted ? <span>{zh ? '关联任务已删除' : 'Linked task deleted'}</span> : <Link className="text-accent-fg" to={taskDetailHref(`${location.pathname}${location.search}`, task.taskId)}>{task.resolution === 'done' ? (zh ? '已完成 · 查看任务' : 'Done · View task') : (zh ? '查看任务 / 交给智能体' : 'View task / Delegate')}</Link> : item.ignored ? null : <Button disabled={busy || hasUpdates || (Boolean(item.supersededBy || item.disputedBy) && item.reviewedChangeId !== (item.supersededBy ?? item.disputedBy))} onClick={() => setConvertingAction({ actionId: item.id, title: item.title, owner: item.owner, dueDate: item.dueDate, projectId: discussion.projectId, evidencePreview })}>{zh ? '加入我的任务' : 'Add to my tasks'}</Button>}</div></article>;
        })}</section> : null}
        {facts(zh ? '风险' : 'Risks', organization.risks, 'risks')}{facts(zh ? '尚未确定' : 'Open questions', organization.openQuestions, 'openQuestions')}
        {organization.changes?.length ? <section className="space-y-3"><h3 className="font-semibold">{zh ? '前后变更' : 'Changes during the meeting'}</h3>{organization.changes.map(change => {
          const all = [...organization.decisions, ...organization.actionItems, ...organization.risks, ...organization.openQuestions];
          const before = all.find(item => item.id === change.fromId); const after = all.find(item => item.id === change.toId);
          if (!before || !after) return null;
          return <article key={`${change.fromId}:${change.toId}`} className="space-y-2 rounded border border-edge p-3 text-sm"><p className="text-xs text-fg-muted">{change.relation === 'supersedes' ? (zh ? '后续撤销或替代' : 'Later superseded') : (zh ? '存在冲突，尚未明确解决' : 'Unresolved conflict')}</p><button className="block text-left text-accent-fg" onClick={() => void cite(before.evidenceSegmentIds, before.evidenceRevision)}>{'title' in before ? before.title : before.text}</button><span>↓</span><button className="block text-left text-accent-fg" onClick={() => void cite(after.evidenceSegmentIds, after.evidenceRevision)}>{'title' in after ? after.title : after.text}</button></article>;
        })}</section> : null}

      </div> : <div className="mx-auto w-full max-w-[46rem] space-y-4 py-3"><p className="whitespace-pre-wrap text-[15px] leading-7 text-fg-muted">{transcript.text ? transcript.text.slice(0,400) + (transcript.text.length > 400 ? '…' : '') : null}</p>{transcript.text ? <Button className="min-h-11" onClick={() => setTab('transcript')}>{zh ? '查看转写' : 'View transcript'}</Button> : null}</div>

      : <div className="space-y-3">
        {speakerStats.length >= 2 ? (
          <div className="space-y-2 rounded-xl border border-edge-subtle bg-surface-inset/55 p-3">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-surface-hover" aria-label={zh ? '说话人发言占比' : 'Speaker talk-time ratio'}>
              {speakerStats.map((item) => (
                <div
                  key={item.speaker}
                  style={{ width: `${item.pct}%` }}
                  title={`${item.speaker}: ${item.pct}%`}
                  className={`${item.colorClass} h-full motion-safe:transition-[width]`}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setSpeakerFilter(null)}
                className={`rounded-full px-2 py-0.5 transition-colors ${
                  speakerFilter === null ? 'bg-surface-panel font-medium text-fg shadow-2xs' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {zh ? '全部' : 'All'}
              </button>
              {speakerStats.map((item) => (
                <button
                  key={item.speaker}
                  type="button"
                  onClick={() => setSpeakerFilter((prev) => (prev === item.speaker ? null : item.speaker))}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors ${
                    speakerFilter === item.speaker ? 'bg-surface-panel font-medium text-fg shadow-2xs' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  <span className={`size-2 rounded-full ${item.colorClass}`} aria-hidden />
                  <span>{item.speaker}</span>
                  <span className="tabular-nums opacity-75">{item.pct}%</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="divide-y divide-edge-subtle">{filtered.slice(0, page * 50).map(segment => <article data-reading-anchor={`segment:${segment.sequence}`} id={`discussion-segment-${segment.sequence}`} key={segment.sequence} className={`px-3 py-2 ${focused.includes(segment.sequence) || (review.anchor === segment.sequence && review.anchorRevision === transcript.revision) ? 'rounded-lg bg-accent-soft' : review.positionMs > 0 && review.positionMs >= segment.startedAtMs && review.positionMs < segment.endedAtMs ? 'rounded-lg bg-surface-inset' : ''}`}>
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
          <span>{segment.speakerLabel ?? (zh ? '未区分说话人' : 'Speaker unknown')}</span>
          {segment.isGapPlaceholder && audioAvailable ? (
            <button
              type="button"
              disabled={busy}
              className="ml-auto inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-medium text-accent-fg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
              onClick={() => void operation(() => retryDiscussionSegment(discussion.id, segment.sequence))}
            >
              {zh ? '单独重试这段' : 'Retry segment'}
            </button>
          ) : null}
          {segment.status === 'confirmed' && !segment.isGapPlaceholder && !hasUpdates ? <button type="button" className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent" onClick={() => void markSegment(segment)}><Bookmark className="size-3.5" aria-hidden />{zh ? '标记此段' : 'Highlight segment'}</button> : null}
          {editable && segment.status === 'confirmed' ? <button type="button" className="min-h-11 rounded-lg px-2 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent" onClick={() => setEditing({ segment, text: segment.displayText ?? segment.rawText ?? '', speaker: segment.speakerLabel ?? '' })}>{zh ? '校对' : 'Edit'}</button> : null}
        </div>
        {audioAvailable && segment.status === 'confirmed' ? (
          <button type="button" className="flex min-h-11 w-full items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
            onClick={() => void playTranscriptSegment(segment)}>
            <span className="inline-flex shrink-0 items-center gap-1 pt-1 text-xs tabular-nums text-accent-fg"><Play className="size-3" aria-hidden /><span className="sr-only">{zh ? '回听' : 'Play'} </span>{clock(segment.startedAtMs)}</span>
            <span className="whitespace-pre-wrap break-words text-sm leading-6">{segment.displayText ?? segment.rawText}</span>
          </button>
        ) : (
          <p className="flex gap-3 px-2 py-2 text-sm leading-6"><span className="shrink-0 text-xs tabular-nums text-fg-muted">{clock(segment.startedAtMs)}</span><span className="whitespace-pre-wrap break-words">{segment.displayText ?? segment.rawText ?? (zh ? '等待转写' : 'Awaiting transcription')}</span></p>
        )}
      </article>)}{filtered.length > page * 50 ? <Button onClick={() => setPage(page + 1)}>{zh ? '加载更多' : 'More'}</Button> : null}</div></div>}
      </div>
      <div className="mx-auto w-full max-w-[46rem]">
      <DiscussionLongReview key={discussion.id} id={discussion.id} query={query.trim()} zh={zh} sourceKey={`${discussion.audioSha256}:${discussion.audioDeletedAt}`} active={processing || discussion.status === 'recording'} tab={tab} refreshKey={`${discussion.updatedAt}:${transcript.revision}:${record?.revision}`} onEvidence={showEvidence} onPlay={seek} /></div>
    </main>
    {splitView && !personalNotesActive && !evidenceDrawerOpen && tab === 'summary' ? (
      <aside aria-label={zh ? '同步逐字稿' : 'Synchronized transcript'} className="hidden min-h-0 w-[26rem] shrink-0 flex-col border-l border-edge-subtle bg-surface-inset/20 @min-[62rem]/discussion:flex">
        <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-4 py-2.5 text-xs font-medium text-fg">
          <span>{zh ? '同步逐字稿' : 'Transcript'} · {transcript.segments.length}</span>
          <button type="button" onClick={() => setSplitView(false)} className="rounded p-1 text-fg-muted hover:bg-surface-hover hover:text-fg" aria-label={zh ? '关闭分栏' : 'Close split view'}>
            <X className="size-3.5" aria-hidden />
          </button>
        </header>
        <div className="min-h-0 flex-1 divide-y divide-edge-subtle overflow-y-auto px-3 py-2">
          {filtered.slice(0, Math.max(100, page * 50)).map((segment) => (
            <button
              key={`split-${segment.sequence}`}
              type="button"
              onClick={() => void playTranscriptSegment(segment)}
              className={`flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-surface-hover ${
                focused.includes(segment.sequence)
                  ? 'bg-accent-soft'
                  : review.positionMs > 0 && review.positionMs >= segment.startedAtMs && review.positionMs < segment.endedAtMs
                    ? 'bg-surface-inset'
                    : ''
              }`}
            >
              <span className="flex items-center gap-1.5 text-[11px] text-fg-muted">
                <span className="font-mono tabular-nums text-accent-fg">{clock(segment.startedAtMs)}</span>
                {segment.speakerLabel ? <span className="font-medium text-fg">{segment.speakerLabel}</span> : null}
              </span>
              <span className="whitespace-pre-wrap leading-5 text-fg">{segment.displayText ?? segment.rawText}</span>
            </button>
          ))}
        </div>
      </aside>
    ) : null}
      {personalNotes ? <div id={notesPanelId} aria-label={zh ? '笔记正文' : 'Note content'} hidden={!personalNotesActive}
        className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-panel ${personalNotesActive ? 'flex' : 'hidden'}`}
      >{personalNotes}</div> : null}
    {evidence || evidenceLoading ? <aside ref={evidencePanel} tabIndex={-1} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeEvidence(); } }} aria-label={zh ? '原话证据' : 'Source evidence'} className="absolute inset-0 z-20 flex min-h-0 w-full min-w-0 flex-col border-edge bg-surface-panel outline-none @min-[58rem]/discussion:static @min-[58rem]/discussion:w-[22rem] @min-[58rem]/discussion:shrink-0 @min-[58rem]/discussion:border-l">
      <header className="flex shrink-0 items-center justify-between border-b border-edge p-4"><h3>{zh ? '原话证据' : 'Source evidence'} {evidence ? `· v${evidence.transcriptRevision}` : ''}</h3><button aria-label={zh ? '关闭' : 'Close'} className="inline-flex size-11 items-center justify-center rounded-lg hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent" onClick={closeEvidence}><X className="size-4" /></button></header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {evidenceLoading ? <div aria-busy="true" className="space-y-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-24 w-full" /></div> : null}
        {evidence ? <>
        <p className="text-xs text-fg-muted">{zh ? '按整段定位，不代表词句级时间。' : 'Segment timing; not word-level alignment.'}</p>
        {evidence.stale ? <p className="text-xs text-fg-muted">{zh ? '原文已更新，以下保留当时版本的依据。' : 'Transcript updated; showing the original evidence revision.'}</p> : null}
        {!evidence.audioAvailable || !evidence.timingVerified ? <p className="text-xs text-fg-muted">{zh ? '原文仍可查看；原音不可用或时间定位待核实。' : 'Text remains available; audio is missing or timing is unverified.'}</p> : null}
        {evidence.segments.map(segment => <article key={segment.sequence} className="space-y-2 rounded border border-edge p-3">
          <p className="text-xs text-fg-muted">{clock(segment.startedAtMs)}–{clock(segment.endedAtMs)} · {segment.speakerLabel ?? (zh ? '说话人未明确' : 'Unknown speaker')}</p><p className="whitespace-pre-wrap text-sm leading-7">{segment.text}</p>
          {segment.playback.map((range,index) => <Button key={index} onClick={() => seek(range.startedAtMs,range.endedAtMs)}>{zh ? '播放原话' : 'Play source'} {clock(range.startedAtMs)}–{clock(range.endedAtMs)}</Button>)}
          {!evidence.stale && evidence.transcriptRevision === latestDetail?.transcript.revision && evidence.transcriptRevision !== transcript.revision ? <Button onClick={() => publish()}>{zh ? '查看最新原文' : 'View latest transcript'}</Button> : null}
          {!evidence.stale && evidence.transcriptRevision === latestDetail?.transcript.revision && evidence.transcriptRevision === transcript.revision ? <Button onClick={() => {
            setQuery(''); setPage(Math.max(page,Math.ceil((transcript.segments.findIndex(item => item.sequence === segment.sequence) + 1) / 50))); setTab('transcript'); setFocused([segment.sequence]); setEvidence(null); setReturnAvailable(true); updateReview(noteId,{ anchor: segment.sequence,anchorRevision: transcript.revision });
            window.setTimeout(() => document.getElementById(`discussion-segment-${segment.sequence}`)?.scrollIntoView?.({ block: 'center' }),0);
          }}>{zh ? '定位原文' : 'Locate transcript'}</Button> : null}
        </article>)}
        </> : null}
      </div>
    </aside> : null}
    </div>
    {convertingAction && record ? (
      <ActionConvertDialog
        key={`${convertingAction.actionId}:${record.revision}`}
        initial={convertingAction}
        zh={zh}
        busy={busy}
        onClose={() => setConvertingAction(null)}
        onConfirm={overrides => operation(async () => {
          await fetchJson(apiUrl(`${base}/actions/${encodeURIComponent(convertingAction.actionId)}/convert`), {
            method: 'POST',
            body: JSON.stringify({ organizationRevision: record.revision, ...overrides }),
          });
          setSelected(prev => prev.filter(itemId => itemId !== convertingAction.actionId));
          setConvertingAction(null);
        })}
      />
    ) : null}
    {edit && record ? <MeetingEditDialog key={`${edit.kind}:${edit.itemId}:${record.revision}`} initial={edit} zh={zh} busy={busy} onClose={() => setEdit(null)} onSave={draft => operation(async () => {
      await fetchJson(apiUrl(`${base}/summary`), { method: 'PATCH', body: JSON.stringify({ ...draft, expectedRevision: record.revision }) });
      setEdit(null);
    })} /> : null}
    {editing ? <Dialog.Root open onOpenChange={open => { if (!open) setEditing(null); }}><Dialog.Portal><Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[70] bg-scrim" /><Dialog.Content aria-describedby={undefined} className="xopc-dialog-content fixed left-1/2 top-1/2 z-[71] flex h-[min(28rem,90dvh)] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay"><header className="flex items-center justify-between border-b border-edge p-4"><Dialog.Title>{zh ? '校对逐字稿' : 'Edit transcript'}</Dialog.Title><button aria-label={zh ? '关闭校对' : 'Close editor'} onClick={() => setEditing(null)}><X className="size-4" /></button></header><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"><label className="block text-xs">{zh ? '本段说话人' : 'Speaker for this segment'}<input className="mt-1 w-full rounded border border-edge bg-surface-inset p-2 text-sm" value={editing.speaker} onChange={event => setEditing({ ...editing, speaker: event.target.value })} /></label>{editing.segment.speakerLabel ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="ui-checkbox" checked={Boolean(editing.applyToSpeakerGroup)} onChange={event => setEditing({ ...editing, applyToSpeakerGroup: event.target.checked })} />{zh ? '同时更名所有同标签片段；输入已有标签可合并说话人' : 'Rename all segments with this label; use an existing label to merge speakers'}</label> : null}<textarea className="min-h-32 w-full rounded border border-edge bg-surface-inset p-2 text-sm" value={editing.text} onChange={event => setEditing({ ...editing, text: event.target.value })} /></div><footer className="border-t border-edge p-3"><Button variant="primary" disabled={busy || !editing.text.trim()} onClick={() => void operation(async () => {
      await fetchJson<DiscussionTranscript>(apiUrl(`${base}/segments/${editing.segment.sequence}`), { method: 'PATCH', body: JSON.stringify({ displayText: editing.text, speakerLabel: editing.speaker, expectedRevision: editing.segment.revision, applyToSpeakerGroup: editing.applyToSpeakerGroup, expectedTranscriptRevision: transcript.revision }) });
      setEditing(null);
    })}><Check className="size-4" />{zh ? '保存修订' : 'Save revision'}</Button></footer></Dialog.Content></Dialog.Portal></Dialog.Root> : null}
  </section>;
}
