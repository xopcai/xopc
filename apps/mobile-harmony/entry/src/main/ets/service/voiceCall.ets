import { XopcClarificationCommand, XopcClarificationResponse } from '../model/clarification';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import { XopcVoiceTiming } from '../common/voiceTiming';
import { appSettings } from './settings';
import { gatewaySession } from './gatewaySession';
import { XopcHttpError } from './transport';
import { XopcChatRepository } from '../repository/chatRepository';
import { voiceCapture } from './voiceCapture';
import { chatReadAloud } from './chatReadAloud';
import {
  voiceCallAudio,
  XopcVoiceAudioCallbacks,
  XopcVoiceHeadsetAction,
  XopcVoiceNativeMediaConfig,
} from './voiceCallAudio';
import { xopcLinkTransport, xopcVoiceNative } from './xopcLinkNative';
import { XopcVoiceCallTransport, XopcVoiceSendResult } from './voiceCallTransport';
import { xopcVoiceShouldReconnect } from '../common/voiceRecovery';
import { XopcRoute } from '../model/gateway';
import {
  XopcVoiceApprovalDecision,
  XopcVoiceApprovalSource,
  XopcVoiceArtifact,
  XopcVoiceAudioFrame,
  XopcVoiceBargeInConfig,
  XopcVoiceCallTarget,
  XopcVoiceClarification,
  XopcVoiceClientCapabilities,
  XopcVoiceClientPayload,
  XopcVoiceErrorEnvelope,
  XopcVoiceMediaQuality,
  XopcVoicePendingApproval,
  XopcVoicePayload,
  XopcVoiceRiskLevel,
  XopcVoiceSentAttachment,
  XopcVoiceServerEvent,
  XopcVoiceSession,
  XopcVoiceSessionRequest,
  XopcVoiceTranscriptEntry,
} from '../model/voice';

const XOPC_PLAYED_ACK_INTERVAL_MS: number = 250;
const XOPC_DEFAULT_BARGE_IN_FADE_MS: number = 15;
const XOPC_NATIVE_STATS_POLL_INTERVAL_MS: number = 100;
const XOPC_MAX_BARGE_IN_PLAYED_MS: number = 3_600_000;
const XOPC_MAX_FALLBACK_REASON_LENGTH: number = 160;
const XOPC_MAX_TRANSCRIPT_HISTORY: number = 64;
const XOPC_MAX_ARTIFACTS: number = 32;
const XOPC_MAX_SENT_ATTACHMENTS: number = 16;
const XOPC_MAX_MULTIMODAL_REF_LENGTH: number = 128 * 1024;

interface XopcVoicePendingReply {
  event?: XopcVoiceServerEvent;
  frame?: XopcVoiceAudioFrame;
}

interface XopcVoiceNativeStatsMetrics {
  queuedFrames?: number;
}

interface XopcVoiceNativeOhAudioStats {
  running?: boolean;
  lastStreamId?: number;
  lastPlayedMs?: number;
  lastPlaybackState?: number;
}

interface XopcVoiceNativeStatsSnapshot {
  ok?: boolean;
  stats?: XopcVoiceNativeStatsMetrics;
  ohAudio?: XopcVoiceNativeOhAudioStats;
}

@ObservedV2
export class XopcVoiceCall {
  @Trace phase: string = 'idle';
  @Trace mode: string = 'auto';
  @Trace name: string = '';
  @Trace expanded: boolean = true;
  @Trace muted: boolean = false;
  @Trace held: boolean = false;
  @Trace speaker: boolean = false;
  @Trace startedAt: number = 0;
  @Trace connectedDurationMs: number = 0;
  @Trace connectedSince: number = 0;
  @Trace userText: string = '';
  @Trace assistantText: string = '';
  @Trace activity: string = '';
  @Trace error: string = '';
  @Trace responseId: string = '';
  @Trace responseStage: string = '';
  @Trace taskId: string = '';
  @Trace taskCancelling: boolean = false;
  @Trace networkQuality: string = 'good';
  @Trace mediaQuality?: XopcVoiceMediaQuality;
  @Trace route: string = 'system';
  @Trace clarification?: XopcVoiceClarification;
  @Trace pendingApprovals: XopcVoicePendingApproval[] = [];
  @Trace artifacts: XopcVoiceArtifact[] = [];
  @Trace transcriptHistory: XopcVoiceTranscriptEntry[] = [];
  @Trace sentAttachments: XopcVoiceSentAttachment[] = [];
  @Trace resumingSession: boolean = false;
  @Trace attachmentSending: boolean = false;
  private target?: XopcVoiceCallTarget;
  private session?: XopcVoiceSession;
  private supportedTimingMetrics: string[] = [];
  private transport?: XopcVoiceCallTransport;
  private context?: common.UIAbilityContext;
  private generation: number = 0;
  private appliedSpeaker: boolean = false;
  private speakerSwitch?: Promise<void>;
  private reconnectTimer: number = -1;
  private cleanup: Promise<void> = Promise.resolve();
  private releaseInProgress: boolean = false;
  private reconnectAttempt: number = 0;
  private connectedAt: number = 0;
  private queueTimer: number = -1;
  private responseDone: boolean = false;
  private receivedMs: number = 0;
  private playedMs: number = 0;
  private lastPlayedAckAt: number = 0;
  private lastAckedMs: number = 0;
  private pendingAckMs: number = 0;
  private ackTimer: number = -1;
  private pendingResponseId: string = '';
  private pendingReply: XopcVoicePendingReply[] = [];
  private pendingReplyBytes: number = 0;
  private limitTimer: number = -1;
  private congested: boolean = false;
  private appliedMuted?: boolean;
  private speechActive: boolean = false;
  private speakingUtterances: string[] = [];
  private timing: XopcVoiceTiming = new XopcVoiceTiming();
  private nativeMediaActive: boolean = false;
  private nativeStatsTimer: number = -1;
  private nativeStreamId: number = 0;
  private nativePlaybackObserved: boolean = false;
  private nativeDoneSilencePolls: number = 0;

  activeDurationMs(nowMs: number = Date.now()): number {
    if (this.phase === 'connected' && this.connectedSince > 0) {
      return this.connectedDurationMs + Math.max(0, nowMs - this.connectedSince);
    }
    return this.connectedDurationMs;
  }

  private freezeConnectedDuration(): void {
    if (this.connectedSince > 0) {
      this.connectedDurationMs += Math.max(0, Date.now() - this.connectedSince);
      this.connectedSince = 0;
    }
  }

