'use strict';

(() => {
  const video = document.getElementById('video');
  let port = null;
  let hostReady = false;
  let peer = null;
  let controlChannel = null;
  let timer = null;
  let monitor = null;
  let mode = 'normal';
  let restarted = false;
  let offered = false;
  let playing = false;
  let checking = false;
  let privacyPaused = false;
  let bad = 0;
  let good = 0;
  let freezes = 0;
  let frames = 0;
  let packets = null;
  let recovery = 0;
  let recoveryDeadline = 0;
  let lastVideoWidth = 0;
  let lastVideoHeight = 0;
  let takeoverId = '';
  let takeoverActive = false;
  let takeoverPresented = false;
  let takeoverSequence = 0;
  const localCandidates = [];
  const remoteCandidates = [];
  let messageQueue = Promise.resolve();

  function sendToHost(payload) {
    const raw = JSON.stringify(payload);
    if (port) {
      port.postMessage(raw);
      return;
    }
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.xopcBrowserLive) {
      window.webkit.messageHandlers.xopcBrowserLive.postMessage(raw);
    }
  }

  function quality(next) {
    if (mode === next) return;
    mode = next;
    if (next === 'snapshot') {
      recovery = performance.now() + 15000;
      recoveryDeadline = 0;
    }
    sendToHost({ type: 'quality', quality: next });
  }

  function armTimeout(callback, delay) {
    clearTimeout(timer);
    timer = setTimeout(callback, delay);
  }

  function reportVideoSize() {
    const w = video.videoWidth || 0;
    const h = video.videoHeight || 0;
    if (w > 0 && h > 0 && (w !== lastVideoWidth || h !== lastVideoHeight)) {
      lastVideoWidth = w;
      lastVideoHeight = h;
      sendToHost({ type: 'video_size', width: w, height: h });
    }
  }

  function setPrivacy(active) {
    privacyPaused = Boolean(active);
    video.style.visibility = privacyPaused ? 'hidden' : 'visible';
  }

  async function offer(iceRestart) {
    offered = false;
    await peer.setLocalDescription(await peer.createOffer({ iceRestart: Boolean(iceRestart) }));
    sendToHost({ type: 'signal', signal: { type: 'offer', sdp: peer.localDescription.sdp } });
    offered = true;
    for (const candidate of localCandidates.splice(0)) {
      sendToHost({ type: 'signal', signal: candidate });
    }
  }

  function failed() {
    if (takeoverId) {
      cleanup();
      sendToHost({ type: 'failed' });
      return;
    }
    if (mode === 'snapshot') return;
    if (peer && peer.remoteDescription && peer.signalingState === 'stable' && !restarted) {
      restarted = true;
      armTimeout(() => quality('snapshot'), 3500);
      void offer(true).catch(() => quality('snapshot'));
      return;
    }
    quality('snapshot');
  }

  async function sampleStats() {
    if (!peer || checking) return;
    checking = true;
    try {
      reportVideoSize();
      const stats = await peer.getStats();
      const entries = [...stats.values()];
      const inbound = entries.find((entry) => entry.type === 'inbound-rtp' && entry.kind === 'video');
      const previousFrames = frames;
      frames = inbound && inbound.framesDecoded != null ? inbound.framesDecoded : frames;
      const previousPackets = packets;
      packets = inbound ? { received: inbound.packetsReceived || 0, lost: inbound.packetsLost || 0 } : null;
      const received = packets && previousPackets ? Math.max(0, packets.received - previousPackets.received) : 0;
      const lost = packets && previousPackets ? Math.max(0, packets.lost - previousPackets.lost) : 0;

      if (mode === 'snapshot') {
        if (peer.connectionState === 'connected' && performance.now() >= recovery) {
          recoveryDeadline = performance.now() + 3500;
          quality('low');
        }
        return;
      }
      if (recoveryDeadline) {
        if (frames > previousFrames) {
          recoveryDeadline = 0;
          playing = true;
          sendToHost({ type: 'playing' });
        } else if (performance.now() >= recoveryDeadline) {
          quality('snapshot');
        }
        return;
      }
      if (!playing) return;
      const transport = entries.find((entry) => entry.type === 'transport' && entry.selectedCandidatePairId);
      const pair = transport && stats.get(transport.selectedCandidatePairId);
      const nextFreeze = inbound && inbound.freezeCount != null ? inbound.freezeCount : freezes;
      const rtt = pair && pair.currentRoundTripTime != null ? pair.currentRoundTripTime : 0;
      const congested = nextFreeze > freezes || rtt >= 0.25
        || (received + lost >= 20 && lost / (received + lost) >= 0.03);
      freezes = nextFreeze;
      bad = congested ? bad + 1 : 0;
      good = congested ? 0 : good + 1;
      if (mode === 'normal' && bad >= 2) {
        bad = 0;
        quality('low');
      } else if (mode === 'low' && bad >= 5) {
        quality('snapshot');
      } else if (mode === 'low' && good >= 10) {
        quality('normal');
      }
    } finally {
      checking = false;
    }
  }

  function cleanup() {
    clearTimeout(timer);
    clearInterval(monitor);
    timer = null;
    monitor = null;
    if (controlChannel) {
      try { controlChannel.close(); } catch {}
      controlChannel = null;
    }
    video.srcObject = null;
    if (peer) {
      try { peer.close(); } catch {}
      peer = null;
    }
    playing = false;
    offered = false;
    restarted = false;
    lastVideoWidth = 0;
    lastVideoHeight = 0;
    takeoverId = '';
    document.body.style.cursor = '';
    takeoverActive = false;
    takeoverPresented = false;
    takeoverSequence = 0;
    localCandidates.length = 0;
    remoteCandidates.length = 0;
  }

  async function start(ice, enableDataChannel, desktopRequest) {
    if (peer) return;
    takeoverId = desktopRequest || '';
    document.body.style.cursor = takeoverId ? 'pointer' : '';
    setPrivacy(false);
    peer = new RTCPeerConnection(ice || { iceServers: [] });
    const transceiver = peer.addTransceiver('video', { direction: 'recvonly' });
    const codecs = (window.RTCRtpReceiver && RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities('video')?.codecs) || [];
    const h264 = codecs.filter((codec) => String(codec.mimeType || '').toLowerCase() === 'video/h264');
    if (h264.length && transceiver.setCodecPreferences) {
      transceiver.setCodecPreferences([...h264, ...codecs.filter((codec) => String(codec.mimeType || '').toLowerCase() !== 'video/h264')]);
    }
    if (enableDataChannel) {
      controlChannel = peer.createDataChannel('control', { ordered: true });
      controlChannel.onopen = () => sendToHost({ type: 'dc_open' });
      controlChannel.onclose = () => sendToHost({ type: 'dc_close' });
      controlChannel.onerror = () => sendToHost({ type: 'dc_close' });
      controlChannel.onmessage = (ev) => {
        if (typeof ev.data !== 'string' || ev.data.length > 65536) return;
        try {
          const parsed = JSON.parse(ev.data);
          if (takeoverId && parsed?.type === 'active' && parsed.requestId === takeoverId) takeoverActive = true;
          if (parsed && parsed.type === 'privacy_pause') {
            setPrivacy(Boolean(parsed.active));
          }
          sendToHost({ type: 'dc_message', payload: parsed });
        } catch {
          /* Ignore malformed data channel frame. */
        }
      };
    }
    peer.ontrack = (event) => {
      video.srcObject = (event.streams && event.streams[0]) || new MediaStream([event.track]);
      void video.play().catch(failed);
    };
    peer.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      const signal = { type: 'candidate', ...candidate.toJSON(), candidate: candidate.candidate };
      if (offered) sendToHost({ type: 'signal', signal });
      else if (localCandidates.length < 64) localCandidates.push(signal);
    };
    peer.onconnectionstatechange = () => {
      if (!peer) return;
      if (peer.connectionState === 'failed') failed();
      else if (peer.connectionState === 'disconnected') armTimeout(failed, 2500);
      else if (peer.connectionState === 'connected' && playing) clearTimeout(timer);
    };
    armTimeout(failed, 6000);
    monitor = setInterval(() => {
      if (!takeoverId) { void sampleStats().catch(() => {}); return; }
      if (!document.hidden && takeoverPresented && peer?.connectionState === 'connected' && controlChannel?.readyState === 'open') {
        sendToHost({ type: 'health' });
      }
    }, 1000);
    await offer(false);
  }

  async function handleHostMessage(raw) {
    const message = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'stop') {
      cleanup();
      return;
    }
    if (message.type === 'disable_input') {
      takeoverActive = false;
      return;
    }
    if (message.type === 'privacy') {
      setPrivacy(Boolean(message.active));
      return;
    }
    if (message.type === 'dc_send') {
      if (controlChannel && controlChannel.readyState === 'open' && message.payload) {
        controlChannel.send(JSON.stringify(message.payload));
      }
      return;
    }
    if (message.type === 'accepted') {
      await start(message.ice, Boolean(message.dataChannel), message.takeoverId);
      return;
    }
    if (message.type === 'signal' && peer && message.signal) {
      const signal = message.signal;
      if (signal.type === 'answer') {
        await peer.setRemoteDescription(signal);
        for (const candidate of remoteCandidates.splice(0)) {
          await peer.addIceCandidate(candidate).catch(() => {});
        }
      } else if (signal.type === 'candidate') {
        if (peer.remoteDescription && peer.signalingState === 'stable') {
          await peer.addIceCandidate(signal).catch(() => {});
        } else if (remoteCandidates.length < 64) {
          remoteCandidates.push(signal);
        }
      }
    }
  }

  function enqueueHostMessage(raw) {
    messageQueue = messageQueue.then(() => handleHostMessage(raw)).catch(failed);
  }

  video.addEventListener('playing', () => {
    if (takeoverId) {
      const request = takeoverId;
      if (typeof video.requestVideoFrameCallback !== 'function') { failed(); return; }
      video.requestVideoFrameCallback(() => {
        if (takeoverId !== request) return;
        takeoverPresented = true;
        playing = true;
        clearTimeout(timer);
        reportVideoSize();
        sendToHost({ type: 'presented' });
      });
      return;
    }
    playing = true;
    clearTimeout(timer);
    reportVideoSize();
    if (mode !== 'snapshot' && !recoveryDeadline) {
      sendToHost({ type: 'playing' });
    }
  });
  video.addEventListener('resize', reportVideoSize);

  document.addEventListener('click', event => {
    if (!takeoverId || !takeoverActive || !takeoverPresented || !event.isTrusted || document.hidden
      || controlChannel?.readyState !== 'open' || controlChannel.bufferedAmount > 4096) return;
    const viewport = video.getBoundingClientRect();
    const scale = Math.min(viewport.width / video.videoWidth, viewport.height / video.videoHeight);
    const w = video.videoWidth * scale;
    const h = video.videoHeight * scale;
    const x = (event.clientX - viewport.left - (viewport.width - w) / 2) / w;
    const y = (event.clientY - viewport.top - (viewport.height - h) / 2) / h;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= 1 || y < 0 || y >= 1) return;
    controlChannel.send(JSON.stringify({ type: 'click', requestId: takeoverId, seq: ++takeoverSequence, x, y }));
  });

  // Android WebView & HarmonyOS ArkWeb bridge via WebMessageChannel
  window.addEventListener('message', (event) => {
    if (port || event.data !== 'xopc-browser-preview' || !event.ports || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = (ev) => enqueueHostMessage(ev.data);
    hostReady = true;
    sendToHost({ type: 'ready' });
  });

  // iOS WKWebView bridge
  window.__xopcReceive = (raw) => enqueueHostMessage(raw);
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.xopcBrowserLive && !hostReady) {
    hostReady = true;
    sendToHost({ type: 'ready' });
  }

  window.addEventListener('pagehide', () => {
    cleanup();
    if (port) {
      try { port.close(); } catch {}
      port = null;
    }
  });
})();
