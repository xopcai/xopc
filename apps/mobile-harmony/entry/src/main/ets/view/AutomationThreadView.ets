import { chatPresentationRows } from '../common/chatPresentation';
import { formatChatTimeSeparator } from '../common/chatTime';
import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { XOPC_ICON_HEADER, XOPC_PAGE_PADDING_X, XOPC_RADIUS_COMPOSER, xopcBackIcon, xopcCloseIcon } from '../common/designTokens';
import { xopcConfirmDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { XOPC_MOTION_MICRO_MS, xopcClickEffect, xopcMotionDuration, xopcStandardCurve } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import {
  automationCronLabel,
  automationFrequencyCategory,
  automationIsRunning,
  automationNeedsAttention,
  buildAutomationTimeline,
  formatAutomationTimestamp,
  isAutomationConfigForbiddenError,
  isAutomationRunActive,
  isAutomationRunProblem,
  isCompletedOneTimeAutomation,
  isValidAutomationCron,
  sanitizeAutomationPreview,
  XopcAutomationTimelineEntry,
} from '../common/workspaceProtocol';
import { XopcChatRow } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { XopcAutomationRun, XopcAutomationRunEvent, XopcWorkspaceItem } from '../model/workspace';
import { XopcAutomationThreadSnapshot, XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { copyChatMessage } from '../service/chatMessageActions';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcHttpError } from '../service/transport';
import { XopcChatViewModel } from '../viewmodel/chatViewModel';
import { XopcChatComposerSendButton, XopcChatComposerStopButton } from './ChatComposerShared';
import { XopcChatMessageContent } from './ChatMessageContent';
import { XopcMarkdownView } from './MarkdownView';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcErrorState,
  XopcInlineBanner,
  XopcListSkeleton,
} from './MobileComponents';

