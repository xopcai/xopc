import { ipcRenderer } from 'electron';

import type { BrowserPreviewIce, BrowserPreviewSignal } from '@xopcai/realtime-protocol';

type ParentMessage =
  | { type: 'signal'; signal: BrowserPreviewSignal }
  | { type: 'control'; text: string }
  | { type: 'stats' };

ipcRenderer.once('computer-takeover:media', (event, input: { sourceId: string; ice: BrowserPreviewIce }) => {
  const port = event.ports[0];
  if (!port || !/^window:\d+:0$/.test(input.sourceId)) return;

  const peer = new RTCPeerConnection(input.ice);
  const candidates: RTCIceCandidateInit[] = [];
  let channel: RTCDataChannel | undefined;
  let stream: MediaStream | undefined;
  const captureVideo = document.createElement('video');
  captureVideo.muted = true;
  captureVideo.playsInline = true;
  let closed = false;
  let pending = 0;
  let queue = Promise.resolve();

  function close(): void {
    if (closed) return;
    closed = true;
    peer.close();
    captureVideo.srcObject = null;
    for (const track of stream?.getTracks() ?? []) track.stop();
    port.close();
  }

  function fail(): void {
    if (!closed) port.postMessage({ type: 'failed' });
    close();
  }

  peer.onicecandidate = ({ candidate }) => {
    if (candidate && !closed) {
      port.postMessage({ type: 'signal', signal: { ...candidate.toJSON(), candidate: candidate.candidate, type: 'candidate' } });
    }
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed') fail();
  };
  peer.ondatachannel = ({ channel: incoming }) => {
    if (channel || incoming.label !== 'control' || !incoming.ordered || incoming.maxRetransmits !== null || incoming.maxPacketLifeTime !== null) {
      incoming.close();
      return;
    }
    channel = incoming;
    const notifyOpen = () => { if (!closed) port.postMessage({ type: 'control_open' }); };
    incoming.onopen = notifyOpen;
    if (incoming.readyState === 'open') notifyOpen();
    incoming.onclose = () => { if (!closed) port.postMessage({ type: 'control_closed' }); };
    incoming.onmessage = ({ data }) => {
      if (!closed && typeof data === 'string' && data.length <= 4096) port.postMessage({ type: 'control', text: data });
    };
  };

  async function receive(message: ParentMessage): Promise<void> {
    if (closed) return;
    if (message.type === 'stats') {
      const stats = await peer.getStats();
      if (!closed) port.postMessage({ type: 'stats', rows: [...stats.values()]
        .filter(stat => stat.type === 'outbound-rtp' || stat.type === 'media-source')
        .map(stat => ({ type: stat.type, mimeType: stats.get(stat.codecId)?.mimeType, frames: stat.frames,
          framesEncoded: stat.framesEncoded, framesSent: stat.framesSent, width: stat.width, height: stat.height })) });
      return;
    }
    if (message.type === 'control') {
      if (channel?.readyState === 'open' && channel.bufferedAmount < 65_536) channel.send(message.text);
      return;
    }
    const signal = message.signal;
    if (signal.type === 'candidate') {
      if (peer.remoteDescription) await peer.addIceCandidate(signal).catch(() => {});
      else if (candidates.length < 64) candidates.push(signal);
      return;
    }
    if (signal.type !== 'offer') return;
    await peer.setRemoteDescription(signal);
    for (const candidate of candidates.splice(0)) await peer.addIceCandidate(candidate).catch(() => {});
    const transceiver = peer.getTransceivers().find(entry => entry.receiver.track.kind === 'video');
    const track = stream?.getVideoTracks()[0];
    if (!transceiver || !stream || !track) throw new Error('Missing desktop video track');
    transceiver.direction = 'sendonly';
    if (transceiver.sender.track !== track) {
      await transceiver.sender.replaceTrack(track);
      transceiver.sender.setStreams(stream);
      const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
      const h264 = codecs.filter(codec => codec.mimeType.toLowerCase() === 'video/h264');
      if (h264.length) transceiver.setCodecPreferences([...h264, ...codecs.filter(codec => !h264.includes(codec))]);
    }
    await peer.setLocalDescription(await peer.createAnswer());
    if (!closed && peer.localDescription) port.postMessage({ type: 'signal', signal: { type: 'answer', sdp: peer.localDescription.sdp } });
  }

  async function attachCapture(): Promise<void> {
    const captured = await navigator.mediaDevices.getDisplayMedia({
      audio: false, video: { width: { max: 1600 }, height: { max: 1600 }, frameRate: { max: 30 } },
    });
    if (closed) {
      for (const track of captured.getTracks()) track.stop();
      return;
    }
    stream = captured;
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('Missing desktop video track');
    if ('contentHint' in track) track.contentHint = 'detail';
    track.addEventListener('ended', fail, { once: true });
    const { width = 1280, height = 720 } = track.getSettings();
    const scale = Math.min(1, 1280 / Math.max(width, height));
    await track.applyConstraints({
      width: { exact: Math.max(2, Math.round(width * scale / 2) * 2) },
      height: { exact: Math.max(2, Math.round(height * scale / 2) * 2) },
      frameRate: { min: 15, ideal: 30, max: 30 },
    }).catch(() => {});
    captureVideo.addEventListener('resize', () => {
      if (!closed && captureVideo.videoWidth > 0 && captureVideo.videoHeight > 0) {
        port.postMessage({ type: 'capture_size', width: captureVideo.videoWidth, height: captureVideo.videoHeight });
      }
    });
    captureVideo.srcObject = captured;
    document.body.append(captureVideo);
    await captureVideo.play();
  }

  port.onmessageerror = fail;
  port.addEventListener('close', close);
  window.addEventListener('unload', close, { once: true });
  port.onmessage = ({ data }: MessageEvent<ParentMessage>) => {
    if (pending >= 64) { fail(); return; }
    pending++;
    queue = queue.then(() => receive(data)).catch(fail).finally(() => { pending--; });
  };
  void attachCapture().then(() => {
    if (closed) return;
    port.start();
    const size = stream?.getVideoTracks()[0]?.getSettings();
    port.postMessage({ type: 'worker_ready', width: size?.width, height: size?.height });
  }).catch(fail);
});
