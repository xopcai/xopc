import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookOpen, ChevronDown, Circle, FilePenLine, Globe, ListChecks, RotateCcw, Search, Sparkles, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';

import {
  buildStepsRoundStreamingSummary,
} from '@/features/chat/messages/assistant-steps-summary';
import type {
  ThinkingContent,
  ToolUseContent,
} from '@/features/chat/messages/messages.types';
import {
  buildMemoryActivityView,
  type MemoryActivityLabels,
} from '@/features/chat/messages/memory-activity';
import type {
  AssistantTurnWorkLogPresentation,
  AssistantWorkLogItem,
} from '@/features/chat/messages/assistant-turn-view-model';
import { MarkdownView } from '@/features/chat/markdown/markdown-view';
import { knownPartRenderKey } from '@/features/chat/rendering/part-identity';
import { useChatContentPart } from '@/features/chat/rendering/use-chat-render-state';
import { routeWheelThroughVerticalScrollChain } from '@/lib/wheel-scroll-chain';
import { formatParamsJson, getKeyDetailLine } from '@/features/chat/messages/tool-input-preview';
import {
  getPublicToolExecutionTitle,
  hasSpecificToolExecutionTitle,
  isPreparationTool,
  isPublicToolFailure,
  type ToolExecutionLabels,
} from '@/features/chat/messages/tool-friendly-title';
import {
  classifyTool,
  type ActionKind,
  type StepsClusterIngLabels,
} from '@/features/chat/messages/tool-action-cluster';
import {
  EditFileCard,
  FetchUrlCard,
  ReadFileCard,
  CommandCard,
  WriteFileCard,
  type ToolCardLabels,
} from '@/features/chat/tool-results/tool-result-cards';
import { SearchDetailsCard } from '@/features/chat/tool-results/search-details-card';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';
import { formatStepRoundDuration } from '@/features/chat/time/step-round-duration';
import { ExtensionChatWidget } from '@/features/extensions/extension-chat-widget';
import { useUiExtensions } from '@/features/extensions/extension-provider';
import { useChatWidgetMatch } from '@/features/extensions/use-chat-widget-match';
import { Skeleton } from '@/components/ui/skeleton';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import {
  getCachedToolCallDetail,
  seedToolCallDetailCache,
  SessionManager,
  type ToolCallDetail,
} from '@/features/chat/session/session-manager';
import { parseToolOutputStreamFrame, readPendingAgentRunId } from '@/features/chat/messages/message-sender';
import { cn } from '@/lib/cn';
import { resolveScaledDuration, useAnimationSpeed } from '@/lib/motion';
import type { StoredLanguage } from '@/lib/storage';
import { useAmbientAnimationActive } from '@/lib/use-ambient-animation-active';
import { useLocaleStore } from '@/stores/locale-store';
import { messages } from '@/i18n/messages';
import { findSelfHealedRetryIds, groupAssistantActivity, publicAssistantProgress, summarizeToolActivity } from './assistant-activity-groups';
import { ChatHeightMotion } from './chat-height-motion';
import { CodemodeOutputLink } from './codemode-output-link';
import { codemodeOutputPath } from './codemode-output-path';
import { StepTextCrossfade, useDualAxisDisclosureFlip } from './thinking-motion';
import { summarizeThinkingForHuman } from './thinking-summary';
import {
  getPublicToolFailureHint,
  getPublicToolInlineMeta,
  getPublicToolTarget,
} from './tool-public-target';

function activityItemKey(block: AssistantWorkLogItem, index = 0): string {
  return knownPartRenderKey(block) ?? (block.type === 'tool_use' ? block.id
    : block.type === 'text' ? block.segmentId ?? `narration-${index}` : `thinking-${index}`);
}

/**
 * Live step-round duration ticks locally so parent re-renders (stream tokens, etc.) do not
 * restart spinners or thrash the whole steps card every 500ms.
 */
const StepRoundDurationText = memo(function StepRoundDurationText({
  active,
  startedAt,
  frozenMs,
  language,
  className,
}: {
  active: boolean;
  startedAt: number | null;
  frozenMs: number | null;
  language: StoredLanguage;
  className: string;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [active]);

  const elapsedMs = active && startedAt != null ? Math.max(0, Date.now() - startedAt) : 0;
  const text =
    active && startedAt != null
      ? formatStepRoundDuration(elapsedMs, language)
      : frozenMs != null
        ? formatStepRoundDuration(frozenMs, language)
        : null;
  if (!text) return null;
  return <span className={className} aria-hidden={active || undefined}>{text}</span>;
});

type AssistantStepsProps = {
  surfacesOnly?: boolean;
  renderSurfaces?: boolean;
  showThinking?: boolean;
  flatInsideProcess?: boolean;
  simplified?: boolean;
  personal?: boolean;
  answerStarted?: boolean;
  workLog: AssistantTurnWorkLogPresentation;
  pendingStatus?: 'sending' | 'waiting';
  toolLabels: { input: string; output: string; noOutput: string };
  stepLabels: {
    thoughts: string;
    thoughtsStreaming: string;
    workLogTitle: string;
    workLogRunning: string;
    workLogComplete: string;
    workLogPartial: string;
    workLogFailed: string;
    searchedWeb: string;
    searchedMemory: string;
    searchedCode: string;
    searched: string;
    readFile: string;
    stepDetails: string;
    runCommand: string;
    listDirectory: string;
    writeFile: string;
    editFile: string;
    openUrl: string;
    fetchUrl: string;
    unknownTool: string;
    rawThinking: string;
    toolError: string;
    toolActivity: ToolExecutionLabels;
    memoryActivity: MemoryActivityLabels;
  };
  clusterLabels: {
    ing: StepsClusterIngLabels;
  };
  cardLabels: ToolCardLabels;
  conversationId?: string | null;
};

function ToolSurfaces({ workLog, conversationId }: Pick<AssistantStepsProps, 'workLog' | 'conversationId'>) {
  const extensions = useUiExtensions();
  // Completed history strips tool output. Without widgets or inline data
  // there is nothing to subscribe to or cache for a hidden step.
  return <>{workLog.items.map(item => item.type === 'tool_use' && (workLog.active || extensions.length > 0
    || item.result !== undefined || item.details !== undefined)
    ? <ToolSurface key={item.id} block={item} conversationId={conversationId}
        active={workLog.active} widgets={extensions.length > 0} />
    : null)}</>;
}

/** One turn-level disclosure for narration, reasoning summaries, and tool execution. */
export function AssistantStepsBlock(props: AssistantStepsProps) {
  const surfaces = props.renderSurfaces === false ? null
    : <ToolSurfaces workLog={props.workLog} conversationId={props.conversationId} />;
  if (props.personal || props.surfacesOnly) return surfaces;
  return <StepsDisclosure {...props} surfaces={surfaces} />;
}

