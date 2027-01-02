import { media } from '@kit.MediaKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { gatewaySession } from './gatewaySession';
import { realtimeClient } from './realtimeClient';
import { XopcHttpError } from './transport';
import { XopcEvent } from '../model/realtime';
import {
  XopcComplianceConfigState,
  XopcCompliancePolicySnapshot,
  buildMorseAiWavBuffer,
  defaultComplianceConfigState,
  isComplianceForbiddenError,
  parseComplianceConfigResponse,
} from '../model/compliance';

interface XopcCompliancePatchInner {
  profile: string;
}

interface XopcCompliancePatchPayload {
  compliance: XopcCompliancePatchInner;
}

@ObservedV2
export class XopcComplianceStore {
  @Trace config: XopcComplianceConfigState = defaultComplianceConfigState();
  @Trace loaded: boolean = false;
  @Trace saving: boolean = false;
  @Trace readOnly: boolean = false;
  @Trace permissionDetail: string = '';
  @Trace playingCue: boolean = false;
  @Trace error: string = '';

  private boundRealtime: boolean = false;
  private activeGatewayId: string = '';

  get policy(): XopcCompliancePolicySnapshot {
    return this.config.effective;
  }

  ensureBound(): void {
    if (this.boundRealtime) return;
    this.boundRealtime = true;
    realtimeClient.addEventListener((event: XopcEvent): void => {
      if (event.topic === 'gateway' && event.event === 'config.reload') {
        void this.refresh();
      }
    });
  }

  async refresh(): Promise<void> {
    this.ensureBound();
    const profile = gatewaySession.currentProfile();
    if (!profile) {
      this.activeGatewayId = '';
      this.config = defaultComplianceConfigState();
      this.loaded = false;
      return;
    }
    const targetId = profile.gatewayId;
    this.activeGatewayId = targetId;
    try {
      const raw = await gatewaySession.request('/api/config', 'GET', '');
      if (this.activeGatewayId !== targetId) return;
      const parsed = parseComplianceConfigResponse(raw);
      if (parsed) {
        this.config = parsed;
        this.loaded = true;
        this.readOnly = false;
        this.permissionDetail = '';
        this.error = '';
      }
    } catch (err) {
      if (this.activeGatewayId === targetId) {
        const status = err instanceof XopcHttpError ? err.status : 0;
        const msg = (err as Error).message || '';
        const body = err instanceof XopcHttpError ? err.body : '';
        const detail = body ? `${msg}: ${body}` : msg;
        if (isComplianceForbiddenError(status, detail)) {
          this.readOnly = true;
          this.permissionDetail = detail;
          this.error = '';
        } else {
          this.error = msg;
        }
      }
    }
  }

  async updateProfile(profileId: string): Promise<void> {
    if (this.config.locked || this.readOnly || this.saving) return;
    if (!gatewaySession.currentProfile()) return;
    this.saving = true;
    this.error = '';
    try {
      const body: XopcCompliancePatchPayload = { compliance: { profile: profileId } };
      await gatewaySession.request('/api/config', 'PATCH', JSON.stringify(body));
      await this.refresh();
    } catch (err) {
      const status = err instanceof XopcHttpError ? err.status : 0;
      const msg = (err as Error).message || '';
      const body = err instanceof XopcHttpError ? err.body : '';
      const detail = body ? `${msg}: ${body}` : msg;
      if (isComplianceForbiddenError(status, detail)) {
        this.readOnly = true;
        this.permissionDetail = detail;
        this.error = '';
      } else {
        this.error = msg;
      }
    } finally {
      this.saving = false;
    }
  }

  async playAudioCuePreview(context: common.Context): Promise<void> {
    this.playingCue = true;
    try {
      const voice = this.policy.voice;
      const wav = buildMorseAiWavBuffer(
        voice.audioCueFrequencyHz,
        voice.audioCueUnitMs,
        voice.audioCueRelativeDb,
      );
      const path = context.cacheDir + '/xopc-aigc-cue-' + Date.now() + '.wav';
      const file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(file.fd, wav);
      } finally {
        fs.closeSync(file);
      }
      const player = await media.createAVPlayer();
      let readFile: fs.File | undefined = undefined;
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        this.playingCue = false;
        void player.release().catch((_e: Error): void => {});
        if (readFile) {
          try {
            fs.closeSync(readFile);
          } catch (_) {}
          readFile = undefined;
        }
        try {
          fs.unlinkSync(path);
        } catch (_) {}
      };
      player.on('stateChange', (state: string): void => {
        if (state === 'initialized') {
          void player.prepare().catch((): void => cleanup());
        } else if (state === 'prepared') {
          void player.play().catch((): void => cleanup());
        } else if (state === 'completed' || state === 'error' || state === 'stopped') {
          cleanup();
        }
      });
      player.on('error', (): void => cleanup());
      readFile = fs.openSync(path, fs.OpenMode.READ_ONLY);
      player.fdSrc = { fd: readFile.fd, offset: 0, length: wav.byteLength };
    } catch (_) {
      this.playingCue = false;
      // Best-effort cue preview
    }
  }
}

export const complianceStore: XopcComplianceStore = new XopcComplianceStore();
