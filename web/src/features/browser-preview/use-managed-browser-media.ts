import { useCallback, useEffect, useRef, useState } from 'react';
import type { ManagedBrowserOverlayTelemetry, RemoteFocusInfo } from '@xopcai/browser-control-contract';
import type { BrowserPreviewClientMessage } from '@xopcai/realtime-protocol';

import { listenGatewayBrowserPreview, sendGatewayBrowserPreview } from '@/features/gateway/gateway-realtime';
import { useGatewayRealtimeStore } from '@/stores/gateway-realtime-store';

export type ManagedBrowserMediaQuality = 'normal' | 'low' | 'reconnecting';
export type ManagedBrowserTransportKind = 'connecting' | 'webrtc' | 'snapshot';

export interface ManagedBrowserMediaTelemetry {
  transport: ManagedBrowserTransportKind;
  quality: ManagedBrowserMediaQuality;
  fps?: number;
  rttMs?: number;
  ttffMs?: number;
}

export function useManagedBrowserMedia(conversationId: string, clientId: string, sessionId?: string) {
  const connected = useGatewayRealtimeStore(state => state.connectionState === 'connected');
  const videoRef = useRef<HTMLVideoElement>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const [playing, setPlaying] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [remoteFocus, setRemoteFocus] = useState<RemoteFocusInfo | null>(null);
  const [overlay, setOverlay] = useState<ManagedBrowserOverlayTelemetry | null>(null);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [telemetry, setTelemetry] = useState<ManagedBrowserMediaTelemetry>({
    transport: sessionId ? 'connecting' : 'snapshot',
    quality: 'normal',
  });
  const retryVideo = useCallback(() => setReconnectSeq(seq => seq + 1), []);

  useEffect(() => {
    setPlaying(false);
    setPrivacy(false);
    setRemoteFocus(null);
    setOverlay(null);
    const video = videoRef.current;
    if (!sessionId || !connected || !video || typeof RTCPeerConnection === 'undefined') {
      setTelemetry({ transport: 'snapshot', quality: 'normal' });
      return;
    }
    const startedAt = performance.now();
    setTelemetry({ transport: 'connecting', quality: 'normal' });
    const requestId = crypto.randomUUID();
    let peer: RTCPeerConnection | undefined;
    let disconnectTimer: number | undefined;
    let statsTimer: number | undefined;
    let closed = false;
    let offered = false;
    let activeQuality: 'normal' | 'low' = 'normal';
    let poorSamples = 0;
    let healthySamples = 0;
    let prevFramesDecoded: number | undefined;
    let prevFreezeCount: number | undefined;
    let prevStatsAt: number | undefined;
    let prevPacketsReceived = 0;
    let prevPacketsLost = 0;
    let ttffMs: number | undefined;
    let processing = Promise.resolve();
    const remoteCandidates: RTCIceCandidateInit[] = [];
    const localSignals: BrowserPreviewClientMessage[] = [];

    const send = (message: BrowserPreviewClientMessage) => {
      try { sendGatewayBrowserPreview(message); } catch { /* Snapshots remain available. */ }
    };
    const end = () => {
      if (closed) return;
      closed = true;
      window.clearInterval(renew);
      window.clearInterval(statsTimer);
      window.clearTimeout(deadline);
      window.clearTimeout(disconnectTimer);
      unsubscribe();
      channelRef.current = null;
      video.onplaying = null;
      video.srcObject = null;
      peer?.close();
      send({ type: 'close', requestId });
      setPlaying(false);
      setPrivacy(false);
      setRemoteFocus(null);
      setOverlay(null);
      setTelemetry({ transport: 'snapshot', quality: 'normal' });
    };

    const sampleStats = async () => {
      if (closed || !peer || typeof peer.getStats !== 'function') return;
      try {
        const report = await peer.getStats();
        if (closed) return;
        let framesDecoded: number | undefined;
        let freezeCount = 0;
        let packetsReceived = 0;
        let packetsLost = 0;
        let selectedPairId: string | undefined;
        const pairs = new Map<string, { currentRoundTripTime?: number }>();
        report.forEach((stat: Record<string, unknown>) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
            framesDecoded = typeof stat.framesDecoded === 'number' ? stat.framesDecoded : framesDecoded;
            freezeCount = typeof stat.freezeCount === 'number' ? stat.freezeCount : freezeCount;
            packetsReceived = typeof stat.packetsReceived === 'number' ? stat.packetsReceived : packetsReceived;
            packetsLost = typeof stat.packetsLost === 'number' ? stat.packetsLost : packetsLost;
          } else if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
            selectedPairId = stat.selectedCandidatePairId;
          } else if (stat.type === 'candidate-pair' && typeof stat.id === 'string') {
            pairs.set(stat.id, {
              currentRoundTripTime: typeof stat.currentRoundTripTime === 'number' ? stat.currentRoundTripTime : undefined,
            });
          }
        });
        const now = performance.now();
        let fps: number | undefined;
        if (framesDecoded !== undefined && prevFramesDecoded !== undefined && prevStatsAt !== undefined && now > prevStatsAt) {
          fps = Math.max(0, Math.round(((framesDecoded - prevFramesDecoded) * 1000) / (now - prevStatsAt)));
        }
        const rttSec = selectedPairId ? pairs.get(selectedPairId)?.currentRoundTripTime : undefined;
        const rttMs = rttSec !== undefined ? Math.round(rttSec * 1000) : undefined;
        const deltaRecv = Math.max(0, packetsReceived - prevPacketsReceived);
        const deltaLost = Math.max(0, packetsLost - prevPacketsLost);
        const lossRatio = deltaRecv + deltaLost > 0 ? deltaLost / (deltaRecv + deltaLost) : 0;
        const froze = prevFreezeCount !== undefined && freezeCount > prevFreezeCount;

        prevFramesDecoded = framesDecoded;
        prevFreezeCount = freezeCount;
        prevStatsAt = now;
        prevPacketsReceived = packetsReceived;
        prevPacketsLost = packetsLost;

        const isPoor = (rttMs !== undefined && rttMs > 350) || lossRatio > 0.04 || froze;
        if (isPoor) {
          poorSamples += 1;
          healthySamples = 0;
          if (poorSamples >= 2 && activeQuality !== 'low') {
            activeQuality = 'low';
            send({ type: 'quality', requestId, quality: 'low' });
          }
        } else {
          poorSamples = 0;
          healthySamples += 1;
          if (healthySamples >= 5 && activeQuality !== 'normal' && (rttMs === undefined || rttMs < 220) && lossRatio < 0.01) {
            activeQuality = 'normal';
            send({ type: 'quality', requestId, quality: 'normal' });
          }
        }

        if (peer.connectionState !== 'disconnected') {
          setTelemetry({
            transport: 'webrtc',
            quality: activeQuality,
            ...(fps !== undefined ? { fps } : {}),
            ...(rttMs !== undefined ? { rttMs } : {}),
            ...(ttffMs !== undefined ? { ttffMs } : {}),
          });
        }
      } catch {
        // Ignore transient getStats() failures.
      }
    };

    const unsubscribe = listenGatewayBrowserPreview(message => {
      if (message.requestId !== requestId) return;
      processing = processing.then(async () => {
        if (closed) return;
        if (message.type === 'closed') { end(); return; }
        if (message.type === 'accepted' && message.mode === 'managed' && !peer) {
          peer = new RTCPeerConnection(message.ice);
          const transceiver = peer.addTransceiver('video', { direction: 'recvonly' });
          const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs ?? [];
          const h264 = codecs.filter(codec => codec.mimeType.toLowerCase() === 'video/h264');
          if (h264.length) transceiver.setCodecPreferences?.([...h264, ...codecs.filter(codec => !h264.includes(codec))]);
          if (message.dataChannel) {
            const channel = peer.createDataChannel('control');
            channelRef.current = channel;
            channel.onmessage = event => {
              try {
                const data = JSON.parse(String(event.data)) as {
                  type?: string;
                  active?: boolean;
                  focus?: RemoteFocusInfo;
                  overlay?: ManagedBrowserOverlayTelemetry;
                };
                if (closed) return;
                if (data.type === 'privacy_pause') setPrivacy(Boolean(data.active));
                else if (data.type === 'focus' && data.focus) setRemoteFocus(data.focus);
                else if (data.type === 'overlay' && data.overlay) {
                  setOverlay(data.overlay);
                }
              } catch { /* Ignore malformed control frames. */ }
            };
          }
          video.onplaying = () => {
            window.clearTimeout(deadline);
            if (ttffMs === undefined) ttffMs = Math.round(performance.now() - startedAt);
            setPlaying(true);
            setTelemetry(prev => ({ ...prev, transport: 'webrtc', quality: activeQuality, ttffMs }));
            if (!statsTimer) {
              statsTimer = window.setInterval(() => { void sampleStats(); }, 2000);
            }
          };
          peer.ontrack = event => {
            video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
            void video.play().catch(end);
          };
          peer.onconnectionstatechange = () => {
            if (peer?.connectionState === 'failed') {
              end();
            } else if (peer?.connectionState === 'disconnected') {
              setTelemetry(prev => ({ ...prev, quality: 'reconnecting' }));
              window.clearTimeout(disconnectTimer);
              disconnectTimer = window.setTimeout(end, 2500);
            } else if (peer?.connectionState === 'connected') {
              window.clearTimeout(disconnectTimer);
              disconnectTimer = undefined;
              setTelemetry(prev => ({ ...prev, quality: activeQuality }));
            }
          };
          peer.onicecandidate = ({ candidate }) => {
            if (!candidate) return;
            const frame = { type: 'signal', requestId,
              signal: { type: 'candidate', ...candidate.toJSON(), candidate: candidate.candidate } } as const;
            if (offered) send(frame);
            else localSignals.push(frame);
          };
          await peer.setLocalDescription(await peer.createOffer());
          if (closed || !peer.localDescription) return;
          send({ type: 'signal', requestId, signal: { type: 'offer', sdp: peer.localDescription.sdp } });
          offered = true;
          localSignals.splice(0).forEach(send);
        } else if (message.type === 'signal' && peer) {
          const signal = message.signal;
          if (signal.type === 'answer') {
            await peer.setRemoteDescription(signal);
            for (const candidate of remoteCandidates.splice(0)) {
              await peer.addIceCandidate(candidate).catch(() => {});
            }
          } else if (signal.type === 'candidate') {
            if (peer.remoteDescription) await peer.addIceCandidate(signal).catch(() => {});
            else remoteCandidates.push(signal);
          }
        }
      }).catch(end);
    });
    const renew = window.setInterval(() => send({ type: 'renew', requestId }), 3000);
    const deadline = window.setTimeout(end, 6000);
    send({ type: 'view', mode: 'managed', requestId, conversationId, clientId });
    return end;
  }, [clientId, connected, conversationId, reconnectSeq, sessionId]);

  const sendInput = useCallback((epoch: number, seq: number, event: Record<string, unknown>) => {
    const channel = channelRef.current;
    if (channel?.readyState !== 'open') return false;
    try {
      channel.send(JSON.stringify({ type: 'input', epoch, seq, event }));
      return true;
    } catch { return false; }
  }, []);
  const isDataChannelOpen = useCallback(() => channelRef.current?.readyState === 'open', []);
  return { videoRef, playing, privacy, remoteFocus, overlay, telemetry, sendInput, isDataChannelOpen, retryVideo };
}
