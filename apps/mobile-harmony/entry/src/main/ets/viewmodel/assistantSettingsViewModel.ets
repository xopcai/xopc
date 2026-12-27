import {
  XopcAssistantProfilePatch,
  XopcAssistantRecord,
  XopcAssistantResponse,
  XopcAssistantVoiceCallPatch,
  XopcBosonVoiceSettings,
  XopcBosonVoiceSettingsResponse,
  XopcHiggsVoice,
} from '../model/assistant';
import { XopcHttpError } from '../service/transport';
import { gatewaySession } from '../service/gatewaySession';

@ObservedV2
export class XopcAssistantSettingsViewModel {
  @Trace record: XopcAssistantRecord | null = null;
  @Trace bosonSettings: XopcBosonVoiceSettings | null = null;
  @Trace loading: boolean = false;
  @Trace saving: boolean = false;
  @Trace error: string = '';
  @Trace voiceError: string = '';
  private generation: number = 0;

  dispose(): void { this.generation++; }

  async load(record: XopcAssistantRecord): Promise<void> {
    const generation = ++this.generation;
    const connection = gatewaySession.connectionRevision();
    this.record = record;
    this.loading = true;
    this.error = '';
    this.bosonSettings = null;
    this.voiceError = '';
    try {
      const response = JSON.parse(await gatewaySession.request('/api/assistant')) as XopcAssistantResponse;
      gatewaySession.assertConnection(connection);
      if (generation !== this.generation) return;
      if (!response.ok || !response.payload) throw new Error(response.error ?? 'ASSISTANT_UNAVAILABLE');
      this.record = response.payload;
    } catch (error) {
      if (generation === this.generation) this.error = (error as Error).message;
    }
    try {
      const response = JSON.parse(await gatewaySession.request('/api/voice/boson')) as XopcBosonVoiceSettingsResponse;
      gatewaySession.assertConnection(connection);
      if (generation !== this.generation) return;
      if (!response.ok || !response.payload) throw new Error(response.error ?? 'ASSISTANT_VOICE_UNAVAILABLE');
      this.bosonSettings = response.payload;
    } catch (error) {
      if (generation === this.generation) this.voiceError = (error as Error).message;
    }
    if (generation === this.generation) this.loading = false;
  }

  private retryPatch(
    original: XopcAssistantRecord,
    latest: XopcAssistantRecord,
    patch: XopcAssistantProfilePatch,
  ): XopcAssistantProfilePatch {
    const nameChanged = patch.displayName !== original.displayName;
    const appearanceChanged = patch.appearance !== original.appearance;
    const patchModel = patch.voiceCallPreferences?.naturalModel;
    const patchVoice = patch.voiceCallPreferences?.higgsVoice;
    const reactions = patch.messageReactionsEnabled;
    const originalModel = original.voiceCallPreferences?.naturalModel ?? null;
    const latestModel = latest.voiceCallPreferences?.naturalModel ?? null;
    const originalVoice = original.voiceCallPreferences?.higgsVoice ?? null;
    const latestVoice = latest.voiceCallPreferences?.higgsVoice ?? null;
    if (latest.agentId !== original.agentId || latest.state !== 'ready' || !latest.revision ||
      (nameChanged && latest.displayName !== original.displayName && latest.displayName !== patch.displayName) ||
      (appearanceChanged && latest.appearance !== original.appearance && latest.appearance !== patch.appearance) ||
      (patchModel !== undefined && latestModel !== originalModel && latestModel !== patchModel) ||
      (patchVoice !== undefined && latestVoice !== originalVoice && latestVoice !== patchVoice) ||
      (reactions !== undefined && latest.messageReactionsEnabled !== original.messageReactionsEnabled &&
        latest.messageReactionsEnabled !== reactions)) {
      throw new Error('ASSISTANT_PROFILE_CONFLICT');
    }
    const rebased: XopcAssistantProfilePatch = {
      revision: latest.revision,
      displayName: nameChanged ? patch.displayName : latest.displayName,
      appearance: appearanceChanged ? patch.appearance : latest.appearance,
    };
    if (patch.voiceCallPreferences) rebased.voiceCallPreferences = patch.voiceCallPreferences;
    if (reactions !== undefined) rebased.messageReactionsEnabled = reactions;
    return rebased;
  }

  async saveProfile(
    name: string,
    appearance: string,
    naturalModel?: string | null,
    higgsVoice?: XopcHiggsVoice | null,
    messageReactionsEnabled?: boolean,
  ): Promise<XopcAssistantRecord | null> {
    const record = this.record;
    if (this.saving || this.loading || !record?.revision || !name.trim() || name.trim().length > 60) return null;
    const generation = this.generation;
    const connection = gatewaySession.connectionRevision();
    const callPreferences: XopcAssistantVoiceCallPatch = {};
    const currentNaturalModel = record.voiceCallPreferences?.naturalModel ?? null;
    if (naturalModel !== undefined) {
      const nextNaturalModel = naturalModel ? naturalModel : null;
      if (nextNaturalModel !== currentNaturalModel) callPreferences.naturalModel = nextNaturalModel;
    }
    const currentHiggsVoice = record.voiceCallPreferences?.higgsVoice ?? null;
    if (higgsVoice !== undefined) {
      const nextHiggsVoice = higgsVoice ? higgsVoice : null;
      if (nextHiggsVoice !== currentHiggsVoice) callPreferences.higgsVoice = nextHiggsVoice;
    }
    const patch: XopcAssistantProfilePatch = {
      revision: record.revision,
      displayName: name.trim(),
      appearance: appearance,
    };
    if (messageReactionsEnabled !== undefined && messageReactionsEnabled !== record.messageReactionsEnabled) {
      patch.messageReactionsEnabled = messageReactionsEnabled;
    }
    if (callPreferences.naturalModel !== undefined || callPreferences.higgsVoice !== undefined) {
      patch.voiceCallPreferences = callPreferences;
    }
    this.saving = true;
    this.error = '';
    try {
      let raw: string;
      try {
        raw = await gatewaySession.request('/api/assistant/profile', 'PATCH', JSON.stringify(patch));
      } catch (error) {
        if (!(error instanceof XopcHttpError) || error.status !== 409) throw new Error((error as Error).message);
        gatewaySession.assertConnection(connection);
        if (generation !== this.generation) return null;
        const refreshed = JSON.parse(await gatewaySession.request('/api/assistant')) as XopcAssistantResponse;
        gatewaySession.assertConnection(connection);
        if (generation !== this.generation) return null;
        if (!refreshed.ok || !refreshed.payload) throw new Error('ASSISTANT_PROFILE_CONFLICT');
        const retry = this.retryPatch(record, refreshed.payload, patch);
        raw = await gatewaySession.request('/api/assistant/profile', 'PATCH', JSON.stringify(retry));
      }
      const response = JSON.parse(raw) as XopcAssistantResponse;
      gatewaySession.assertConnection(connection);
      if (generation !== this.generation) return null;
      if (!response.ok || !response.payload) throw new Error(response.error ?? 'ASSISTANT_UNAVAILABLE');
      this.record = response.payload;
      return response.payload;
    } catch (error) {
      if (generation === this.generation) this.error = (error as Error).message;
      return null;
    } finally {
      if (generation === this.generation) this.saving = false;
    }
  }
}
