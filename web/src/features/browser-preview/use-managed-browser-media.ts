import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserPreviewClientMessage } from '@xopcai/realtime-protocol';

import { listenGatewayBrowserPreview, sendGatewayBrowserPreview } from '@/features/gateway/gateway-realtime';
import { useGatewayRealtimeStore } from '@/stores/gateway-realtime-store';

export function useManagedBrowserMedia(conversationId: string, clientId: string, sessionId?: string) {
  const connected = useGatewayRealtimeStore(state => state.connectionState === 'connected');
  const videoRef = useRef<HTMLVideoElement>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const [playing, setPlaying] = useState(false);
  const [privacy, setPrivacy] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setPrivacy(false);
    const video = videoRef.current;
    if (!sessionId || !connected || !video || typeof RTCPeerConnection === 'undefined') return;
    const requestId = crypto.randomUUID();
    let peer: RTCPeerConnection | undefined;
    let closed = false;
    let offered = false;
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
      window.clearTimeout(deadline);
      unsubscribe();
      channelRef.current = null;
      video.onplaying = null;
      video.srcObject = null;
      peer?.close();
      send({ type: 'close', requestId });
      setPlaying(false);
      setPrivacy(false);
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
                const data = JSON.parse(String(event.data)) as { type?: string; active?: boolean };
                if (!closed && data.type === 'privacy_pause') setPrivacy(Boolean(data.active));
              } catch { /* Ignore malformed control frames. */ }
            };
          }
          video.onplaying = () => {
            window.clearTimeout(deadline);
            setPlaying(true);
          };
          peer.ontrack = event => {
            video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
            void video.play().catch(end);
          };
          peer.onconnectionstatechange = () => {
            if (peer?.connectionState === 'failed' || peer?.connectionState === 'disconnected') end();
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
            for (const candidate of remoteCandidates.splice(0)) await peer.addIceCandidate(candidate);
          } else if (signal.type === 'candidate') {
            if (peer.remoteDescription) await peer.addIceCandidate(signal);
            else remoteCandidates.push(signal);
          }
        }
      }).catch(end);
    });
    const renew = window.setInterval(() => send({ type: 'renew', requestId }), 3000);
    const deadline = window.setTimeout(end, 6000);
    send({ type: 'view', mode: 'managed', requestId, conversationId, clientId });
    return end;
  }, [clientId, connected, conversationId, sessionId]);

  const sendInput = useCallback((epoch: number, seq: number, event: Record<string, unknown>) => {
    const channel = channelRef.current;
    if (channel?.readyState !== 'open') return false;
    try {
      channel.send(JSON.stringify({ type: 'input', epoch, seq, event }));
      return true;
    } catch { return false; }
  }, []);
  return { videoRef, playing, privacy, sendInput };
}
