import { agentDisplayName } from '../common/agentPresentation';
import {
  XopcAgentConfig, XopcChatModel, XopcChatAgent, XopcModelServiceTier,
  XopcSessionApprovalGrant, XopcSessionInteractionPolicyPatch, XopcSessionPreparation,
} from '../model/chat';
import { XopcLocalSession } from '../model/sessionCommand';
import { XopcProject, XopcProjectList } from '../model/workspace';
import { XopcChatRepository } from '../repository/chatRepository';
import { chatModelCache, XopcCachedModelSelection } from '../service/chatModelCache';
import { chooseModelThinking, newSessionPreferences, thinkingForModel } from '../service/newSessionPreferences';
import { gatewaySession } from '../service/gatewaySession';
import { XopcProfile } from '../model/gateway';

interface XopcConfigLoadOutcome {
  config?: XopcAgentConfig;
  error?: Error;
}

@ObservedV2
export class XopcChatOptionsViewModel {
  @Trace preparation?: XopcSessionPreparation;
  @Trace models: XopcChatModel[] = [];
  @Trace agents: XopcChatAgent[] = [];
  @Trace workspaceProjects: XopcProject[] = [];
  @Trace projectsLoading: boolean = false;
  @Trace modelId: string = '';
  @Trace agentId: string = '';
  @Trace defaultAgentId: string = 'main';
  @Trace loading: boolean = false;
  @Trace saving: boolean = false;
  @Trace preparationBusy: boolean = false;
  @Trace error: string = '';
  @Trace preparationError: string = '';
  private repository: XopcChatRepository = new XopcChatRepository();
  private conversationId: string = '';
  private generation: number = 0;
  private configVersion?: number;
  private preparationRequest: number = 0;
  private timer: number = -1;
  @Trace thinkingLevel: string = 'off';
  @Trace serviceTier: string = 'default';
  @Trace approvalTier: string = 'auto';
  @Trace interactionMode: string = 'default';
  @Trace approvalGrants: XopcSessionApprovalGrant[] = [];
  @Trace approvalSaving: boolean = false;
  @Trace approvalError: string = '';
  @Trace isDraftConversation: boolean = false;

