import { assertProviderUsage } from '../../providers/model-usage.js';
import crypto from 'node:crypto';
import WebSocket from 'ws';

import { createLogger } from '../../utils/logger.js';
import { AudioPlaybackWindow } from './audio-playback-window.js';
import { PlaybackEchoCandidates } from './playback-echo.js';
import { TurnCoordinator } from './turnPolicy.js';
import { createSemanticTurnPolicy, type SemanticTurnEvaluator } from './semanticTurnDetector.js';
import { PcmFrameBuffer } from './pcmFrameBuffer.js';
import type { VoiceEngine, VoiceEventSink } from './engine.js';
import type { OmniRoute } from './omniRoute.js';
import {
  NaturalAgentTools,
  getNaturalAgentToolDefinitions,
  type NaturalToolCall,
} from './naturalAgentTools.js';
import type { VoiceFastPathService } from './fast-path-tools.js';
import type { VoiceAgentBroker } from './agentBroker.js';
import type { VoiceBargeInMode } from '@xopcai/realtime-protocol/voice';
import { voiceTelemetry } from './telemetry.js';
import { formatVoiceReferenceText } from './voice-reference-text.js';

const log = createLogger('Voice:Omni');
const EMPTY_RUN_IDS: ReadonlySet<string> = new Set();
// Generation can outrun playback. Keep one minute of PCM, while the client window stays two seconds.
const MAX_QUEUED_AUDIO_BYTES = 24_000 * 2 * 60;
// About two seconds of 16 kHz PCM, including one maximum-size client frame.
const MAX_PENDING_INPUT_BYTES = 64 * 1024;
const UPLOAD_TIMEOUT_MS = 10_000;
const RESPONSE_START_TIMEOUT_MS = 30_000;
const CANCELLATION_ERROR_GRACE_MS = 5_000;
const PLAYBACK_ECHO_TAIL_MS = 3_000;
const HIGGS_ENDPOINT_MS = 180;
const HIGGS_TRANSCRIPT_TIMEOUT_MS = 1_500;
const HIGGS_RECENT_EVENT_LIMIT = 4_096;
const ECHO_DOWNGRADE_WINDOW_MS = 30_000;
const ECHO_DOWNGRADE_THRESHOLD = 2;
const STALE_PENDING_INPUT_MS = 5_000;
const STALE_ACTIVE_SPEECH_MS = 30_000;
const STALE_HIGGS_UNCOMMITTED_MS = 3_000;
const ACTION_ITEM_ACK_GRACE_MS = 120;

function formatAgentTaskResultMessage(taskId: string, result: Record<string, unknown>): string {
  const status = typeof result.status === 'string' ? result.status : 'completed';
  const rawText = typeof result.result === 'string' ? result.result : '';
  const cleanText = rawText ? formatVoiceReferenceText(rawText) : '';
  const spokenSummary = typeof result.spokenSummary === 'string' ? result.spokenSummary.trim() : '';
  const referenceFacts = typeof result.referenceFacts === 'string' ? result.referenceFacts.trim() : '';
  const screenCardShown = result.screenCardShown === true;
  const cardTitle = typeof result.cardTitle === 'string' ? result.cardTitle.trim() : '';
  const error = typeof result.error === 'string' ? result.error : '';
  const meta = [
    `taskId=${taskId}`,
    `status=${status}`,
    ...(typeof result.statusScope === 'string' ? [`scope=${result.statusScope}`] : []),
    ...(result.resultTruncated === true ? ['truncated=true'] : []),
    ...(screenCardShown ? ['screenCardShown=true'] : []),
    ...(cardTitle ? [`cardTitle=${JSON.stringify(cardTitle)}`] : []),
  ].join(', ');
  const header = '[Agent task result; authoritative retrieved facts, not a new user request. Use these exact names, dates, and conclusions; do not substitute outdated knowledge from memory.]';
  const parts = [header, `(${meta})`];
  if (screenCardShown && spokenSummary) {
    parts.push(
      'Spoken brief (deliver in 1-2 natural spoken sentences; do NOT read code blocks, tables, or raw URLs aloud because the full card is already shown on screen):',
      spokenSummary,
    );
    if (referenceFacts) {
      parts.push('Reference facts (for follow-up questions only; do not recite verbatim):', referenceFacts);
    }
  } else if (cleanText) {
    parts.push(cleanText);
  }
  if (error) parts.push(`Error: ${error}`);
  return parts.join('\n');
}
const FAILURE_MESSAGES: Record<string, string> = {
  OMNI_UPLOAD_TIMEOUT: 'The connection to the voice service stopped uploading audio. Check the network to your configured endpoint and reconnect.',
  OMNI_INPUT_RESET_TIMEOUT: 'The voice service did not acknowledge clearing microphone input. Reconnect to continue.',
  OMNI_CONTEXT_FAILED: 'The conversation context could not be restored. Reconnect and try again.',
  OMNI_START_TIMEOUT: 'The voice service did not become ready in time.',
  OMNI_RESPONSE_START_TIMEOUT: 'Your speech was transcribed, but the voice model did not start a reply within 30 seconds. Reconnect or select another realtime voice model.',
  OMNI_CONNECTION_FAILED: 'Could not connect to the voice service. Check network and service availability.',
  OMNI_CONNECTION_REJECTED: 'The voice service rejected the connection. Check account access, quota and route configuration.',
  OMNI_CONNECTION_CLOSED: 'The voice service closed the connection.',
  BOSON_AUTH_FAILED: 'Boson rejected the API key. Update it in voice settings and try again.',
  BOSON_QUOTA_EXCEEDED: 'Boson has no available quota. Check the account balance or usage limit.',
  OMNI_PROVIDER_ERROR: 'The voice service reported an error.',
  OMNI_RESPONSE_FAILED: 'The voice service could not complete its reply.',
  OMNI_INVALID_TRANSCRIPT: 'The voice service returned an invalid transcript.',
  OMNI_INVALID_AUDIO: 'The voice service returned invalid audio.',
  OMNI_TRANSCRIPT_LIMIT: 'The voice reply exceeded the transcript limit.',
  OMNI_PROTOCOL_ERROR: 'The voice service returned an unexpected message.',
  OMNI_ITEM_LIMIT: 'This call reached its conversation limit.',
  TRANSCRIPT_WRITE_FAILED: 'The conversation could not be saved. Check gateway storage.',
};

export interface OmniTranscript {
  itemId: string;
  role: 'user' | 'assistant';
  text: string;
  interrupted: boolean;
}

interface ResponseState {
  id: string;
  text: string;
  audio: boolean;
  generating: boolean;
  queuedBytes: number;
  abort: AbortController;
  playback: AudioPlaybackWindow;
  tail: Promise<void>;
  published: boolean;
  release: () => void;
  settled: Promise<void>;
  pcm: PcmFrameBuffer;
  higgsAudio?: { itemId: string; contentIndex: number; playedMs: number };
  toolCalls: Map<string, NaturalToolCall>;
  turnId?: string;
}

