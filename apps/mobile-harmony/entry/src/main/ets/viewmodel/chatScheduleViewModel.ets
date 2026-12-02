import {
  XopcChatSchedule,
  XopcChatScheduleCreateInput,
  XopcChatScheduleRealtimeEvent,
  XopcChatScheduleRun,
  XopcChatScheduleState,
  XopcChatScheduleTriggerResult,
  XopcChatScheduleUpdateInput,
} from '../model/chatSchedule';
import { chatScheduleRepository, XopcChatScheduleRepository } from '../repository/chatScheduleRepository';
import { gatewaySession } from '../service/gatewaySession';

@ObservedV2
export class XopcChatScheduleViewModel {
  @Trace conversationId: string = '';
  @Trace schedule: XopcChatSchedule | null = null;
  @Trace draft: XopcChatSchedule | null = null;
  @Trace runs: XopcChatScheduleRun[] = [];
  @Trace loading: boolean = false;
  @Trace busy: boolean = false;
  @Trace saving: boolean = false;
  @Trace loaded: boolean = false;
  @Trace error: string = '';

  private repository: XopcChatScheduleRepository;
  private gatewayId: string = '';
  private generation: number = 0;
  private requestSeq: number = 0;
  private timer: number = -1;
  private active: boolean = false;
  private refreshing: boolean = false;
  private refreshPending: boolean = false;

  constructor(repository: XopcChatScheduleRepository = chatScheduleRepository) {
    this.repository = repository;
  }

  start(conversationId: string): void {
    const trimmed = conversationId.trim();
    const currentGateway = gatewaySession.currentProfile()?.gatewayId ?? '';
    if (trimmed === this.conversationId && currentGateway === this.gatewayId && this.loaded) {
      this.resume();
      return;
    }
    this.pause();
    this.generation++;
    this.conversationId = trimmed;
    this.gatewayId = currentGateway;
    this.schedule = null;
    this.draft = null;
    this.runs = [];
    this.loading = false;
    this.busy = false;
    this.saving = false;
    this.loaded = false;
    this.error = '';
    if (trimmed) {
      this.resume();
    }
  }

  pause(): void {
    this.active = false;
    this.requestSeq++;
    if (this.timer !== -1) {
      clearInterval(this.timer);
      this.timer = -1;
    }
  }

  resume(): void {
    if (!this.conversationId || this.active) return;
    this.active = true;
    void this.refresh();
    this.updatePollingTimer();
  }

  dispose(): void {
    this.pause();
    this.generation++;
    this.conversationId = '';
    this.schedule = null;
    this.draft = null;
    this.runs = [];
    this.loaded = false;
    this.error = '';
  }

  private updatePollingTimer(): void {
    const shouldPoll = this.active && (this.schedule?.status === 'active' || this.draft?.status === 'draft');
    if (shouldPoll && this.timer === -1) {
      this.timer = setInterval((): void => {
        void this.refresh();
      }, 30000);
    } else if (!shouldPoll && this.timer !== -1) {
      clearInterval(this.timer);
      this.timer = -1;
    }
  }

  private applyState(state: XopcChatScheduleState): void {
    if (state.conversationId && state.conversationId !== this.conversationId) return;
    this.schedule = state.schedule ?? null;
    this.draft = state.draft ?? null;
    this.runs = Array.isArray(state.runs) ? state.runs : [];
    this.loaded = true;
    this.error = '';
    this.updatePollingTimer();
  }

  applyRealtimeUpdate(event: XopcChatScheduleRealtimeEvent): void {
    if (!event.conversationId || event.conversationId !== this.conversationId) return;
    if (event.schedule !== undefined) {
      this.schedule = event.schedule ?? null;
    }
    if (event.draft !== undefined) {
      this.draft = event.draft ?? null;
    }
    if (event.latestRun) {
      const incoming = event.latestRun;
      const existingIndex = this.runs.findIndex((item: XopcChatScheduleRun): boolean => item.id === incoming.id);
      if (existingIndex >= 0) {
        this.runs = this.runs.map((item: XopcChatScheduleRun, index: number): XopcChatScheduleRun =>
          index === existingIndex ? incoming : item);
      } else {
        this.runs = [incoming].concat(this.runs).slice(0, 25);
      }
    }
    this.loaded = true;
    this.updatePollingTimer();
  }

  async refresh(limit: number = 25): Promise<void> {
    if (!this.conversationId) return;
    const currentGateway = gatewaySession.currentProfile()?.gatewayId ?? '';
    if (this.gatewayId !== currentGateway) {
      this.start(this.conversationId);
      return;
    }
    if (this.refreshing) {
      this.refreshPending = true;
      return;
    }
    this.refreshing = true;
    const id = this.conversationId;
    const generation = this.generation;
    const requestSeq = ++this.requestSeq;
    if (!this.loaded) this.loading = true;
    try {
      const state = await this.repository.getState(id, limit);
      if (generation === this.generation && requestSeq === this.requestSeq && id === this.conversationId) {
        this.applyState(state);
      }
    } catch (error) {
      if (generation === this.generation && requestSeq === this.requestSeq && id === this.conversationId) {
        this.error = (error as Error).message;
      }
    } finally {
      this.refreshing = false;
      if (generation === this.generation && requestSeq === this.requestSeq) {
        this.loading = false;
      }
      if (this.refreshPending) {
        this.refreshPending = false;
        if (this.active && generation === this.generation) {
          void this.refresh(limit);
        }
      }
    }
  }