  dispose(): void { this.generation++; this.preparationRequest++; clearInterval(this.timer); this.timer = -1; }
  pause(): void { this.preparationRequest++; clearInterval(this.timer); this.timer = -1; }
  resume(): void {
    if (!this.conversationId || this.timer !== -1) return;
    this.refreshPreparation(); this.timer = setInterval((): void => { this.refreshPreparation(); }, 15000);
  }
  private currentProfile(): XopcProfile | undefined {
    return typeof gatewaySession.currentProfile === 'function' ? gatewaySession.currentProfile() : undefined;
  }
  private applyCachedSelection(cached: XopcCachedModelSelection | undefined, forceReplace: boolean): void {
    if (!cached) return;
    if (forceReplace || !this.models.length) {
      if (cached.models.length) this.models = cached.models;
    }
    if (forceReplace || !this.modelId.trim()) {
      if (cached.modelId.trim()) this.modelId = cached.modelId.trim();
    }
    if (forceReplace || this.thinkingLevel === 'off') {
      if (cached.thinkingLevel.trim()) this.thinkingLevel = cached.thinkingLevel.trim();
    }
    if (forceReplace || this.serviceTier === 'default') {
      if (cached.serviceTier.trim()) this.serviceTier = cached.serviceTier.trim();
    }
  }
  hydrateFromCache(id: string, agentId: string = ''): void {
    const trimmedId = id.trim();
    if (!trimmedId) return;
    const sameConversation = this.conversationId === trimmedId;
    if (!sameConversation) {
      this.conversationId = trimmedId;
      this.agentId = agentId.trim();
      this.configVersion = undefined;
      this.models = [];
      this.modelId = '';
      this.thinkingLevel = 'off';
      this.serviceTier = 'default';
    } else if (agentId.trim() && !this.agentId.trim()) {
      this.agentId = agentId.trim();
    }
    const profile = this.currentProfile();
    if (!profile?.gatewayId || !profile.deviceId) return;
    const effectiveAgent = agentId.trim() || this.agentId.trim() || this.defaultAgentId || 'main';
    const hot = chatModelCache.peek(profile.gatewayId, profile.deviceId, trimmedId, effectiveAgent);
    if (hot) {
      this.applyCachedSelection(hot, !sameConversation);
      return;
    }
    const generation = this.generation;
    void chatModelCache.read(profile.gatewayId, profile.deviceId, trimmedId, effectiveAgent)
      .then((disk: XopcCachedModelSelection | undefined): void => {
        if (generation !== this.generation || this.conversationId !== trimmedId) return;
        this.applyCachedSelection(disk, false);
      }).catch((): void => {});
  }
  async load(id: string, agentId: string = '', locale: string = ''): Promise<void> {
    this.pause(); const generation = ++this.generation;
    const sameConversation = this.conversationId === id;
    this.preparationRequest++; this.conversationId = id; this.agentId = agentId || (sameConversation ? this.agentId : '');
    if (!sameConversation) {
      this.preparation = undefined; this.preparationError = ''; this.preparationBusy = false;
      this.configVersion = undefined;
      this.models = []; this.agents = []; this.modelId = ''; this.thinkingLevel = 'off'; this.serviceTier = 'default';
      this.approvalTier = 'auto'; this.interactionMode = 'default'; this.approvalGrants = [];
      this.approvalSaving = false; this.approvalError = ''; this.isDraftConversation = false;
    }
    const profile = this.currentProfile();
    if (profile?.gatewayId && profile.deviceId) {
      const effectiveCachedAgent = this.agentId.trim() || this.defaultAgentId || 'main';
      const hot = chatModelCache.peek(profile.gatewayId, profile.deviceId, id, effectiveCachedAgent);
      if (hot) {
        this.applyCachedSelection(hot, !sameConversation);
      } else {
        void chatModelCache.read(profile.gatewayId, profile.deviceId, id, effectiveCachedAgent)
          .then((disk: XopcCachedModelSelection | undefined): void => {
            if (generation !== this.generation || this.conversationId !== id) return;
            this.applyCachedSelection(disk, false);
          }).catch((): void => {});
      }
    }
    this.error = ''; this.loading = true;
    this.resume();
    try {
      // Freeze draft identity before slower catalog requests. The first input may
      // materialize the draft while those requests are in flight.
      const draft: XopcLocalSession | undefined = await this.repository.draft(id);
      if (generation !== this.generation) return;
      this.isDraftConversation = !!draft;
      void this.refreshInteractionPolicy();
      if (draft?.creation.model?.trim() && !this.modelId.trim()) {
        this.modelId = draft.creation.model.trim();
      }
      const configPromise: Promise<XopcConfigLoadOutcome> = draft
        ? Promise.resolve<XopcConfigLoadOutcome>({})
        : this.repository.config(id).then(
          (value: XopcAgentConfig): XopcConfigLoadOutcome => ({ config: value }),
          (err: Error): XopcConfigLoadOutcome => ({ error: err }),
        );
      try {
        const agents = await this.repository.agents(locale);
        if (generation !== this.generation) return;
        this.agents = agents.agents; this.defaultAgentId = agents.defaultId || 'main';
        this.agentId = agentId || agents.defaultId || this.agentId;
      } catch (_) {
        if (generation !== this.generation) return;
        this.agentId = agentId || this.agentId || this.defaultAgentId || 'main';
      }
      const models = await this.repository.models(this.agentId);
      if (generation !== this.generation) return;
      this.models = models.models ?? models.items ?? [];
      const fallbackModelId = (models.defaultId?.trim() || this.models[0]?.id?.trim() || '');
      if (profile?.gatewayId && profile.deviceId) {
        void chatModelCache.saveCatalog(profile.gatewayId, profile.deviceId, this.agentId, fallbackModelId, this.models);
      }
      let config: XopcAgentConfig | undefined;
      if (draft) {
        config = { model: draft.creation.model, thinkingLevel: draft.creation.thinkingLevel, serviceTier: draft.creation.serviceTier };
      } else {
        const outcome: XopcConfigLoadOutcome = await configPromise;
        if (generation !== this.generation) return;
        if (outcome.error) {
          this.modelId = this.modelId.trim() || fallbackModelId;
          const fallbackModel = this.selectedModel();
          this.thinkingLevel = this.supportedThinking(fallbackModel, this.thinkingLevel);
          this.error = outcome.error.message;
          return;
        }
        config = outcome.config;
      }
      this.configVersion = config?.configVersion;
      this.modelId = config?.model?.trim() || fallbackModelId;
      const currentModel = this.selectedModel();
      this.thinkingLevel = this.supportedThinking(currentModel, config?.thinkingLevel);
      this.serviceTier = config?.serviceTier?.trim() || 'default';
      if (!draft && profile?.gatewayId && profile.deviceId && this.modelId.trim()) {
        void chatModelCache.saveConversation(
          profile.gatewayId,
          profile.deviceId,
          id,
          this.modelId,
          this.thinkingLevel,
          this.serviceTier,
        );
      }
      if (!config?.model?.trim() && this.modelId && draft) {
        this.thinkingLevel = currentModel?.thinking?.initialValue ?? 'off';
        await this.repository.setModel(id, this.modelId, this.thinkingLevel);
      }
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) this.loading = false; }
  }
  modelName(language: string): string {
    const model = this.selectedModel();
    return model?.displayNames?.[language.startsWith('zh') ? 'zh-CN' : 'en'] || model?.name || this.modelId.split('/').pop() || 'xopc';
  }
  selectedModel(): XopcChatModel | undefined {
    const target = this.modelId.trim();
    if (!target) return undefined;
    const exact = this.models.find((item: XopcChatModel): boolean => item.id === target);
    if (exact) return exact;
    const suffixMatches = this.models.filter((item: XopcChatModel): boolean => item.id.endsWith('/' + target));
    return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
  }
  fastTier(): XopcModelServiceTier | undefined {
    const tiers = this.selectedModel()?.serviceTiers ?? [];
    if (!tiers.length) return undefined;
    return tiers.find((tier: XopcModelServiceTier): boolean =>
      tier.id === 'priority' || tier.id === 'fast' || tier.label.toLowerCase() === 'fast') ?? tiers[0];
  }
  isFastModeEnabled(): boolean {
    const fast = this.fastTier();
    if (!fast) return false;
    const normalized = this.serviceTier.trim();
    if (!normalized || normalized === 'default') return false;
    const tiers = this.selectedModel()?.serviceTiers ?? [];
    return normalized === fast.id || tiers.some((tier: XopcModelServiceTier): boolean => tier.id === normalized);
  }
  fastModeSubtitle(language: string): string {
    const isZh = language.startsWith('zh');
    const desc = this.fastTier()?.description ?? '';
    const match = desc.match(/(\d+(?:\.\d+)?x)\s*speed/i);
    const speed = match ? match[1] : '1.5x';
    return isZh ? speed + ' 极速 · 消耗更多额度' : speed + ' speed · More usage';
  }
  async selectServiceTier(tier: string): Promise<boolean> {
    if (this.loading || this.saving || !this.conversationId) return false;
    const normalized = tier.trim() || 'default';
    if (normalized === this.serviceTier) return true;
    const previous = this.serviceTier;
    this.serviceTier = normalized;
    this.saving = true; this.error = ''; const generation = ++this.generation;
    try {
      const config = await this.repository.setServiceTier(this.conversationId, normalized);
      if (generation !== this.generation) return false;
      if (config?.configVersion !== undefined) this.configVersion = config.configVersion;
      this.serviceTier = config?.serviceTier?.trim() || normalized;
      this.persistCurrentConversationCache();
      return true;
    } catch (error) {
      if (generation === this.generation) {
        this.serviceTier = previous;
        this.error = (error as Error).message;
      }
      return false;
    } finally { this.saving = false; }
  }
  async loadWorkspaceProjects(): Promise<void> {
    this.projectsLoading = true;
    try {
      const result = JSON.parse(await gatewaySession.request('/api/projects?limit=100&sortBy=updatedAt&sortOrder=desc')) as XopcProjectList;
      const items = Array.isArray(result.items) ? result.items : [];
      this.workspaceProjects = items.filter((item: XopcProject): boolean =>
        item.status !== 'archived' && !!item.workspaceRoot?.trim());
    } catch (_error) {
      this.workspaceProjects = [];
    } finally {
      this.projectsLoading = false;
    }
  }
  private supportedThinking(model: XopcChatModel | undefined, level?: string, remembered?: string): string {
    if (!model?.thinking) return level || remembered || 'off';
    return chooseModelThinking(model.thinking.options, model.thinking.initialValue, level, remembered);
  }
  agentName(): ResourceStr {
    const agent = this.agents.find((item: XopcChatAgent): boolean => item.id === this.agentId);
    return agent ? agentDisplayName(agent) : this.agentId;
  }
  private persistCurrentConversationCache(): void {
    const profile = this.currentProfile();
    if (!profile?.gatewayId || !profile.deviceId || !this.conversationId || !this.modelId.trim()) return;
    void chatModelCache.saveConversation(
      profile.gatewayId,
      profile.deviceId,
      this.conversationId,
      this.modelId,
      this.thinkingLevel,
      this.serviceTier,
    );
  }
  async selectModel(id: string, remember: boolean = true): Promise<boolean> {
    if (this.loading || this.saving || !this.conversationId || !this.models.some((item: XopcChatModel): boolean => item.id === id)) return false;
    const model = this.models.find((item: XopcChatModel): boolean => item.id === id);
    const profile = this.currentProfile();
    const effectiveAgent = this.agentId || this.defaultAgentId || 'main';
    const rememberedThinking = profile?.gatewayId
      ? thinkingForModel(newSessionPreferences.peekModelPreference(profile.gatewayId, effectiveAgent), id)
      : undefined;
    const level = this.supportedThinking(model, this.thinkingLevel, rememberedThinking);
    this.saving = true; this.error = ''; const generation = ++this.generation;
    try {
      const config = await this.repository.setModel(this.conversationId, id, level, this.configVersion);
      if (generation !== this.generation) return false;
      this.configVersion = config?.configVersion;
      this.modelId = config?.model ?? id; this.thinkingLevel = config?.thinkingLevel ?? level;
      this.persistCurrentConversationCache();
      if (remember) await this.repository.rememberModel(this.agentId, this.modelId, this.thinkingLevel);
      return generation === this.generation;
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; return false; }
    finally { this.saving = false; }
  }
  async selectThinking(level: string, remember: boolean = true): Promise<boolean> {
    const model = this.selectedModel();
    if (this.loading || this.saving || !this.conversationId || !model?.thinking?.options.includes(level)
      || (model.thinking.mode !== 'levels' && model.thinking.mode !== 'toggle')) return false;
    if (level === this.thinkingLevel) return true;
    this.saving = true; this.error = ''; const generation = ++this.generation;
    try {
      const config = await this.repository.setModel(this.conversationId, this.modelId, level, this.configVersion);
      if (generation !== this.generation) return false;
      this.configVersion = config?.configVersion;
      this.modelId = config?.model ?? this.modelId; this.thinkingLevel = config?.thinkingLevel ?? level;
      this.persistCurrentConversationCache();
      if (remember) await this.repository.rememberModel(this.agentId, this.modelId, this.thinkingLevel);
      return generation === this.generation;
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; return false; }
    finally { this.saving = false; }
  }
  async refreshPreparation(): Promise<void> {
    const id = this.conversationId; if (!id) return;
    const request = ++this.preparationRequest;
    try {
      const state = await this.repository.inputState(id);
      if (request !== this.preparationRequest) return;
      this.preparation = state.preparation;
      this.preparationError = state.preparation?.state === 'preparation_failed'
        ? state.preparation.lastError || 'SESSION_PREPARATION_FAILED' : '';
    } catch (_error) { /* Keep the last known preparation state. */ }
  }
  async retryPreparation(useLocalCheckout: boolean = false): Promise<void> {
    if (this.preparationBusy) return;
    const preparation = this.preparation;
    if (!preparation || preparation.state !== 'preparation_failed'
      || (useLocalCheckout && preparation.executionMode !== 'managed_worktree')) return;
    const id = this.conversationId;
    const generation = this.generation;
    this.preparationBusy = true;
    this.preparationRequest++;
    try {
      await this.repository.retryPreparation(id, preparation.operationId, preparation.revision,
        useLocalCheckout ? 'local_checkout' : undefined);
      if (generation === this.generation) await this.refreshPreparation();
    } catch (error) { if (generation === this.generation) this.preparationError = (error as Error).message; }
    finally { if (generation === this.generation) this.preparationBusy = false; }
  }
  approvalSummary(language: string): string {
    const isZh = language.startsWith('zh');
    let base: string;
    if (this.interactionMode === 'plan') {
      base = isZh ? '只读规划' : 'Plan';
    } else if (this.approvalTier === 'ask') {
      base = isZh ? '谨慎确认' : 'Ask for approval';
    } else if (this.approvalTier === 'full') {
      base = isZh ? '完全放行' : 'Full access';
    } else {
      base = isZh ? '替我审批' : 'Approve for me';
    }
    if (this.approvalGrants.length > 0) {
      return isZh ? base + ' · ' + this.approvalGrants.length + ' 项已记住' : base + ' · ' + this.approvalGrants.length + ' remembered';
    }
    return base;
  }
  async refreshInteractionPolicy(): Promise<void> {
    const id = this.conversationId;
    if (!id || typeof this.repository.interactionPolicy !== 'function') return;
    const generation = this.generation;
    try {
      const payload = await this.repository.interactionPolicy(id);
      if (generation !== this.generation || this.conversationId !== id) return;
      this.approvalTier = payload.approvalTier || 'auto';
      this.interactionMode = payload.policy?.mode === 'plan' ? 'plan' : 'default';
      this.approvalGrants = Array.isArray(payload.grants) ? payload.grants : [];
      this.approvalError = '';
    } catch (_error) {
      // Keep last known approval policy when Gateway is older or unreachable.
    }
  }
  async selectApprovalTier(tier: string): Promise<boolean> {
    if (this.approvalSaving || !this.conversationId || tier === this.approvalTier) return false;
    const previous = this.approvalTier;
    this.approvalTier = tier;
    this.approvalSaving = true;
    this.approvalError = '';
    const id = this.conversationId;
    const generation = this.generation;
    try {
      const patch: XopcSessionInteractionPolicyPatch = { approvalTier: tier };
      const updated = await this.repository.updateInteractionPolicy(id, patch);
      if (generation !== this.generation || this.conversationId !== id) return false;
      this.approvalTier = updated.approvalTier || tier;
      this.interactionMode = updated.policy?.mode === 'plan' ? 'plan' : this.interactionMode;
      if (Array.isArray(updated.grants)) this.approvalGrants = updated.grants;
      return true;
    } catch (error) {
      if (generation === this.generation && this.conversationId === id) {
        this.approvalTier = previous;
        this.approvalError = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation && this.conversationId === id) {
        this.approvalSaving = false;
      }
    }
  }
  async setPlanMode(enabled: boolean): Promise<boolean> {
    if (this.approvalSaving || !this.conversationId || this.isDraftConversation) return false;
    const nextMode = enabled ? 'plan' : 'default';
    if (nextMode === this.interactionMode) return true;
    const previous = this.interactionMode;
    this.interactionMode = nextMode;
    this.approvalSaving = true;
    this.approvalError = '';
    const id = this.conversationId;
    const generation = this.generation;
    try {
      const patch: XopcSessionInteractionPolicyPatch = { mode: nextMode };
      const updated = await this.repository.updateInteractionPolicy(id, patch);
      if (generation !== this.generation || this.conversationId !== id) return false;
      this.interactionMode = updated.policy?.mode === 'plan' ? 'plan' : 'default';
      this.approvalTier = updated.approvalTier || this.approvalTier;
      if (Array.isArray(updated.grants)) this.approvalGrants = updated.grants;
      return true;
    } catch (error) {
      if (generation === this.generation && this.conversationId === id) {
        this.interactionMode = previous;
        this.approvalError = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation && this.conversationId === id) {
        this.approvalSaving = false;
      }
    }
  }
  async revokeApprovalGrant(grantId: string): Promise<boolean> {
    if (this.approvalSaving || !this.conversationId || this.isDraftConversation) return false;
    this.approvalSaving = true;
    this.approvalError = '';
    const id = this.conversationId;
    const generation = this.generation;
    try {
      const remaining = await this.repository.revokeApprovalGrant(id, grantId);
      if (generation !== this.generation || this.conversationId !== id) return false;
      this.approvalGrants = remaining;
      return true;
    } catch (error) {
      if (generation === this.generation && this.conversationId === id) {
        this.approvalError = (error as Error).message;
      }
      return false;
    } finally {
      if (generation === this.generation && this.conversationId === id) {
        this.approvalSaving = false;
      }
    }
  }
}