  private extractHttpErrorCode(error: Error): string | undefined {
    if (!(error instanceof XopcHttpError) || !error.body) return undefined;
    try {
      const parsed = JSON.parse(error.body) as XopcVoiceErrorEnvelope;
      const code = parsed.error?.code;
      return typeof code === 'string' && code.trim() ? code.trim() : undefined;
    } catch (_error) {
      return undefined;
    }
  }

  async start(context: common.UIAbilityContext, target: XopcVoiceCallTarget): Promise<void> {
    if (this.phase !== 'idle') {
      this.expanded = true;
      return;
    }
    this.context = context;
    this.target = target;
    this.mode = target.mode;
    this.name = target.name;
    this.phase = 'connecting';
    this.expanded = true;
    this.muted = false;
    this.held = false;
    this.speaker = false;
    this.appliedSpeaker = false;
    this.startedAt = Date.now();
    this.connectedDurationMs = 0;
    this.connectedSince = 0;
    this.error = '';
    this.userText = '';
    this.assistantText = '';
    this.pendingApprovals = [];
    this.artifacts = [];
    this.transcriptHistory = [];
    this.sentAttachments = [];
    this.mediaQuality = undefined;
    this.resumingSession = false;
    this.attachmentSending = false;
    this.resetPlayedAck();
    this.reconnectAttempt = 0;
    await voiceCapture.cancel();
    await chatReadAloud.stop();
    await this.open(false);
  }

  private resolveP2pRoute(): XopcRoute | undefined {
    if (typeof gatewaySession.currentProfile !== 'function') return undefined;
    const profile = gatewaySession.currentProfile();
    if (!profile) return undefined;
    const active = profile.routes.find((item: XopcRoute): boolean => item.id === profile.activeRouteId);
    if (active?.p2pLink) return active;
    return profile.routes.find((item: XopcRoute): boolean => item.p2pLink !== undefined);
  }

  private canUseNativeQuicVoice(): boolean {
    return (
      xopcVoiceNative.isVoiceAvailable() &&
      xopcLinkTransport.hasActiveRuntime() &&
      this.resolveP2pRoute()?.p2pLink !== undefined
    );
  }

  private buildClientCapabilities(): XopcVoiceClientCapabilities {
    return {
      hardwareAec: true,
      localBargeInFade: true,
      richCards: true,
      multimodalInput: 'snapshot',
      platform: 'harmonyos',
    };
  }

  private buildNativeMediaConfig(session: XopcVoiceSession): XopcVoiceNativeMediaConfig | undefined {
    if (session.media?.transport !== 'quic-opus' || !session.media.quicMedia?.mediaToken) return undefined;
    const p2pLink = this.resolveP2pRoute()?.p2pLink;
    if (!p2pLink) return undefined;
    return {
      peerEndpointId: p2pLink.endpointId,
      relayUrl: p2pLink.relayUrl,
      sessionId: session.sessionId,
      mediaToken: session.media.quicMedia.mediaToken,
      connectionEpoch: session.connectionEpoch,
      sampleRateIn: session.inputFormat?.sampleRate ?? 16000,
      sampleRateOut: 24000,
      codec: session.media.codec || 'opus',
      opus: session.media.opus,
      runtimeKey: xopcLinkTransport.activeRuntimeKey(),
    };
  }

  private isBargeInEnabled(): boolean {
    const bargeIn = this.session?.bargeIn;
    if (!bargeIn) return false;
    return !!bargeIn.enabled;
  }

  private isAcousticInstantBargeIn(): boolean {
    const bargeIn = this.session?.bargeIn;
    if (!bargeIn) return false;
    return !!bargeIn.enabled && bargeIn.mode === 'acoustic_instant';
  }

  private bargeInFadeMs(): number {
    const bargeIn = this.session?.bargeIn;
    if (bargeIn && typeof bargeIn.localFadeMs === 'number' && bargeIn.localFadeMs >= 0) {
      return bargeIn.localFadeMs;
    }
    return XOPC_DEFAULT_BARGE_IN_FADE_MS;
  }