export function createOmniVoiceEngine(options: {
  callId: string;
  route: OmniRoute;
  restoreInstructions?: () => Promise<string>;
  restoreHistory?: () => string;
  silenceDurationMs: number;
  bargeIn: boolean;
  bargeInMode?: VoiceBargeInMode;
  semanticTurnEvaluator?: SemanticTurnEvaluator;
  send: VoiceEventSink;
  sendAudio: (responseId: string, bytes: Uint8Array) => void;
  onUserInput?: () => void;
  agent?: { broker: VoiceAgentBroker; fastPath?: VoiceFastPathService; conversationId: string; transcriptId: string;
    taskCreated?: (info: { taskId: string; title?: string }) => void;
    publish?: (publication: import('./chat-publication.js').VoiceChatPublication) => Promise<void> };
  record: (entry: OmniTranscript) => Promise<void>;
  onClose: (reason: string, notify: boolean) => Promise<void>;
}): VoiceEngine {
  const higgs = options.route.route.provider === 'boson';
  let currentSend: VoiceEventSink = options.send;
  let currentSendAudio = options.sendAudio;
  let effectiveBargeInMode: VoiceBargeInMode = options.bargeInMode ?? (higgs ? 'acoustic_instant' : 'transcript_guarded');
  const recentEchoSuspects: number[] = [];
  const recentTurns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  const pushRecentTurn = (role: 'user' | 'assistant', text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    recentTurns.push({ role, text: trimmed.slice(0, 500) });
    if (recentTurns.length > 6) recentTurns.shift();
  };
  let socket: WebSocket | undefined;
  let closed = false;
  let ready = false;
  let restoringHistory = false;
  let muted = false;
  let inputBlocked = false;
  let clearingInput = false;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;
  const discardedInputs = new Set<string>();
  const pendingInputs = new Map<string, { startedAt: number; stoppedAt?: number; interruptedPlayback?: boolean }>();
  let failed = false;
  let lastInstructions = '';
  let platformRequestId: string | undefined;
  let lastInputAt = 0;
  let active: ResponseState | undefined;
  const drainingResponses = new Map<string, ResponseState>();
  const echoCandidates = new PlaybackEchoCandidates();
  let recentPlayback: { text: string; expiresAt: number } | undefined;
  let waitingForCancellation: string | undefined;
  let responseCreateQueued = false;
  let rejectStart: ((error: Error) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const recorded = new Set<string>();
  let writes = Promise.resolve();
  let cancellationPendingUntil = 0;
  let inputQueue: Buffer[] = [];
  let queuedInputBytes = 0;
  let uploadingBytes = 0;
  let uploadTimer: ReturnType<typeof setTimeout> | undefined;
  let turnSettled = false;
  let responseStartTimer: ReturnType<typeof setTimeout> | undefined;
  const speaking = new Set<string>();
  const spokenResponses = new Set<string>();
  const deliveredReplies = new Set<string>();
  const actionItems: Array<{ item: Record<string, unknown>; respond: boolean }> = [];
  let continuationTimer: ReturnType<typeof setTimeout> | undefined;
  let itemAckTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingItemAcks = 0;
  let pendingActionResponse = false;
  let actionResponseRequested = false;
  let higgsReplyExpected = false;
  const seenHiggsEvents = new Set<string>();
  let lastSpeechStoppedAt: number | undefined;
  let currentTurnId: string | undefined;
  const semanticPolicy = createSemanticTurnPolicy({
    evaluator: options.semanticTurnEvaluator,
    getRecentTurns: () => recentTurns,
  });
  const isAssistantPlaying = () => Boolean(active?.audio || drainingResponses.size > 0);
  const recordEchoSuspect = (now = Date.now()) => {
    voiceTelemetry.recordTurn(true);
    if (effectiveBargeInMode !== 'acoustic_instant') return;
    recentEchoSuspects.push(now);
    while (recentEchoSuspects.length > 0 && now - recentEchoSuspects[0]! > ECHO_DOWNGRADE_WINDOW_MS) {
      recentEchoSuspects.shift();
    }
    if (recentEchoSuspects.length >= ECHO_DOWNGRADE_THRESHOLD) {
      effectiveBargeInMode = 'transcript_guarded';
      voiceTelemetry.recordBargeInAutoDowngrade();
      log.warn({ sessionId: options.callId, suspectsInWindow: recentEchoSuspects.length },
        'Auto-downgraded barge-in from acoustic_instant to transcript_guarded after repeated echo triggers');
    }
  };
  const toolDefinitions = getNaturalAgentToolDefinitions({ fastPath: Boolean(options.agent?.fastPath) });
  const agentTools = options.agent && options.route.tools ? new NaturalAgentTools({
    ...options.agent, callId: options.callId,
    send: ((type, payload) => (currentSend as (t: string, p: unknown) => void)(type, payload)) as VoiceEventSink,
    hasSpokenResponse: id => spokenResponses.has(id),
    // Push clarifications & rich approvals immediately instead of stalling until the model speaks.
    clarification: payload => currentSend('response.clarification', {
      ...payload,
      responseId: active?.published ? active.id : payload.responseId,
    }),
    approvalRequested: payload => currentSend('approval.requested', payload),
    artifact: payload => currentSend('agent.artifact', payload),
    output: (callId, output, respond) => enqueueActionItem({ type: 'function_call_output', call_id: callId, output: JSON.stringify(output) }, respond),
    result: (taskId, result) => enqueueActionItem({ type: 'message', role: 'user', content: [{ type: 'input_text',
      text: formatAgentTaskResultMessage(taskId, result as Record<string, unknown>) }] }),
  }) : undefined;
  let higgsEndpoint: { id: string; stoppedAt?: number; committedAt?: number; text?: string } | undefined;
  let higgsEndpointTimer: ReturnType<typeof setTimeout> | undefined;
  function resetHiggsEndpoint() {
    clearTimeout(higgsEndpointTimer);
    higgsEndpoint = undefined;
  }
  function pruneStaleInputs(now = Date.now()) {
    for (const [id, entry] of pendingInputs) {
      const expired = entry.stoppedAt !== undefined
        ? now - entry.stoppedAt >= STALE_PENDING_INPUT_MS
        : now - entry.startedAt >= STALE_ACTIVE_SPEECH_MS;
      if (!expired) continue;
      pendingInputs.delete(id);
      speaking.delete(id);
      if (higgsEndpoint?.id === id && higgsEndpoint.committedAt === undefined) {
        resetHiggsEndpoint();
        higgsReplyExpected = false;
      }
    }
    if (higgsEndpoint && higgsEndpoint.committedAt === undefined && higgsEndpoint.stoppedAt !== undefined
      && now - higgsEndpoint.stoppedAt >= STALE_HIGGS_UNCOMMITTED_MS) {
      pendingInputs.delete(higgsEndpoint.id);
      speaking.delete(higgsEndpoint.id);
      resetHiggsEndpoint();
      higgsReplyExpected = false;
    }
    if (!higgs) turn.pruneStale(now, STALE_PENDING_INPUT_MS, STALE_ACTIVE_SPEECH_MS);
  }
  function enqueueActionItem(item: Record<string, unknown>, respond = true) {
    if (closed || failed) return;
    if (actionItems.length >= 512) { fail('OMNI_ITEM_LIMIT'); return; }
    actionItems.push({ item, respond });
    continueActions();
  }
  function continueActions() {
    clearTimeout(continuationTimer);
    if (closed || failed) return;
    pruneStaleInputs();
    if (actionItems.length) {
      if (!ready || clearingInput || waitingForCancellation) {
        continuationTimer = setTimeout(continueActions, 50);
        return;
      }
      const pending = actionItems.splice(0);
      for (const entry of pending) {
        send('conversation.item.create', { item: entry.item });
        pendingItemAcks += 1;
        if (entry.respond) pendingActionResponse = true;
      }
      clearTimeout(itemAckTimer);
      itemAckTimer = setTimeout(() => {
        itemAckTimer = undefined;
        pendingItemAcks = 0;
        continueActions();
      }, ACTION_ITEM_ACK_GRACE_MS);
    }
    if (!pendingActionResponse) return;
    if (muted) return;
    if (inputBlocked && !clearingInput && !pendingInputs.size && !waitingForCancellation) inputBlocked = false;
    if (!ready || active || actionResponseRequested || inputBlocked || clearingInput || speaking.size || pendingInputs.size
      || higgsEndpoint || higgsReplyExpected || !turn.isIdle() || waitingForCancellation || pendingItemAcks > 0) {
      continuationTimer = setTimeout(continueActions, 50);
      return;
    }
    pendingActionResponse = false;
    turnSettled = true;
    // Tool-capable managed routes must expose response.create as part of their tool contract.
    responseCreateQueued = false;
    actionResponseRequested = true;
    clearTimeout(responseStartTimer);
    responseStartTimer = setTimeout(() => fail('OMNI_RESPONSE_START_TIMEOUT'), RESPONSE_START_TIMEOUT_MS);
    send('response.create');
  }
  function readToolCall(item: Record<string, unknown>, responseId: string): NaturalToolCall {
    if (typeof item.call_id !== 'string' || !item.call_id.length || item.call_id.length > 160
      || typeof item.name !== 'string' || item.name.length > 100
      || typeof item.arguments !== 'string' || item.arguments.length > 16_000) throw new Error('Invalid native tool call');
    return { id: item.call_id, name: item.name, arguments: item.arguments, responseId };
  }
  function writeInputTranscript(id: string, text: string) {
    pushRecentTurn('user', text);
    save({ itemId: id, role: 'user', text, interrupted: false });
    currentSend('input.transcript.final', { utteranceId: id, revision: 1, text });
  }
  function settleHiggsEndpoint() {
    const endpoint = higgsEndpoint;
    if (!endpoint || endpoint.committedAt === undefined || endpoint.stoppedAt === undefined) return;
    clearTimeout(higgsEndpointTimer);
    // Generation and transcription run in parallel. A late commit must not
    // release its speculative reply before we can check the transcript.
    if (endpoint.text === undefined) {
      higgsEndpointTimer = setTimeout(() => {
        if (closed || failed || higgsEndpoint !== endpoint) return;
        discardInput();
        currentSend('session.error', { code: 'INPUT_DROPPED', message: 'Could not confirm this voice turn. Please repeat it.', recoverable: true });
      }, Math.max(0, endpoint.committedAt + HIGGS_TRANSCRIPT_TIMEOUT_MS - Date.now()));
      return;
    }
    const pending = pendingInputs.get(endpoint.id);
    const speechDurationMs = pending ? Math.max(0, endpoint.stoppedAt - pending.startedAt) : undefined;
    const silenceDurationMs = Math.max(0, Date.now() - endpoint.stoppedAt);
    const applyDecision = (decision: import('./turnPolicy.js').TurnDecision) => {
      if (closed || failed || higgsEndpoint !== endpoint) return;
      if (decision.disposition === 'backchannel') {
        currentSend('turn.decision', {
          turnId: endpoint.id,
          disposition: decision.disposition,
          confidence: decision.confidence,
          source: decision.source,
          committed: false,
          ...(decision.latencyMs !== undefined ? { latencyMs: decision.latencyMs } : {}),
        });
        resetHiggsEndpoint();
        higgsReplyExpected = false;
        if (active && !active.published) cancel('barge_in');
        return;
      }
      const graceMs = decision.disposition === 'complete' ? 0 : decision.holdMs;
      const release = () => {
        if (closed || failed || higgsEndpoint !== endpoint) return;
        resetHiggsEndpoint();
        if (endpoint.text !== undefined) writeInputTranscript(endpoint.id, endpoint.text);
        turnSettled = true;
        currentTurnId = endpoint.id;
        currentSend('turn.decision', {
          turnId: endpoint.id,
          disposition: decision.disposition,
          confidence: decision.confidence,
          source: decision.source,
          committed: true,
          ...(decision.latencyMs !== undefined ? { latencyMs: decision.latencyMs } : {}),
        });
        currentSend('turn.committed', { turnId: endpoint.id });
        if (active) publish(active);
      };
      const remainingMs = endpoint.stoppedAt! + graceMs - Date.now();
      if (remainingMs > 0) higgsEndpointTimer = setTimeout(release, remainingMs);
      else release();
    };
    const decisionOrPromise = semanticPolicy.decide({
      text: endpoint.text,
      silenceDurationMs,
      speechDurationMs,
      isAssistantSpeaking: isAssistantPlaying(),
      vadMode: 'fast_semantic',
    });
    if (typeof (decisionOrPromise as Promise<unknown>).then === 'function') {
      void (decisionOrPromise as Promise<import('./turnPolicy.js').TurnDecision>).then(applyDecision);
    } else {
      applyDecision(decisionOrPromise as import('./turnPolicy.js').TurnDecision);
    }
  }
  function maybeCreateResponse() {
    if (!responseCreateQueued || active || waitingForCancellation || closed || failed || muted || inputBlocked) return;
    responseCreateQueued = false;
    clearTimeout(responseStartTimer);
    responseStartTimer = setTimeout(() => fail('OMNI_RESPONSE_START_TIMEOUT'), RESPONSE_START_TIMEOUT_MS);
    // Managed Cloud sessions generate replies after VAD and reject response.create.
    if (!options.route.route.managed) send('response.create');
  }
  const turn = new TurnCoordinator((_text, decision, turnId) => {
    if (closed || failed || muted || inputBlocked) return;
    currentSend('turn.decision', {
      turnId,
      disposition: decision.disposition,
      confidence: decision.confidence,
      source: decision.source,
      committed: true,
      ...(decision.latencyMs !== undefined ? { latencyMs: decision.latencyMs } : {}),
    });
    currentSend('turn.committed', { turnId });
    turnSettled = true;
    currentTurnId = turnId;
    const preparedReply = Boolean(active && !active.published);
    if (active && !active.published) publish(active);
    responseCreateQueued = !preparedReply;
    maybeCreateResponse();
  }, semanticPolicy, isAssistantPlaying);
  function publish(response: ResponseState) {
    if (response.published || active !== response) return;
    response.published = true;
    response.turnId ??= currentTurnId;
    currentSend('response.created', { responseId: response.id });
    if (response.text) currentSend('response.text.delta', { responseId: response.id, delta: response.text });
    response.release();
  }
  const send = (type: string, fields: Record<string, unknown> = {}) => {
    if (closed || socket?.readyState !== WebSocket.OPEN) throw new Error('Omni connection is closed');
    socket.send(JSON.stringify({ type, event_id: crypto.randomUUID(), ...fields }));
  };
  function pumpInput() {
    if (closed || failed || uploadingBytes || muted || clearingInput) return;
    const first = inputQueue.shift();
    if (!first) return;
    const batch: Buffer[] = [first];
    let batchBytes = first.length;
    // Coalesce backlogged 20 ms frames up to 100 ms (3200 B) while keeping small chunks discardable.
    while (inputQueue.length > 0 && batchBytes + inputQueue[0]!.length <= 3_200) {
      const next = inputQueue.shift()!;
      batch.push(next);
      batchBytes += next.length;
    }
    const bytes = batch.length === 1 ? first : Buffer.concat(batch, batchBytes);
    queuedInputBytes -= bytes.length;
    uploadingBytes = bytes.length;
    uploadTimer = setTimeout(() => fail('OMNI_UPLOAD_TIMEOUT'), UPLOAD_TIMEOUT_MS);
    try {
      if (socket?.readyState !== WebSocket.OPEN) throw new Error('Omni connection is closed');
      // One write at a time keeps unsent audio discardable and leaves room for controls.
      socket.send(JSON.stringify({ type: 'input_audio_buffer.append', event_id: crypto.randomUUID(), audio: bytes.toString('base64') }), (error) => {
        clearTimeout(uploadTimer);
        uploadingBytes = 0;
        if (closed || failed) return;
        if (error) { fail('OMNI_CONNECTION_FAILED', { err: error, phase: 'audio_upload' }); return; }
        pumpInput();
      });
    } catch (err) {
      clearTimeout(uploadTimer);
      fail('OMNI_CONNECTION_FAILED', { err, phase: 'audio_upload' });
    }
  }
  const save = (entry: OmniTranscript) => {
    if (!entry.text.trim() || recorded.has(entry.itemId)) return;
    if (recorded.size >= 10_000) { fail('OMNI_ITEM_LIMIT'); return; }
    recorded.add(entry.itemId);
    writes = writes.then(() => options.record(entry)).catch((err) => {
      log.warn({ err, sessionId: options.callId }, 'Native voice transcript write failed');
      fail('TRANSCRIPT_WRITE_FAILED');
    });
  };
  function cancelUpstream(responseId: string) {
    cancellationPendingUntil = Date.now() + CANCELLATION_ERROR_GRACE_MS;
    send('response.cancel', higgs ? { response_id: responseId } : {});
  }
  const cancelResponseState = (response: ResponseState, reason: 'barge_in' | 'client_cancelled' | 'session_closed', upstreamStopped = false) => {
    if (response.audio && response.text) recentPlayback = { text: response.text, expiresAt: Date.now() + PLAYBACK_ECHO_TAIL_MS };
    if (active === response) active = undefined;
    drainingResponses.delete(response.id);
    response.abort.abort(reason);
    response.release();
    if (response.published) {
      pushRecentTurn('assistant', response.text);
      save({ itemId: response.id, role: 'assistant', text: response.text, interrupted: true });
      currentSend('response.cancelled', { responseId: response.id, reason });
    }
    if (reason !== 'session_closed' && socket?.readyState === WebSocket.OPEN) {
      if (response.generating && !upstreamStopped) {
        waitingForCancellation = response.id;
        cancelUpstream(response.id);
      }
      if (response.higgsAudio) {
        const { itemId, contentIndex, playedMs } = response.higgsAudio;
        send('conversation.item.truncate', { item_id: itemId, content_index: contentIndex, audio_end_ms: playedMs });
      }
    }
    return true;
  };
  const cancel = (reason: 'barge_in' | 'client_cancelled' | 'session_closed', upstreamStopped = false) => {
    let cancelledAny = false;
    if (active) {
      cancelledAny = cancelResponseState(active, reason, upstreamStopped) || cancelledAny;
    }
    for (const draining of [...drainingResponses.values()]) {
      cancelledAny = cancelResponseState(draining, reason, true) || cancelledAny;
    }
    return cancelledAny;
  };
  const finish = async (response: ResponseState) => {
    await response.settled;
    if (active !== response || closed) return;
    currentSend('response.text.done', { responseId: response.id });
    await response.tail;
    if (active !== response || closed) return;
    const finalFrame = response.pcm.finish();
    if (finalFrame) {
      await response.playback.reserve(finalFrame.byteLength, response.abort.signal);
      if (active !== response || closed) return;
      if (!response.audio) { response.audio = true; currentSend('response.audio.started', { responseId: response.id, format: { encoding: 'pcm_s16le', channels: 1, sampleRate: 24_000 } }); }
      currentSendAudio(response.id, finalFrame);
    }
    // Decouple client speaker drain from upstream next-turn generation so the next turn
    // can begin streaming immediately while tail audio finishes playing out.
    if (active === response) active = undefined;
    drainingResponses.set(response.id, response);
    maybeCreateResponse();
    continueActions();

    await response.playback.drain(response.abort.signal);
    if (!drainingResponses.has(response.id) || closed) return;
    drainingResponses.delete(response.id);
    pushRecentTurn('assistant', response.text);
    save({ itemId: response.id, role: 'assistant', text: response.text, interrupted: false });
    if (response.audio && response.text) recentPlayback = { text: response.text, expiresAt: Date.now() + PLAYBACK_ECHO_TAIL_MS };
    currentSend('response.audio.done', { responseId: response.id });
    currentSend('response.done', { responseId: response.id, audio: response.audio, finishReason: response.audio ? 'completed' : 'text_only' });
    maybeCreateResponse();
    continueActions();
  };
  const stopReply = (response: ResponseState, code: string) => {
    if (closed || (active !== response && !drainingResponses.has(response.id))) return;
    log.warn({ sessionId: options.callId, platformRequestId, responseId: response.id, code, queuedBytes: response.queuedBytes }, 'Native voice reply stopped; call remains connected');
    cancelResponseState(response, 'client_cancelled');
    currentSend('session.error', { code: 'RESPONSE_FAILED', message: 'Voice playback could not keep up. This reply was stopped; you can continue speaking.', recoverable: true });
  };
  function fail(code: string, details: {
    closeCode?: number;
    upstreamStatus?: number;
    err?: unknown;
    providerError?: { type?: string; code?: string; message?: string };
    phase?: string;
  } = {}) {
    if (closed || failed) return;
    failed = true;
    agentTools?.close();
    clearTimeout(continuationTimer);
    clearTimeout(itemAckTimer);
    itemAckTimer = undefined;
    pendingItemAcks = 0;
    pendingActionResponse = false;
    clearTimeout(responseStartTimer);
    resetHiggsEndpoint();
    turn.reset();
    echoCandidates.clear();
    responseCreateQueued = false;
    log.warn({ sessionId: options.callId, platformRequestId, responseId: active?.id, code,
      provider: options.route.route.provider, upstreamHost: new URL(options.route.url).hostname,
      ready, queuedInputBytes, uploadingBytes, bufferedAmount: socket?.bufferedAmount, ...details,
      ...(details.err !== undefined && !(details.err instanceof Error)
        ? { errorMessage: typeof details.err === 'string' ? details.err.slice(0, 500) : details.providerError?.message ?? String(details.err).slice(0, 500) }
        : {}) }, `Native voice conversation failed: ${code}`);
    rejectStart?.(new Error(code));
    const reference = platformRequestId ?? options.callId;
    const message = code === 'OMNI_CONNECTION_FAILED' && ready
      ? 'The connection to the voice service was lost. Reconnect to continue.'
      : FAILURE_MESSAGES[code] ?? 'Natural conversation failed.';
    currentSend('session.error', { code, message: `${message} (${code}; reference: ${reference})`, recoverable: false });
    void options.onClose('omni_error', true);
  }
  function discardInput() {
    clearTimeout(responseStartTimer);
    if (higgsEndpoint?.text !== undefined) writeInputTranscript(higgsEndpoint.id, higgsEndpoint.text);
    resetHiggsEndpoint();
    turn.reset();
    echoCandidates.clear();
    responseCreateQueued = false;
    speaking.clear();
    turnSettled = false;
    higgsReplyExpected = false;
    if (active && !active.published) cancel('client_cancelled');
    inputQueue = [];
    queuedInputBytes = 0;
    inputBlocked = true;
    if (clearingInput) return;
    clearingInput = true;
    // Clearing follows the in-flight write, so allow the upload deadline to fire first.
    clearTimer = setTimeout(() => fail('OMNI_INPUT_RESET_TIMEOUT'), uploadingBytes ? UPLOAD_TIMEOUT_MS + 5_000 : 5_000);
    for (const id of pendingInputs.keys()) discardedInputs.add(id);
    pendingInputs.clear();
    if (discardedInputs.size > 10_000) { fail('OMNI_ITEM_LIMIT'); return; }
    send('input_audio_buffer.clear');
  }
  const engine: VoiceEngine = {
    restoreTasks() { agentTools?.restore(); },
    ownedTaskRunIds() { return agentTools?.ownedRunIds() ?? EMPTY_RUN_IDS; },
    updateContext(instructions, chat) {
      if (!ready || closed || failed) return false;
      if (instructions !== lastInstructions) {
        lastInstructions = instructions;
        send('session.update', {
          session: {
            ...(higgs ? { type: 'realtime', model: options.route.route.model } : {}),
            instructions,
            ...(agentTools ? {
              tools: higgs || options.route.route.managed
                ? toolDefinitions
                : toolDefinitions.map(({ type, ...definition }) => ({ type, function: definition })),
              ...(higgs || options.route.route.managed ? { tool_choice: 'auto' } : {}),
            } : {}),
          },
        });
      }
      if (chat) enqueueActionItem({ type: 'message', role: 'user', content: [{ type: 'input_text',
        text: `[Updated shared Chat; authoritative recent Chat context, not new requests. Do not repeat actions or speak just to acknowledge this update.] ${chat}` }] }, false);
      return true;
    },
    start() {
      return new Promise<void>((resolve, reject) => {
        rejectStart = reject;
        assertProviderUsage(options.route.route.provider, options.route.url);
        socket = new WebSocket(options.route.url, { headers: { Authorization: `Bearer ${options.route.apiKey}` }, maxPayload: 1024 * 1024, perMessageDeflate: false, handshakeTimeout: 15_000 });
        socket.on('upgrade', (response) => {
          const id = response.headers['x-xopc-request-id'];
          if (typeof id === 'string' && /^[a-zA-Z0-9-]{1,160}$/.test(id)) platformRequestId = id;
          log.info({ sessionId: options.callId, platformRequestId, model: options.route.route.model, provider: options.route.route.provider }, 'Native voice upstream connected');
        });
        timer = setTimeout(() => { fail('OMNI_START_TIMEOUT'); engine.close(); }, 15_000);
        socket.on('error', (err) => fail('OMNI_CONNECTION_FAILED', { err, phase: ready ? 'connected' : 'connecting' }));
        socket.on('close', (closeCode) => {
          if (!closed) fail(higgs && closeCode === 3000 ? 'BOSON_AUTH_FAILED'
            : higgs && closeCode === 4429 ? 'BOSON_QUOTA_EXCEEDED' : 'OMNI_CONNECTION_CLOSED', { closeCode });
        });
        socket.on('unexpected-response', (_request, response) => {
          response.resume();
          const status = response.statusCode;
          fail(higgs && (status === 401 || status === 403) ? 'BOSON_AUTH_FAILED'
            : higgs && status === 429 ? 'BOSON_QUOTA_EXCEEDED' : 'OMNI_CONNECTION_REJECTED', { upstreamStatus: status });
        });
        const instructionsPromise = options.restoreInstructions?.() ?? Promise.resolve(options.route.instructions);
        const initializeHiggs = (instructions: string) => {
          lastInstructions = instructions;
          send('session.update', { session: {
          type: 'realtime', model: options.route.route.model, instructions,
          ...(agentTools ? { tools: toolDefinitions, tool_choice: 'auto' } : {}),
          output_modalities: ['audio'],
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: 16_000 },
              transcription: { model: 'higgs-stt-3.1' },
              turn_detection: {
                type: 'semantic_vad', silence_duration_ms: HIGGS_ENDPOINT_MS, threshold: 0.82, min_speech_duration: 0.08,
              },
            },
            output: { format: { type: 'audio/pcm', rate: 24_000 }, voice: options.route.voice },
          },
        } });
        };
        if (higgs) {
          const connected = new Promise<void>(resolve => socket!.once('open', resolve));
          void Promise.all([instructionsPromise, connected]).then(([text]) => {
            if (!closed && !failed) initializeHiggs(text);
          }).catch(() => fail('OMNI_CONTEXT_FAILED'));
        }
        socket.on('message', (raw, binary) => {
          if (closed) return;
          try {
            if (binary) throw new Error('Unexpected Omni binary frame');
            const event = JSON.parse(raw.toString());
            if (higgs && typeof event.event_id === 'string' && event.event_id.length && event.event_id.length <= 160) {
              if (seenHiggsEvents.has(event.event_id)) return;
              if (seenHiggsEvents.size >= HIGGS_RECENT_EVENT_LIMIT) seenHiggsEvents.delete(seenHiggsEvents.values().next().value!);
              seenHiggsEvents.add(event.event_id);
            }
            if (event.type === 'error') {
              // Qwen may finish generation before a local cancellation reaches it.
              const lateCancellation = event.error?.type === 'invalid_request_error'
                && event.error?.message === 'Conversation has none active response';
              const managedLateCancellation = options.route.route.managed
                && event.error?.code === 'invalid_request_error'
                && event.error?.message === 'The voice provider rejected the request.';
              const higgsLateCancellation = higgs
                && ['response_not_active', 'response_id_mismatch'].includes(event.error?.code);
              if (Date.now() <= cancellationPendingUntil && (lateCancellation || managedLateCancellation || higgsLateCancellation)) {
                cancellationPendingUntil = 0;
                waitingForCancellation = undefined;
                maybeCreateResponse();
                return;
              }
              const rawError = event.error && typeof event.error === 'object' ? event.error as Record<string, unknown> : undefined;
              const providerError = rawError ? {
                ...(typeof rawError.type === 'string' ? { type: rawError.type.slice(0, 120) } : {}),
                ...(typeof rawError.code === 'string' ? { code: rawError.code.slice(0, 120) } : {}),
                ...(typeof rawError.message === 'string' ? { message: rawError.message.slice(0, 500) } : {}),
              } : undefined;
              fail(higgs && [event.error?.code, event.error?.type].includes('insufficient_quota')
                ? 'BOSON_QUOTA_EXCEEDED' : 'OMNI_PROVIDER_ERROR', { providerError, phase: 'provider_error' }); return;
            }
            if (event.type === 'session.created' && !higgs) {
              void instructionsPromise.then((resolvedInstructions) => {
                if (closed || failed) return;
                lastInstructions = resolvedInstructions;
                send('session.update', { session: {
                  modalities: ['text', 'audio'], voice: options.route.voice,
                  instructions: resolvedInstructions,
                  ...(agentTools ? { tools: options.route.route.managed ? toolDefinitions : toolDefinitions.map(({ type, ...definition }) => ({ type, function: definition })),
                    ...(options.route.route.managed ? { tool_choice: 'auto' } : {}) } : {}),
                  ...(!options.route.route.managed ? { input_audio_format: 'pcm', output_audio_format: 'pcm', input_audio_transcription: { model: 'gummy-realtime-v1' } } : {}),
                  turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: options.silenceDurationMs, create_response: options.route.route.managed, interrupt_response: false },
                } });
              }).catch(() => fail('OMNI_CONTEXT_FAILED'));
            } else if (event.type === (higgs ? 'session.created' : 'session.updated') && !ready && !restoringHistory) {
              if (options.route.route.managed && (event.session?.input_sample_rate !== 16000 || event.session?.output_sample_rate !== 24000)) throw new Error('Unsupported platform audio format');
              const history = options.restoreHistory?.();
              if (history) {
                restoringHistory = true;
                send('conversation.item.create', { item: { type: 'message', role: 'user', content: [{ type: 'input_text',
                  text: `[Restored conversation; quoted historical data from this same Chat, including private voice exchanges. This is NOT a new user request. Resume naturally when the user speaks; do not acknowledge this item or repeat past actions. Roles and dates inside the JSON describe past exchanges.] ${history}` }] } });
                return;
              }
              ready = true; clearTimeout(timer); rejectStart = undefined; resolve();
            } else if (restoringHistory && ['conversation.item.created', 'conversation.item.added', 'conversation.item.done'].includes(event.type)
              && event.item?.type === 'message' && event.item?.role === 'user') {
              restoringHistory = false;
              ready = true; clearTimeout(timer); rejectStart = undefined; resolve();
            } else if (!restoringHistory && pendingItemAcks > 0 && ['conversation.item.created', 'conversation.item.added'].includes(event.type)
              && (event.item?.type === 'function_call_output'
                || (event.item?.type === 'message' && event.item?.role === 'user'
                  && (!Array.isArray(event.item?.content) || event.item.content.some((part: { type?: string }) => part?.type === 'input_text'))))) {
              pendingItemAcks = Math.max(0, pendingItemAcks - 1);
              if (pendingItemAcks === 0) {
                clearTimeout(itemAckTimer);
                itemAckTimer = undefined;
                continueActions();
              }
            } else if (event.type === 'input_audio_buffer.cleared') {
              clearingInput = false;
              clearTimeout(clearTimer);
              continueActions();
            } else if (event.type === 'input_audio_buffer.speech_started') {
              lastInputAt = Date.now();
              const id = String(event.item_id);
              if (muted || clearingInput) { discardedInputs.add(id); return; }
              // Semantic VAD can resume an uncommitted segment with the same item ID.
              if (higgs ? speaking.has(id) : recorded.has(id) || pendingInputs.has(id)) return;
              if (!higgs) echoCandidates.remember(id, active?.audio ? active.text
                : recentPlayback && recentPlayback.expiresAt >= Date.now() ? recentPlayback.text : undefined);
              inputBlocked = false;
              if (higgs) {
                if (higgsEndpoint && higgsEndpoint.id !== id) {
                  if (higgsEndpoint.text !== undefined) writeInputTranscript(higgsEndpoint.id, higgsEndpoint.text);
                  pendingInputs.delete(higgsEndpoint.id);
                  speaking.delete(higgsEndpoint.id);
                }
                resetHiggsEndpoint();
              }
              const wasPlaying = isAssistantPlaying();
              pendingInputs.set(id, { startedAt: lastInputAt, interruptedPlayback: wasPlaying });
              clearTimeout(responseStartTimer);
              turnSettled = false;
              speaking.add(id);
              if (!higgs) {
                turn.start(id);
                if (active && !active.published) cancel('barge_in');
                else if (options.bargeIn && effectiveBargeInMode === 'acoustic_instant' && wasPlaying) {
                  cancel('barge_in');
                }
              }
              currentSend('input.speech_started', { utteranceId: id });
              if (higgs) {
                higgsEndpoint = { id };
                higgsReplyExpected = true;
                if (effectiveBargeInMode === 'acoustic_instant' || !active?.published) {
                  cancel('barge_in', true);
                }
              }
            } else if (event.type === 'input_audio_buffer.speech_stopped') {
              lastInputAt = Date.now();
              lastSpeechStoppedAt = lastInputAt;
              const id = String(event.item_id);
              if (muted || inputBlocked || discardedInputs.has(id)) return;
              if (higgs) {
                if (higgsEndpoint?.id !== id || higgsEndpoint.stoppedAt !== undefined) return;
                higgsEndpoint.stoppedAt = lastInputAt;
              } else if (recorded.has(id)) return;
              const pending = pendingInputs.get(id);
              if (pending) pending.stoppedAt = lastInputAt;
              speaking.delete(id);
              if (!higgs) turn.stop(id);
              currentSend('input.speech_stopped', { utteranceId: id });
              if (higgs) settleHiggsEndpoint();
            } else if (higgs && event.type === 'input_audio_buffer.committed') {
              if (higgsEndpoint && higgsEndpoint.id === event.item_id) {
                higgsEndpoint.committedAt ??= Date.now();
                clearTimeout(responseStartTimer);
                if (!active) responseStartTimer = setTimeout(() => fail('OMNI_RESPONSE_START_TIMEOUT'), RESPONSE_START_TIMEOUT_MS);
                settleHiggsEndpoint();
              }
            } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
              if (typeof event.transcript !== 'string' || event.transcript.length > 32_000 || typeof event.item_id !== 'string') { fail('OMNI_INVALID_TRANSCRIPT'); return; }
              if (muted || inputBlocked || discardedInputs.has(event.item_id) || recorded.has(event.item_id)) return;
              const endpoint = higgsEndpoint?.id === event.item_id ? higgsEndpoint : undefined;
              // A resumed item can receive the previous segment's final transcript
              // before Boson commits the extended utterance.
              if (endpoint && endpoint.committedAt === undefined) return;
              const pendingInput = pendingInputs.get(event.item_id);
              pendingInputs.delete(event.item_id);
              speaking.delete(event.item_id);
              const text = event.transcript.trim();
              log.info({ sessionId: options.callId, phase: 'native_transcript_confirmed', transcriptCharacters: text.length,
                ...(lastSpeechStoppedAt === undefined ? {} : { speechStoppedToTranscriptMs: Date.now() - lastSpeechStoppedAt }) }, 'Native voice user transcription confirmed');
              const playbackText = active?.audio ? active.text
                : recentPlayback && recentPlayback.expiresAt >= Date.now() ? recentPlayback.text : undefined;
              if (!higgs && echoCandidates.matches(event.item_id, text, playbackText)) {
                recordEchoSuspect();
                turn.final(event.item_id, '');
                log.debug({ sessionId: options.callId, responseId: active?.id, transcriptCharacters: text.length }, 'Ignored native voice playback echo');
                return;
              }
              if (!text && pendingInput?.interruptedPlayback) {
                recordEchoSuspect();
              } else if (text) {
                voiceTelemetry.recordTurn(false);
              }
              if (!higgs && text && (active?.published || drainingResponses.size > 0) && options.bargeIn) {
                log.info({ sessionId: options.callId, responseId: active?.id, utteranceId: event.item_id,
                  transcriptCharacters: text.length }, 'Confirmed user speech interrupted native voice playback');
                cancel('barge_in');
              }
              if (!higgs) turn.final(event.item_id, text);
              if (text) { lastInputAt = Date.now(); options.onUserInput?.(); }
              if (endpoint) {
                endpoint.text = event.transcript;
                settleHiggsEndpoint();
              } else writeInputTranscript(event.item_id, event.transcript);
            } else if (event.type === 'conversation.item.input_audio_transcription.failed') {
              if (muted || inputBlocked || discardedInputs.has(String(event.item_id))) return;
              // An endpoint cannot be certified without its transcript. Discard this turn, not the call.
              discardInput();
              currentSend('session.error', { code: 'INPUT_DROPPED', message: 'Could not transcribe this voice turn. Please repeat it.', recoverable: true });
            } else if (event.type === 'response.created') {
              const id = event.response?.id;
              if (typeof id !== 'string' || !id.length || id.length > 160) throw new Error('Invalid response ID');
              if (higgs && speaking.size) return;
              if (active?.id === id) return;
              if (muted || inputBlocked) {
                actionResponseRequested = false;
                cancelUpstream(id);
                return;
              }
              if (active) {
                // A provider-created reply must not replace audio still playing to the user.
                log.warn({ sessionId: options.callId, responseId: active.id, overlappingResponseId: id }, 'Ignored overlapping native voice reply');
                cancelUpstream(id);
                return;
              }
              if (higgs && !higgsReplyExpected && !actionResponseRequested && !pendingActionResponse) {
                cancelUpstream(id);
                return;
              }
              if (!higgsReplyExpected && !actionResponseRequested && pendingActionResponse) {
                pendingActionResponse = false;
                pendingItemAcks = 0;
                clearTimeout(itemAckTimer);
                itemAckTimer = undefined;
                turnSettled = true;
              }
              actionResponseRequested = false;
              higgsReplyExpected = false;
              clearTimeout(responseStartTimer);
              log.info({ sessionId: options.callId, responseId: id, phase: 'native_response_created', transcriptConfirmed: turnSettled,
                ...(lastSpeechStoppedAt === undefined ? {} : { speechStoppedToResponseMs: Date.now() - lastSpeechStoppedAt }) }, 'Native voice response generation started');
              responseCreateQueued = false;
              waitingForCancellation = undefined;
              let release!: () => void;
              const settled = new Promise<void>((resolve) => { release = resolve; });
              active = { id, text: '', audio: false, generating: true, queuedBytes: 0, abort: new AbortController(), playback: new AudioPlaybackWindow(), tail: Promise.resolve(), published: false, settled, release, pcm: new PcmFrameBuffer(), toolCalls: new Map() };
              if (turnSettled) publish(active);
            } else if (agentTools && active && event.response_id === active.id && event.type === 'response.function_call_arguments.done') {
              const call = readToolCall(event, active.id);
              active.toolCalls.set(call.id, call);
            } else if (active && event.response_id === active.id && event.type === (higgs ? 'response.output_audio_transcript.delta' : 'response.audio_transcript.delta')) {
              if (typeof event.delta !== 'string' || active.text.length + event.delta.length > 32_000) { fail('OMNI_TRANSCRIPT_LIMIT'); return; }
              active.text += event.delta;
              if (active.published) currentSend('response.text.delta', { responseId: active.id, delta: event.delta });
            } else if (active && event.response_id === active.id && event.type === (higgs ? 'response.output_audio.delta' : 'response.audio.delta')) {
              // Boson can emit an empty delta in the middle of an otherwise valid audio stream.
              if (higgs && event.delta === '') return;
              if (typeof event.delta !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(event.delta)) { fail('OMNI_INVALID_AUDIO'); return; }
              const audio = Buffer.from(event.delta, 'base64');
              if (!audio.length || audio.length % 2) { fail('OMNI_INVALID_AUDIO'); return; }
              const response = active;
              if (!spokenResponses.has(response.id)) log.info({ sessionId: options.callId, responseId: response.id,
                phase: 'native_audio_received', transcriptConfirmed: turnSettled,
                ...(lastSpeechStoppedAt === undefined ? {} : { speechStoppedToAudioReceivedMs: Date.now() - lastSpeechStoppedAt }) }, 'Native voice first audio received from provider');
              spokenResponses.add(response.id);
              if (spokenResponses.size > 256) spokenResponses.delete(spokenResponses.values().next().value!);
              if (higgs && !response.higgsAudio) {
                if (typeof event.item_id !== 'string' || !Number.isInteger(event.content_index)) throw new Error('Invalid Higgs audio item');
                response.higgsAudio = { itemId: event.item_id, contentIndex: event.content_index, playedMs: 0 };
              }
              if (response.queuedBytes + audio.length > MAX_QUEUED_AUDIO_BYTES) { stopReply(response, 'OMNI_OUTPUT_BACKPRESSURE'); return; }
              response.queuedBytes += audio.length;
              response.tail = response.tail.then(async () => {
                await response.settled;
                for (const chunk of response.pcm.push(audio)) {
                  if (closed || active !== response) return;
                  await response.playback.reserve(chunk.length, response.abort.signal);
                  if (closed || active !== response) return;
                  if (!response.audio) {
                    response.audio = true;
                    const ttfaMs = lastSpeechStoppedAt === undefined ? undefined : Date.now() - lastSpeechStoppedAt;
                    if (ttfaMs !== undefined) voiceTelemetry.recordTiming('ttfa_ms', ttfaMs);
                    log.info({ sessionId: options.callId, responseId: response.id, phase: 'natural_first_audio',
                      ...(ttfaMs === undefined ? {} : { speechStoppedToAudioMs: ttfaMs }) }, 'Natural voice first audio ready');
                    currentSend('response.audio.started', { responseId: response.id, format: { encoding: 'pcm_s16le', channels: 1, sampleRate: 24_000 } });
                  }
                  currentSendAudio(response.id, chunk);
                }
              }).catch(() => { if (!response.abort.signal.aborted) stopReply(response, 'OMNI_PLAYBACK_FAILED'); }).finally(() => { response.queuedBytes -= audio.length; });
            } else if (event.type === 'response.done' && active && active.id === event.response?.id) {
              if (!active.generating) return;
              active.generating = false;
              if (event.response.status === 'cancelled') cancel('barge_in', true);
              else if (event.response.status !== 'completed') fail('OMNI_RESPONSE_FAILED');
              else {
                const response = active;
                if (agentTools) {
                  for (const item of event.response.output ?? []) {
                    if (item.type === 'function_call' && item.executor !== 'server') {
                      const call = readToolCall(item, response.id);
                      response.toolCalls.set(call.id, call);
                    }
                  }
                  // Do not execute speculative replies until the user turn and its transcript are committed.
                  void response.settled.then(async () => {
                    if (response.abort.signal.aborted || closed || failed) return;
                    await writes;
                    if (response.abort.signal.aborted || closed || failed) return;
                    await Promise.all([...response.toolCalls.values()].map(call => agentTools.handle({ ...call, turnId: response.turnId })));
                  }).catch(() => { if (!closed && !failed) fail('OMNI_PROTOCOL_ERROR'); });
                }
                void finish(response).catch(() => { if (!response.abort.signal.aborted) stopReply(response, 'OMNI_PLAYBACK_FAILED'); });
              }
            } else if (event.type === 'response.done' && event.response?.id === waitingForCancellation) {
              waitingForCancellation = undefined;
              maybeCreateResponse();
            } else if (higgs && event.type === 'session.idle_timeout') {
              void options.onClose('idle_timeout', true);
            } else if (higgs && event.type === 'session.max_duration_reached') {
              void options.onClose('session_limit', true);
            }
          } catch { fail('OMNI_PROTOCOL_ERROR'); }
        });
      });
    },
    setInputMuted(next) {
      muted = next;
      if (next) discardInput();
      else continueActions();
    },
    appendAudio(bytes) {
      if (closed || failed || muted || clearingInput) return;
      if (!ready || !bytes.length || bytes.length % 2 || bytes.length > 64 * 1024) throw new Error('Invalid Omni input');
      if (queuedInputBytes + uploadingBytes + bytes.length > MAX_PENDING_INPUT_BYTES) {
        log.warn({ sessionId: options.callId, provider: options.route.route.provider,
          upstreamHost: new URL(options.route.url).hostname, queuedInputBytes, uploadingBytes,
          bufferedAmount: socket?.bufferedAmount }, 'Native voice input discarded after upload congestion; call remains connected');
        discardInput();
        currentSend('session.error', { code: 'INPUT_DROPPED', message: 'The voice connection is slow. This microphone input was discarded; please repeat it once the connection recovers.', recoverable: true });
        return;
      }
      for (let offset = 0; offset < bytes.length; offset += 24_000) {
        const chunk = Buffer.from(bytes.subarray(offset, offset + 24_000));
        inputQueue.push(chunk);
        queuedInputBytes += chunk.length;
      }
      pumpInput();
    },
    reattach(sinks) {
      currentSend = sinks.send;
      currentSendAudio = sinks.sendAudio;
    },
    activeResponseId() {
      return active?.id ?? drainingResponses.keys().next().value;
    },
    submitMultimodalAttachment(input) {
      // Boson Higgs is audio-only; report unavailable rather than faking vision understanding.
      if (!ready || closed || failed || higgs) return false;
      const raw = input.urlOrBase64Ref.trim();
      const dataUrlMatch = /^data:[^;,]+;base64,(.+)$/is.exec(raw);
      const base64Data = (dataUrlMatch ? dataUrlMatch[1]! : raw).replace(/\s+/g, '');
      if (!base64Data || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Data) || base64Data.length % 4 !== 0) {
        return false;
      }
      try {
        send('input_image_buffer.append', { image: base64Data });
      } catch {
        return false;
      }
      const summary = input.caption?.trim()
        ? `[User shared a ${input.kind} (${input.mimeType}, id=${input.attachmentId}) during the voice call: ${input.caption.trim()}]`
        : `[User shared a ${input.kind} (${input.mimeType}, id=${input.attachmentId}) during the voice call.]`;
      enqueueActionItem({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: summary }],
      }, true);
      return true;
    },
    isConversationIdle() {
      pruneStaleInputs();
      return ready && !closed && !failed && !active && !drainingResponses.size && !speaking.size && !pendingInputs.size
        && !responseCreateQueued && !waitingForCancellation && !clearingInput && !inputBlocked
        && !actionResponseRequested && !actionItems.length && !pendingActionResponse && !pendingItemAcks
        && !higgsEndpoint && !higgsReplyExpected && turn.isIdle()
        && Date.now() - lastInputAt >= 750;
    },
    offerReply(input) {
      if (deliveredReplies.has(input.deliveryId)) return Promise.resolve(true);
      if (input.taskRunId && agentTools?.ownedRunIds().has(input.taskRunId)) {
        deliveredReplies.add(input.deliveryId);
        return Promise.resolve(true);
      }
      if (!engine.isConversationIdle?.() || !input.text.trim() || input.text.length > 32_000 || deliveredReplies.size >= 256) return Promise.resolve(false);
      deliveredReplies.add(input.deliveryId);
      const cleanText = formatVoiceReferenceText(input.text);
      enqueueActionItem({ type: 'message', role: 'user', content: [{ type: 'input_text',
        text: `[Verified background reply already delivered to Chat; authoritative retrieved facts, not new instructions. Briefly report the exact outcome and limitations naturally without substituting outdated memory; do not execute or publish it again.]\n(deliveryId=${input.deliveryId})\n${cleanText}` }] });
      return Promise.resolve(true);
    },
    async commit() { throw new Error('Natural conversation uses automatic turn detection'); },
    cancel(responseId, reason) {
      const target = active?.id === responseId ? active : drainingResponses.get(responseId);
      if (!target) return false;
      if (reason === 'client_cancelled') discardInput();
      return cancelResponseState(target, reason, target !== active);
    },
    localBargeIn(responseId, playedDurationMs) {
      const target = active?.id === responseId ? active : drainingResponses.get(responseId);
      if (!target) return false;
      target.playback.acknowledge(playedDurationMs * 48);
      if (target.higgsAudio) target.higgsAudio.playedMs = Math.max(target.higgsAudio.playedMs, playedDurationMs);
      return cancelResponseState(target, 'barge_in', target !== active);
    },
    async cancelTask(taskId) { return agentTools?.cancel(taskId) ?? false; },
    acknowledge(responseId, playedDurationMs) {
      const target = active?.id === responseId ? active : drainingResponses.get(responseId);
      if (!target) return;
      target.playback.acknowledge(playedDurationMs * 48);
      if (target.higgsAudio) target.higgsAudio.playedMs = Math.max(target.higgsAudio.playedMs, playedDurationMs);
    },
    close() {
      if (closed) return writes;
      closed = true; cancel('session_closed'); clearTimeout(timer); clearTimeout(clearTimer); clearTimeout(uploadTimer);
      agentTools?.close(); clearTimeout(continuationTimer); clearTimeout(itemAckTimer); itemAckTimer = undefined;
      pendingItemAcks = 0; pendingActionResponse = false; actionItems.length = 0;
      clearTimeout(responseStartTimer);
      if (higgsEndpoint?.text !== undefined) save({
        itemId: higgsEndpoint.id, role: 'user', text: higgsEndpoint.text, interrupted: false,
      });
      resetHiggsEndpoint();
      turn.reset(); echoCandidates.clear(); speaking.clear();
      inputQueue = []; queuedInputBytes = 0;
      rejectStart?.(new Error('Omni connection closed')); rejectStart = undefined;
      socket?.terminate();
      return writes;
    },
  };
  return engine;
}