@ComponentV2
export struct XopcAutomationThreadView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param automationId: string = '';
  @Param initialRunId: string = '';
  @Param openControlSheetOnAppear: boolean = false;
  @Param activePage: boolean = true;
  @Event onExit: () => void = (): void => {};
  @Event onChanged: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  @Local resolvedAutomationId: string = '';
  @Local item: XopcWorkspaceItem | undefined = undefined;
  @Local runs: XopcAutomationRun[] = [];
  @Local loading: boolean = true;
  @Local busy: boolean = false;
  @Local error: string = '';
  @Local readOnly: boolean = false;
  @Local conversationId: string = '';
  @Local chat: XopcChatViewModel = new XopcChatViewModel();
  @Local draft: string = '';
  @Local controlSheetOpen: boolean = false;
  @Local editingRule: boolean = false;
  @Local editTitle: string = '';
  @Local editBody: string = '';
  @Local editCron: string = '';
  @Local editTimeZone: string = '';
  @Local instructionExpanded: boolean = false;
  @Local expandedRunId: string = '';
  @Local runEventsMap: Map<string, XopcAutomationRunEvent[]> = new Map<string, XopcAutomationRunEvent[]>();
  @Local runEventsErrorMap: Map<string, string> = new Map<string, string>();
  @Local runEventsRevision: number = 0;
  @Local loadingEventsRunId: string = '';
  @Local atBottom: boolean = true;
  @Local timelineRevealed: boolean = false;

  private repository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private scroller: Scroller = new Scroller();
  private pollTimer: number = -1;
  private scrollTimer: number = -1;
  private generation: number = 0;
  private wasChatBusy: boolean = false;
  private refreshingRuns: boolean = false;
  private pendingExitAfterDelete: boolean = false;
  private bootstrapped: boolean = false;
  private disposed: boolean = false;

  @Computed get presentationChatRows(): XopcChatRow[] {
    return chatPresentationRows(this.chat.rows, this.chat.liveRow, this.chat.runId);
  }

  @Computed get bannerError(): string {
    return this.error || this.chat.error;
  }

  @Computed get timelineItems(): XopcAutomationTimelineEntry[] {
    return buildAutomationTimeline(this.runs, this.presentationChatRows);
  }

  aboutToAppear(): void {
    this.disposed = false;
    this.bootstrapped = true;
    this.seedFromCache();
    void this.bootstrap();
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.generation++;
    this.stopPollTimer();
    this.clearScrollTimer();
    this.chat.dispose();
  }

  @Monitor('automationId', 'initialRunId')
  onTargetParamsChange(): void {
    if (!this.bootstrapped || this.disposed) return;
    this.resetForTargetChange();
    this.seedFromCache();
    void this.bootstrap();
  }

  private seedFromCache(): void {
    const targetId = this.automationId.trim();
    if (!targetId) return;
    const cached = this.repository.cachedAutomationThread(targetId);
    const listItem = this.repository.cachedList('automations')?.items
      .find((entry: XopcWorkspaceItem): boolean => entry.id === targetId);
    const seededItem = cached?.item ?? listItem;
    if (seededItem) {
      this.resolvedAutomationId = targetId;
      this.item = seededItem;
      this.syncEditFields(seededItem);
    }
    if (cached && cached.runsLoaded && (cached.conversationId || cached.readOnly)) {
      this.resolvedAutomationId = targetId;
      this.runs = cached.runs;
      this.conversationId = cached.conversationId;
      this.readOnly = cached.readOnly;
      this.loading = false;
      this.timelineRevealed = cached.runs.length <= 1;
      if (cached.conversationId && !cached.readOnly) {
        this.chat.start(cached.conversationId, undefined, this.activePage);
      }
      if (!this.timelineRevealed) {
        this.scrollToBottomAndReveal();
      }
    }
  }

  private persistCache(targetId: string): void {
    if (!targetId) return;
    const snapshot: XopcAutomationThreadSnapshot = {
      item: this.item,
      runs: this.runs,
      runsLoaded: true,
      conversationId: this.conversationId,
      readOnly: this.readOnly,
    };
    this.repository.writeAutomationThreadCache(targetId, snapshot);
  }

  private resetForTargetChange(): void {
    this.generation++;
    this.stopPollTimer();
    this.clearScrollTimer();
    this.chat.dispose();
    this.chat = new XopcChatViewModel();
    this.resolvedAutomationId = '';
    this.item = undefined;
    this.runs = [];
    this.loading = true;
    this.busy = false;
    this.error = '';
    this.readOnly = false;
    this.conversationId = '';
    this.draft = '';
    this.controlSheetOpen = false;
    this.editingRule = false;
    this.expandedRunId = '';
    this.runEventsMap = new Map<string, XopcAutomationRunEvent[]>();
    this.runEventsErrorMap = new Map<string, string>();
    this.runEventsRevision++;
    this.loadingEventsRunId = '';
    this.wasChatBusy = false;
    this.pendingExitAfterDelete = false;
    this.atBottom = true;
    this.timelineRevealed = false;
  }

  private hasActiveRun(): boolean {
    return this.runs.some((run: XopcAutomationRun): boolean => isAutomationRunActive(run.status))
      || automationIsRunning(this.item?.automation);
  }

  private stopPollTimer(): void {
    if (this.pollTimer >= 0) {
      clearInterval(this.pollTimer);
      this.pollTimer = -1;
    }
  }

  private clearScrollTimer(): void {
    if (this.scrollTimer >= 0) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = -1;
    }
  }

  private syncPollTimer(forceStart: boolean = false): void {
    const shouldPoll = !this.disposed && this.activePage && this.layout.foreground
      && !!this.resolvedAutomationId && (forceStart || this.hasActiveRun());
    if (!shouldPoll) {
      this.stopPollTimer();
      return;
    }
    if (this.pollTimer < 0) {
      this.pollTimer = setInterval((): void => {
        if (this.disposed || !this.activePage || !this.layout.foreground || !this.resolvedAutomationId) {
          this.stopPollTimer();
          return;
        }
        if (!this.hasActiveRun()) {
          this.stopPollTimer();
          return;
        }
        void this.refreshAutomationAndRuns(true);
      }, 4000);
    }
  }

  @Monitor('activePage')
  onActivePageChange(): void {
    if (!this.activePage) {
      this.chat.deactivate();
      this.stopPollTimer();
    } else {
      if (this.conversationId && !this.readOnly) {
        this.chat.activate();
      }
      if (this.resolvedAutomationId && !this.loading) {
        void this.refreshAutomationAndRuns(true);
      }
      this.syncPollTimer();
    }
  }

  @Monitor('layout.foreground')
  onForegroundChange(): void {
    if (this.layout.foreground && this.activePage) {
      if (this.conversationId && !this.readOnly) this.chat.resume();
      if (this.resolvedAutomationId) void this.refreshAutomationAndRuns(true);
      this.syncPollTimer();
    } else if (!this.layout.foreground) {
      this.chat.pause();
      this.stopPollTimer();
    }
  }

  @Monitor('chat.runId', 'chat.sending', 'chat.settledRunStatus')
  onChatActivityChange(): void {
    const busyNow = Boolean(this.chat.runId) || this.chat.sending;
    if (this.wasChatBusy && !busyNow && this.resolvedAutomationId && !this.disposed) {
      void this.refreshAutomationAndRuns(true);
      this.onChanged();
    }
    this.wasChatBusy = busyNow;
  }

  @Monitor('runs', 'chat.rows', 'chat.liveRow', 'chat.streaming', 'chat.loading')
  onTimelineContentChange(): void {
    if (this.disposed || this.loading) return;
    if (!this.timelineRevealed) {
      if (!this.chat.loading) {
        if (this.timelineItems.length <= 1) {
          this.timelineRevealed = true;
        } else {
          this.scrollToBottomAndReveal();
        }
      }
      return;
    }
    if (this.atBottom && this.activePage) {
      this.scrollToBottomSoon();
    }
  }

  private async resolveConfigurationConversation(targetId: string): Promise<string> {
    return this.repository.openAutomationConfiguration('', targetId, this.initialRunId.trim());
  }

  private async openConfigurationConversation(targetId: string, generation: number): Promise<void> {
    try {
      const convId = await this.resolveConfigurationConversation(targetId);
      if (generation !== this.generation || this.disposed) return;
      const changed = this.conversationId !== convId || this.readOnly;
      this.conversationId = convId;
      this.readOnly = false;
      if (changed) {
        this.chat.start(convId, undefined, this.activePage);
      }
    } catch (convError) {
      if (generation !== this.generation || this.disposed) return;
      const status = convError instanceof XopcHttpError ? convError.status : 0;
      const msg = (convError as Error).message ?? '';
      if (isAutomationConfigForbiddenError(status, msg)) {
        this.readOnly = true;
        this.conversationId = '';
      } else {
        this.readOnly = false;
        if (!this.conversationId) {
          this.error = msg || 'CONVERSATION_UNAVAILABLE';
        }
      }
    }
  }

  private async bootstrap(): Promise<void> {
    const generation = ++this.generation;
    const warmStart = !this.loading && (!!this.conversationId || this.readOnly);
    if (!warmStart) {
      this.loading = true;
    }
    this.error = '';
    try {
      let targetId = this.automationId.trim();
      let initialRun: XopcAutomationRun | undefined = undefined;
      if (!targetId && this.initialRunId.trim()) {
        initialRun = await this.repository.runDetail(this.initialRunId.trim());
        if (generation !== this.generation || this.disposed) return;
        targetId = (initialRun.automationId ?? '').trim();
        if (!targetId) {
          this.runs = [initialRun];
          this.expandedRunId = initialRun.id;
          this.readOnly = true;
          this.loading = false;
          this.timelineRevealed = true;
          void this.loadRunEvents(initialRun.id);
          return;
        }
      }
      if (!targetId) {
        this.error = 'INVALID_AUTOMATION';
        this.loading = false;
        return;
      }
      this.resolvedAutomationId = targetId;

      // Run detail, runs, and configuration conversation concurrently so cold opens settle
      // in ~1 RTT and commit atomically without flashing a composer-less timeline first.
      const detailPromise = this.repository.detail('automations', targetId);
      const runsPromise = this.repository.runs(targetId);
      let convIdResult: string = '';
      let convForbidden: boolean = false;
      let convErrorMsg: string = '';
      const configPromise: Promise<void> = this.resolveConfigurationConversation(targetId)
        .then((cid: string): void => {
          convIdResult = cid;
        })
        .catch((convError: Error): void => {
          const status = convError instanceof XopcHttpError ? convError.status : 0;
          const msg = convError.message ?? '';
          if (isAutomationConfigForbiddenError(status, msg)) {
            convForbidden = true;
          } else {
            convErrorMsg = msg || 'CONVERSATION_UNAVAILABLE';
          }
        });

      const results = await Promise.all([detailPromise, runsPromise, configPromise]);
      if (generation !== this.generation || this.disposed) return;

      const loadedItem = results[0];
      const loadedRuns = results[1];
      const mergedRuns = initialRun && !loadedRuns.some((run: XopcAutomationRun): boolean => run.id === initialRun!.id)
        ? loadedRuns.concat([initialRun])
        : loadedRuns;

      this.item = loadedItem;
      this.runs = mergedRuns;
      if (!this.editingRule) {
        this.syncEditFields(loadedItem);
      }

      if (convIdResult) {
        const shouldStartChat = this.conversationId !== convIdResult || this.readOnly;
        this.conversationId = convIdResult;
        this.readOnly = false;
        if (shouldStartChat) {
          this.chat.start(convIdResult, undefined, this.activePage);
        }
      } else if (convForbidden) {
        this.conversationId = '';
        this.readOnly = true;
      } else if (convErrorMsg && !this.conversationId) {
        this.readOnly = false;
        this.error = convErrorMsg;
      }

      this.loading = false;
      this.persistCache(targetId);
      this.syncPollTimer();
      if (this.openControlSheetOnAppear) {
        this.controlSheetOpen = true;
      } else if (this.initialRunId.trim() && initialRun) {
        this.expandedRunId = initialRun.id;
        void this.loadRunEvents(initialRun.id);
      }
      if (!this.chat.loading) {
        if (this.timelineItems.length <= 1) {
          this.timelineRevealed = true;
        } else {
          this.scrollToBottomAndReveal();
        }
      }
    } catch (err) {
      if (generation === this.generation && !this.disposed) {
        if (!warmStart) {
          this.error = (err as Error).message;
          this.loading = false;
        }
      }
    }
  }

  private async refreshAutomationAndRuns(silent: boolean): Promise<void> {
    const targetId = this.resolvedAutomationId;
    if (!targetId || this.refreshingRuns) return;
    const generation = this.generation;
    const hadActiveRun = this.hasActiveRun();
    this.refreshingRuns = true;
    if (!silent) this.error = '';
    try {
      const results = await Promise.all([
        this.repository.detail('automations', targetId),
        this.repository.runs(targetId),
      ]);
      if (generation !== this.generation || this.disposed) return;
      this.item = results[0];
      this.runs = results[1];
      if (!this.editingRule) this.syncEditFields(results[0]);
      if (!silent && !this.conversationId && !this.readOnly) {
        await this.openConfigurationConversation(targetId, generation);
        if (generation !== this.generation || this.disposed) return;
      }
      this.persistCache(targetId);
      const hasActiveNow = this.hasActiveRun();
      this.syncPollTimer();
      if (hadActiveRun && !hasActiveNow) {
        this.onChanged();
      }
    } catch (err) {
      if (!silent && generation === this.generation && !this.disposed) {
        this.error = (err as Error).message;
      }
    } finally {
      this.refreshingRuns = false;
    }
  }

  private async retryBannerError(): Promise<void> {
    if (this.chat.error && this.conversationId && !this.readOnly) {
      void this.chat.retryHistory();
    }
    await this.refreshAutomationAndRuns(false);
  }

  private syncEditFields(item: XopcWorkspaceItem): void {
    this.editTitle = item.title;
    this.editBody = item.body;
    this.editCron = item.cron ?? '';
    this.editTimeZone = item.automationTimeZone ?? '';
  }

  private scrollToBottomSoon(): void {
    this.clearScrollTimer();
    this.scrollTimer = setTimeout((): void => {
      this.scrollTimer = -1;
      if (!this.disposed) this.scroller.scrollEdge(Edge.Bottom);
    }, 16);
  }

  private scrollToBottomAndReveal(): void {
    this.clearScrollTimer();
    this.scrollTimer = setTimeout((): void => {
      this.scrollTimer = -1;
      if (this.disposed) return;
      this.scroller.scrollEdge(Edge.Bottom);
      this.timelineRevealed = true;
    }, 16);
  }

  private openControlSheet(focusRunId: string = ''): void {
    if (this.item && !this.editingRule) {
      this.syncEditFields(this.item);
    }
    this.controlSheetOpen = true;
    const targetRunId = focusRunId || this.expandedRunId;
    if (focusRunId) {
      this.expandedRunId = focusRunId;
      void this.loadRunEvents(focusRunId);
    } else if (targetRunId && !this.runEventsMap.has(targetRunId)) {
      void this.loadRunEvents(targetRunId);
    }
  }

  private async loadRunEvents(runId: string): Promise<void> {
    if (!runId || this.loadingEventsRunId === runId) return;
    const generation = this.generation;
    this.loadingEventsRunId = runId;
    try {
      const events = await this.repository.runEvents(runId);
      if (this.disposed || generation !== this.generation) return;
      const nextMap = new Map<string, XopcAutomationRunEvent[]>(this.runEventsMap);
      nextMap.set(runId, events);
      this.runEventsMap = nextMap;
      const nextErrors = new Map<string, string>(this.runEventsErrorMap);
      nextErrors.delete(runId);
      this.runEventsErrorMap = nextErrors;
      this.runEventsRevision++;
    } catch (err) {
      if (this.disposed || generation !== this.generation) return;
      const nextErrors = new Map<string, string>(this.runEventsErrorMap);
      nextErrors.set(runId, (err as Error).message);
      this.runEventsErrorMap = nextErrors;
      this.runEventsRevision++;
    } finally {
      if (this.loadingEventsRunId === runId) this.loadingEventsRunId = '';
    }
  }

  private toggleRunDiagnostics(runId: string): void {
    if (this.expandedRunId === runId) {
      this.expandedRunId = '';
      return;
    }
    this.expandedRunId = runId;
    void this.loadRunEvents(runId);
  }

  private isCronValid(): boolean {
    return isValidAutomationCron(this.editCron);
  }

  private canSaveRule(): boolean {
    return !this.busy && this.editTitle.trim().length > 0 && this.isCronValid();
  }

  private async triggerRunNow(): Promise<void> {
    const id = this.resolvedAutomationId;
    if (!id || this.busy || !this.item?.actions.includes('run')) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.startAutomation(id, this.repository.uuid());
      if (this.disposed) return;
      xopcToast(this.getUIContext(), $r('app.string.automation_run_started'));
      this.onChanged();
      this.syncPollTimer(true);
      await this.refreshAutomationAndRuns(true);
      this.scrollToBottomSoon();
    } catch (err) {
      if (!this.disposed) this.error = (err as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async togglePauseResume(): Promise<void> {
    const item = this.item;
    if (!item || this.busy) return;
    const action = item.enabled ? 'pause' : 'resume';
    if (!item.actions.includes(action)) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.action('automations', item, action, '', this.repository.uuid());
      if (this.disposed) return;
      xopcToast(this.getUIContext(), item.enabled ? $r('app.string.automation_paused_toast') : $r('app.string.automation_resumed_toast'));
      this.onChanged();
      await this.refreshAutomationAndRuns(true);
    } catch (err) {
      if (!this.disposed) this.error = (err as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async cancelRun(runId: string): Promise<void> {
    if (!runId || this.busy) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.cancel_run'),
      message: $r('app.string.cancel_run_help'),
      confirmLabel: $r('app.string.cancel_run'),
      destructive: true,
    });
    if (!confirmed || this.disposed) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.cancelRun(runId);
      if (this.disposed) return;
      this.onChanged();
      await this.refreshAutomationAndRuns(true);
    } catch (err) {
      if (!this.disposed) this.error = (err as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async rerunRun(runId: string): Promise<void> {
    if (!runId || this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.rerun(runId);
      if (this.disposed) return;
      this.controlSheetOpen = false;
      xopcToast(this.getUIContext(), $r('app.string.automation_run_started'));
      this.onChanged();
      this.syncPollTimer(true);
      await this.refreshAutomationAndRuns(true);
      this.scrollToBottomSoon();
    } catch (err) {
      if (!this.disposed) this.error = (err as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async saveRule(): Promise<void> {
    const current = this.item;
    if (!current || !current.editable || !this.canSaveRule()) return;
    this.busy = true;
    this.error = '';
    const updated: XopcWorkspaceItem = {
      id: current.id,
      title: this.editTitle,
      body: this.editBody,
      status: current.status,
      version: current.version,
      enabled: current.enabled,
      projectId: current.projectId,
      cron: this.editCron,
      automationTimeZone: this.editTimeZone,
      editable: current.editable,
      actions: current.actions,
      automation: current.automation,
    };
    try {
      await this.repository.save('automations', updated, this.repository.uuid());
      if (this.disposed) return;
      this.editingRule = false;
      xopcToast(this.getUIContext(), $r('app.string.automation_rule_saved'));
      this.onChanged();
      await this.refreshAutomationAndRuns(true);
    } catch (err) {
      if (!this.disposed) this.error = (err as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async deleteAutomation(): Promise<void> {
    const item = this.item;
    if (!item || this.busy || !item.actions.includes('delete')) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.automation_delete_task'),
      message: $r('app.string.automation_delete_confirm', item.title || ''),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed || this.disposed) return;
    this.busy = true;
    this.error = '';
    try {
      await this.repository.action('automations', item, 'delete', '', this.repository.uuid());
      this.repository.clearAutomationThreadCache(item.id);
      if (this.disposed) return;
      this.onChanged();
      if (this.controlSheetOpen) {
        this.pendingExitAfterDelete = true;
        this.controlSheetOpen = false;
      } else {
        this.onExit();
      }
    } catch (err) {
      if (!this.disposed) this.error = (err as Error).message;
    } finally {
      if (!this.disposed) this.busy = false;
    }
  }

  private async sendComposerMessage(): Promise<void> {
    const text = this.draft.trim();
    if (!text || this.readOnly || !this.conversationId || this.chat.loading || this.chat.sending) return;
    this.draft = '';
    const sent = await this.chat.send(text);
    if (this.disposed) return;
    if (!sent) {
      if (!this.draft) this.draft = text;
      return;
    }
    this.atBottom = true;
    this.scrollToBottomSoon();
  }

  private async sendFixPrompt(run: XopcAutomationRun): Promise<void> {
    if (this.readOnly || !this.conversationId || this.chat.loading || this.chat.sending) return;
    const name = this.item?.title || run.automationName || '';
    const template = this.resolveString($r('app.string.automation_fix_prompt'));
    const prompt = template ? template.replace('%s', name) : ('Help diagnose failed run of ' + name);
    const sent = await this.chat.send(prompt);
    if (this.disposed || !sent) return;
    this.atBottom = true;
    this.scrollToBottomSoon();
  }

  private resolveString(res: Resource): string {
    try {
      return this.getUIContext().getHostContext()?.resourceManager.getStringSync(res.id) ?? '';
    } catch (_err) {
      return '';
    }
  }

  private statusLabel(status: string): ResourceStr {
    if (status === 'queued') return $r('app.string.status_queued');
    if (status === 'running') return $r('app.string.status_running');
    if (status === 'cancelling') return $r('app.string.status_cancelling');
    if (status === 'succeeded') return $r('app.string.status_succeeded');
    if (status === 'failed') return $r('app.string.status_failed');
    if (status === 'cancelled') return $r('app.string.status_cancelled');
    if (status === 'timeout' || status === 'timed_out') return $r('app.string.status_timeout');
    return status;
  }

  private frequencyCategoryText(item?: XopcWorkspaceItem): string {
    if (!item?.automation) return this.resolveString($r('app.string.automation_freq_custom'));
    const category = automationFrequencyCategory(item.automation);
    if (category === 'daily') return this.resolveString($r('app.string.automation_freq_daily'));
    if (category === 'weekly') return this.resolveString($r('app.string.automation_freq_weekly'));
    if (category === 'workdays') return this.resolveString($r('app.string.automation_freq_workdays'));
    if (category === 'monthly') return this.resolveString($r('app.string.automation_freq_monthly'));
    if (category === 'once') return this.resolveString($r('app.string.automation_freq_once'));
    return this.resolveString($r('app.string.automation_freq_custom'));
  }

  private scheduleText(item?: XopcWorkspaceItem, cronOverride?: string): string {
    const schedule = item?.automation?.trigger.schedule;
    const expression = cronOverride !== undefined ? cronOverride : (item?.cron ?? '');
    if (!expression) {
      if (schedule?.kind === 'once' && schedule.at) {
        const time = formatAutomationTimestamp(Date.parse(schedule.at));
        return time ? this.resolveString($r('app.string.automation_once_at')).replace('%s', time) : this.resolveString($r('app.string.automation_custom_schedule'));
      }
      if (schedule?.kind === 'interval' && schedule.everyMs) {
        if (schedule.everyMs % 3600000 === 0) return this.resolveString($r('app.string.automation_every_hours')).replace('%d', (schedule.everyMs / 3600000).toString());
        if (schedule.everyMs % 60000 === 0) return this.resolveString($r('app.string.automation_every_minutes')).replace('%d', (schedule.everyMs / 60000).toString());
        return this.resolveString($r('app.string.automation_custom_schedule'));
      }
      return item?.automation?.trigger.kind === 'manual'
        ? this.resolveString($r('app.string.manual_trigger'))
        : this.resolveString($r('app.string.automation_custom_schedule'));
    }
    const summary = automationCronLabel(expression);
    const time = summary.time ?? '';
    const value = summary.value ?? 0;
    if (summary.cadence === 'daily') return this.resolveString($r('app.string.automation_daily_at')).replace('%s', time);
    if (summary.cadence === 'workdays') return this.resolveString($r('app.string.automation_workday_at')).replace('%s', time);
    if (summary.cadence === 'weekday') {
      const weekdays: Resource[] = [
        $r('app.string.automation_weekday_sun'), $r('app.string.automation_weekday_mon'),
        $r('app.string.automation_weekday_tue'), $r('app.string.automation_weekday_wed'),
        $r('app.string.automation_weekday_thu'), $r('app.string.automation_weekday_fri'),
        $r('app.string.automation_weekday_sat'),
      ];
      const day = this.resolveString(weekdays[value]);
      return this.resolveString($r('app.string.automation_weekly_at')).replace('%s', day).replace('%s', time);
    }
    if (summary.cadence === 'monthly') return this.resolveString($r('app.string.automation_monthly_at')).replace('%d', value.toString()).replace('%s', time);
    if (summary.cadence === 'minutes') return this.resolveString($r('app.string.automation_every_minutes')).replace('%d', value.toString());
    if (summary.cadence === 'hours') return this.resolveString($r('app.string.automation_every_hours')).replace('%d', value.toString());
    return this.resolveString($r('app.string.automation_custom_schedule'));
  }

  private notificationPolicyLabel(item?: XopcWorkspaceItem): Resource {
    const policy = (item?.automation?.delivery?.notificationPolicy ?? '').toLowerCase();
    if (policy === 'always' || policy === 'all') return $r('app.string.automation_notify_always');
    if (policy === 'never' || policy === 'none' || policy === 'silent') return $r('app.string.automation_notify_never');
    return $r('app.string.automation_notify_attention');
  }

  private durationLabel(durationMs?: number): string {
    if (!durationMs || durationMs <= 0) return '';
    const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
    if (totalSeconds < 60) {
      return this.resolveString($r('app.string.automation_duration_seconds')).replace('%d', totalSeconds.toString());
    }
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return this.resolveString($r('app.string.automation_duration_minutes')).replace('%d', mins.toString()).replace('%d', secs.toString());
  }

  private statusResource(item?: XopcWorkspaceItem): Resource {
    if (automationIsRunning(item?.automation)) return $r('app.string.automation_status_running');
    if (automationNeedsAttention(item?.automation)) return $r('app.string.automation_status_attention');
    if (item?.enabled) return $r('app.string.automation_status_active');
    if (isCompletedOneTimeAutomation(item?.automation)) return $r('app.string.automation_status_completed');
    return $r('app.string.automation_status_paused');
  }

  private sheetSubtitle(item?: XopcWorkspaceItem): string {
    const parts: string[] = [
      this.frequencyCategoryText(item),
      this.scheduleText(item),
      this.resolveString(this.statusResource(item)),
    ];
    return parts.filter((part: string): boolean => part.length > 0).join(' · ');
  }

  @Builder
  floatingTopBar() {
    Row() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph(xopcBackIcon()).fontSize(XOPC_ICON_HEADER).fontColor([this.colors.foreground])
      }
        .id('automation-thread-back')
        .width(44)
        .height(44)
        .padding(0)
        .backgroundColor(this.colors.panel)
        .hitTestBehavior(HitTestMode.Default)
        .clickEffect(xopcClickEffect())
        .accessibilityText($r('app.string.back'))
        .onClick((): void => { this.onExit(); })

      Blank().layoutWeight(1)

      Row({ space: 2 }) {
        if (this.item?.actions.includes('run')) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.play_fill')).fontSize(16).fontColor([this.colors.foreground])
          }
            .id('automation-thread-run-now')
            .width(36)
            .height(36)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .enabled(!this.busy)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.run_now'))
            .onClick((): void => { void this.triggerRunNow(); })
          Column() {}
            .width(0.5)
            .height(18)
            .backgroundColor(this.colors.border)
            .accessibilityLevel('no')
        }
        Button({ type: ButtonType.Circle }) {
          Column({ space: 3 }) {
            Column() {}.width(3).height(3).borderRadius(1.5).backgroundColor(this.colors.foreground)
            Column() {}.width(3).height(3).borderRadius(1.5).backgroundColor(this.colors.foreground)
            Column() {}.width(3).height(3).borderRadius(1.5).backgroundColor(this.colors.foreground)
          }
        }
          .id('automation-thread-settings')
          .width(36)
          .height(36)
          .padding(0)
          .backgroundColor(Color.Transparent)
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.automation_settings'))
          .onClick((): void => { this.openControlSheet(); })
      }
        .id('automation-thread-header-pill')
        .height(44)
        .padding({ left: 4, right: 4 })
        .borderRadius(22)
        .backgroundColor(this.colors.panel)
        .alignItems(VerticalAlign.Center)
        .hitTestBehavior(HitTestMode.Default)
    }
      .width('100%')
      .height(XOPC_PAGE_HEADER_HEIGHT_VP)
      .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: 8, bottom: 8 })
      .backgroundColor(Color.Transparent)
      .hitTestBehavior(HitTestMode.None)
  }

  @Builder
  runEntry(run: XopcAutomationRun) {
    Column({ space: 8 }) {
      if ((run.startedAtMs ?? run.createdAtMs ?? 0) > 0) {
        Text(formatChatTimeSeparator(run.startedAtMs ?? run.createdAtMs ?? 0, Date.now(), appSettings.effectiveLanguage()))
          .fontSize(12)
          .fontColor(this.colors.tertiary)
          .width('100%')
          .textAlign(TextAlign.Center)
          .padding({ top: 6, bottom: 2 })
      }

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          Text(this.item?.title || run.automationName || $r('app.string.automations'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1)
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(12)
            .fontColor([this.colors.tertiary])
            .accessibilityLevel('no')
          Text(this.statusLabel(run.status))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(isAutomationRunProblem(run.status) ? this.colors.danger
              : isAutomationRunActive(run.status) ? this.colors.accent : this.colors.secondary)
            .padding({ left: 8, right: 8, top: 2, bottom: 2 })
            .borderRadius(999)
            .backgroundColor(isAutomationRunProblem(run.status) ? this.colors.dangerSoft
              : isAutomationRunActive(run.status) ? this.colors.accentSoft : this.colors.input)
          if (run.manual) {
            Text($r('app.string.automation_manual_run'))
              .fontSize(11)
              .fontColor(this.colors.tertiary)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor(this.colors.grouped)
          }
        }.alignItems(VerticalAlign.Center)
      }
        .id('automation-thread-run-header-' + run.id)
        .padding({ top: 4, bottom: 4, left: 0, right: 6 })
        .backgroundColor(Color.Transparent)
        .onClick((): void => { this.openControlSheet(run.id); })

      if (isAutomationRunActive(run.status)) {
        Row({ space: 10 }) {
          LoadingProgress().width(18).height(18).color(this.colors.accent)
          Text($r('app.string.automation_running_progress'))
            .fontSize(14)
            .fontColor(this.colors.foreground)
            .layoutWeight(1)
          Button($r('app.string.cancel_run'))
            .id('automation-run-cancel-' + run.id)
            .height(34)
            .padding({ left: 12, right: 12 })
            .fontSize(12.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.danger)
            .backgroundColor(this.colors.dangerSoft)
            .borderRadius(17)
            .enabled(!this.busy)
            .onClick((): void => { void this.cancelRun(run.id); })
        }
          .width('100%')
          .padding(14)
          .borderRadius(this.colors.corner(16))
          .backgroundColor(this.colors.grouped)
          .alignItems(VerticalAlign.Center)
      } else if (isAutomationRunProblem(run.status)) {
        Column({ space: 10 }) {
          Text(run.error ? userErrorMessage(run.error, 'detail') : (run.summary || this.resolveString($r('app.string.status_failed'))))
            .fontSize(13.5)
            .lineHeight(20)
            .fontColor(this.colors.danger)
            .width('100%')
          Flex({ wrap: FlexWrap.Wrap }) {
            if (!this.readOnly && this.conversationId) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  SymbolGlyph($r('sys.symbol.wand_and_stars')).fontSize(13).fontColor([this.colors.accent]).accessibilityLevel('no')
                  Text($r('app.string.automation_ask_ada_fix'))
                    .fontSize(12.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                }.alignItems(VerticalAlign.Center)
              }
                .id('automation-run-fix-' + run.id)
                .height(34)
                .padding({ left: 12, right: 12 })
                .margin({ right: 8, bottom: 6 })
                .borderRadius(17)
                .backgroundColor(this.colors.panel)
                .enabled(!this.chat.loading && !this.chat.sending)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { void this.sendFixPrompt(run); })
            }
            Button($r('app.string.automation_view_diagnostics'))
              .id('automation-run-diag-' + run.id)
              .height(34)
              .padding({ left: 12, right: 12 })
              .margin({ right: 8, bottom: 6 })
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
              .backgroundColor(this.colors.dangerSoft)
              .borderRadius(17)
              .onClick((): void => { this.openControlSheet(run.id); })
            Button($r('app.string.rerun'))
              .id('automation-run-rerun-' + run.id)
              .height(34)
              .padding({ left: 12, right: 12 })
              .margin({ bottom: 6 })
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .backgroundColor(this.colors.panel)
              .borderRadius(17)
              .enabled(!this.busy)
              .onClick((): void => { void this.rerunRun(run.id); })
          }
        }
          .width('100%')
          .padding(14)
          .alignItems(HorizontalAlign.Start)
          .borderRadius(this.colors.corner(16))
          .backgroundColor(this.colors.dangerSoft)
      } else {
        Column({ space: 8 }) {
          if (run.summary && run.summary.trim().length > 0) {
            XopcMarkdownView({
              content: run.summary.trim(),
              conversationId: run.conversationId ?? this.conversationId,
              onNavigate: this.onNavigate,
            })
          } else {
            Text($r('app.string.automation_run_empty_summary'))
              .fontSize(14)
              .lineHeight(21)
              .fontColor(this.colors.secondary)
              .width('100%')
          }
          Row({ space: 6 }) {
            if (run.summary && run.summary.trim().length > 0) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  SymbolGlyph($r('sys.symbol.doc_plaintext')).fontSize(13).fontColor([this.colors.tertiary]).accessibilityLevel('no')
                  Text($r('app.string.chat_copy')).fontSize(12.5).fontColor(this.colors.tertiary)
                }.alignItems(VerticalAlign.Center)
              }
                .id('automation-run-copy-' + run.id)
                .height(30)
                .padding({ left: 8, right: 10 })
                .borderRadius(10)
                .backgroundColor(Color.Transparent)
                .clickEffect(xopcClickEffect())
                .onClick((): void => {
                  const text = run.summary?.trim() ?? '';
                  if (text) {
                    void copyChatMessage(text).then((): void => {
                      if (!this.disposed) {
                        xopcToast(this.getUIContext(), $r('app.string.automation_copied_toast'));
                      }
                    }).catch((): void => {});
                  }
                })
            }
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                SymbolGlyph($r('sys.symbol.info_circle')).fontSize(13).fontColor([this.colors.tertiary]).accessibilityLevel('no')
                Text($r('app.string.automation_diagnostics_short')).fontSize(12.5).fontColor(this.colors.tertiary)
              }.alignItems(VerticalAlign.Center)
            }
              .id('automation-run-info-' + run.id)
              .height(30)
              .padding({ left: 8, right: 10 })
              .borderRadius(10)
              .backgroundColor(Color.Transparent)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.openControlSheet(run.id); })
          }.width('100%').alignItems(VerticalAlign.Center)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  chatEntry(row: XopcChatRow) {
    if (row.role === 'user') {
      Row() {
        Blank().layoutWeight(1)
        Column() {
          XopcChatMessageContent({
            row,
            conversationId: this.conversationId,
            onNavigate: this.onNavigate,
          })
        }
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(this.colors.corner(20))
          .backgroundColor(this.colors.chat.bubble)
          .constraintSize({ maxWidth: '84%' })
      }.width('100%')
    } else {
      Column() {
        XopcChatMessageContent({
          row,
          conversationId: this.conversationId,
          animateStreaming: row.live === true && this.activePage && this.layout.foreground && !this.layout.reduceMotion,
          onNavigate: this.onNavigate,
        })
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  settingRow(label: Resource, value: ResourceStr) {
    Row({ space: 12 }) {
      Text(label).fontSize(13.5).fontColor(this.colors.secondary)
      Blank().layoutWeight(1)
      Text(value)
        .fontSize(13.5)
        .fontColor(this.colors.foreground)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.End)
        .constraintSize({ maxWidth: '62%' })
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  runDiagnosticsRow(run: XopcAutomationRun) {
    Column({ space: 8 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 8 }) {
          Column() {}
            .width(7)
            .height(7)
            .borderRadius(3.5)
            .backgroundColor(isAutomationRunProblem(run.status) ? this.colors.danger
              : isAutomationRunActive(run.status) ? this.colors.accent
                : run.status === 'cancelled' ? this.colors.tertiary : this.colors.success)
            .accessibilityLevel('no')
          Text([
            formatAutomationTimestamp(run.startedAtMs ?? run.createdAtMs),
            typeof this.statusLabel(run.status) === 'string' ? this.statusLabel(run.status) as string : this.resolveString(this.statusLabel(run.status) as Resource),
            this.durationLabel(run.durationMs),
          ].filter((part: string): boolean => part.length > 0).join(' · '))
            .fontSize(13)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.Start)
          SymbolGlyph(this.expandedRunId === run.id ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
            .fontSize(12)
            .fontColor([this.colors.tertiary])
            .accessibilityLevel('no')
        }.width('100%').padding({ top: 6, bottom: 6 }).alignItems(VerticalAlign.Center)
      }
        .id('automation-sheet-run-' + run.id)
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .onClick((): void => { this.toggleRunDiagnostics(run.id); })

      if (this.expandedRunId === run.id) {
        Column({ space: 8 }) {
          if (this.loadingEventsRunId === run.id && this.runEventsRevision >= 0) {
            Row({ space: 8 }) {
              LoadingProgress().width(16).height(16).color(this.colors.secondary)
              Text($r('app.string.loading')).fontSize(12.5).fontColor(this.colors.secondary)
            }
          } else if (this.runEventsErrorMap.get(run.id)) {
            Row({ space: 8 }) {
              Text(userErrorMessage(this.runEventsErrorMap.get(run.id) ?? '', 'detail'))
                .fontSize(12.5)
                .fontColor(this.colors.danger)
                .layoutWeight(1)
              Button($r('app.string.retry'))
                .id('automation-run-events-retry-' + run.id)
                .height(30)
                .padding({ left: 10, right: 10 })
                .fontSize(12)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.panel)
                .borderRadius(10)
                .onClick((): void => { void this.loadRunEvents(run.id); })
            }.width('100%').alignItems(VerticalAlign.Center)
          } else if ((this.runEventsMap.get(run.id)?.length ?? 0) === 0) {
            Text($r('app.string.no_events')).fontSize(12.5).fontColor(this.colors.tertiary)
          } else {
            ForEach(this.runEventsMap.get(run.id) ?? [], (ev: XopcAutomationRunEvent) => {
              Row({ space: 8 }) {
                Column() {}.width(6).height(6).borderRadius(3).backgroundColor(this.colors.accent).margin({ top: 6 })
                Column({ space: 2 }) {
                  Text(ev.message).fontSize(12.5).lineHeight(18).fontColor(this.colors.foreground).width('100%')
                  if (ev.createdAtMs) {
                    Text(formatAutomationTimestamp(ev.createdAtMs)).fontSize(11.5).fontColor(this.colors.tertiary)
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }.width('100%').alignItems(VerticalAlign.Top)
            }, (ev: XopcAutomationRunEvent): string => ev.id)
          }

          Row({ space: 8 }) {
            if (isAutomationRunActive(run.status)) {
              Button($r('app.string.cancel_run'))
                .height(34)
                .padding({ left: 12, right: 12 })
                .fontSize(12.5)
                .fontColor(this.colors.danger)
                .backgroundColor(this.colors.dangerSoft)
                .borderRadius(12)
                .enabled(!this.busy)
                .onClick((): void => { void this.cancelRun(run.id); })
            } else if (isAutomationRunProblem(run.status) || run.status === 'cancelled') {
              Button($r('app.string.rerun'))
                .height(34)
                .padding({ left: 12, right: 12 })
                .fontSize(12.5)
                .fontColor(this.colors.onAccent)
                .backgroundColor(this.colors.accent)
                .borderRadius(12)
                .enabled(!this.busy)
                .onClick((): void => { void this.rerunRun(run.id); })
            }
          }
        }
          .width('100%')
          .padding({ left: 14, right: 4, top: 4, bottom: 6 })
          .alignItems(HorizontalAlign.Start)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  controlSheet() {
    Column({ space: 0 }) {
      Row({ space: 12 }) {
        Column({ space: 3 }) {
          Text(this.item?.title || $r('app.string.automations'))
            .id('automation-sheet-title')
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.sheetSubtitle(this.item))
            .fontSize(12.5)
            .fontColor(this.colors.secondary)
            .maxLines(2)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcCloseIcon()).fontSize(16).fontColor([this.colors.foreground])
        }
          .id('automation-sheet-close')
          .width(34)
          .height(34)
          .padding(0)
          .backgroundColor(this.colors.input)
          .accessibilityText($r('app.string.close'))
          .onClick((): void => { this.controlSheetOpen = false; })
      }
        .width('100%')
        .padding({ left: 20, right: 18, top: 10, bottom: 14 })
        .alignItems(VerticalAlign.Top)

      Column() {}.width('100%').height(0.5).backgroundColor(this.colors.border)

      Scroll() {
        Column({ space: 12 }) {
          if (this.error) {
            XopcInlineBanner({
              message: userErrorMessage(this.error, 'detail'),
              actionLabel: $r('app.string.retry'),
              busy: this.busy,
              onAction: (): void => { void this.refreshAutomationAndRuns(false); },
            })
          }
          if (this.item && (this.item.actions.includes('run') || this.item.actions.includes('pause') || this.item.actions.includes('resume'))) {
            Row({ space: 10 }) {
              if (this.item.actions.includes('run')) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 6 }) {
                    SymbolGlyph($r('sys.symbol.play_fill')).fontSize(14).fontColor([this.colors.onAccent]).accessibilityLevel('no')
                    Text($r('app.string.run_now')).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.onAccent)
                  }.justifyContent(FlexAlign.Center)
                }
                  .id('automation-sheet-run-now')
                  .layoutWeight(1)
                  .height(44)
                  .borderRadius(this.colors.corner(12))
                  .backgroundColor(this.colors.accent)
                  .enabled(!this.busy)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => {
                    this.controlSheetOpen = false;
                    void this.triggerRunNow();
                  })
              }
              if (this.item.actions.includes('pause') || this.item.actions.includes('resume')) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 6 }) {
                    SymbolGlyph(this.item.enabled ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'))
                      .fontSize(14).fontColor([this.colors.foreground]).accessibilityLevel('no')
                    Text(this.item.enabled ? $r('app.string.pause') : $r('app.string.resume'))
                      .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  }.justifyContent(FlexAlign.Center)
                }
                  .id('automation-sheet-toggle')
                  .layoutWeight(1)
                  .height(44)
                  .borderRadius(this.colors.corner(12))
                  .backgroundColor(this.colors.input)
                  .enabled(!this.busy)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => { void this.togglePauseResume(); })
              }
            }.width('100%')
          }

          Column({ space: 11 }) {
            this.settingRow($r('app.string.automation_cadence'), this.scheduleText(this.item))
            this.settingRow(
              $r('app.string.workspace_next_run'),
              this.item?.enabled && this.item.automation?.state?.nextRunAtMs
                ? formatAutomationTimestamp(this.item.automation.state.nextRunAtMs)
                : (this.item?.enabled
                  ? $r('app.string.automation_no_schedule')
                  : (isCompletedOneTimeAutomation(this.item?.automation)
                    ? $r('app.string.automation_status_completed')
                    : $r('app.string.paused'))),
            )
            this.settingRow(
              $r('app.string.automation_last_run'),
              this.item?.automation?.state?.lastRunAtMs
                ? formatAutomationTimestamp(this.item.automation.state.lastRunAtMs)
                : $r('app.string.automation_not_run_yet'),
            )
            this.settingRow(
              $r('app.string.automation_executor'),
              this.item?.automation?.action.agentId?.trim() || $r('app.string.automation_executor_default'),
            )
            this.settingRow($r('app.string.automation_notification_policy'), this.notificationPolicyLabel(this.item))
          }
            .width('100%')
            .padding(14)
            .borderRadius(this.colors.corner(16))
            .backgroundColor(this.colors.grouped)

          if (this.item && sanitizeAutomationPreview(this.item.automation?.description, this.item.body).length > 0) {
            Column({ space: 8 }) {
              Row() {
                Text($r('app.string.automation_instruction'))
                  .fontSize(12.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .layoutWeight(1)
                SymbolGlyph(this.instructionExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                  .fontSize(13)
                  .fontColor([this.colors.tertiary])
                  .accessibilityLevel('no')
              }.width('100%').onClick((): void => { this.instructionExpanded = !this.instructionExpanded; })
              Text(this.instructionExpanded
                ? (this.item.body || this.item.automation?.description || '')
                : sanitizeAutomationPreview(this.item.automation?.description, this.item.body))
                .fontSize(13)
                .lineHeight(20)
                .fontColor(this.colors.foreground)
                .maxLines(this.instructionExpanded ? 100 : 3)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
            }
              .width('100%')
              .padding(14)
              .alignItems(HorizontalAlign.Start)
              .borderRadius(this.colors.corner(16))
              .backgroundColor(this.colors.grouped)
          }

          if (this.item?.editable) {
            Column({ space: 10 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 8 }) {
                  SymbolGlyph($r('sys.symbol.pencil_line')).fontSize(15).fontColor([this.colors.accent]).accessibilityLevel('no')
                  Text($r('app.string.edit_automation'))
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .layoutWeight(1)
                    .textAlign(TextAlign.Start)
                  SymbolGlyph(this.editingRule ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                    .fontSize(13).fontColor([this.colors.tertiary]).accessibilityLevel('no')
                }.width('100%').alignItems(VerticalAlign.Center)
              }
                .id('automation-sheet-edit-toggle')
                .width('100%')
                .padding(0)
                .backgroundColor(Color.Transparent)
                .onClick((): void => {
                  if (!this.editingRule && this.item) this.syncEditFields(this.item);
                  this.editingRule = !this.editingRule;
                })

              if (this.editingRule) {
                Column({ space: 10 }) {
                  Text($r('app.string.name')).fontSize(12).fontColor(this.colors.secondary).width('100%')
                  TextInput({ text: this.editTitle, placeholder: $r('app.string.name') })
                    .id('automation-edit-title')
                    .height(44)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(12))
                    .padding({ left: 12, right: 12 })
                    .onChange((text: string): void => { this.editTitle = text; })

                  Text($r('app.string.automation_instruction')).fontSize(12).fontColor(this.colors.secondary).width('100%')
                  TextArea({ text: this.editBody, placeholder: $r('app.string.description') })
                    .id('automation-edit-body')
                    .height(120)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(12))
                    .padding(12)
                    .onChange((text: string): void => { this.editBody = text; })

                  Text($r('app.string.schedule')).fontSize(12).fontColor(this.colors.secondary).width('100%')
                  Text(this.scheduleText(this.item, this.editCron)).fontSize(13.5).fontColor(this.colors.foreground).width('100%')
                  TextInput({ text: this.editCron, placeholder: $r('app.string.cron_help') })
                    .id('automation-edit-cron')
                    .height(44)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(12))
                    .padding({ left: 12, right: 12 })
                    .onChange((text: string): void => { this.editCron = text; })
                  if (this.editCron.trim().length > 0 && !this.isCronValid()) {
                    Text($r('app.string.automation_cron_invalid'))
                      .fontSize(12)
                      .fontColor(this.colors.danger)
                      .width('100%')
                  }

                  Text($r('app.string.automation_timezone')).fontSize(12).fontColor(this.colors.secondary).width('100%')
                  TextInput({ text: this.editTimeZone, placeholder: $r('app.string.automation_gateway_timezone') })
                    .id('automation-edit-timezone')
                    .height(44)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(12))
                    .padding({ left: 12, right: 12 })
                    .onChange((text: string): void => { this.editTimeZone = text; })

                  Row({ space: 10 }) {
                    Button($r('app.string.cancel'))
                      .layoutWeight(1)
                      .height(42)
                      .borderRadius(this.colors.corner(12))
                      .backgroundColor(this.colors.input)
                      .fontColor(this.colors.foreground)
                      .onClick((): void => {
                        this.editingRule = false;
                        if (this.item) this.syncEditFields(this.item);
                      })
                    Button($r('app.string.automation_save_rule'))
                      .id('automation-sheet-save')
                      .layoutWeight(1)
                      .height(42)
                      .borderRadius(this.colors.corner(12))
                      .backgroundColor(this.colors.accent)
                      .fontColor(this.colors.onAccent)
                      .enabled(this.canSaveRule())
                      .onClick((): void => { void this.saveRule(); })
                  }.width('100%')
                }.width('100%').alignItems(HorizontalAlign.Start)
              }
            }
              .width('100%')
              .padding(14)
              .alignItems(HorizontalAlign.Start)
              .borderRadius(this.colors.corner(16))
              .backgroundColor(this.colors.grouped)
          }

          Column({ space: 8 }) {
            Text($r('app.string.automation_diagnostics_section'))
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')
            if (this.runs.length === 0) {
              Text($r('app.string.no_runs')).fontSize(13).fontColor(this.colors.tertiary).width('100%')
            } else {
              ForEach(this.runs.slice(0, 10), (run: XopcAutomationRun) => {
                this.runDiagnosticsRow(run)
              }, (run: XopcAutomationRun): string => run.id + ':' + run.status + ':' + (run.durationMs ?? 0).toString()
                + ':' + (this.expandedRunId === run.id ? 'open' : 'closed')
                + ':' + (this.loadingEventsRunId === run.id ? 'loading' : 'idle')
                + ':' + this.runEventsRevision.toString())
            }
          }
            .width('100%')
            .padding(14)
            .alignItems(HorizontalAlign.Start)
            .borderRadius(this.colors.corner(16))
            .backgroundColor(this.colors.grouped)

          if (this.item?.actions.includes('delete')) {
            Button($r('app.string.automation_delete_task'))
              .id('automation-sheet-delete')
              .width('100%')
              .height(44)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
              .backgroundColor(this.colors.dangerSoft)
              .borderRadius(this.colors.corner(12))
              .enabled(!this.busy)
              .onClick((): void => { void this.deleteAutomation(); })
          }
        }.width('100%').padding({ left: 18, right: 18, top: 14, bottom: 28 }).alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
    }
      .id('automation-control-sheet')
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.panel)
  }

  build() {
    NavDestination() {
      Stack({ alignContent: Alignment.Top }) {
        Column() {
          if (this.bannerError && (this.item || this.runs.length > 0)) {
            Column() {
              XopcInlineBanner({
                message: userErrorMessage(this.bannerError, 'detail'),
                actionLabel: $r('app.string.retry'),
                busy: this.loading || this.chat.loading,
                onAction: (): void => { void this.retryBannerError(); },
              })
            }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: XOPC_PAGE_HEADER_HEIGHT_VP, bottom: 8 })
          }

          if (this.loading || (!this.timelineRevealed && !!this.conversationId && !this.readOnly && this.chat.loading && this.chat.rows.length === 0)) {
            Column() {
              XopcListSkeleton()
            }.width('100%').padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8 })
          } else if (this.error && !this.item && !this.runs.length) {
            Column() {
              XopcErrorState({
                error: this.error,
                context: 'detail',
                onAction: (): void => { void this.bootstrap(); },
              })
            }.width('100%').layoutWeight(1).padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
          } else {
            Stack({ alignContent: Alignment.Bottom }) {
              List({ space: 14, scroller: this.scroller }) {
                if (this.timelineItems.length === 0) {
                  ListItem() {
                    Column({ space: 10 }) {
                      Text($r('app.string.automation_thread_empty'))
                        .fontSize(14)
                        .lineHeight(21)
                        .fontColor(this.colors.secondary)
                        .textAlign(TextAlign.Center)
                        .constraintSize({ maxWidth: 280 })
                    }.width('100%').padding({ top: 72, bottom: 32 }).alignItems(HorizontalAlign.Center)
                  }
                }
                Repeat<XopcAutomationTimelineEntry>(this.timelineItems).each((item: RepeatItem<XopcAutomationTimelineEntry>) => {
                  ListItem() {
                    if (item.item.kind === 'run' && item.item.run) {
                      this.runEntry(item.item.run)
                    } else if (item.item.chatRow) {
                      this.chatEntry(item.item.chatRow)
                    }
                  }
                }).key((entry: XopcAutomationTimelineEntry): string => entry.key)
              }
                .id('automation-thread-list')
                .width('100%')
                .height('100%')
                .opacity(this.timelineRevealed ? 1 : 0)
                .animation({
                  duration: this.timelineRevealed ? xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion) : 0,
                  curve: xopcStandardCurve(),
                })
                .padding({ left: 18, right: 18 })
                .contentStartOffset(this.bannerError && (this.item || this.runs.length > 0) ? 6 : XOPC_PAGE_HEADER_HEIGHT_VP + 6)
                .contentEndOffset(this.readOnly ? 52 : (this.conversationId ? ROOT_DOCK_CONTROL_HEIGHT_VP + 32 : 28))
                .scrollBar(BarState.Off)
                .onScrollIndex((_start: number, end: number): void => {
                  this.atBottom = end >= Math.max(0, this.timelineItems.length - 1);
                })

              if (!this.atBottom && this.timelineItems.length > 0) {
                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.arrow_down')).fontSize(16).fontColor([this.colors.secondary])
                }
                  .id('automation-thread-jump-bottom')
                  .width(34)
                  .height(34)
                  .padding(0)
                  .margin({ bottom: this.readOnly ? 48 : (this.conversationId ? ROOT_DOCK_CONTROL_HEIGHT_VP + 24 : 20) })
                  .backgroundColor(this.colors.panel)
                  .clickEffect(xopcClickEffect())
                  .accessibilityText($r('app.string.chat_jump_bottom'))
                  .onClick((): void => {
                    this.atBottom = true;
                    this.scroller.scrollEdge(Edge.Bottom);
                  })
              }

              if (this.readOnly) {
                Row() {
                  Text($r('app.string.automation_readonly_hint'))
                    .fontSize(12)
                    .fontColor(this.colors.tertiary)
                }
                  .width('100%')
                  .justifyContent(FlexAlign.Center)
                  .padding({ top: 8, bottom: 14 })
                  .backgroundColor(this.colors.chat.canvas)
              } else if (this.conversationId) {
                Row({ space: 8 }) {
                  TextInput({ text: this.draft, placeholder: $r('app.string.automation_composer_placeholder') })
                    .id('automation-thread-composer-input')
                    .layoutWeight(1)
                    .height(ROOT_DOCK_CONTROL_HEIGHT_VP - 4)
                    .padding({ left: 12, right: 4 })
                    .fontSize(14.5)
                    .fontColor(this.colors.foreground)
                    .placeholderColor(this.colors.tertiary)
                    .backgroundColor(Color.Transparent)
                    .enterKeyType(EnterKeyType.Send)
                    .onChange((text: string): void => { this.draft = text; })
                    .onSubmit((): void => { void this.sendComposerMessage(); })
                  if (this.chat.runId) {
                    XopcChatComposerStopButton({
                      buttonId: 'automation-thread-stop',
                      stopping: this.chat.stopping,
                      onStop: (): void => { void this.chat.abort(); },
                    })
                  } else {
                    XopcChatComposerSendButton({
                      buttonId: 'automation-thread-send',
                      buttonEnabled: this.draft.trim().length > 0 && !this.chat.sending && !this.chat.loading,
                      dimmedWhenDisabled: true,
                      onSend: (): void => { void this.sendComposerMessage(); },
                    })
                  }
                }
                  .id('automation-thread-composer')
                  .width('calc(100% - 28vp)')
                  .height(ROOT_DOCK_CONTROL_HEIGHT_VP + 2)
                  .padding({ left: 6, right: 6 })
                  .margin({ left: 14, right: 14, top: 6, bottom: 12 })
                  .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))
                  .backgroundColor(this.colors.panel)
                  .alignItems(VerticalAlign.Center)
              }
            }.layoutWeight(1).width('100%')
          }
        }.width('100%').height('100%')

        this.floatingTopBar()
      }
        .id('automation-thread-root')
        .width('100%')
        .height('100%')
        .backgroundColor(this.colors.chat.canvas)
        .bindSheet($$this.controlSheetOpen, this.controlSheet, xopcSheetOptions('large', {
          showClose: false,
          onDisappear: (): void => {
            this.editingRule = false;
            if (this.pendingExitAfterDelete) {
              this.pendingExitAfterDelete = false;
              if (!this.disposed) this.onExit();
            }
          },
        }))
    }
      .hideTitleBar(true)
      .backgroundColor(this.colors.chat.canvas)
      .onBackPressed((): boolean => {
        if (this.controlSheetOpen) {
          this.controlSheetOpen = false;
          return true;
        }
        this.onExit();
        return true;
      })
  }
}