  private async open(recovering: boolean): Promise<void> {
    const target = this.target;
    const context = this.context;
    if (!target || !context) return;
    const generation = ++this.generation;
    this.phase = recovering ? 'recovering' : 'connecting';
    this.resumingSession = false;
    this.error = '';
    try {
      await new XopcChatRepository().materialize(target.conversationId, 'voice');
      const preferQuic = this.canUseNativeQuicVoice();
      const capabilities = this.buildClientCapabilities();
      const request: XopcVoiceSessionRequest = {
        purpose: 'conversation',
        conversationId: target.conversationId,
        language: appSettings.effectiveLanguage().startsWith('zh') ? 'zh' : 'en',
        supportedProtocolVersions: [4],
        mediaPreferences: preferQuic ? ['quic-opus', 'websocket-pcm'] : ['websocket-pcm'],
        clientCapabilities: capabilities,
      };
      const session = (
        JSON.parse(
          await gatewaySession.request(
            '/api/voice/realtime/sessions?include=timingMetrics',
            'POST',
            JSON.stringify(request),
          ),
        ) as XopcVoicePayload<XopcVoiceSession>
      ).payload;
      if (generation !== this.generation) {
        await this.cancelSession(session);
        return;
      }
      this.session = session;
      this.supportedTimingMetrics = session.timingMetrics ?? [];
      this.mode = 'natural';
      const auth = await gatewaySession.transferAuth();
      if (generation !== this.generation) return;
      const transport = new XopcVoiceCallTransport({
        onEvent: (event: XopcVoiceServerEvent): void => {
          if (generation === this.generation) this.onEvent(event);
        },
        onAudio: (frame: XopcVoiceAudioFrame): void => {
          if (generation === this.generation) this.onAudio(frame);
        },
        onClose: (reason: string): void => {
          if (generation === this.generation) {
            this.resumingSession = false;
            this.recover(reason);
          }
        },
        onRtt: (milliseconds: number): void => {
          if (generation === this.generation) {
            this.networkQuality = milliseconds > 800 ? 'degraded' : 'good';
          }
        },
        onReconnecting: (_attempt: number): void => {
          if (generation !== this.generation) return;
          this.resumingSession = true;
          this.phase = 'recovering';
          this.freezeConnectedDuration();
          this.syncInput();
        },
        onResumed: (connectionEpoch: number, _replayedEventCount: number): void => {
          if (generation !== this.generation) return;
          this.resumingSession = false;
          this.phase = 'connected';
          this.connectedSince = Date.now();
          this.error = '';
          if (this.session) {
            this.session.connectionEpoch = connectionEpoch;
          }
          if (typeof voiceCallAudio.updateEpoch === 'function') {
            voiceCallAudio.updateEpoch(connectionEpoch);
          }
          this.appliedMuted = undefined;
          this.syncInput();
        },
      });
      this.transport = transport;
      let transportConnected = false;
      let pendingNativeFallbackReason: string | undefined = undefined;
      const audioCallbacks: XopcVoiceAudioCallbacks = {
        onInput: (bytes: Uint8Array, capturedAtMs: number): void => {
          if (generation === this.generation) this.sendAudio(bytes, capturedAtMs);
        },
        onBuffered: (id: string, milliseconds: number): void => {
          if (generation === this.generation) this.buffered(id, milliseconds);
        },
        onPlayed: (id: string, milliseconds: number, source: string): void => {
          if (generation === this.generation) this.played(id, milliseconds, source);
        },
        onRoute: (route: string): void => {
          if (generation === this.generation) this.route = route;
        },
        onFailure: (reason: string): void => {
          if (generation === this.generation) {
            if (reason === 'ended') this.end();
            else this.recover(reason);
          }
        },
        onMediaPlay: (): void => {
          if (generation !== this.generation) return;
          if (this.held) this.setHeld(false);
          else if (this.muted) this.setMuted(false);
        },
        onMediaPause: (): void => {
          if (generation === this.generation) this.setHeld(true);
        },
        onMediaStop: (): void => {
          if (generation === this.generation) void this.end();
        },
        onToggleMute: (): void => {
          if (generation === this.generation) this.setMuted(!this.muted);
        },
        onHeadsetButton: (action: XopcVoiceHeadsetAction): void => {
          if (generation !== this.generation) return;
          if (action === 'hangup') void this.end();
          else if (action === 'toggle_hold') this.setHeld(!this.held);
          else this.setMuted(!this.muted);
        },
        onNativeFallback: (reason: string): void => {
          if (generation !== this.generation) return;
          this.nativeMediaActive = false;
          this.stopNativeStatsPolling();
          const normalized = (reason.trim() || 'OHAUDIO_FALLBACK').slice(0, XOPC_MAX_FALLBACK_REASON_LENGTH);
          if (!transportConnected) {
            pendingNativeFallbackReason = normalized;
            return;
          }
          this.emitNativeFallback(normalized);
        },
      };
      const nativeMedia = this.buildNativeMediaConfig(session);
      const audioStart =
        nativeMedia !== undefined
          ? voiceCallAudio.start(context, target.background, audioCallbacks, target.name, nativeMedia)
          : voiceCallAudio.start(context, target.background, audioCallbacks, target.name);
      await Promise.all<void>([
        transport.connect(auth.origin, session, recovering && this.reconnectAttempt % 2 === 1, capabilities),
        audioStart,
      ]);
      if (generation !== this.generation) return;
      transportConnected = true;
      if (pendingNativeFallbackReason !== undefined) {
        const fallbackReason = pendingNativeFallbackReason;
        pendingNativeFallbackReason = undefined;
        this.emitNativeFallback(fallbackReason);
      }
      this.nativeMediaActive =
        typeof voiceCallAudio.isNativeActive === 'function' ? voiceCallAudio.isNativeActive() : false;
      this.appliedSpeaker = false;
      if (this.speaker) {
        await voiceCallAudio.setSpeaker(true);
        if (generation === this.generation) this.appliedSpeaker = true;
      }
      await voiceCallAudio.ensurePlaybackReady();
      if (generation !== this.generation) return;
      const connectedTime = Date.now();
      this.phase = 'connected';
      this.connectedAt = connectedTime;
      this.connectedSince = connectedTime;
      const frp = /^https:\/\/[a-z0-9]{4,16}\.frp\.xopc\.ai\/?$/.test(auth.origin);
      hilog.info(
        0x0000,
        'XopcVoice',
        'Voice v4 ready, recovered: %{public}s, FRP: %{public}s',
        recovering ? 'yes' : 'no',
        frp ? 'yes' : 'no',
      );
      this.appliedMuted = undefined;
      this.syncInput();
      clearTimeout(this.limitTimer);
      this.limitTimer = setTimeout((): void => {
        if (generation === this.generation) this.pause('TIME_LIMIT');
      }, session.limits.maxSessionMs);
    } catch (error) {
      if (generation !== this.generation) return;
      const httpCode = this.extractHttpErrorCode(error as Error);
      const reason = httpCode || (error as Error).message || 'SERVICE_UNAVAILABLE';
      if (
        recovering &&
        (reason === 'SESSION_PREPARING' ||
          (error instanceof XopcHttpError && error.status === 409 && httpCode === 'SESSION_CONFLICT'))
      ) {
        await this.pause('NETWORK', true);
        return;
      }
      await this.pause(reason, xopcVoiceShouldReconnect(reason));
    }
  }

  private emitNativeFallback(reason: string): void {
    const normalized = (reason.trim() || 'OHAUDIO_FALLBACK').slice(0, XOPC_MAX_FALLBACK_REASON_LENGTH);
    this.transport?.send('media.transport.fallback', {
      from: 'quic-opus',
      to: 'websocket-pcm',
      reason: normalized,
    });
  }

  private startNativeStatsPolling(): void {
    if (!this.nativeMediaActive || !this.responseId || this.nativeStatsTimer !== -1) return;
    const generation = this.generation;
    this.nativeStatsTimer = setInterval((): void => {
      this.pollNativePlaybackStats(generation);
    }, XOPC_NATIVE_STATS_POLL_INTERVAL_MS);
  }

  private stopNativeStatsPolling(): void {
    if (this.nativeStatsTimer !== -1) {
      clearInterval(this.nativeStatsTimer);
      this.nativeStatsTimer = -1;
    }
  }

