import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import type { WebSocket } from 'ws';

const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

import type {
  ManagedDataChannelClientMessage,
  ManagedDataChannelServerMessage,
} from '@xopcai/browser-control-contract';
import type {
  BrowserPreviewIce,
  BrowserPreviewQuality,
  BrowserPreviewSignal,
} from '@xopcai/realtime-protocol';

import { createLogger } from '../../utils/logger.js';
import type {
  ManagedBrowserFrame,
  ManagedWebRtcPublisherCallbacks,
  ManagedWebRtcPublisherSession,
} from '../drivers/browser-driver.js';

const log = createLogger('ChromiumWebRtcPublisher');

function buildPublisherHtml(wsUrl: string, token: string, ice: BrowserPreviewIce): string {
  const configJson = JSON.stringify({ wsUrl, token, ice });
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>xopc-webrtc-publisher</title></head>
<body style="margin:0;background:#000;">
<canvas id="stage" width="390" height="844"></canvas>
<script>
(() => {
  const cfg = ${configJson};
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const stream = canvas.captureStream(30);
  const track = stream.getVideoTracks()[0];
  if (track && 'contentHint' in track) {
    try { track.contentHint = 'detail'; } catch {}
  }

  let peer = null;
  let sender = null;
  let dc = null;
  let privacyPaused = false;
  let drawing = false;
  let pendingBlob = null;
  let remoteCandidates = [];
  let ws = null;
  let quality = 'normal';
  let hasPaintedFrame = false;
  let lastPaintAt = 0;
  let keepaliveTimer = null;

  function sendWs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function applySenderQuality(nextQuality) {
    quality = nextQuality;
    if (!sender || !sender.getParameters || !sender.setParameters) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      if (nextQuality === 'low') {
        params.encodings[0].maxBitrate = 550000;
        params.encodings[0].maxFramerate = 15;
        params.encodings[0].scaleResolutionDownBy = 1.5;
      } else {
        params.encodings[0].maxBitrate = 2200000;
        params.encodings[0].maxFramerate = 30;
        params.encodings[0].scaleResolutionDownBy = 1.0;
      }
      void sender.setParameters(params).catch(() => {});
    } catch {}
  }

  function clearStage() {
    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  async function pumpFrame() {
    if (drawing || !pendingBlob || privacyPaused) return;
    drawing = true;
    const blob = pendingBlob;
    pendingBlob = null;
    try {
      const bitmap = await createImageBitmap(blob);
      if (!privacyPaused) {
        if (bitmap.width > 0 && bitmap.height > 0 && (canvas.width !== bitmap.width || canvas.height !== bitmap.height)) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        hasPaintedFrame = true;
        lastPaintAt = performance.now();
        track.requestFrame?.();
      }
      bitmap.close();
    } catch {}
    drawing = false;
    if (pendingBlob && !privacyPaused) void pumpFrame();
  }

  async function attachVideo(p) {
    const transceiver = p.getTransceivers().find((item) => item.receiver.track.kind === 'video');
    if (!transceiver) throw new Error('WebRTC offer has no video transceiver');
    // Use the offered video section. An unassociated local transceiver is not added to an answer.
    transceiver.direction = 'sendonly';
    sender = transceiver.sender;
    await sender.replaceTrack(track);
    sender.setStreams(stream);
    const codecs = (window.RTCRtpSender && RTCRtpSender.getCapabilities && RTCRtpSender.getCapabilities('video')?.codecs) || [];
    const h264 = codecs.filter((c) => String(c.mimeType || '').toLowerCase() === 'video/h264');
    if (h264.length && transceiver.setCodecPreferences) {
      try {
        transceiver.setCodecPreferences([...h264, ...codecs.filter((c) => String(c.mimeType || '').toLowerCase() !== 'video/h264')]);
      } catch {}
    }
    applySenderQuality(quality);
  }

  function ensurePeer() {
    if (peer) return peer;
    peer = new RTCPeerConnection(cfg.ice || { iceServers: [] });

    peer.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      sendWs({
        type: 'signal',
        signal: {
          type: 'candidate',
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex,
          usernameFragment: candidate.usernameFragment,
        },
      });
    };

    peer.ondatachannel = (event) => {
      dc = event.channel;
      dc.onmessage = (ev) => {
        if (typeof ev.data !== 'string' || ev.data.length > 32768) return;
        try {
          const parsed = JSON.parse(ev.data);
          sendWs({ type: 'control', payload: parsed });
        } catch {}
      };
    };

    peer.onconnectionstatechange = () => {
      if (!peer) return;
      if (peer.connectionState === 'connected' && !privacyPaused) {
        // A static page may have finished painting before the receiver joined.
        // Repaint immediately and keep a lightweight refresh heartbeat so decoders always receive an IDR/frame.
        if (hasPaintedFrame) {
          ctx.drawImage(canvas, 0, 0);
          track.requestFrame?.();
        }
        if (!keepaliveTimer) {
          keepaliveTimer = setInterval(() => {
            if (!peer || peer.connectionState !== 'connected' || privacyPaused || !hasPaintedFrame) return;
            if (performance.now() - lastPaintAt >= 450) {
              ctx.drawImage(canvas, 0, 0);
              track.requestFrame?.();
              lastPaintAt = performance.now();
            }
          }, 500);
        }
      } else if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      if (peer.connectionState === 'closed' || peer.connectionState === 'failed') {
        sendWs({ type: 'closed', reason: 'ended' });
      }
    };
    return peer;
  }

  let signalQueue = Promise.resolve();
  function connectWs() {
    ws = new WebSocket(cfg.wsUrl + '?token=' + encodeURIComponent(cfg.token));
    ws.binaryType = 'blob';
    ws.onopen = () => sendWs({ type: 'ready' });
    ws.onmessage = (ev) => {
      if (ev.data instanceof Blob) {
        if (privacyPaused) return;
        pendingBlob = ev.data;
        void pumpFrame();
        return;
      }
      if (typeof ev.data !== 'string') return;
      signalQueue = signalQueue.then(async () => {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'signal' && msg.signal) {
          const p = ensurePeer();
          if (msg.signal.type === 'offer') {
            await p.setRemoteDescription(msg.signal);
            await attachVideo(p);
            const answer = await p.createAnswer();
            await p.setLocalDescription(answer);
            sendWs({ type: 'signal', signal: { type: 'answer', sdp: p.localDescription.sdp } });
            for (const cand of remoteCandidates.splice(0)) {
              await p.addIceCandidate(cand).catch(() => {});
            }
          } else if (msg.signal.type === 'candidate') {
            if (p.remoteDescription) {
              await p.addIceCandidate(msg.signal).catch(() => {});
            } else if (remoteCandidates.length < 64) {
              remoteCandidates.push(msg.signal);
            }
          }
        } else if (msg.type === 'quality') {
          applySenderQuality(msg.quality);
        } else if (msg.type === 'privacy') {
          privacyPaused = Boolean(msg.active);
          if (privacyPaused) {
            pendingBlob = null;
            clearStage();
          }
          if (dc && dc.readyState === 'open') {
            dc.send(JSON.stringify({ type: 'privacy_pause', active: privacyPaused, controlOwner: msg.controlOwner }));
          }
        } else if (msg.type === 'dc_send' && msg.payload) {
          if (dc && dc.readyState === 'open') {
            dc.send(JSON.stringify(msg.payload));
          }
        } else if (msg.type === 'close') {
          if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null; }
          try { dc?.close(); } catch {}
          try { peer?.close(); } catch {}
          try { track?.stop(); } catch {}
        }
      }).catch((err) => {
        sendWs({ type: 'error', message: String(err) });
      });
    };
  }
  connectWs();
})();
</script>
</body>
</html>`;
}

/**
 * Generic loopback-bridged Chromium H.264 WebRTC publisher.
 * Spins up an ephemeral token-authenticated 127.0.0.1 HTTP + WebSocket server and delegates
 * opening a sandboxed Chromium page (`openPage`) to the host driver (Playwright Browser or
 * Electron hidden BrowserWindow). Frames, SDP/ICE signaling, and DataChannel controls stream
 * over the authenticated loopback WebSocket.
 */
export async function createLoopbackWebRtcPublisher(
  openPage: (pageUrl: string) => Promise<() => Promise<void>>,
  ice: BrowserPreviewIce,
  callbacks: ManagedWebRtcPublisherCallbacks,
): Promise<ManagedWebRtcPublisherSession> {
  const token = randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(token, 'utf8');
  let closed = false;
  let socket: WebSocket | undefined;
  let closePage: (() => Promise<void>) | undefined;
  let latestPendingFrame: Uint8Array | undefined;
  let privacyPaused = false;
  let readyResolve: (() => void) | undefined;
  let readyReject: ((error: Error) => void) | undefined;
  const readyPromise = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const pendingJsonQueue: string[] = [];

  const isAuthorizedRequest = (req: { socket: { remoteAddress?: string }; url?: string }): boolean => {
    const remote = req.socket.remoteAddress ?? '';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const provided = Buffer.from(parsedUrl.searchParams.get('token') ?? '', 'utf8');
    return isLoopback && provided.length === tokenBuf.length && timingSafeEqual(provided, tokenBuf);
  };

  let publisherHtml = '';
  const httpServer = createServer((req, res) => {
    if (!isAuthorizedRequest(req) || closed) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(publisherHtml);
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once('listening', () => resolve());
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1');
  });
  const addr = httpServer.address() as AddressInfo;
  const wsUrl = `ws://127.0.0.1:${addr.port}`;
  const pageUrl = `http://127.0.0.1:${addr.port}/?token=${encodeURIComponent(token)}`;
  publisherHtml = buildPublisherHtml(wsUrl, token, ice);

  const wss = new WebSocketServer({ server: httpServer, maxPayload: 4 * 1024 * 1024 });

  const flushJson = () => {
    if (!socket || socket.readyState !== 1) return;
    while (pendingJsonQueue.length > 0) {
      const next = pendingJsonQueue.shift()!;
      socket.send(next);
    }
  };

  const sendJson = (payload: Record<string, unknown>) => {
    if (closed) return;
    const raw = JSON.stringify(payload);
    if (socket && socket.readyState === 1) {
      socket.send(raw);
    } else if (pendingJsonQueue.length < 64) {
      pendingJsonQueue.push(raw);
    }
  };

  const pumpFrame = () => {
    if (closed || privacyPaused || !latestPendingFrame || !socket || socket.readyState !== 1) return;
    // Prevent loopback TCP buildup: if previous frame hasn't flushed, keep only the latest frame.
    if (socket.bufferedAmount > 256 * 1024) return;
    const bytes = latestPendingFrame;
    latestPendingFrame = undefined;
    socket.send(bytes, { binary: true }, () => {
      if (latestPendingFrame && !closed && !privacyPaused) pumpFrame();
    });
  };

  wss.on('connection', (ws, req) => {
    if (!isAuthorizedRequest(req) || socket || closed) {
      ws.close(1008, 'Unauthorized');
      return;
    }
    socket = ws;
    ws.on('message', (data, isBinary) => {
      if (isBinary || closed) return;
      try {
        const msg = JSON.parse(data.toString('utf8')) as {
          type?: string;
          signal?: BrowserPreviewSignal;
          payload?: ManagedDataChannelClientMessage;
          reason?: 'ended' | 'expired';
          message?: string;
        };
        if (msg.type === 'ready') {
          readyResolve?.();
          flushJson();
          pumpFrame();
        } else if (msg.type === 'signal' && msg.signal) {
          callbacks.onSignal(msg.signal);
        } else if (msg.type === 'control' && msg.payload) {
          callbacks.onControl(msg.payload);
        } else if (msg.type === 'closed') {
          callbacks.onClosed(msg.reason ?? 'ended');
        } else if (msg.type === 'error') {
          log.warn({ errorMessage: msg.message }, `WebRTC publisher error: ${msg.message ?? 'unknown'}`);
        }
      } catch {
        /* Ignore malformed internal publisher frame. */
      }
    });
    ws.on('close', () => {
      if (!closed) callbacks.onClosed('ended');
    });
  });

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    latestPendingFrame = undefined;
    pendingJsonQueue.length = 0;
    try {
      if (socket && socket.readyState === 1) {
        socket.send(JSON.stringify({ type: 'close' }));
      }
      socket?.close();
    } catch {}
    socket = undefined;
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    const closer = closePage;
    closePage = undefined;
    await closer?.().catch(() => {});
  };

  try {
    closePage = await openPage(pageUrl);
    await Promise.race([
      readyPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('WebRTC publisher page failed to initialize in time.')), 5000),
      ),
    ]);
  } catch (error) {
    readyReject?.(error instanceof Error ? error : new Error(String(error)));
    await close();
    throw error;
  }

  return {
    async handleSignal(signal: BrowserPreviewSignal): Promise<void> {
      sendJson({ type: 'signal', signal });
    },
    pushFrame(frame: ManagedBrowserFrame): void {
      if (closed || privacyPaused) return;
      latestPendingFrame = frame.bytes;
      pumpFrame();
    },
    setQuality(quality: BrowserPreviewQuality): void {
      if (quality === 'normal' || quality === 'low') {
        sendJson({ type: 'quality', quality });
      }
    },
    setPrivacyPaused(active: boolean, controlOwner?: string): void {
      privacyPaused = active;
      if (active) latestPendingFrame = undefined;
      sendJson({ type: 'privacy', active, controlOwner });
    },
    sendControl(message: ManagedDataChannelServerMessage): void {
      sendJson({ type: 'dc_send', payload: message });
    },
    close,
  };
}

/**
 * Isolated per-viewer Chromium-native H.264 WebRTC publisher backed by Playwright Browser.
 */
export async function createChromiumWebRtcPublisher(
  browser: Browser,
  ice: BrowserPreviewIce,
  callbacks: ManagedWebRtcPublisherCallbacks,
): Promise<ManagedWebRtcPublisherSession> {
  return createLoopbackWebRtcPublisher(async (pageUrl) => {
    // Serving the ephemeral publisher from http://127.0.0.1 (a secure context) with microphone
    // permission lets Chromium enumerate LAN/IPv6 ICE host interfaces even when a VPN/TUN default
    // route is active. The publisher page never calls getUserMedia or accesses any audio device.
    let context: BrowserContext | undefined = await browser.newContext({
      viewport: { width: 390, height: 844 },
      permissions: ['microphone'],
      ignoreHTTPSErrors: false,
      javaScriptEnabled: true,
    });
    let page: Page | undefined;
    try {
      page = await context.newPage();
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      await page?.close().catch(() => {});
      await context.close().catch(() => {});
      throw error;
    }
    return async () => {
      await page?.close().catch(() => {});
      await context?.close().catch(() => {});
      page = undefined;
      context = undefined;
    };
  }, ice, callbacks);
}
