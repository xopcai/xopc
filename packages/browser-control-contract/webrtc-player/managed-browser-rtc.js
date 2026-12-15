'use strict';

(() => {
  const video = document.getElementById('video');
  let port = null;
  let hostReady = false;
  let peer = null;
  let controlChannel = null;
  let timer = null;
  let codecTimer = null;
  let monitor = null;
  let mode = 'normal';
  let restarted = false;
  let offered = false;
  let playing = false;
  let checking = false;
  let hostPrivacy = false;
  let remotePrivacy = false;
  let mediaState = '';
  let startedAt = 0;
  let firstFrameMs = null;
  let lastPresentedAt = null;
  let frameGeneration = 0;
  let cancelFrame = null;
  let geometryCheck = null;
  let pendingPresentation = false;
  let fallbackTime = null;
  let stallSamples = 0;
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
  let takeoverInputDisabled = false;
  let takeoverSequence = 0;
  let sessionToken = 0;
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
      invalidateFrame('snapshot');
      recovery = performance.now() + 15000;
      recoveryDeadline = 0;
    }
    sendToHost({ type: 'quality', quality: next });
    if (next !== 'snapshot' && !playing) observeFrame();
  }

  function armTimeout(callback, delay) {
    clearTimeout(timer);
    timer = setTimeout(callback, delay);
  }

  function reportVideoSize() {
    const w = video.videoWidth || 0;
    const h = video.videoHeight || 0;
    if (w > 0 && h > 0) {
      lastVideoWidth = w;
      lastVideoHeight = h;
      sendToHost({ type: 'video_size', width: w, height: h });
    }
  }

  // Keep local presentation telemetry out of SDP, DataChannel and server logs.
  function reportState(state) {
    if (mediaState === state) return;
    mediaState = state;
    const now = performance.now();
    sendToHost({
      type: 'media_state', state, firstFrameMs,
      sincePresentationMs: lastPresentedAt === null ? null : Math.max(0, Math.round(now - lastPresentedAt)),
    });
  }

  function invalidateFrame(state) {
    if (geometryCheck !== null) cancelAnimationFrame(geometryCheck);
    geometryCheck = null;
    clearTimeout(codecTimer);
    codecTimer = null;
    frameGeneration++;
    cancelFrame?.();
    cancelFrame = null;
    pendingPresentation = false;
    if (playing) fallbackTime = video.currentTime;
    playing = false;
    stallSamples = 0;
    reportState(state);
  }

  function visible() {
    return !hostPrivacy && !remotePrivacy && !document.hidden;
  }

  function syncViewport() {
    // Some Android WebViews resolve 100vh to zero during native layout.
    // Size the actual player and still require a non-empty measured rect.
    if (!video.style.height && video.getBoundingClientRect().height > 0) return;
    const h = Math.floor(window.innerHeight);
    if (h > 0 && video.style.height !== h + 'px') video.style.height = h + 'px';
  }

  window.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('resize', syncViewport);

  function hasGeometry() {
    let rect = video.getBoundingClientRect();
    if (!rect.height) {
      syncViewport();
      rect = video.getBoundingClientRect();
    }
    return video.videoWidth > 0 && video.videoHeight > 0 && rect.width > 0 && rect.height > 0;
  }

  function canInteract() {
    return playing && visible() && peer?.connectionState === 'connected' && hasGeometry()
      && video.videoWidth === lastVideoWidth && video.videoHeight === lastVideoHeight;
  }

  function present() {
    if (!pendingPresentation || !visible() || peer?.connectionState !== 'connected') return;
    // A single compositor callback can precede both video metadata and
    // WebView layout. Retry only that pending frame, never infer a new one.
    if (!playing && !hasGeometry()) {
      reportState('waiting_geometry');
      if (geometryCheck === null) {
        geometryCheck = requestAnimationFrame(() => {
          geometryCheck = null;
          present();
        });
      }
      return;
    }
    pendingPresentation = false;
    lastPresentedAt = performance.now();
    stallSamples = 0;
    if (playing) return;
    playing = true;
    firstFrameMs ??= Math.max(0, Math.round(lastPresentedAt - startedAt));
    clearTimeout(codecTimer);
    codecTimer = null;
    clearTimeout(timer);
    recoveryDeadline = 0;
    reportVideoSize();
    reportState('presented');
    sendToHost({ type: takeoverId ? 'presented' : 'playing' });
  }

  // Subscribe before play(): a static screen may produce just one frame. The
  // HTML "playing" event and framesDecoded alone do not imply presentation.
  function observeFrame() {
    if (cancelFrame || !peer || !video.srcObject || !visible() || mode === 'snapshot'
      || ['disconnected', 'failed', 'closed'].includes(peer.connectionState)) return;
    const generation = frameGeneration;
    const rvfc = typeof video.requestVideoFrameCallback === 'function';
    if (!rvfc && playing) return;
    const next = () => {
      if (generation !== frameGeneration) return;
      cancelFrame = null;
      if (!visible() || !peer) return;
      if (rvfc || (video.readyState >= 2 && video.currentTime !== fallbackTime)) {
        pendingPresentation = true;
        present();
      }
      observeFrame();
    };
    if (rvfc) {
      const id = video.requestVideoFrameCallback(next);
      cancelFrame = () => video.cancelVideoFrameCallback?.(id);
    } else {
      const id = requestAnimationFrame(next);
      cancelFrame = () => cancelAnimationFrame(id);
    }
  }

  function updateVisibility() {
    video.style.visibility = visible() ? 'visible' : 'hidden';
    if (!peer) return;
    if (!visible()) {
      invalidateFrame('privacy');
      clearTimeout(timer);
    } else if (mediaState === 'privacy') {
      reportState('waiting');
      const token = sessionToken;
      armTimeout(() => failed(token), 6000);
      observeFrame();
    }
  }

  document.addEventListener('visibilitychange', updateVisibility);

  async function offer(iceRestart, token) {
    const currentPeer = peer;
    if (!currentPeer || token !== sessionToken) return;
    offered = false;
    const desc = await currentPeer.createOffer({ iceRestart: Boolean(iceRestart) });
    if (token !== sessionToken || peer !== currentPeer) return;
    await currentPeer.setLocalDescription(desc);
    if (token !== sessionToken || peer !== currentPeer || !currentPeer.localDescription) return;
    sendToHost({ type: 'signal', signal: { type: 'offer', sdp: currentPeer.localDescription.sdp } });
    offered = true;
    if (iceRestart) observeFrame();
    for (const candidate of localCandidates.splice(0)) {
      sendToHost({ type: 'signal', signal: candidate });
    }
  }

  // A connected transport with no H.264 output can be a codec failure.
  // Spend the existing one-shot retry on a codec-only offer, never both
  // an ICE restart and codec retry. Keep the initial presentation deadline.
  function scheduleCodecRetry(token, transceiver, codecs) {
    const currentPeer = peer;
    const eligible = () => token === sessionToken && currentPeer === peer && !restarted
      && visible() && firstFrameMs === null && !pendingPresentation && mode !== 'snapshot'
      && peer.connectionState === 'connected' && peer.signalingState === 'stable'
      && (!controlChannel || controlChannel.readyState === 'open');
    if (codecTimer !== null || !eligible() || !transceiver.setCodecPreferences) return;
    const vp8 = codecs.filter(codec => codec.mimeType.toLowerCase() === 'video/vp8');
    const section = currentPeer.remoteDescription?.sdp?.split(/^m=/m).find(part => part.startsWith('video '));
    const primary = section?.split(/\s+/)[3];
    if (!vp8.length || !section || !/^\d+$/.test(primary)
      || !new RegExp('^a=rtpmap:' + primary + ' H264/', 'im').test(section)
      || !/^a=rtpmap:\d+ VP8\//im.test(section)) return;
    const generation = frameGeneration;
    codecTimer = setTimeout(async () => {
      codecTimer = null;
      if (!eligible() || generation !== frameGeneration) return;
      try {
        const stats = await currentPeer.getStats();
        if (!eligible() || generation !== frameGeneration) return;
        for (const entry of stats.values()) {
          if (entry.type === 'transport' && stats.get(entry.selectedCandidatePairId)?.currentRoundTripTime >= 0.25) return;
          if (entry.type !== 'inbound-rtp' || (entry.kind ?? entry.mediaType) !== 'video') continue;
          const mime = stats.get(entry.codecId)?.mimeType;
          if ((mime && mime.toLowerCase() !== 'video/h264') || entry.framesDecoded > 0 || entry.packetsLost > 0
            || (entry.packetsReceived > 0 && (!entry.framesReceived || entry.framesDecoded == null))) return;
        }
        // The answerer may also prefer H.264. Reordering alone is insufficient.
        transceiver.setCodecPreferences([...vp8, ...codecs.filter(codec => /^video\/(rtx|red|ulpfec|flexfec-03)$/i.test(codec.mimeType))]);
      } catch {
        // Older WebViews may not expose stats or allow preference changes.
        return;
      }
      restarted = true;
      reportState('retry_vp8');
      void offer(false, token).catch(() => failed(token));
    }, 1500);
  }

  function failed(token) {
    if (token !== undefined && token !== sessionToken) return;
    if (!peer && !takeoverId) return;
    invalidateFrame('disconnected');
    if (takeoverId) {
      if (peer && peer.remoteDescription && peer.signalingState === 'stable' && !restarted) {
        const currentToken = sessionToken;
        restarted = true;
        armTimeout(() => {
          if (currentToken === sessionToken && takeoverId) {
            cleanup();
            sendToHost({ type: 'failed' });
          }
        }, 4500);
        void offer(true, currentToken).catch(() => {
          if (currentToken === sessionToken && takeoverId) {
            cleanup();
            sendToHost({ type: 'failed' });
          }
        });
        return;
      }
      cleanup();
      sendToHost({ type: 'failed' });
      return;
    }
    if (mode === 'snapshot') return;
    if (peer && peer.remoteDescription && peer.signalingState === 'stable' && !restarted) {
      const currentToken = sessionToken;
      restarted = true;
      armTimeout(() => { if (currentToken === sessionToken) quality('snapshot'); }, 3500);
      void offer(true, currentToken).catch(() => { if (currentToken === sessionToken) quality('snapshot'); });
      return;
    }
    quality('snapshot');
  }

  async function sampleStats() {
    if (!peer || checking) return;
    const currentPeer = peer;
    checking = true;
    try {
      const stats = await currentPeer.getStats();
      if (peer !== currentPeer || !visible()) return;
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
        if (performance.now() >= recoveryDeadline) {
          quality('snapshot');
        }
        return;
      }
      if (!playing) return;
      // An idle page has neither new decodes nor presentations. Only count
      // sustained decoded video without compositor progress as a render stall.
      stallSamples = typeof video.requestVideoFrameCallback === 'function' && frames > previousFrames
        && performance.now() - lastPresentedAt >= 1500 ? stallSamples + 1 : 0;
      if (stallSamples >= 2) {
        invalidateFrame('stalled');
        if (takeoverId) failed(sessionToken);
        else quality('snapshot');
        return;
      }
      if (takeoverId) return;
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
      if (currentPeer === peer) checking = false;
    }
  }

  function cleanup() {
    sessionToken += 1;
    if (geometryCheck !== null) cancelAnimationFrame(geometryCheck);
    geometryCheck = null;
    clearTimeout(codecTimer);
    codecTimer = null;
    clearTimeout(timer);
    clearInterval(monitor);
    timer = null;
    monitor = null;
    if (controlChannel) {
      controlChannel.onopen = null;
      controlChannel.onclose = null;
      controlChannel.onerror = null;
      controlChannel.onmessage = null;
      try { controlChannel.close(); } catch {}
      controlChannel = null;
    }
    video.srcObject = null;
    if (peer) {
      peer.ontrack = null;
      peer.onicecandidate = null;
      peer.onconnectionstatechange = null;
      try { peer.close(); } catch {}
      peer = null;
    }
    mode = 'normal';
    playing = false;
    offered = false;
    restarted = false;
    checking = false;
    bad = 0;
    good = 0;
    freezes = 0;
    frames = 0;
    packets = null;
    recovery = 0;
    recoveryDeadline = 0;
    lastVideoWidth = 0;
    lastVideoHeight = 0;
    takeoverId = '';
    document.body.style.cursor = '';
    takeoverActive = false;
    takeoverInputDisabled = false;
    frameGeneration++;
    cancelFrame?.();
    cancelFrame = null;
    hostPrivacy = remotePrivacy = pendingPresentation = false;
    mediaState = '';
    firstFrameMs = lastPresentedAt = fallbackTime = null;
    stallSamples = 0;
    takeoverSequence = 0;
    localCandidates.length = 0;
    remoteCandidates.length = 0;
  }

  async function start(ice, enableDataChannel, desktopRequest) {
    if (peer) return;
    const token = ++sessionToken;
    takeoverId = desktopRequest || '';
    takeoverInputDisabled = false;
    startedAt = performance.now();
    document.body.style.cursor = takeoverId ? 'pointer' : '';
    updateVisibility();
    reportState(visible() ? 'waiting' : 'privacy');
    if (typeof RTCPeerConnection === 'undefined') {
      if (takeoverId) {
        cleanup();
        sendToHost({ type: 'failed' });
      } else {
        quality('snapshot');
      }
      return;
    }
    const currentPeer = new RTCPeerConnection(ice || { iceServers: [] });
    peer = currentPeer;
    const transceiver = currentPeer.addTransceiver('video', { direction: 'recvonly' });
    const codecs = (window.RTCRtpReceiver && RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities('video')?.codecs) || [];
    // Managed Chromium can block for seconds on the first hardware encoder.
    // Keep native window and extension sessions on their existing codec order.
    const preferredMime = enableDataChannel && !takeoverId ? 'video/vp8' : 'video/h264';
    const preferred = codecs.filter(codec => codec.mimeType.toLowerCase() === preferredMime);
    if (preferred.length && transceiver.setCodecPreferences) {
      try {
        transceiver.setCodecPreferences([...preferred, ...codecs.filter(codec => !preferred.includes(codec))]);
      } catch { /* Keep the WebView's native codec order. */ }
    }
    if (enableDataChannel) {
      controlChannel = currentPeer.createDataChannel('control', { ordered: true });
      controlChannel.onopen = () => {
        if (token !== sessionToken) return;
        sendToHost({ type: 'dc_open' });
        scheduleCodecRetry(token, transceiver, codecs);
      };
      controlChannel.onclose = controlChannel.onerror = () => {
        if (token !== sessionToken) return;
        takeoverActive = false;
        takeoverInputDisabled = true;
        sendToHost({ type: 'dc_close' });
      };
      controlChannel.onmessage = (ev) => {
        if (token !== sessionToken) return;
        if (typeof ev.data !== 'string' || ev.data.length > 65536) return;
        try {
          const parsed = JSON.parse(ev.data);
          if (takeoverId && !takeoverInputDisabled && parsed?.type === 'active' && parsed.requestId === takeoverId) takeoverActive = true;
          if (parsed && parsed.type === 'privacy_pause') {
            remotePrivacy = Boolean(parsed.active);
            updateVisibility();
          } else if (parsed?.type === 'status' && typeof parsed.snapshot?.privacyPaused === 'boolean') {
            remotePrivacy = parsed.snapshot.privacyPaused;
            updateVisibility();
          }
          sendToHost({ type: 'dc_message', payload: parsed });
        } catch {
          /* Ignore malformed data channel frame. */
        }
      };
    }
    currentPeer.ontrack = (event) => {
      if (token !== sessionToken) return;
      invalidateFrame(visible() ? 'waiting' : 'privacy');
      fallbackTime = null;
      video.srcObject = (event.streams && event.streams[0]) || new MediaStream([event.track]);
      observeFrame();
      scheduleCodecRetry(token, transceiver, codecs);
      void video.play().catch(() => failed(token));
    };
    currentPeer.onicecandidate = ({ candidate }) => {
      if (token !== sessionToken || !candidate) return;
      const signal = { type: 'candidate', ...candidate.toJSON(), candidate: candidate.candidate };
      if (offered) sendToHost({ type: 'signal', signal });
      else if (localCandidates.length < 64) localCandidates.push(signal);
    };
    currentPeer.onconnectionstatechange = () => {
      if (token !== sessionToken || peer !== currentPeer) return;
      if (currentPeer.connectionState === 'failed') failed(token);
      else if (currentPeer.connectionState === 'disconnected') {
        invalidateFrame('disconnected');
        armTimeout(() => failed(token), 2500);
      } else if (currentPeer.connectionState === 'connected') {
        if (mediaState === 'disconnected' && visible()) reportState('waiting');
        present();
        observeFrame();
        scheduleCodecRetry(token, transceiver, codecs);
      }
    };
    if (visible()) armTimeout(() => failed(token), 6000);
    monitor = setInterval(() => {
      if (token !== sessionToken) return;
      if (visible()) void sampleStats().catch(() => {});
      if (takeoverId && canInteract() && controlChannel?.readyState === 'open') {
        sendToHost({ type: 'health' });
      }
    }, 1000);
    await offer(false, token);
  }

  async function handleHostMessage(raw) {
    const message = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'stop') {
      cleanup();
      return;
    }
    if (message.type === 'disable_input') {
      takeoverInputDisabled = true;
      takeoverActive = false;
      return;
    }
    if (message.type === 'privacy') {
      hostPrivacy = Boolean(message.active);
      updateVisibility();
      return;
    }
    if (message.type === 'dc_send') {
      if (takeoverId || (message.payload?.type === 'input' && (!canInteract() || takeoverInputDisabled))) return;
      if (controlChannel && controlChannel.readyState === 'open' && message.payload) {
        try { controlChannel.send(JSON.stringify(message.payload)); } catch {}
      }
      return;
    }
    if (message.type === 'takeover_input') {
      if (!takeoverId || !takeoverActive || !canInteract()
        || controlChannel?.readyState !== 'open' || controlChannel.bufferedAmount > 4096) return;
      const input = message.input;
      if (!input || typeof input !== 'object') return;
      if (input.type === 'type' && typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 512) {
        try {
          controlChannel.send(JSON.stringify({ type: 'type', requestId: takeoverId, seq: ++takeoverSequence, text: input.text }));
        } catch {}
      } else if (input.type === 'key' && typeof input.key === 'string') {
        try {
          controlChannel.send(JSON.stringify({ type: 'key', requestId: takeoverId, seq: ++takeoverSequence, key: input.key }));
        } catch {}
      }
      return;
    }
    if (message.type === 'accepted') {
      await start(message.ice, Boolean(message.dataChannel), message.takeoverId);
      return;
    }
    if (message.type === 'signal' && peer && message.signal) {
      const currentPeer = peer;
      const token = sessionToken;
      const signal = message.signal;
      if (signal.type === 'answer') {
        await currentPeer.setRemoteDescription(signal);
        if (token !== sessionToken || peer !== currentPeer) return;
        for (const candidate of remoteCandidates.splice(0)) {
          if (token !== sessionToken || peer !== currentPeer) return;
          await currentPeer.addIceCandidate(candidate).catch(() => {});
        }
      } else if (signal.type === 'candidate') {
        if (currentPeer.remoteDescription && currentPeer.signalingState === 'stable') {
          await currentPeer.addIceCandidate(signal).catch(() => {});
        } else if (remoteCandidates.length < 64) {
          remoteCandidates.push(signal);
        }
      }
    }
  }

  function enqueueHostMessage(raw) {
    messageQueue = messageQueue.then(() => handleHostMessage(raw)).catch(() => {
      if (peer || takeoverId) failed(sessionToken);
      else if (mode !== 'snapshot') quality('snapshot');
    });
  }

  video.addEventListener('loadedmetadata', present);
  video.addEventListener('playing', () => {
    present();
    observeFrame();
  });
  video.addEventListener('resize', () => {
    if (playing && (video.videoWidth !== lastVideoWidth || video.videoHeight !== lastVideoHeight)) {
      invalidateFrame('waiting');
      const token = sessionToken;
      armTimeout(() => failed(token), 6000);
    }
    present();
    observeFrame();
  });

  function takeoverNormalizedPoint(clientX, clientY) {
    const viewport = video.getBoundingClientRect();
    if (!viewport.width || !viewport.height || !video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(viewport.width / video.videoWidth, viewport.height / video.videoHeight);
    const w = video.videoWidth * scale;
    const h = video.videoHeight * scale;
    const x = (clientX - viewport.left - (viewport.width - w) / 2) / w;
    const y = (clientY - viewport.top - (viewport.height - h) / 2) / h;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= 1 || y < 0 || y >= 1) return null;
    return { x, y };
  }

  function sendTakeoverControl(payload) {
    if (!takeoverId || !takeoverActive || !canInteract()
      || controlChannel?.readyState !== 'open' || controlChannel.bufferedAmount > 4096) return;
    try {
      controlChannel.send(JSON.stringify({ ...payload, requestId: takeoverId, seq: ++takeoverSequence }));
    } catch {}
  }

  let suppressNextClick = false;
  let lastTouchPoint = null;
  let touchScrolled = false;
  let lastTouchScrollAt = 0;

  document.addEventListener('click', event => {
    if (suppressNextClick) { suppressNextClick = false; return; }
    if (!event.isTrusted) return;
    const point = takeoverNormalizedPoint(event.clientX, event.clientY);
    if (!point) return;
    sendTakeoverControl({ type: 'click', button: 'left', count: 1, x: point.x, y: point.y });
  });

  document.addEventListener('dblclick', event => {
    if (!event.isTrusted) return;
    const point = takeoverNormalizedPoint(event.clientX, event.clientY);
    if (!point) return;
    sendTakeoverControl({ type: 'click', button: 'left', count: 2, x: point.x, y: point.y });
  });

  document.addEventListener('contextmenu', event => {
    if (!takeoverId || !event.isTrusted) return;
    const point = takeoverNormalizedPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    sendTakeoverControl({ type: 'click', button: 'right', count: 1, x: point.x, y: point.y });
  });

  document.addEventListener('wheel', event => {
    if (!takeoverId || !event.isTrusted) return;
    const point = takeoverNormalizedPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    const dx = Math.max(-2000, Math.min(2000, Math.round(event.deltaX || 0)));
    const dy = Math.max(-2000, Math.min(2000, Math.round(event.deltaY || 0)));
    if (dx === 0 && dy === 0) return;
    sendTakeoverControl({ type: 'scroll', x: point.x, y: point.y, deltaX: dx, deltaY: dy });
  }, { passive: false });

  document.addEventListener('touchstart', event => {
    if (!takeoverId || event.touches.length !== 1) { lastTouchPoint = null; return; }
    const t = event.touches[0];
    lastTouchPoint = { x: t.clientX, y: t.clientY };
    touchScrolled = false;
  }, { passive: true });

  document.addEventListener('touchmove', event => {
    if (!takeoverId || !lastTouchPoint || event.touches.length !== 1) return;
    const t = event.touches[0];
    const moveX = lastTouchPoint.x - t.clientX;
    const moveY = lastTouchPoint.y - t.clientY;
    if (!touchScrolled && Math.hypot(moveX, moveY) < 12) return;
    touchScrolled = true;
    const now = performance.now();
    if (now - lastTouchScrollAt < 40) return;
    lastTouchScrollAt = now;
    lastTouchPoint = { x: t.clientX, y: t.clientY };
    const point = takeoverNormalizedPoint(t.clientX, t.clientY);
    if (!point) return;
    event.preventDefault();
    const dx = Math.max(-2000, Math.min(2000, Math.round(moveX * 2)));
    const dy = Math.max(-2000, Math.min(2000, Math.round(moveY * 2)));
    if (dx !== 0 || dy !== 0) sendTakeoverControl({ type: 'scroll', x: point.x, y: point.y, deltaX: dx, deltaY: dy });
  }, { passive: false });

  document.addEventListener('touchend', () => {
    if (touchScrolled) suppressNextClick = true;
    lastTouchPoint = null;
    touchScrolled = false;
  }, { passive: true });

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