  private pollNativePlaybackStats(generation: number): void {
    if (generation !== this.generation || !this.nativeMediaActive || !this.responseId) {
      this.stopNativeStatsPolling();
      return;
    }
    const raw = typeof voiceCallAudio.getNativeStats === 'function' ? voiceCallAudio.getNativeStats() : '';
    if (!raw) {
      if (this.responseDone) {
        this.nativeDoneSilencePolls += 1;
        if (this.nativePlaybackObserved || this.nativeDoneSilencePolls >= 2) {
          this.finishResponse();
        }
      }
      return;
    }
    let snapshot: XopcVoiceNativeStatsSnapshot;
    try {
      snapshot = JSON.parse(raw) as XopcVoiceNativeStatsSnapshot;
    } catch (_error) {
      return;
    }
    const oh = snapshot.ohAudio;
    const playbackState = typeof oh?.lastPlaybackState === 'number' ? oh.lastPlaybackState : 0;
    const lastPlayedMs = typeof oh?.lastPlayedMs === 'number' ? oh.lastPlayedMs : 0;
    const lastStreamId = typeof oh?.lastStreamId === 'number' ? oh.lastStreamId : 0;
    const queuedFrames = typeof snapshot.stats?.queuedFrames === 'number' ? snapshot.stats.queuedFrames : 0;
    const streamMatches = this.nativeStreamId === 0 || lastStreamId === 0 || lastStreamId === this.nativeStreamId;
    const isPlaying = playbackState === 1 || playbackState === 2 || playbackState === 3;
    const hasQueued = queuedFrames > 0;

    if ((isPlaying || hasQueued) && streamMatches) {
      this.nativePlaybackObserved = true;
      this.nativeDoneSilencePolls = 0;
      if (lastPlayedMs > this.playedMs) {
        this.playedMs = lastPlayedMs;
      }
      if (isPlaying || lastPlayedMs > 0) {
        this.responseStage = 'speaking';
      } else if (this.responseStage !== 'speaking') {
        this.responseStage = 'buffering';
      }
      return;
    }

    if (this.responseDone) {
      if (streamMatches && lastPlayedMs > this.playedMs) {
        this.playedMs = lastPlayedMs;
      }
      this.nativeDoneSilencePolls += 1;
      if (this.nativePlaybackObserved || this.nativeDoneSilencePolls >= 2) {
        this.finishResponse();
      }
    }
  }

  private sendAudio(bytes: Uint8Array, capturedAtMs?: number): void {
    if (this.inputBlocked() || this.nativeMediaActive) return;
    const result = this.transport?.audio(bytes, capturedAtMs);
    if (result) this.applyQuality(result);
  }

  private applyQuality(result: XopcVoiceSendResult): void {
    this.networkQuality = result.quality;
    if (result.quality === 'good' || result.accepted || this.congested) return;
    this.congested = true;
    this.syncInput();
    hilog.warn(
      0x0000,
      'XopcVoice',
      'Voice input paused for congestion: %{public}s',
      JSON.stringify(this.transport?.inputDiagnostics()),
    );
    this.reportTurnError('INPUT_DROPPED');
    clearInterval(this.queueTimer);
    const generation = this.generation;
    this.queueTimer = setInterval((): void => {
      if (generation !== this.generation || this.phase !== 'connected') return;
      if ((this.transport?.inputQueueAgeMs() ?? 1000) >= 80) return;
      clearInterval(this.queueTimer);
      this.queueTimer = -1;
      this.networkQuality = 'good';
      this.congested = false;
      this.syncInput();
    }, 50);
  }

  private inputBlocked(): boolean {
    return this.phase !== 'connected' || this.muted || this.held || this.congested || !!this.clarification;
  }

  private syncInput(): void {
    const muted = this.inputBlocked();
    voiceCallAudio.setMuted(muted);
    if (muted) this.setSpeechActive(false);
    if (muted === this.appliedMuted || !this.transport) return;
    this.appliedMuted = muted;
    this.transport.send('input.mute', { muted });
  }

  private setSpeechActive(value: boolean): void {
    this.speechActive = value;
    if (!value) this.speakingUtterances = [];
    voiceCallAudio.duck(value && !!this.responseId && this.receivedMs > this.playedMs && this.isBargeInEnabled());
  }