  async activateDraft(scheduleId?: string): Promise<boolean> {
    const targetId = scheduleId?.trim() || this.draft?.id || '';
    if (!this.conversationId || !targetId || this.busy) return false;
    const generation = this.generation;
    const id = this.conversationId;
    this.busy = true;
    this.error = '';
    this.requestSeq++;
    try {
      const result = await this.repository.activateDraft(id, targetId);
      if (generation !== this.generation || id !== this.conversationId) return false;
      this.applyState(result.state);
      return true;
    } catch (error) {
      if (generation === this.generation && id === this.conversationId) {
        this.error = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }

  async cancelDraft(scheduleId?: string): Promise<boolean> {
    const targetId = scheduleId?.trim() || this.draft?.id || '';
    if (!this.conversationId || !targetId || this.busy) return false;
    const generation = this.generation;
    const id = this.conversationId;
    this.busy = true;
    this.error = '';
    this.requestSeq++;
    try {
      const result = await this.repository.cancelDraft(id, targetId);
      if (generation !== this.generation || id !== this.conversationId) return false;
      this.applyState(result.state);
      return true;
    } catch (error) {
      if (generation === this.generation && id === this.conversationId) {
        this.error = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }

  async triggerNow(scheduleId?: string): Promise<XopcChatScheduleTriggerResult | undefined> {
    const targetId = scheduleId?.trim() || this.schedule?.id || '';
    if (!this.conversationId || !targetId || this.busy) return undefined;
    const generation = this.generation;
    const id = this.conversationId;
    this.busy = true;
    this.error = '';
    this.requestSeq++;
    try {
      const result = await this.repository.triggerNow(id, targetId);
      if (generation !== this.generation || id !== this.conversationId) return undefined;
      if (result.state) {
        this.applyState(result.state);
      } else {
        void this.refresh();
      }
      return result;
    } catch (error) {
      if (generation === this.generation && id === this.conversationId) {
        this.error = (error as Error).message;
      }
      return undefined;
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }

  async togglePause(): Promise<boolean> {
    const current = this.schedule;
    if (!this.conversationId || !current || this.busy) return false;
    const nextStatus = current.status === 'active' ? 'paused' : 'active';
    const generation = this.generation;
    const id = this.conversationId;
    this.busy = true;
    this.error = '';
    this.requestSeq++;
    try {
      const patch: XopcChatScheduleUpdateInput = { status: nextStatus };
      const result = await this.repository.update(id, current.id, patch);
      if (generation !== this.generation || id !== this.conversationId) return false;
      this.applyState(result.state);
      return true;
    } catch (error) {
      if (generation === this.generation && id === this.conversationId) {
        this.error = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }

  async save(
    input: XopcChatScheduleCreateInput,
    existingScheduleId?: string,
    activateAfterUpdate: boolean = false,
  ): Promise<boolean> {
    if (!this.conversationId || this.saving || this.busy) return false;
    const generation = this.generation;
    const id = this.conversationId;
    this.saving = true;
    this.error = '';
    this.requestSeq++;
    try {
      const targetId = existingScheduleId?.trim() || '';
      if (targetId) {
        const patch: XopcChatScheduleUpdateInput = {
          mode: input.mode,
          prompt: input.prompt,
          watchPrompt: input.mode === 'watch' ? (input.watchPrompt ?? '') : null,
          watcherAgentId: input.mode === 'watch' ? (input.watcherAgentId?.trim() || null) : null,
          watcherModel: input.mode === 'watch' ? (input.watcherModel?.trim() || null) : null,
          schedule: input.schedule,
          stopCondition: input.stopCondition?.trim() || null,
          maxRuns: input.maxRuns !== undefined ? input.maxRuns : null,
          maxConsecutiveFailures: input.maxConsecutiveFailures,
          expiresInHours: input.expiresInHours !== undefined ? input.expiresInHours : null,
        };
        if (activateAfterUpdate) {
          patch.status = 'active';
        }
        const updated = await this.repository.update(id, targetId, patch);
        if (generation !== this.generation || id !== this.conversationId) return false;
        if (activateAfterUpdate && updated.schedule.status === 'draft') {
          const activated = await this.repository.activateDraft(id, targetId);
          if (generation !== this.generation || id !== this.conversationId) return false;
          this.applyState(activated.state);
        } else {
          this.applyState(updated.state);
        }
      } else {
        const created = await this.repository.create(id, input);
        if (generation !== this.generation || id !== this.conversationId) return false;
        this.applyState(created.state);
      }
      return true;
    } catch (error) {
      if (generation === this.generation && id === this.conversationId) {
        this.error = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation) this.saving = false;
    }
  }

  async remove(scheduleId?: string): Promise<boolean> {
    const targetId = scheduleId?.trim() || this.schedule?.id || this.draft?.id || '';
    if (!this.conversationId || !targetId || this.busy) return false;
    const generation = this.generation;
    const id = this.conversationId;
    this.busy = true;
    this.error = '';
    this.requestSeq++;
    try {
      const result = await this.repository.remove(id, targetId);
      if (generation !== this.generation || id !== this.conversationId) return false;
      this.applyState(result.state);
      return true;
    } catch (error) {
      if (generation === this.generation && id === this.conversationId) {
        this.error = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }
}
