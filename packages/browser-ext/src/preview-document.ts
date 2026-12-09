import type { BrowserPreviewQuality, BrowserPreviewServerMessage, BrowserPreviewSignal } from '@xopcai/realtime-protocol';

export type PreviewDocumentMessage =
  | { type: 'ready' }
  | { type: 'signal'; requestId: string; signal: BrowserPreviewSignal }
  | { type: 'snapshot'; requestId: string; jpeg: string };

type PreviewDocumentCommand = Extract<BrowserPreviewServerMessage, { type: 'accepted' | 'lease' | 'signal' | 'closed' | 'quality' }>
  | { type: 'stop' }
  | { type: 'frame'; jpeg: string };

// Chrome serializes this function when injecting it into a particular document.
export async function startPreviewDocument(
  requestId: string, origin: string, leaseMs: number,
): Promise<boolean> {
  if (location.origin !== origin) return false;

  const port = chrome.runtime.connect({ name: `browser-preview:${requestId}` });
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  type Viewer = { peer: RTCPeerConnection; lease?: ReturnType<typeof setTimeout>; candidates: RTCIceCandidateInit[];
    signals: Promise<void>; quality: BrowserPreviewQuality };
  const viewers = new Map<string, Viewer>();
  const stage = document.createElement('canvas');
  let stream: MediaStream | undefined;
  let track: CanvasCaptureMediaStreamTrack | undefined;
  let painting = false;
  let receivedFrame = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let snapshotTimer: ReturnType<typeof setInterval> | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let closed = false;

  function close(): void {
    if (closed) return;
    closed = true;
    clearTimeout(waiting);
    clearInterval(snapshotTimer);
    for (const viewer of viewers.values()) {
      clearTimeout(viewer.lease);
      viewer.peer.close();
    }
    viewers.clear();
    removeEventListener('pagehide', close);
    navigation?.removeEventListener('navigate', onNavigate);
    stream?.getTracks().forEach(track => track.stop());
    port.disconnect();
  }

  function checkDocument(): void {
    if (location.origin !== origin) close();
  }

  function onNavigate(event: Event): void {
    const { destination } = event as Event & { destination: { url: string; sameDocument: boolean } };
    let target: URL;
    try { target = new URL(destination.url); } catch { close(); return; }
    if (!destination.sameDocument || target.origin !== origin) close();
  }

  function remove(id: string): void {
    const viewer = viewers.get(id);
    if (!viewer) return;
    clearTimeout(viewer.lease);
    viewer.peer.close();
    viewers.delete(id);
    if (!viewers.size) close();
    else updateSnapshotTimer();
  }

  function renew(id: string, viewer: Viewer): void {
    clearTimeout(viewer.lease);
    viewer.lease = setTimeout(() => remove(id), leaseMs);
  }

  function updateSnapshotTimer(): void {
    const needed = [...viewers.values()].some(viewer => viewer.quality === 'snapshot');
    if (needed && !snapshotTimer && stream) {
      canvas ??= document.createElement('canvas');
      snapshotTimer = setInterval(() => {
        checkDocument();
        if (closed || !receivedFrame || !canvas) return;
        const scale = Math.min(1, 480 / Math.max(stage.width, stage.height));
        canvas.width = Math.max(1, Math.round(stage.width * scale));
        canvas.height = Math.max(1, Math.round(stage.height * scale));
        canvas.getContext('2d')?.drawImage(stage, 0, 0, canvas.width, canvas.height);
        const jpeg = canvas.toDataURL('image/jpeg', 0.62).slice('data:image/jpeg;base64,'.length);
        for (const [id, viewer] of viewers) {
          if (viewer.quality === 'snapshot') port.postMessage({ type: 'snapshot', requestId: id, jpeg } satisfies PreviewDocumentMessage);
        }
      }, 600);
    } else if (!needed && snapshotTimer) {
      clearInterval(snapshotTimer);
      snapshotTimer = undefined;
    }
  }

  async function paintFrame(jpeg: string): Promise<void> {
    if (closed || painting || !track) return;
    painting = true;
    try {
      const bytes = Uint8Array.from(atob(jpeg), value => value.charCodeAt(0));
      const frame = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      try {
        checkDocument();
        if (closed) return;
        const scale = Math.min(1, 1280 / frame.width, 720 / frame.height);
        const width = Math.max(1, Math.round(frame.width * scale));
        const height = Math.max(1, Math.round(frame.height * scale));
        if (stage.width !== width || stage.height !== height) {
          stage.width = width;
          stage.height = height;
        }
        track.requestFrame();
        stage.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0, width, height);
        receivedFrame = true;
      } finally {
        frame.close();
      }
    } catch { /* The next capture supersedes an invalid frame. */ }
    finally { painting = false; }
  }

  async function applyQuality(viewer: Viewer): Promise<void> {
    updateSnapshotTimer();
    const sender = viewer.peer.getSenders().find(candidate => candidate.track?.kind === 'video');
    if (!sender) return;
    const parameters = sender.getParameters();
    const encoding = parameters.encodings[0];
    if (!encoding) return;
    // Leave frame rate to WebRTC; Chromium can apply a cap to the shared tab capture source.
    encoding.active = viewer.quality !== 'snapshot';
    encoding.maxBitrate = viewer.quality === 'normal' ? 2_000_000 : 480_000;
    encoding.scaleResolutionDownBy = viewer.quality === 'normal' ? 1 : 1.6;
    try { await sender.setParameters(parameters); } catch { /* The local encoder can still adapt on its own. */ }
  }

  async function onSignal(id: string, viewer: Viewer, signal: BrowserPreviewSignal): Promise<void> {
    const { peer, candidates } = viewer;
    if (signal.type === 'candidate') {
      if (peer.remoteDescription) await peer.addIceCandidate(signal).catch(() => {});
      else if (candidates.length < 64) candidates.push(signal);
      return;
    }
    if (signal.type !== 'offer' || !stream || peer.signalingState !== 'stable') return;
    const mediaLines = signal.sdp.match(/^m=.*$/gm) ?? [];
    if (mediaLines.length !== 1 || !mediaLines[0]?.startsWith('m=video ') || !/^a=recvonly\s*$/m.test(signal.sdp)) return;
    await peer.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
    for (const candidate of candidates.splice(0)) await peer.addIceCandidate(candidate).catch(() => {});
    const transceiver = peer.getTransceivers()[0];
    const track = stream.getVideoTracks()[0];
    if (closed || viewers.get(id) !== viewer || !transceiver || !track) return;
    transceiver.direction = 'sendonly';
    await transceiver.sender.replaceTrack(track);
    transceiver.sender.setStreams(stream);
    await peer.setLocalDescription(await peer.createAnswer());
    if (closed || viewers.get(id) !== viewer || !peer.localDescription) return;
    port.postMessage({ type: 'signal', requestId: id,
      signal: { type: 'answer', sdp: peer.localDescription.sdp } } satisfies PreviewDocumentMessage);
    await applyQuality(viewer);
  }

  addEventListener('pagehide', close, { once: true });
  navigation?.addEventListener('navigate', onNavigate);
  port.onDisconnect.addListener(close);
  port.onMessage.addListener((message: PreviewDocumentCommand) => {
    if (message.type === 'stop') { close(); return; }
    if (message.type === 'frame') { void paintFrame(message.jpeg); return; }
    const id = message.requestId;
    if (message.type === 'accepted') {
      if (closed || !stream || viewers.has(id) || viewers.size >= 2) return;
      clearTimeout(waiting);
      const peer = new RTCPeerConnection(message.ice);
      const viewer: Viewer = { peer, candidates: [], signals: Promise.resolve(), quality: 'normal' };
      viewers.set(id, viewer);
      renew(id, viewer);
      peer.onicecandidate = ({ candidate }) => {
        if (candidate && viewers.get(id) === viewer) {
          port.postMessage({ type: 'signal', requestId: id, signal: { type: 'candidate',
            ...candidate.toJSON(), candidate: candidate.candidate } } satisfies PreviewDocumentMessage);
        }
      };
      return;
    }
    const viewer = viewers.get(id);
    if (!viewer) return;
    if (message.type === 'closed') { remove(id); return; }
    if (message.type === 'lease') { renew(id, viewer); return; }
    viewer.signals = viewer.signals.then(() => {
      if (closed || viewers.get(id) !== viewer) return;
      if (message.type === 'quality') { viewer.quality = message.quality; return applyQuality(viewer); }
      return onSignal(id, viewer, message.signal);
    }).catch(() => { /* The receiver can fall back while the capture lease is active. */ });
  });

  checkDocument();
  if (closed) return false;
  waiting = setTimeout(close, leaseMs);
  try {
    stream = stage.captureStream(0);
    track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
    if (!track) { close(); return false; }
    track.contentHint = 'detail';
    track.addEventListener('ended', close, { once: true });
    checkDocument();
    if (!closed) {
      port.postMessage({ type: 'ready' } satisfies PreviewDocumentMessage);
      return true;
    }
    return false;
  } catch {
    close();
    return false;
  }
}