  private now(): number {
    return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false);
  }

  private upsertTranscript(id: string, role: 'user' | 'assistant', text: string, finalized: boolean): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const timestampMs = Date.now();
    const existingIdx = this.transcriptHistory.findIndex((item: XopcVoiceTranscriptEntry): boolean => item.id === id);
    const entry: XopcVoiceTranscriptEntry = { id, role, text: trimmed, finalized, timestampMs };
    if (existingIdx >= 0) {
      const next = this.transcriptHistory.slice();
      next[existingIdx] = entry;
      this.transcriptHistory = next;
    } else {
      const next = this.transcriptHistory.concat([entry]);
      this.transcriptHistory =
        next.length > XOPC_MAX_TRANSCRIPT_HISTORY ? next.slice(next.length - XOPC_MAX_TRANSCRIPT_HISTORY) : next;
    }
  }

  private onAudio(frame: XopcVoiceAudioFrame): void {
    const durationMs = this.timing.received(frame.responseId, this.now());
    if (durationMs !== undefined) {
      this.transport?.send('session.metric', {
        responseId: frame.responseId,
        metric: 'speech_end_to_audio_received',
        durationMs: Math.min(600000, durationMs),
      });
    }
    if (this.pendingResponseId && frame.responseId === this.pendingResponseId) {
      this.deferReply({ frame }, frame.audio.byteLength);
      return;
    }
    if (!this.responseId || frame.responseId !== this.responseId) return;
    this.receivedMs += frame.durationMs;
    this.responseStage = this.playedMs ? 'speaking' : 'buffering';
    this.setSpeechActive(this.speechActive);
    voiceCallAudio.enqueue(frame.responseId, frame.audio);
  }

  private played(id: string, milliseconds: number, source: string = 'timestamp'): void {
    this.timing.played(id, milliseconds, this.now(), source);
    if (id !== this.responseId) return;
    this.playedMs = milliseconds;
    this.responseStage = 'speaking';
    if (this.responseDone && milliseconds >= this.receivedMs) this.finishResponse();
  }

  private resetPlayedAck(): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = -1;
    this.lastPlayedAckAt = 0;
    this.lastAckedMs = 0;
    this.pendingAckMs = 0;
  }

  private flushPlayedAck(id: string): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = -1;
    if (!id || id !== this.responseId) return;
    const ms = Math.max(this.pendingAckMs, this.playedMs);
    if (ms <= this.lastAckedMs) return;
    this.lastAckedMs = ms;
    this.lastPlayedAckAt = this.now();
    this.transport?.send('response.audio.played', { responseId: id, playedDurationMs: ms });
  }

  private buffered(id: string, milliseconds: number): void {
    const durationMs = this.timing.buffered(id, milliseconds, this.now());
    if (durationMs !== undefined && this.supportedTimingMetrics.includes('speech_end_to_audio_buffered')) {
      this.transport?.send('session.metric', {
        responseId: id,
        metric: 'speech_end_to_audio_buffered',
        durationMs: Math.min(600000, durationMs),
      });
    }
    if (id !== this.responseId) return;
    // Throttle renderer-owned audio acks (~250 ms) while still flushing promptly on completion.
    this.pendingAckMs = Math.max(this.pendingAckMs, milliseconds);
    const now = this.now();
    if (this.lastPlayedAckAt === 0 || now - this.lastPlayedAckAt >= XOPC_PLAYED_ACK_INTERVAL_MS) {
      this.flushPlayedAck(id);
    } else if (this.ackTimer === -1) {
      const generation = this.generation;
      const delay = Math.max(1, XOPC_PLAYED_ACK_INTERVAL_MS - (now - this.lastPlayedAckAt));
      this.ackTimer = setTimeout((): void => {
        this.ackTimer = -1;
        if (generation === this.generation && id === this.responseId) {
          this.flushPlayedAck(id);
        }
      }, delay);
    }
  }

  private onEvent(event: XopcVoiceServerEvent): void {
    const payload = event.payload;
    if (event.type === 'session.resumed') {
      this.resumingSession = false;
      if (payload.connectionEpoch !== undefined && this.session) {
        this.session.connectionEpoch = payload.connectionEpoch;
      }
      if (payload.bargeIn && this.session) {
        this.session.bargeIn = payload.bargeIn;
      }
      if (payload.media && this.session) {
        this.session.media = payload.media;
      }
      return;
    }
    if (event.type === 'session.context_updated') {
      hilog.info(0x0000, 'XopcVoice', 'Voice context hot-updated: %{public}s', payload.reason ?? 'unknown');
      return;
    }
    if (event.type === 'media.quality') {
      const level = payload.level ?? 'good';
      this.mediaQuality = {
        rttMs: payload.rttMs ?? 0,
        jitterMs: payload.jitterMs ?? 0,
        packetLossPct: payload.packetLossPct ?? 0,
        plcRatePct: payload.plcRatePct ?? 0,
        pathKind: payload.pathKind ?? 'unknown',
        level,
      };
      this.networkQuality = level === 'poor' ? 'critical' : level === 'fair' ? 'degraded' : 'good';
      return;
    }
    if (event.type === 'approval.requested' && payload.requestId) {
      const riskLevel: XopcVoiceRiskLevel =
        payload.riskLevel === 'high' || payload.riskLevel === 'low' || payload.riskLevel === 'medium'
          ? payload.riskLevel
          : 'medium';
      const allowVoiceConfirm = riskLevel === 'high' ? false : !!payload.allowVoiceConfirm;
      const item: XopcVoicePendingApproval = {
        requestId: payload.requestId,
        taskId: payload.taskId,
        responseId: payload.responseId,
        kind: payload.kind ?? 'approval',
        title: payload.title ?? payload.operation ?? '',
        summary: payload.summary ?? payload.question ?? '',
        operation: payload.operation ?? '',
        target: payload.target,
        impact: payload.impact,
        riskLevel,
        allowVoiceConfirm,
        argumentsPreview: payload.argumentsPreview,
        choices: payload.choices ?? payload.choiceDetails,
        recommendedChoiceId: payload.recommendedChoiceId,
        version: payload.version ?? 1,
        createdAt: payload.createdAt ?? Date.now(),
        expiresAt: payload.expiresAt,
      };
      const filtered = this.pendingApprovals.filter(
        (existing: XopcVoicePendingApproval): boolean => existing.requestId !== item.requestId,
      );
      this.pendingApprovals = filtered.concat([item]);
      return;
    }
    if (event.type === 'approval.resolved' && payload.requestId) {
      this.pendingApprovals = this.pendingApprovals.filter(
        (item: XopcVoicePendingApproval): boolean => item.requestId !== payload.requestId,
      );
      if (this.clarification?.id === payload.requestId) {
        this.clarification = undefined;
        this.syncInput();
      }
      return;
    }
    if (event.type === 'agent.artifact' && payload.artifactId) {
      const preview = payload.preview ?? payload.content ?? '';
      const content = payload.content ?? payload.preview ?? '';
      const artifact: XopcVoiceArtifact = {
        artifactId: payload.artifactId,
        taskId: payload.taskId ?? this.taskId,
        kind: payload.kind ?? 'card',
        title: payload.title ?? '',
        preview,
        content,
        mimeType: payload.mimeType,
        url: payload.url ?? payload.openUri,
        openUri: payload.openUri ?? payload.url,
        createdAt: Date.now(),
      };
      const filtered = this.artifacts.filter(
        (existing: XopcVoiceArtifact): boolean => existing.artifactId !== artifact.artifactId,
      );
      const next = filtered.concat([artifact]);
      this.artifacts = next.length > XOPC_MAX_ARTIFACTS ? next.slice(next.length - XOPC_MAX_ARTIFACTS) : next;
      return;
    }

    if (event.type === 'response.created' && payload.responseId) this.timing.created(payload.responseId, this.now());
    if (event.type === 'input.speech_started' && !this.inputBlocked()) {
      if (
        [
          'INPUT_DROPPED',
          'INPUT_BACKPRESSURE',
          'EMPTY_UTTERANCE',
          'RESPONSE_FAILED',
          'NO_RESPONSE_AUDIO',
          'VOICE_CONFIRM_NOT_ALLOWED',
          'ATTACHMENT_TOO_LARGE',
        ].includes(this.error)
      ) {
        this.error = '';
      }
      const id = payload.utteranceId ?? '';
      if (!this.speakingUtterances.includes(id) && this.speakingUtterances.length < 32) {
        this.speakingUtterances.push(id);
      }
      this.timing.speechStarted();
      if (this.isAcousticInstantBargeIn() && !!this.responseId && (this.receivedMs > this.playedMs || this.nativeMediaActive)) {
        void this.triggerLocalBargeIn();
      } else {
        this.setSpeechActive(true);
      }
    } else if (
      event.type === 'input.speech_stopped' &&
      !this.inputBlocked() &&
      this.speakingUtterances.includes(payload.utteranceId ?? '')
    ) {
      const id = payload.utteranceId ?? '';
      this.speakingUtterances = this.speakingUtterances.filter((value: string): boolean => value !== id);
      if (!this.speakingUtterances.length) {
        this.timing.speechStopped(this.now());
        this.setSpeechActive(false);
      }
    }
    if (this.pendingResponseId && payload.responseId === this.pendingResponseId) {
      this.deferReply({ event }, JSON.stringify(event).length * 2);
      return;
    }
    if (event.type === 'input.transcript.delta' || event.type === 'input.transcript.final') {
      const text = (payload.text ?? '').slice(-32000);
      this.userText = text;
      const entryId = 'user:' + (payload.utteranceId || 'latest');
      this.upsertTranscript(entryId, 'user', text, event.type === 'input.transcript.final');
    } else if (event.type === 'response.created') {
      if (this.responseId && payload.responseId !== this.responseId) {
        // Server completion acknowledges buffered audio; the native renderer may still be draining.
        if (this.responseDone && payload.responseId && !this.pendingResponseId) {
          hilog.info(0x0000, 'XopcVoice', 'Voice reply queued behind playback: %{public}s', payload.responseId);
          this.pendingResponseId = payload.responseId;
          this.deferReply({ event }, JSON.stringify(event).length * 2);
          return;
        }
        if (payload.responseId) this.transport?.send('response.stop_playback', { responseId: payload.responseId });
        return;
      }
      this.resetPlayedAck();
      this.responseId = payload.responseId ?? '';
      this.assistantText = '';
      this.activity = '';
      this.error = '';
      hilog.info(0x0000, 'XopcVoice', 'Voice reply started: %{public}s', this.responseId);
      this.responseStage = 'thinking';
      this.receivedMs = 0;
      this.playedMs = 0;
      this.responseDone = false;
      this.nativeStreamId = payload.streamId ?? 0;
      this.nativePlaybackObserved = false;
      this.nativeDoneSilencePolls = 0;
      if (this.nativeMediaActive) {
        this.startNativeStatsPolling();
      }
    } else if (event.type === 'response.text.delta' && payload.responseId === this.responseId) {
      this.assistantText = (this.assistantText + (payload.delta ?? '')).slice(-32000);
      this.upsertTranscript('assistant:' + this.responseId, 'assistant', this.assistantText, false);
    } else if (event.type === 'response.text.done' && payload.responseId === this.responseId) {
      if (this.assistantText) {
        this.upsertTranscript('assistant:' + this.responseId, 'assistant', this.assistantText, true);
      }
    } else if (event.type === 'response.audio.started') {
      if (payload.format?.sampleRate !== 24000) {
        this.pause('UNSUPPORTED_FORMAT');
      } else if (payload.responseId === this.responseId && payload.streamId !== undefined) {
        this.nativeStreamId = payload.streamId;
      }
    } else if (event.type === 'task.created') {
      this.taskId = payload.taskId ?? '';
      this.taskCancelling = false;
    } else if (event.type === 'task.activity' && payload.taskId === this.taskId) {
      this.activity = payload.status === 'running' ? (payload.toolName ?? '') : '';
    } else if (event.type === 'task.done' && payload.taskId === this.taskId) {
      this.taskId = '';
      this.taskCancelling = false;
      this.activity = '';
    } else if (event.type === 'response.clarification' && payload.responseId === this.responseId) {
      this.clarification = {
        id: payload.requestId ?? '',
        conversationId: this.target?.conversationId ?? '',
        status: 'open',
        question: payload.question ?? '',
        choiceDetails: payload.choiceDetails,
        interactionMode: payload.interactionMode,
        recommendedChoiceId: payload.recommendedChoiceId,
        approval: payload.approval,
        expiresAt: payload.expiresAt,
        version: payload.version ?? 1,
        kind: payload.kind ?? 'input',
      };
      this.syncInput();
    } else if (event.type === 'response.cancelled' && payload.responseId === this.responseId) {
      if (typeof voiceCallAudio.bargeInFade === 'function' && (this.receivedMs > this.playedMs || this.nativeMediaActive)) {
        void voiceCallAudio.bargeInFade(this.nativeStreamId, this.bargeInFadeMs());
      } else {
        voiceCallAudio.flush();
      }
      this.finishResponse('cancelled');
    } else if (event.type === 'response.done' && payload.responseId === this.responseId) {
      this.responseDone = true;
      if (this.assistantText) {
        this.upsertTranscript('assistant:' + this.responseId, 'assistant', this.assistantText, true);
      }
      this.flushPlayedAck(this.responseId);
      if (payload.audio === false && this.assistantText) this.reportTurnError('NO_RESPONSE_AUDIO');
      if (!payload.audio) {
        this.finishResponse();
      } else if (this.nativeMediaActive) {
        this.startNativeStatsPolling();
      } else if (this.playedMs >= this.receivedMs) {
        this.finishResponse();
      } else {
        voiceCallAudio.finish(this.responseId);
      }
    } else if (event.type === 'session.error' && payload.recoverable) {
      this.reportTurnError(payload.code ?? 'SERVICE_UNAVAILABLE');
    }
  }

  private reportTurnError(code: string): void {
    this.error = code;
    hilog.warn(
      0x0000,
      'XopcVoice',
      'Voice turn issue: %{public}s',
      JSON.stringify({
        code,
        mode: this.mode,
        sessionId: this.session?.sessionId,
        responseId: this.responseId,
        phase: this.phase,
        networkQuality: this.networkQuality,
        route: this.route,
      }),
    );
  }

  private finishResponse(outcome: string = 'completed'): void {
    this.stopNativeStatsPolling();
    if (outcome === 'completed' && this.responseId) this.flushPlayedAck(this.responseId);
    this.resetPlayedAck();
    if (this.responseId) hilog.info(0x0000, 'XopcVoice', 'Voice reply playback finished: %{public}s', this.responseId);
    const report = this.timing.finish(this.responseId, this.mode, this.route, outcome);
    if (report) hilog.info(0x0000, 'XopcVoice', 'Voice timing: %{public}s', JSON.stringify(report));
    voiceCallAudio.duck(false);
    this.responseId = '';
    this.responseStage = '';
    this.activity = '';
    this.responseDone = false;
    this.receivedMs = 0;
    this.playedMs = 0;
    this.nativeStreamId = 0;
    this.nativePlaybackObserved = false;
    this.nativeDoneSilencePolls = 0;
    const pending = this.pendingReply;
    this.pendingReply = [];
    this.pendingResponseId = '';
    this.pendingReplyBytes = 0;
    for (const item of pending) {
      if (item.event) this.onEvent(item.event);
      else if (item.frame) this.onAudio(item.frame);
    }
  }

  private deferReply(item: XopcVoicePendingReply, bytes: number): void {
    if (this.pendingReply.length >= 1024 || this.pendingReplyBytes + bytes > 256000) {
      this.pause('PLAYBACK_FAILED');
      return;
    }
    this.pendingReply.push(item);
    this.pendingReplyBytes += bytes;
  }

  setMuted(value: boolean): void {
    if (this.muted === value) return;
    this.muted = value;
    this.syncInput();
    if (typeof voiceCallAudio.syncMediaSessionState === 'function') {
      voiceCallAudio.syncMediaSessionState(this.muted, this.held);
    }
  }

  setHeld(value: boolean): void {
    if (this.phase !== 'connected' || this.held === value) return;
    this.held = value;
    this.syncInput();
    if (value && this.responseId) {
      if (typeof voiceCallAudio.bargeInFade === 'function') {
        void voiceCallAudio.bargeInFade(this.nativeStreamId, this.bargeInFadeMs());
      } else {
        void voiceCallAudio.flush();
      }
    }
    if (typeof voiceCallAudio.syncMediaSessionState === 'function') {
      voiceCallAudio.syncMediaSessionState(this.muted, this.held);
    }
  }

  async triggerLocalBargeIn(peakRms?: number): Promise<void> {
    const id = this.responseId;
    if (!id) return;
    const generation = this.generation;
    const fadeMs = this.bargeInFadeMs();
    let rawPlayedDurationMs: number;
    if (typeof voiceCallAudio.bargeInFade === 'function') {
      rawPlayedDurationMs = await voiceCallAudio.bargeInFade(this.nativeStreamId, fadeMs);
    } else {
      await voiceCallAudio.flush();
      rawPlayedDurationMs = this.playedMs;
    }
    if (generation !== this.generation) return;
    const playedDurationMs = Number.isFinite(rawPlayedDurationMs)
      ? Math.max(0, Math.min(XOPC_MAX_BARGE_IN_PLAYED_MS, Math.round(rawPlayedDurationMs)))
      : 0;
    this.finishResponse('barge_in');
    this.transport?.send('barge_in.local', {
      responseId: id,
      playedDurationMs,
      detectedAtMs: Date.now(),
      peakRms,
    });
  }

  setSpeaker(value: boolean): void {
    if (this.phase !== 'connected' || this.speaker === value) return;
    this.speaker = value;
    if (this.error === 'ROUTE_CHANGE_FAILED') this.error = '';
    if (this.speakerSwitch) return;
    const generation = this.generation;
    this.speakerSwitch = this.applySpeaker(generation).finally((): void => {
      this.speakerSwitch = undefined;
    });
  }

  private async applySpeaker(generation: number): Promise<void> {
    while (generation === this.generation && this.speaker !== this.appliedSpeaker) {
      const requested = this.speaker;
      try {
        await voiceCallAudio.setSpeaker(requested);
        if (generation !== this.generation) return;
        this.appliedSpeaker = requested;
      } catch (_error) {
        if (generation !== this.generation) return;
        if (this.speaker === requested) {
          this.speaker = this.appliedSpeaker;
          this.error = 'ROUTE_CHANGE_FAILED';
        }
      }
    }
  }

  async stopReply(): Promise<void> {
    const id = this.responseId;
    if (!id) return;
    const startedAt = this.now();
    const generation = this.generation;
    const flushing = voiceCallAudio.flush();
    this.finishResponse('client_cancelled');
    this.transport?.send('response.stop_playback', { responseId: id });
    await flushing;
    if (generation !== this.generation) return;
    this.transport?.send('session.metric', { responseId: id, metric: 'local_stop', durationMs: this.now() - startedAt });
  }

  cancelTask(): void {
    if (!this.taskId || this.taskCancelling) return;
    this.taskCancelling = true;
    this.transport?.send('task.cancel', { taskId: this.taskId });
  }

  requiresButtonApproval(approval: XopcVoicePendingApproval): boolean {
    return approval.riskLevel === 'high' || !approval.allowVoiceConfirm;
  }

  submitApprovalDecision(
    requestId: string,
    decision: XopcVoiceApprovalDecision,
    source: XopcVoiceApprovalSource = 'tap',
    spokenUtteranceId?: string,
  ): boolean {
    if (this.phase !== 'connected' || !this.transport) return false;
    const approval = this.pendingApprovals.find(
      (item: XopcVoicePendingApproval): boolean => item.requestId === requestId,
    );
    if (!approval) return false;
    // Safety guard: high-risk or non-voice-confirmable actions must be confirmed via explicit button tap.
    if (source === 'voice' && this.requiresButtonApproval(approval)) {
      this.reportTurnError('VOICE_CONFIRM_NOT_ALLOWED');
      return false;
    }
    const payload: XopcVoiceClientPayload = {
      requestId,
      decision,
      source,
    };
    if (spokenUtteranceId) payload.spokenUtteranceId = spokenUtteranceId;
    this.transport.send('approval.decision', payload);
    this.pendingApprovals = this.pendingApprovals.filter(
      (item: XopcVoicePendingApproval): boolean => item.requestId !== requestId,
    );
    return true;
  }

  sendMultimodalAttachment(
    mimeType: string,
    dataBase64: string,
    caption?: string,
    kind: 'image' | 'screen' = 'image',
  ): XopcVoiceSentAttachment | undefined {
    if (this.phase !== 'connected' || !this.transport) return undefined;
    const normalizedMime = mimeType.trim() || 'image/jpeg';
    const trimmedData = dataBase64.trim();
    if (!trimmedData) return undefined;
    const urlOrBase64Ref =
      trimmedData.startsWith('data:') || trimmedData.startsWith('http://') || trimmedData.startsWith('https://')
        ? trimmedData
        : 'data:' + normalizedMime + ';base64,' + trimmedData;
    if (urlOrBase64Ref.length > XOPC_MAX_MULTIMODAL_REF_LENGTH) {
      this.reportTurnError('ATTACHMENT_TOO_LARGE');
      return undefined;
    }
    const attachmentId = util.generateRandomUUID();
    const payload: XopcVoiceClientPayload = {
      attachmentId,
      mimeType: normalizedMime,
      kind,
      urlOrBase64Ref,
    };
    const trimmedCaption = caption?.trim();
    if (trimmedCaption) payload.caption = trimmedCaption.slice(0, 2000);
    this.transport.send('input.multimodal_attachment', payload);
    const approxBytes = Math.floor((trimmedData.length * 3) / 4);
    const entry: XopcVoiceSentAttachment = {
      attachmentId,
      mimeType: normalizedMime,
      kind,
      caption: trimmedCaption ? trimmedCaption.slice(0, 2000) : undefined,
      byteLength: approxBytes,
      sentAtMs: Date.now(),
    };
    const next = this.sentAttachments.concat([entry]);
    this.sentAttachments =
      next.length > XOPC_MAX_SENT_ATTACHMENTS ? next.slice(next.length - XOPC_MAX_SENT_ATTACHMENTS) : next;
    return entry;
  }

  @Trace clarificationBusy: boolean = false;
  private clarificationSignature: string = '';
  private clarificationIdentity: string = '';
  async submitClarification(command: XopcClarificationCommand): Promise<void> {
    const clarification = this.clarification;
    if (
      !clarification ||
      !this.target ||
      this.clarificationBusy ||
      (clarification.expiresAt !== undefined && clarification.expiresAt <= Date.now())
    ) {
      return;
    }
    if (clarification.kind === 'approval' && command.action === 'agent_decide') return;
    const signature = JSON.stringify([clarification.id, clarification.version, command]);
    if (signature !== this.clarificationSignature) {
      this.clarificationSignature = signature;
      this.clarificationIdentity = util.generateRandomUUID();
    }
    const body: XopcClarificationResponse = {
      action: command.action,
      response: command.response,
      decision: command.decision,
      expectedVersion: clarification.version,
      idempotencyKey: this.clarificationIdentity,
    };
    this.clarificationBusy = true;
    try {
      await gatewaySession.request(
        '/api/clarifications/' + encodeURIComponent(clarification.id) + '/responses',
        'POST',
        JSON.stringify(body),
      );
      if (this.clarification?.id !== clarification.id) return;
      this.clarification = undefined;
      this.clarificationSignature = '';
      this.syncInput();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.clarificationBusy = false;
    }
  }

  private recover(reason: string): void {
    if (!xopcVoiceShouldReconnect(reason)) {
      this.pause(reason);
      return;
    }
    if (this.connectedAt && Date.now() - this.connectedAt >= 30000) this.reconnectAttempt = 0;
    this.pause(reason, true);
  }

  async resume(): Promise<void> {
    if (this.phase !== 'paused' && this.phase !== 'recovering') return;
    await this.cleanup;
    if (this.phase !== 'paused' && this.phase !== 'recovering') return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = -1;
    await this.open(true);
  }

  private async pause(reason: string, reconnect: boolean = false): Promise<void> {
    if (this.phase === 'idle' || this.phase === 'ending' || this.releaseInProgress) return;
    this.releaseInProgress = true;
    this.freezeConnectedDuration();
    this.error = reason;
    this.phase = reconnect ? 'recovering' : 'paused';
    this.resumingSession = false;
    hilog.info(0x0000, 'XopcVoice', 'Voice recovery started: %{public}s', reason);
    const oldSession = this.session;
    this.session = undefined;
    this.cleanup = this.releaseSession(oldSession, reconnect);
    const generation = this.generation;
    await this.cleanup;
    this.releaseInProgress = false;
    if (generation !== this.generation || this.phase === 'idle' || this.phase === 'ending') return;
    if (!reconnect || this.reconnectAttempt >= 5) {
      this.phase = 'paused';
      return;
    }
    const delays: number[] = [500, 1000, 2000, 4000, 8000];
    const delay = delays[this.reconnectAttempt++];
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout((): void => {
      if (this.phase === 'recovering') this.open(true);
    }, delay);
  }

  onBackground(): void {
    if (this.target && (!this.target.background || voiceCallAudio.backgroundFailed) && this.phase !== 'idle') {
      this.pause('background');
    }
  }

  onForeground(): void {
    if (this.phase === 'paused' && this.error === 'background') this.resume();
  }

  async end(): Promise<void> {
    if (this.phase === 'idle') return;
    this.freezeConnectedDuration();
    this.phase = 'ending';
    ++this.generation;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.queueTimer);
    clearTimeout(this.limitTimer);
    this.limitTimer = -1;
    this.stopNativeStatsPolling();
    this.resetPlayedAck();
    await this.cleanup;
    this.transport?.send('session.stop', { reason: 'user_finished' });
    const session = this.session;
    await this.release(false);
    if (session) await this.cancelSession(session);
    this.target = undefined;
    this.context = undefined;
    this.session = undefined;
    this.phase = 'idle';
    this.error = '';
    this.connectedDurationMs = 0;
    this.connectedSince = 0;
    this.responseId = '';
    this.taskId = '';
    this.clarification = undefined;
    this.pendingApprovals = [];
    this.artifacts = [];
    this.transcriptHistory = [];
    this.sentAttachments = [];
    this.mediaQuality = undefined;
    this.resumingSession = false;
    this.attachmentSending = false;
  }

  private async releaseSession(session: XopcVoiceSession | undefined, reconnect: boolean): Promise<void> {
    const cancellation = session ? this.cancelSession(session) : undefined;
    await this.release(reconnect);
    if (!reconnect) await cancellation;
  }

  private async release(reconnect: boolean): Promise<void> {
    ++this.generation;
    this.freezeConnectedDuration();
    this.stopNativeStatsPolling();
    this.resetPlayedAck();
    clearInterval(this.queueTimer);
    this.queueTimer = -1;
    this.pendingReply = [];
    this.pendingResponseId = '';
    this.pendingReplyBytes = 0;
    this.finishResponse('session_released');
    this.supportedTimingMetrics = [];
    this.timing.reset();
    this.setSpeechActive(false);
    this.congested = false;
    this.appliedMuted = undefined;
    this.held = false;
    this.nativeMediaActive = false;
    this.resumingSession = false;
    this.taskId = '';
    this.taskCancelling = false;
    this.clarification = undefined;
    this.pendingApprovals = [];
    clearTimeout(this.limitTimer);
    this.limitTimer = -1;
    const transport = this.transport;
    this.transport = undefined;
    const closing = transport?.close();
    if (!reconnect) await closing;
    await this.speakerSwitch;
    await voiceCallAudio.stop();
  }

  private async cancelSession(session: XopcVoiceSession): Promise<void> {
    try {
      await gatewaySession.request(
        '/api/voice/realtime/sessions/cancel',
        'POST',
        JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
      );
    } catch (_error) {}
  }
}

export const voiceCall: XopcVoiceCall = new XopcVoiceCall();