function StepsDisclosure({
  surfaces,
  workLog,
  pendingStatus,
  toolLabels,
  stepLabels,
  clusterLabels,
  cardLabels,
  conversationId,
  simplified = true,
  answerStarted = false,
  showThinking = false,
  flatInsideProcess = false,
}: AssistantStepsProps & { surfaces: ReactNode }) {
  const language = useLocaleStore((s) => s.language);
  const [waitingLong, setWaitingLong] = useState(false);
  useEffect(() => {
    setWaitingLong(false);
    if (pendingStatus !== 'waiting') return;
    const id = window.setTimeout(() => setWaitingLong(true), 3000);
    return () => window.clearTimeout(id);
  }, [pendingStatus]);
  const chatLabels = messages(language).chat;
  const showRawToolData = useUiPreferencesStore((s) => s.showRawToolData);
  const visibleItems = useMemo(() => workLog.items.filter((item) => (
    item.type !== 'thinking' || showRawToolData || showThinking
  )), [workLog.items, showRawToolData, showThinking]);
  const activityBlocks = useMemo(
    () => workLog.items.filter(
      (item): item is ThinkingContent | ToolUseContent => item.type !== 'text',
    ),
    [workLog.items],
  );
  const stepCount = visibleItems.length;
  const anyActive = workLog.active;
  const stepsDrawerOpen = workLog.expandedByDefault && anyActive;
  const [expansion, setExpansion] = useState<{ active: boolean; value: boolean } | null>(null);
  const userExpanded = expansion?.active === anyActive ? expansion.value : null;
  const autoExpanded = stepsDrawerOpen;
  const [showEarlier, setShowEarlier] = useState(false);
  const workLogRootRef = useRef<HTMLDivElement>(null);
  const processRef = useRef<HTMLDivElement>(null);
  const ambientActive = useAmbientAnimationActive(workLogRootRef, { enabled: anyActive });
  const [readingSelection, setReadingSelection] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  useEffect(() => {
    if (!anyActive && !readingSelection) return;
    const updateSelection = () => {
      const selection = window.getSelection();
      setReadingSelection(Boolean(selection && !selection.isCollapsed
        && processRef.current?.contains(selection.anchorNode)));
    };
    document.addEventListener('selectionchange', updateSelection);
    return () => document.removeEventListener('selectionchange', updateSelection);
  }, [anyActive, readingSelection]);

  const expanded = !workLog.compact && visibleItems.length > 0 && (userExpanded ?? (autoExpanded || readingSelection));
  const { toggleWithFlip } = useDualAxisDisclosureFlip({
    containerRef: workLogRootRef,
    innerRowsRef: processRef,
    expanded,
    onSetExpanded: (next) => setExpansion({ active: anyActive, value: next }),
  });
  useEffect(() => {
    const element = processRef.current;
    if (!expanded || !element) return;
    const outerScrollRegion = element.closest<HTMLElement>('.chat-messages');
    const onWheel = (event: WheelEvent) => routeWheelThroughVerticalScrollChain(event, element, outerScrollRegion);
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [expanded]);
  const collapseSpeed = useAnimationSpeed();
  useEffect(() => {
    if (expanded) { setHasOpened(true); return; }
    if (!hasOpened) return;
    const unmountDelayMs = Math.round(resolveScaledDuration(240, collapseSpeed));
    const timer = window.setTimeout(() => setHasOpened(false), unmountDelayMs);
    return () => window.clearTimeout(timer);
  }, [collapseSpeed, expanded, hasOpened]);
  const stableItems = visibleItems.every(item => knownPartRenderKey(item)
    || item.type === 'tool_use' || (item.type === 'text' && item.segmentId));
  const groups = groupAssistantActivity(visibleItems);
  const recentStart = stableItems && anyActive && !showEarlier && !showRawToolData ? Math.max(0, groups.length - 3) : 0;
  const timelineItems = groups.slice(recentStart).flatMap(group => group.type === 'tools' ? group.tools : [group.item]);
  const effectiveStartedAt = workLog.startedAt ?? null;
  const completedDurationMs = workLog.durationMs ?? null;
  const friendlyTitleLabels = useMemo(() => ({
    searchedWeb: stepLabels.searchedWeb,
    searchedMemory: stepLabels.searchedMemory,
    searchedCode: stepLabels.searchedCode,
    searched: stepLabels.searched,
    readFile: stepLabels.readFile,
    runCommand: stepLabels.runCommand,
    listDirectory: stepLabels.listDirectory,
    writeFile: stepLabels.writeFile,
    editFile: stepLabels.editFile,
    openUrl: stepLabels.openUrl,
    fetchUrl: stepLabels.fetchUrl,
    unknownTool: stepLabels.unknownTool,
  }), [stepLabels]);

  const semanticTitle = useMemo(() => (
    block: ToolUseContent,
    state: 'running' | 'completed',
  ): string => getPublicToolExecutionTitle(block, state, stepLabels.toolActivity,
    friendlyTitleLabels, clusterLabels.ing),
  [friendlyTitleLabels, stepLabels.toolActivity, clusterLabels.ing]);

  const runningTools = activityBlocks.filter(
    (block): block is ToolUseContent =>
      block.type === 'tool_use'
      && (block.status === 'running' || block.activity?.status === 'running'),
  );
  const runningCount = runningTools.length;
  const streamingHeaderText = useMemo(() => {
    if (!anyActive) return null;
    if (runningCount > 1) return chatLabels.activityParallel.replace('{{count}}', String(runningCount));
    return buildStepsRoundStreamingSummary(
      activityBlocks,
      clusterLabels.ing,
      (block) => semanticTitle(block, 'running'),
    );
  }, [anyActive, runningCount, activityBlocks, clusterLabels, semanticTitle, chatLabels.activityParallel]);
  const pendingLabel = pendingStatus === 'sending' ? chatLabels.sendingLabel
    : pendingStatus === 'waiting' ? (waitingLong ? chatLabels.waitingLongLabel : chatLabels.waitingLabel) : null;
  const fallbackLabel = activityBlocks.some((block) => block.type === 'thinking' && block.streaming)
    ? chatLabels.thinkingLabel : stepLabels.workLogRunning;
  const statusPhase = pendingStatus ?? (activityBlocks.some((block) => block.type === 'tool_use' && block.status === 'running')
    ? 'tool' : activityBlocks.some((block) => block.type === 'thinking' && block.streaming)
      ? 'thinking' : activityBlocks.length > 0 ? 'organizing' : 'working');
  const activeHeaderBase = streamingHeaderText ?? pendingLabel ?? fallbackLabel;
  const activeSingleTarget = anyActive && runningCount === 1 ? getPublicToolTarget(runningTools[0]) : '';
  const activeHeaderLabel = activeSingleTarget && activeHeaderBase
    ? `${activeHeaderBase.replace(/[…]+$/, '')} · ${activeSingleTarget}`
    : activeHeaderBase;
  const completedTools = activityBlocks.filter((block): block is ToolUseContent => block.type === 'tool_use');
  const completedSummary = showThinking && completedTools.length > 0
    ? summarizeToolActivity(completedTools, block => semanticTitle(block, 'completed'), {
      repeated: chatLabels.activityRepeated, more: chatLabels.activityMore, failed: chatLabels.activityFailed,
      separator: language === 'zh' ? '、' : ', ',
    }) : showThinking ? stepLabels.thoughts : null;

  if (workLog.items.length === 0 && !anyActive) {
    return null;
  }

  const timelineLabels = {
    thoughts: stepLabels.thoughts,
    thoughtsStreaming: stepLabels.thoughtsStreaming,
    searchedWeb: stepLabels.searchedWeb,
    searchedMemory: stepLabels.searchedMemory,
    searchedCode: stepLabels.searchedCode,
    searched: stepLabels.searched,
    readFile: stepLabels.readFile,
    stepDetails: stepLabels.stepDetails,
    runCommand: stepLabels.runCommand,
    listDirectory: stepLabels.listDirectory,
    writeFile: stepLabels.writeFile,
    editFile: stepLabels.editFile,
    openUrl: stepLabels.openUrl,
    fetchUrl: stepLabels.fetchUrl,
    unknownTool: stepLabels.unknownTool,
    rawThinking: stepLabels.rawThinking,
    toolError: stepLabels.toolError,
    toolActivity: stepLabels.toolActivity,
    runningActions: clusterLabels.ing,
    memoryActivity: stepLabels.memoryActivity,
  };

  const showTimelineHeading = expanded && (!simplified || showRawToolData)
    && runningCount === 1 && timelineItems.includes(runningTools[0]);
  const headerMain = anyActive ? (
    <>
      {showTimelineHeading ? <span className="min-w-0 flex-1 truncate">{stepLabels.workLogTitle}</span> : null}
      <span
        className={showTimelineHeading ? 'sr-only' : 'block min-w-0 flex-1 truncate whitespace-nowrap'}
        data-status-phase={statusPhase}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <StepTextCrossfade
          text={activeHeaderLabel}
          transitionKey={`${statusPhase}:${activeHeaderLabel}`}
          active={anyActive && !showTimelineHeading}
          shimmerPaused={!ambientActive}
          className="max-w-full"
        />
      </span>
      <StepRoundDurationText
        active={anyActive}
        startedAt={effectiveStartedAt}
        frozenMs={null}
        language={language}
        className="ml-1.5 w-[8ch] shrink-0 whitespace-nowrap text-right tabular-nums text-fg-muted"
      />
    </>
  ) : (
    <span className="[overflow-wrap:anywhere]">
      {completedSummary ?? (workLog.status === 'failed'
        ? stepLabels.workLogFailed
        : workLog.status === 'partial'
          ? stepLabels.workLogPartial
          : completedDurationMs == null ? stepLabels.workLogTitle : stepLabels.workLogComplete)}
    </span>
  );

  const headerDurationRight = !anyActive ? (
    <StepRoundDurationText
      active={false}
      startedAt={effectiveStartedAt}
      frozenMs={completedDurationMs}
      language={language}
      className="mt-0.5 tabular-nums text-xs text-fg-muted"
    />
  ) : null;

  const showDisclosure = !workLog.compact && stepCount > 0;

  if (simplified && !showRawToolData) {
    const failedWithoutAnswer = !anyActive && !answerStarted && workLog.items.some(item => item.type === 'tool_use'
      && isPublicToolFailure(item));
    const needsAttention = workLog.status === 'failed' || workLog.status === 'partial' || failedWithoutAnswer;
    const progress = (anyActive && !answerStarted) || needsAttention
      ? publicAssistantProgress(workLog.items, block => {
        if (isPublicToolFailure(block) || isPreparationTool(block.name)) return null;
        if (!hasSpecificToolExecutionTitle(block.name) && classifyTool(block.name, block.activity) === 'other') return null;
        const title = semanticTitle(block, anyActive && (block.status === 'running' || block.activity?.status === 'running')
          ? 'running' : 'completed');
        return anyActive && title === activeHeaderLabel ? null : title;
      }) : [];
    return (
      <div ref={workLogRootRef} data-assistant-work-log data-work-log-status={workLog.status} className="my-1 min-w-0 w-full text-left">
        {surfaces}
        {progress.length > 0 ? <div data-assistant-activity-flow className="space-y-2.5 text-sm leading-relaxed text-fg-muted">
          {progress.map((block, index) => (
            <StepRow key={activityItemKey(block, index)} block={block} toolLabels={toolLabels}
              stepLabels={timelineLabels} cardLabels={cardLabels} conversationId={conversationId} runActive={anyActive} />
          ))}
        </div> : null}
        {anyActive ? <div className="mt-2 flex h-11 w-full min-w-0 items-center gap-2 px-1 text-sm text-fg-muted"
          data-assistant-running>
          <Sparkles className="assistant-activity-busy size-4 shrink-0" aria-hidden />
          <div className="flex h-6 min-w-0 flex-1 items-center">{headerMain}</div>
        </div> : needsAttention ? <p className="text-sm text-fg-muted">
          {failedWithoutAnswer || workLog.status === 'failed' ? stepLabels.workLogFailed : stepLabels.workLogPartial}
        </p> : null}
      </div>
    );
  }

  if (flatInsideProcess && !anyActive && !workLog.compact && visibleItems.length > 0) {
    return (
      <div data-assistant-work-log data-work-log-status={workLog.status} className="my-0.5 min-w-0 w-full border-l-2 border-edge-subtle pl-3">
        {surfaces}
        <div className="min-w-0 py-0.5" data-assistant-activity-flow>
          <AssistantStepsTimeline
            blocks={timelineItems}
            toolLabels={toolLabels}
            stepLabels={timelineLabels}
            cardLabels={cardLabels}
            conversationId={conversationId}
            animateNew={false}
            runActive={false}
            showThinking={showThinking}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={workLogRootRef}
      data-assistant-work-log
      data-work-log-status={workLog.status}
      className={cn(
        'my-1 min-w-0',
        anyActive || expanded ? 'w-full' : 'w-fit max-w-full',
      )}
    >
      {anyActive || (!workLog.compact && workLog.items.length > 0) ? <button
        type="button"
        disabled={!showDisclosure}
        className={cn(
          'flex max-w-full min-w-0 items-center gap-2 rounded-lg px-1 py-1.5 text-left text-sm text-fg-muted',
          anyActive ? 'h-11' : 'min-h-11',
          anyActive ? 'w-full' : 'w-fit',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
        )}
        onClick={showDisclosure ? () => toggleWithFlip(!expanded) : undefined}
        aria-expanded={showDisclosure ? expanded : undefined}
      >
        <Sparkles className={cn('size-4 shrink-0', anyActive && 'assistant-activity-busy')} aria-hidden />
        <div className="min-w-0 flex-1 overflow-hidden">
          <span className={cn('flex w-full min-w-0 items-center', anyActive ? 'h-6' : 'min-h-6')}>
            {headerMain}
          </span>
        </div>
        <span className="flex shrink-0 items-start justify-end">{headerDurationRight}</span>
        {showDisclosure ? <ChevronDown
          className={cn('size-4 shrink-0 text-fg-muted transition-transform motion-reduce:transition-none', expanded && 'rotate-180')}
          aria-hidden
        /> : null}
      </button> : null}
      {surfaces}
      {expanded || hasOpened ? (
        <ChatHeightMotion open={expanded} className="assistant-activity-disclosure">
          <div className="min-h-0">
            <div ref={processRef} className="assistant-activity-flow mt-1 max-h-[min(32rem,50dvh)] w-full min-w-0 overflow-x-hidden overflow-y-auto pb-1 pl-1 pr-2 [scrollbar-gutter:stable]" data-assistant-activity-flow
              onFocusCapture={() => setExpansion({ active: anyActive, value: true })}>
              {recentStart > 0 ? <button type="button" className="mb-3 text-xs text-fg-muted hover:text-fg"
                onClick={() => setShowEarlier(true)}>{chatLabels.activityEarlier}</button> : null}
              <AssistantStepsTimeline
                blocks={timelineItems}
                toolLabels={toolLabels}
                stepLabels={timelineLabels}
                cardLabels={cardLabels}
                conversationId={conversationId}
                animateNew={anyActive && expanded && !showEarlier}
                runActive={anyActive}
                showThinking={showThinking}
              />
            </div>
          </div>
        </ChatHeightMotion>
      ) : null}
    </div>
  );
}

export function AssistantStepsTimeline({
  blocks,
  toolLabels,
  stepLabels,
  cardLabels,
  className,
  conversationId,
  animateNew = false,
  runActive,
  showThinking = false,
}: {
  showThinking?: boolean;
  animateNew?: boolean;
  runActive?: boolean;
  blocks: AssistantWorkLogItem[];
  toolLabels: { input: string; output: string; noOutput: string };
  stepLabels: {
    thoughts: string;
    thoughtsStreaming: string;
    searchedWeb: string;
    searchedMemory: string;
    searchedCode: string;
    searched: string;
    readFile: string;
    stepDetails: string;
    runCommand: string;
    listDirectory: string;
    writeFile: string;
    editFile: string;
    openUrl: string;
    fetchUrl: string;
    unknownTool: string;
    rawThinking: string;
    toolError: string;
    toolActivity: ToolExecutionLabels;
    runningActions: StepsClusterIngLabels;
    memoryActivity: MemoryActivityLabels;
  };
  cardLabels: ToolCardLabels;
  className?: string;
  conversationId?: string | null;
}) {
  const initialKeys = useRef(new Set(blocks.map(activityItemKey)));
  const showRawToolData = useUiPreferencesStore(state => state.showRawToolData);
  const language = useLocaleStore(state => state.language);
  const allToolsInTimeline = useMemo(
    () => blocks.filter((b): b is ToolUseContent => b.type === 'tool_use'),
    [blocks],
  );
  const selfHealedIds = useMemo(
    () => (showRawToolData ? new Set<string>() : findSelfHealedRetryIds(allToolsInTimeline)),
    [allToolsInTimeline, showRawToolData],
  );

  if (blocks.length === 0) return null;

  const groups = showRawToolData
    ? blocks.map(item => ({ type: 'item' as const, item }))
    : groupAssistantActivity(blocks);

  return (
    <div
      className={cn('min-w-0 overflow-x-hidden', className)}
    >
      <div className="min-w-0 space-y-2.5 pl-1">
        {groups.map((group, i) => {
          const first = group.type === 'tools' ? group.tools[0] : group.item;
          const key = activityItemKey(first, i);
          const renderTool = (block: ToolUseContent) => (
            <StepRow key={block.id} block={block} toolLabels={toolLabels} stepLabels={stepLabels}
              cardLabels={cardLabels} conversationId={conversationId} runActive={runActive}
              selfHealed={selfHealedIds.has(block.id)} />
          );
          return (
            <div key={key} className={cn(animateNew && !initialKeys.current.has(key) && first.type !== 'text' && 'assistant-activity-enter')}>
              {group.type === 'tools' ? (
                <ToolActivityGroup tools={group.tools} runActive={runActive} labels={stepLabels}
                  language={language} renderTool={renderTool} selfHealedIds={selfHealedIds} />
              ) : (
                group.item.type === 'thinking' && showThinking && !showRawToolData ? (
                  <ThinkingSummaryBlock
                    text={group.item.text}
                    streaming={Boolean(runActive && group.item.streaming)}
                    language={language}
                  />
                ) : <StepRow block={group.item} toolLabels={toolLabels} stepLabels={stepLabels}
                  cardLabels={cardLabels} conversationId={conversationId} runActive={runActive} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ThinkingSummaryBlock({
  text,
  streaming,
  language,
}: {
  text: string;
  streaming: boolean;
  language: StoredLanguage;
}) {
  const [showFull, setShowFull] = useState(false);
  const summary = useMemo(() => summarizeThinkingForHuman(text), [text]);
  const zh = language === 'zh';

  if (!summary.isLong || showFull) {
    return (
      <div data-assistant-thinking className="space-y-1 text-sm leading-relaxed text-fg-muted">
        <MarkdownView content={text} compact streaming={streaming} />
        {summary.isLong ? (
          <button
            type="button"
            className="text-xs font-medium text-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={() => setShowFull(false)}
          >
            {zh ? '收起思考' : 'Collapse thoughts'}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div data-assistant-thinking data-thinking-summarized className="space-y-1.5 text-[13px] leading-relaxed text-fg-muted">
      {streaming ? (
        <p className="text-fg-muted [overflow-wrap:anywhere]">{summary.liveFocus}</p>
      ) : (
        <>
          {summary.headline ? <p className="font-medium text-fg-muted [overflow-wrap:anywhere]">{summary.headline}</p> : null}
          {summary.points.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg-subtle">
              {summary.points.map((point, idx) => (
                <li key={idx} className="[overflow-wrap:anywhere]">{point}</li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      <button
        type="button"
        className="text-xs font-medium text-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        onClick={() => setShowFull(true)}
      >
        {zh ? '展开完整思考' : 'Show full thoughts'}
      </button>
    </div>
  );
}

function ToolActivityGroup({ tools, runActive, labels, language, renderTool, selfHealedIds }: {
  tools: ToolUseContent[];
  runActive?: boolean;
  labels: Parameters<typeof AssistantStepsTimeline>[0]['stepLabels'];
  language: StoredLanguage;
  renderTool: (tool: ToolUseContent) => ReactNode;
  selfHealedIds?: ReadonlySet<string>;
}) {
  const running = runActive && tools.some(tool => tool.status === 'running' || tool.activity?.status === 'running');
  const chat = messages(language).chat;
  const activeTool = running ? [...tools].reverse().find(tool => tool.status === 'running' || tool.activity?.status === 'running') : undefined;
  const remainingTools = tools.filter(tool => tool !== activeTool);
  if (tools.length === 1) return renderTool(tools[0]);
  // Muse Layer-2 principle: avoid Russian-doll accordions that repeat the parent summary.
  // Render short sequences flat; only fold long batches (>= 5) while keeping unresolved failures surfaced.
  if (remainingTools.length <= 4) {
    return (
      <div data-activity-group className="min-w-0 space-y-2">
        {activeTool ? renderTool(activeTool) : null}
        {remainingTools.map(renderTool)}
      </div>
    );
  }
  const failedTools = remainingTools.filter(tool => isPublicToolFailure(tool) && !selfHealedIds?.has(tool.id));
  const okTools = remainingTools.filter(tool => !isPublicToolFailure(tool) || selfHealedIds?.has(tool.id));
  const leadTools = okTools.slice(0, 2);
  const foldedTools = okTools.slice(2);
  const expandLabel = chat.activityExpandMore
    ? chat.activityExpandMore.replace('{{count}}', String(foldedTools.length))
    : summarizeToolActivity(foldedTools, tool => getPublicToolExecutionTitle(tool,
      runActive && (tool.status === 'running' || tool.activity?.status === 'running') ? 'running' : 'completed',
      labels.toolActivity, labels, labels.runningActions), {
      repeated: chat.activityRepeated, more: chat.activityMore, failed: chat.activityFailed,
      separator: language === 'zh' ? '、' : ', ',
    });
  return (
    <div data-activity-group className="min-w-0 space-y-2">
      {activeTool ? renderTool(activeTool) : null}
      {leadTools.map(renderTool)}
      {failedTools.map(renderTool)}
      {foldedTools.length > 0 ? (
        <details className="min-w-0 text-[13px] text-fg-muted">
          <summary className="cursor-pointer rounded-md py-1 text-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <span>{expandLabel}</span>
          </summary>
          <div className="mt-2 min-w-0 space-y-2 border-l border-edge-subtle pl-3">
            {foldedTools.map(renderTool)}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function ToolUseWidgetSlot({
  toolName,
  toolResult,
}: {
  toolName: string;
  toolResult: unknown;
}) {
  const uiExtensions = useUiExtensions();
  const widgetMatch = useChatWidgetMatch(toolName);

  if (!widgetMatch || uiExtensions.length === 0) return null;

  const extensionInfo = uiExtensions.find((ext) => ext.id === widgetMatch.extensionId);

  return (
    <ExtensionChatWidget
      extensionId={widgetMatch.extensionId}
      extensionName={extensionInfo?.name ?? widgetMatch.extensionId}
      widgetId={widgetMatch.id}
      entrypoint={widgetMatch.entrypoint}
      title={widgetMatch.title}
      toolResult={toolResult}
      maxHeight={widgetMatch.maxHeight ?? 400}
      interactive={widgetMatch.interactive ?? false}
      permissions={extensionInfo?.ui?.permissions}
    />
  );
}

const KINDS_WITH_CARD: ReadonlySet<ActionKind> = new Set([
  'readFile',
  'editFile',
  'writeFile',
  'runCommand',
  'fetchUrl',
]);

const FAILURE_SUMMARY_MAX = 240;

function compactFailureSummary(value: string): string {
  const line = value
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean) ?? '';
  if (line.length <= FAILURE_SUMMARY_MAX) return line;
  return `${line.slice(0, FAILURE_SUMMARY_MAX)}…`;
}

function toolFailureSummary(
  block: ToolUseContent,
  fallback: string,
  cardLabels: ToolCardLabels,
): string {
  const parsed = parseToolResult(block.result);
  const liveDetails = block.details && typeof block.details === 'object' && !Array.isArray(block.details)
    ? block.details as Record<string, unknown>
    : null;
  const details = liveDetails ?? parsed.details;
  if (details?.timedOut === true) return cardLabels.timedOut;
  if (typeof details?.exitCode === 'number' && details.exitCode !== 0) {
    return cardLabels.exitCodeNonZero.replace(/\{\{code\}\}/g, String(details.exitCode));
  }
  for (const key of ['errorMessage', 'error', 'message', 'reason'] as const) {
    const value = details?.[key];
    if (typeof value === 'string' && value.trim()) return compactFailureSummary(value);
  }
  return compactFailureSummary(parsed.text) || fallback;
}

function extractPlanMilestone(input: unknown, zh: boolean): string | null {
  let obj: Record<string, unknown> | null = null;
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    obj = input as Record<string, unknown>;
  }
  if (!obj) return null;
  const rawItems = Array.isArray(obj.plan) ? obj.plan : Array.isArray(obj.items) ? obj.items : null;
  if (rawItems && rawItems.length > 0) {
    const items = rawItems.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
    const total = items.length;
    const completed = items.filter((item) => item.status === 'completed').length;
    const activeIndex = items.findIndex((item) => item.status === 'in_progress');
    const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
    const activeTitle = typeof activeItem?.step === 'string'
      ? activeItem.step.trim()
      : typeof activeItem?.title === 'string'
        ? activeItem.title.trim()
        : '';
    if (activeTitle) {
      const prefix = zh ? `第 ${activeIndex + 1}/${total} 步` : `Step ${activeIndex + 1}/${total}`;
      return `${prefix} · ${activeTitle}`;
    }
    if (completed === total && total > 0) {
      return zh ? `已完成全部 ${total} 步` : `Completed all ${total} steps`;
    }
    if (total > 0) {
      return zh ? `进度 ${completed}/${total}` : `${completed}/${total} complete`;
    }
  }
  const explanation = typeof obj.explanation === 'string' ? obj.explanation.trim() : '';
  return explanation ? explanation.slice(0, 80) : null;
}

function useStepData(snapshotBlock: AssistantWorkLogItem, conversationId: string | null | undefined, runActive: boolean) {
  const currentPart = useChatContentPart(conversationId, knownPartRenderKey(snapshotBlock));
  const rawBlock = currentPart?.type === snapshotBlock.type ? currentPart : snapshotBlock;
  const toolCallId = rawBlock.type === 'tool_use' ? (rawBlock.toolCallId || rawBlock.id) : undefined;
  const isToolStreaming = rawBlock.type === 'tool_use'
    && runActive
    && (rawBlock.status === 'running' || rawBlock.activity?.status === 'running');
  const hasInlineToolData = rawBlock.type === 'tool_use'
    && (rawBlock.result !== undefined || rawBlock.details !== undefined);

  useEffect(() => {
    if (rawBlock.type !== 'tool_use' || isToolStreaming || !conversationId || !toolCallId) return;
    if (rawBlock.result === undefined && rawBlock.details === undefined) return;
    seedToolCallDetailCache(conversationId, {
      toolCallId,
      name: rawBlock.name,
      ...(typeof rawBlock.result === 'string'
        ? { result: rawBlock.result }
        : rawBlock.result !== undefined
          ? { result: JSON.stringify(rawBlock.result) }
          : {}),
      ...(rawBlock.details !== undefined ? { details: rawBlock.details } : {}),
      isError: rawBlock.status === 'error',
    });
  }, [rawBlock, conversationId, isToolStreaming, toolCallId]);

  return { rawBlock, toolCallId, isToolStreaming, hasInlineToolData };
}

// Widget-only rows never open detail panels, request raw output or subscribe to the tool console.
function ToolSurface({ block, conversationId, active, widgets }: {
  block: ToolUseContent;
  conversationId?: string | null;
  active: boolean;
  widgets: boolean;
}) {
  const { rawBlock, toolCallId, isToolStreaming, hasInlineToolData } = useStepData(block, conversationId, active);
  if (!widgets || isToolStreaming || rawBlock.type !== 'tool_use'
    || rawBlock.status === 'error' || rawBlock.activity?.status === 'failed') return null;
  const result = !hasInlineToolData && conversationId && toolCallId
    ? getCachedToolCallDetail(conversationId, toolCallId)?.result : rawBlock.result;
  return <ToolUseWidgetSlot toolName={rawBlock.name} toolResult={result} />;
}

function StepRow({
  block: snapshotBlock,
  toolLabels,
  stepLabels,
  cardLabels,
  conversationId,
  runActive = true,
  selfHealed = false,
}: {
  runActive?: boolean;
  selfHealed?: boolean;
  block: AssistantWorkLogItem;
  toolLabels: { input: string; output: string; noOutput: string };
  stepLabels: {
    thoughts: string;
    thoughtsStreaming: string;
    searchedWeb: string;
    searchedMemory: string;
    searchedCode: string;
    searched: string;
    readFile: string;
    stepDetails: string;
    runCommand: string;
    listDirectory: string;
    writeFile: string;
    editFile: string;
    openUrl: string;
    fetchUrl: string;
    unknownTool: string;
    rawThinking: string;
    toolError: string;
    toolActivity: ToolExecutionLabels;
    runningActions: StepsClusterIngLabels;
    memoryActivity: MemoryActivityLabels;
  };
  cardLabels: ToolCardLabels;
  conversationId?: string | null;
}) {
  const { rawBlock, toolCallId, isToolStreaming, hasInlineToolData } = useStepData(snapshotBlock, conversationId, runActive);
  const showRawToolData = useUiPreferencesStore((s) => s.showRawToolData);
  const outputLanguage = useLocaleStore(state => state.language);

  const [cardDetailsOpen, setCardDetailsOpen] = useState(false);
  const [rawDetailsOpen, setRawDetailsOpen] = useState(false);
  const detailsOpen = cardDetailsOpen || rawDetailsOpen;
  const [liveOutput, setLiveOutput] = useState<{ text: string; truncated: boolean } | null>(null);
  const [lazyDetail, setLazyDetail] = useState<ToolCallDetail | null>(() => (
    conversationId && toolCallId ? getCachedToolCallDetail(conversationId, toolCallId) ?? null : null
  ));
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const searchDetailsWrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const wrapper = searchDetailsWrapperRef.current;
    if (!wrapper) return;
    const onCaptureToggle = (event: Event) => {
      if (event.target instanceof HTMLDetailsElement) {
        setCardDetailsOpen(event.target.open);
      }
    };
    wrapper.addEventListener('toggle', onCaptureToggle, true);
    return () => wrapper.removeEventListener('toggle', onCaptureToggle, true);
  }, [rawBlock.type, isToolStreaming]);

  useEffect(() => {
    if (!detailsOpen || !isToolStreaming || !conversationId || !toolCallId) {
      return;
    }
    const runId =
      useChatSessionStore.getState().sessions[conversationId]?.streamingMsg?.turnId
      ?? readPendingAgentRunId(conversationId);
    if (!runId) return;

    let active = true;
    const unsubscribe = subscribeRealtimeTopic(`tool-output:${runId}:${toolCallId}`, {
      onEvent: (message) => {
        if (!active || message.event !== 'tool_output_frame') return;
        const frame = parseToolOutputStreamFrame(message.data);
        if (!frame) return;
        if (frame.kind === 'replace') {
          setLiveOutput({ text: frame.text, truncated: frame.truncated });
        } else {
          setLiveOutput((prev) => ({
            text: (prev?.text ?? '') + frame.text,
            truncated: frame.truncated || Boolean(prev?.truncated),
          }));
        }
      },
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [detailsOpen, isToolStreaming, conversationId, toolCallId]);

  useEffect(() => {
    if (!detailsOpen || isToolStreaming || hasInlineToolData || !conversationId || !toolCallId) {
      return;
    }
    const cached = getCachedToolCallDetail(conversationId, toolCallId);
    if (cached) {
      setLazyDetail(cached);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    let settled = false;
    setDetailLoading(true);
    setDetailError(null);
    new SessionManager()
      .loadToolCallDetail(conversationId, toolCallId, controller.signal)
      .then((detail) => {
        settled = true;
        if (controller.signal.aborted) return;
        setLazyDetail(detail);
        setDetailLoading(false);
      })
      .catch((error: unknown) => {
        settled = true;
        if (controller.signal.aborted) return;
        setDetailError(error instanceof Error ? error.message : 'Failed to load tool details');
        setDetailLoading(false);
      });
    return () => {
      controller.abort();
      if (!settled) {
        setDetailLoading(false);
      }
    };
  }, [detailsOpen, isToolStreaming, hasInlineToolData, conversationId, toolCallId, retryNonce]);

  const block = useMemo<AssistantWorkLogItem>(() => {
    if (rawBlock.type !== 'tool_use') return rawBlock;
    if (isToolStreaming && liveOutput) {
      const baseDetails = rawBlock.details && typeof rawBlock.details === 'object' && !Array.isArray(rawBlock.details)
        ? (rawBlock.details as Record<string, unknown>)
        : {};
      return {
        ...rawBlock,
        details: {
          ...baseDetails,
          text: liveOutput.text,
          aggregatedOutput: liveOutput.text,
          truncated: liveOutput.truncated,
        },
      };
    }
    if (rawBlock.result === undefined && rawBlock.details === undefined && lazyDetail) {
      return {
        ...rawBlock,
        ...(lazyDetail.result !== undefined ? { result: lazyDetail.result } : {}),
        ...(lazyDetail.details !== undefined ? { details: lazyDetail.details } : {}),
      };
    }
    return rawBlock;
  }, [rawBlock, isToolStreaming, liveOutput, lazyDetail]);

  const toolResultText = useMemo(() => {
    if (block.type !== 'tool_use') {
      return '';
    }
    if (block.status === 'running') {
      return '';
    }
    const r = block.result;
    if (r == null) {
      return '';
    }
    if (typeof r === 'string') {
      return r.trim();
    }
    try {
      return JSON.stringify(r, null, 2);
    } catch {
      return String(r);
    }
  }, [block]);

  if (block.type === 'text') {
    const text = block.text.trim();
    if (!text) return null;
    return (
      <div className="min-w-0 text-sm leading-relaxed text-fg-muted">
        <MarkdownView content={text} compact streaming={block.presentation === 'pending'} />
      </div>
    );
  }

  if (block.type === 'thinking') {
    const streaming = Boolean(block.streaming);
    const text = block.text?.trim() ?? '';
    if (!showRawToolData || !text) return null;

    return (
      <div className="min-w-0">
        <div className="min-w-0 space-y-1">
          <span className="inline-flex max-w-full min-w-0 break-words text-[13px] text-fg-muted [overflow-wrap:anywhere]">
            {streaming ? stepLabels.thoughtsStreaming : stepLabels.thoughts}
          </span>
          {showRawToolData && text ? (
            <details className="group min-w-0 text-xs">
              <summary className="cursor-pointer select-none text-fg-subtle underline-offset-2 hover:text-fg-muted">
                {stepLabels.rawThinking}
              </summary>
              <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-muted [overflow-wrap:anywhere]">
                {text}
              </p>
            </details>
          ) : streaming ? (
            <p className="text-xs text-fg-muted">…</p>
          ) : null}
        </div>
      </div>
    );
  }



  const isStreaming = runActive && (block.status === 'running' || block.activity?.status === 'running');
  const isError = isPublicToolFailure(block);
  const failureSummary = isError
    ? toolFailureSummary(block, stepLabels.toolError, cardLabels)
    : '';
  const resultText = toolResultText;
  const retainedOutput = block.name === 'codemode' ? codemodeOutputPath(resultText ?? '') : undefined;
  const liveOutputText = isStreaming && block.details && typeof block.details === 'object'
    && !Array.isArray(block.details) && typeof (block.details as { text?: unknown }).text === 'string'
    ? (block.details as { text: string }).text
    : '';

  let outputPreview = resultText ?? '';
  if (outputPreview) {
    try {
      outputPreview = JSON.stringify(JSON.parse(outputPreview), null, 2);
    } catch {
      /* keep */
    }
  }

  const kind = classifyTool(block.name, block.activity);
  const hasCard = KINDS_WITH_CARD.has(kind);
  const memoryActivity = kind === 'memorySearch'
    ? buildMemoryActivityView(block, stepLabels.memoryActivity)
    : null;

  const friendlyLabels = {
    searchedWeb: stepLabels.searchedWeb,
    searchedMemory: stepLabels.searchedMemory,
    searchedCode: stepLabels.searchedCode,
    searched: stepLabels.searched,
    readFile: stepLabels.readFile,
    runCommand: stepLabels.runCommand,
    listDirectory: stepLabels.listDirectory,
    writeFile: stepLabels.writeFile,
    editFile: stepLabels.editFile,
    openUrl: stepLabels.openUrl,
    fetchUrl: stepLabels.fetchUrl,
    unknownTool: stepLabels.unknownTool,
  };

  const operationTitle = getPublicToolExecutionTitle(block, isStreaming || isError ? 'running' : 'completed',
    stepLabels.toolActivity, friendlyLabels, stepLabels.runningActions);
  const isPlanStep = block.name.trim().toLowerCase().replace(/-/g, '_').endsWith('update_plan');
  const planMilestone = isPlanStep ? extractPlanMilestone(block.input, outputLanguage === 'zh') : null;
  const calmSelfHealed = isError && selfHealed && !showRawToolData;
  const title = isError && !calmSelfHealed
    ? (kind === 'other' && !hasSpecificToolExecutionTitle(block.name) ? stepLabels.toolError
      : stepLabels.toolActivity.stepFailed.replace('{{operation}}', operationTitle.replace(/^正在|[.…]+$/g, '')))
    : memoryActivity?.title ?? operationTitle;
  const Icon = calmSelfHealed ? RotateCcw
    : isError ? TriangleAlert
      : isPlanStep ? ListChecks
        : kind.includes('Search') || kind === 'search' ? Search
          : kind === 'readFile' ? BookOpen : kind === 'editFile' || kind === 'writeFile' ? FilePenLine
            : kind === 'fetchUrl' || kind === 'openUrl' ? Globe : Circle;

  const detailLine = memoryActivity ? '' : getKeyDetailLine(block.input);
  const publicTarget = planMilestone || (memoryActivity ? '' : getPublicToolTarget(block));
  const inlineMeta = calmSelfHealed
    ? (outputLanguage === 'zh' ? '已自动重试并成功' : 'Retried and succeeded')
    : (memoryActivity ? null : getPublicToolInlineMeta(block, cardLabels));
  const publicFailureHint = isError && !calmSelfHealed
    ? getPublicToolFailureHint(block, outputLanguage === 'zh' ? 'zh' : 'en', cardLabels)
    : null;

  const paramsJson = block.input !== undefined ? formatParamsJson(block.input) : '';

  const card = hasCard
    ? kind === 'readFile'
      ? <ReadFileCard block={block} labels={cardLabels} />
      : kind === 'editFile'
        ? <EditFileCard block={block} labels={cardLabels} />
        : kind === 'writeFile'
          ? <WriteFileCard block={block} labels={cardLabels} />
          : kind === 'runCommand'
            ? <CommandCard block={block} labels={cardLabels} />
            : kind === 'fetchUrl'
              ? <FetchUrlCard block={block} labels={cardLabels} />
              : null
    : null;

  // Raw payloads are a developer inspection surface, never a user-facing fallback renderer.
  const showRawDetails = !isStreaming && showRawToolData;

  return (
    <div className={block.parentToolCallId ? 'ml-4 min-w-0 border-l border-edge pl-3' : 'min-w-0'}>
      <div className="min-w-0 space-y-1.5">
        <div
          className={cn('flex min-w-0 items-start gap-2', calmSelfHealed && 'opacity-75')}
          data-activity-status={calmSelfHealed ? 'recovered' : isError ? 'failed' : isStreaming ? 'running' : 'completed'}
        >
          <Icon className={cn('mt-0.5 size-4 shrink-0', isError && !calmSelfHealed ? 'text-danger' : 'text-fg-subtle', isStreaming && 'assistant-activity-busy')} aria-hidden />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="inline-flex max-w-full min-w-0 break-words text-[13px] text-fg-muted [overflow-wrap:anywhere]">
              {title}
            </span>
            {publicTarget ? (
              <span
                data-step-target
                className="max-w-full min-w-0 truncate rounded bg-surface-hover/65 px-1.5 py-0.5 text-xs text-fg-subtle dark:bg-surface-hover/35"
                title={publicTarget}
              >
                {publicTarget}
              </span>
            ) : null}
            {inlineMeta ? (
              <span className="shrink-0 tabular-nums text-xs text-fg-subtle">
                {inlineMeta}
              </span>
            ) : null}
          </div>
        </div>
        {card ? (
          <details className="min-w-0 text-xs text-fg-muted" onToggle={(e) => setCardDetailsOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer hover:text-fg">{stepLabels.stepDetails}</summary>
            {detailLoading ? (
              <div className="mt-2"><Skeleton className="h-16 w-full" /></div>
            ) : detailError ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-edge px-2.5 py-2 text-xs text-fg-muted">
                <span className="truncate">{detailError}</span>
                <button
                  type="button"
                  className="shrink-0 font-medium text-accent-fg hover:underline"
                  onClick={() => setRetryNonce((n) => n + 1)}
                >
                  {outputLanguage === 'zh' ? '重试' : 'Retry'}
                </button>
              </div>
            ) : (
              card
            )}
          </details>
        ) : null}
        {kind === 'webSearch' && !isStreaming ? (
          <div ref={searchDetailsWrapperRef} className="min-w-0">
            <SearchDetailsCard
              block={block}
              summary={stepLabels.stepDetails}
              labels={messages(outputLanguage).chat.searchDetails}
              developer={showRawToolData}
              language={outputLanguage}
            />
            {cardDetailsOpen && detailLoading ? <div className="mt-2"><Skeleton className="h-16 w-full" /></div> : null}
            {cardDetailsOpen && detailError ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-edge px-2.5 py-2 text-xs text-fg-muted">
                <span className="truncate">{detailError}</span>
                <button
                  type="button"
                  className="shrink-0 font-medium text-accent-fg hover:underline"
                  onClick={() => setRetryNonce((n) => n + 1)}
                >
                  {outputLanguage === 'zh' ? '重试' : 'Retry'}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        {memoryActivity ? (
          <div className="space-y-1 text-xs text-fg-muted">
            <p>{memoryActivity.purpose}</p>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              <Link className="font-medium text-accent-fg hover:underline" to="/user-model">
                {stepLabels.memoryActivity.manage}
              </Link>
              <Link className="font-medium text-accent-fg hover:underline" to="/user-model">
                {stepLabels.memoryActivity.privacy}
              </Link>
            </div>
            <details>
              <summary className="cursor-pointer select-none text-fg-subtle hover:text-fg-muted">
                {stepLabels.memoryActivity.why}
              </summary>
              <div className="mt-1.5 rounded-md bg-surface-hover/60 px-2 py-1.5 dark:bg-surface-hover/35">
                <p>{stepLabels.memoryActivity.explanation}</p>
              </div>
            </details>
          </div>
        ) : null}
        {publicFailureHint && !showRawToolData ? (
          <p data-step-failure-hint className="pl-6 text-xs leading-relaxed text-danger/90">
            {publicFailureHint}
          </p>
        ) : null}
        {failureSummary && showRawToolData ? (
          <p className="pl-6 text-xs leading-relaxed text-fg-subtle">
            {failureSummary}
          </p>
        ) : null}
        {showRawToolData && !hasCard && detailLine && detailLine !== publicTarget ? (
          <p className="min-w-0 break-words text-xs text-fg-muted [overflow-wrap:anywhere]">
            {detailLine}
          </p>
        ) : null}
        {showRawToolData && liveOutputText ? (
          <pre className="max-h-48 min-w-0 overflow-y-auto overflow-x-hidden rounded-md bg-surface-hover/60 p-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-fg-muted [overflow-wrap:anywhere] dark:bg-surface-hover/35">
            {liveOutputText}
          </pre>
        ) : null}
        {retainedOutput ? <CodemodeOutputLink path={retainedOutput} conversationId={conversationId}
          label={outputLanguage === 'zh' ? '查看完整输出' : 'View full output'} /> : null}
        {showRawDetails ? (
          <details className="group min-w-0 text-xs" onToggle={(e) => setRawDetailsOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer select-none text-fg-subtle underline-offset-2 hover:text-fg-muted group-open:text-fg-muted">
              {hasCard ? cardLabels.rawDetails : stepLabels.stepDetails}
            </summary>
            {detailLoading ? (
              <div className="mt-2"><Skeleton className="h-16 w-full" /></div>
            ) : detailError ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-edge px-2.5 py-2 text-xs text-fg-muted">
                <span className="truncate">{detailError}</span>
                <button
                  type="button"
                  className="shrink-0 font-medium text-accent-fg hover:underline"
                  onClick={() => setRetryNonce((n) => n + 1)}
                >
                  {outputLanguage === 'zh' ? '重试' : 'Retry'}
                </button>
              </div>
            ) : (
              <div className="mt-2 max-h-48 w-full min-w-0 max-w-full overflow-y-auto overflow-x-hidden rounded-md bg-surface-hover/60 p-2 font-mono dark:bg-surface-hover/35">
                {paramsJson ? (
                  <div className="mb-2 min-w-0">
                    <div className="mb-0.5 text-[10px] uppercase tracking-wide text-fg-disabled">{toolLabels.input}</div>
                    <pre className="whitespace-pre-wrap break-words text-fg-muted [overflow-wrap:anywhere]">{paramsJson}</pre>
                  </div>
                ) : null}
                <div className="min-w-0">
                  <div className="mb-0.5 text-[10px] uppercase tracking-wide text-fg-disabled">{toolLabels.output}</div>
                  <pre className="whitespace-pre-wrap break-words text-fg-muted [overflow-wrap:anywhere]">
                    {outputPreview || toolLabels.noOutput}
                  </pre>
                </div>
              </div>
            )}
          </details>
        ) : null}
      </div>
    </div>
  );
}
