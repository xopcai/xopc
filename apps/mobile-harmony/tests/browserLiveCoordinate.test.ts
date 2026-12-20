import { describe, expect, it } from 'vitest';
import {
  acceptsBrowserTakeover,
  aspectRatioForViewport,
  clampSurfaceTransform,
  computeContainedContentRect,
  defaultViewportForPreset,
  extractDisplayDomain,
  isSensitiveFinancialOrigin,
  mapTouchToNormalizedViewport,
  parseBrowserLiveStatus,
  parseBrowserLiveUpdatedEvent,
  parseRemoteFocusInfo,
  snapPipCorner,
  vaultPolicyHint,
  vaultPolicyLabel,
} from '../entry/src/main/ets/common/browserLiveCoordinate';

describe('browserLiveCoordinate', () => {
  it('accepts a matching owner response after a neutral privacy event, but not a lost or replaced lease', () => {
    const owner = parseBrowserLiveStatus({ available: true, mode: 'managed', status: 'human',
      browserSessionId: 's', ownControl: true, controlEpoch: 3 })!;
    const neutral = { ...owner, ownControl: false, privacyPaused: true };
    expect(acceptsBrowserTakeover(neutral, owner, 's')).toBe(true);
    expect(acceptsBrowserTakeover({ ...neutral, status: 'needs_user', controlEpoch: 2 }, owner, 's')).toBe(true);
    expect(acceptsBrowserTakeover({ ...neutral, status: 'needs_user' }, owner, 's')).toBe(false);
    expect(acceptsBrowserTakeover({ ...neutral, controlEpoch: 4 }, owner, 's')).toBe(false);
    expect(acceptsBrowserTakeover(neutral, neutral, 's')).toBe(false);
    expect(acceptsBrowserTakeover(neutral, owner, 'replaced')).toBe(false);
  });

  it('discards the vault origin on loss of control or privacy pause', () => {
    const status = { available: true, mode: 'managed', ownControl: true, controlEpoch: 4, vaultOrigin: 'https://example.test' };
    expect(parseBrowserLiveStatus(status)?.vaultOrigin).toBe(status.vaultOrigin);
    expect(parseBrowserLiveStatus({ ...status, controlEpoch: 0 })?.vaultOrigin).toBeUndefined();
    expect(parseBrowserLiveStatus({ ...status, ownControl: false })?.vaultOrigin).toBeUndefined();
    expect(parseBrowserLiveStatus({ ...status, privacyPaused: true })?.vaultOrigin).toBeUndefined();
  });

  it('parses assistanceVaultAvailable and assistanceFormHints for chat-first login', () => {
    const parsed = parseBrowserLiveStatus({
      available: true,
      mode: 'extension',
      status: 'needs_user',
      assistanceId: 'wait-12306',
      assistanceCategory: 'login',
      assistanceVaultAvailable: true,
      assistanceFormHints: {
        hasPasswordInput: true,
        hasOtpInput: false,
        hasQrLoginCue: true,
      },
      url: 'https://kyfw.12306.cn/otn/leftTicket/init',
    });
    expect(parsed?.assistanceVaultAvailable).toBe(true);
    expect(parsed?.assistanceFormHints).toEqual({
      hasPasswordInput: true,
      hasOtpInput: false,
      hasQrLoginCue: true,
    });
  });

  it('computes contained content rect for portrait mobile viewport inside portrait and landscape containers', () => {
    // Portrait mobile (390x844) inside taller/wider portrait container (400x800) -> pillarboxed left/right
    const portrait = computeContainedContentRect(400, 800, 390, 844);
    expect(portrait.top).toBeCloseTo(0, 4);
    expect(portrait.height).toBeCloseTo(800, 4);
    expect(portrait.width).toBeCloseTo(800 * (390 / 844), 3);
    expect(portrait.left).toBeCloseTo((400 - portrait.width) / 2, 3);

    // Desktop landscape (1280x720) inside portrait container (400x800) -> letterboxed top/bottom
    const landscape = computeContainedContentRect(400, 800, 1280, 720);
    expect(landscape.left).toBeCloseTo(0, 4);
    expect(landscape.width).toBeCloseTo(400, 4);
    expect(landscape.height).toBeCloseTo(400 / (1280 / 720), 3);
    expect(landscape.top).toBeCloseTo((800 - landscape.height) / 2, 3);
  });

  it('inverse-maps touches accurately with letterbox, zoom (1x-4x), and pan offsets', () => {
    // Desktop 16:9 (1280x720) in 400x800 stage -> rect is left=0, width=400, height=225, top=287.5
    const identity = { scale: 1, offsetX: 0, offsetY: 0 };
    const center = mapTouchToNormalizedViewport(200, 400, 400, 800, 1280, 720, identity);
    expect(center).toBeDefined();
    expect(center!.x).toBeCloseTo(0.5, 4);
    expect(center!.y).toBeCloseTo(0.5, 4);

    // Tap inside top letterbox bar returns undefined unless clampToEdges is true
    expect(mapTouchToNormalizedViewport(200, 50, 400, 800, 1280, 720, identity, false)).toBeUndefined();
    const clampedTop = mapTouchToNormalizedViewport(200, 50, 400, 800, 1280, 720, identity, true);
    expect(clampedTop).toEqual({ x: 0.5, y: 0 });

    // 2x zoom centered + pan (+100px right, -50px up)
    // Forward transform for local point (150, 400):
    // screenX = 200 + (150 - 200) * 2 + 100 = 200
    // screenY = 400 + (400 - 400) * 2 - 50 = 350
    const zoomed = { scale: 2, offsetX: 100, offsetY: -50 };
    const mapped = mapTouchToNormalizedViewport(200, 350, 400, 800, 1280, 720, zoomed);
    expect(mapped).toBeDefined();
    expect(mapped!.x).toBeCloseTo(150 / 400, 4);
    expect(mapped!.y).toBeCloseTo(0.5, 4);

    // 4x zoom on portrait 390x844 in 390x844 stage (no letterbox)
    const maxZoom = { scale: 4, offsetX: -195, offsetY: 0 };
    // screenX = 195 -> localX = 195 + (195 - 195 - (-195)) / 4 = 195 + 48.75 = 243.75
    const mappedPortrait = mapTouchToNormalizedViewport(195, 422, 390, 844, 390, 844, maxZoom);
    expect(mappedPortrait).toBeDefined();
    expect(mappedPortrait!.x).toBeCloseTo(243.75 / 390, 4);
    expect(mappedPortrait!.y).toBeCloseTo(0.5, 4);
  });

  it('clamps zoom to [1, 4] and bounds pan offsets', () => {
    expect(clampSurfaceTransform(0.5, 80, -40, 400, 800)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
    expect(clampSurfaceTransform(6, 9999, -9999, 400, 800)).toEqual({
      scale: 4,
      offsetX: 600,
      offsetY: -1200,
    });
    expect(clampSurfaceTransform(2, 50, -100, 400, 800)).toEqual({
      scale: 2,
      offsetX: 50,
      offsetY: -100,
    });
  });

  it('parses BrowserLiveStatus and RemoteFocusInfo without leaking extra fields', () => {
    const parsed = parseBrowserLiveStatus({
      available: true,
      mode: 'managed',
      interactive: true,
      webrtcAvailable: true,
      status: 'needs_user',
      browserSessionId: 'bs-1',
      assistanceId: 'wait-1',
      reason: 'Please complete SMS verification',
      url: 'https://accounts.example.com/login?next=/home',
      title: 'Sign in',
      viewport: { preset: 'mobile', width: 390, height: 844, dpr: 2, isMobile: true, hasTouch: true },
      ownControl: false,
      controlEpoch: 3,
      privacyPaused: false,
      focus: {
        editable: true,
        inputType: 'password',
        autocomplete: 'one-time-code',
        rect: { x: 0.1, y: 0.4, width: 0.8, height: 0.08 },
      },
    });
    expect(parsed).toBeDefined();
    expect(parsed!.status).toBe('needs_user');
    expect(parsed!.webrtcAvailable).toBe(true);
    expect(parsed!.viewport).toEqual(defaultViewportForPreset('mobile'));
    expect(parsed!.focus).toEqual({
      editable: true,
      inputType: 'password',
      autocomplete: 'one-time-code',
      rect: { x: 0.1, y: 0.4, width: 0.8, height: 0.08 },
    });
    expect(aspectRatioForViewport(parsed!.viewport)).toBeCloseTo(390 / 844, 4);
    expect(extractDisplayDomain(parsed!.url)).toBe('accounts.example.com');
  });

  it('rejects malformed status and focus inputs safely', () => {
    expect(parseBrowserLiveStatus(undefined)).toBeUndefined();
    expect(parseBrowserLiveStatus({ status: 'running' })).toBeUndefined();
    expect(parseRemoteFocusInfo({ inputType: 'text' })).toBeUndefined();
    expect(parseRemoteFocusInfo({ editable: true, inputType: 'unknown-type', autocomplete: 'bad' })).toEqual({
      editable: true,
    });
  });

  it('parses browser.live.updated realtime event payloads', () => {
    const update = parseBrowserLiveUpdatedEvent({
      conversationId: 'conv-42',
      available: true,
      mode: 'managed',
      status: 'human',
      url: 'https://bank.example.com/verify',
      title: 'Verify',
      viewport: { preset: 'desktop', width: 1280, height: 720, dpr: 1, isMobile: false, hasTouch: false },
      controlOwner: 'Huawei Mate',
      controlEpoch: 5,
      privacyPaused: true,
    });
    expect(update).toBeDefined();
    expect(update!.conversationId).toBe('conv-42');
    expect(update!.status.status).toBe('human');
    expect(update!.status.viewport.preset).toBe('desktop');
    expect(update!.status.privacyPaused).toBe(true);
    expect(parseBrowserLiveUpdatedEvent({ available: true })).toBeUndefined();
  });

  it('preserves the current Chrome preview target when it changes within the same browser session', () => {
    const status = { conversationId: 'conv-42', available: true, mode: 'extension',
      status: 'running', browserSessionId: 'same-session', url: 'https://accounts.example.com' };
    const before = parseBrowserLiveUpdatedEvent({ ...status, previewTargetId: 'document-a' });
    const after = parseBrowserLiveUpdatedEvent({ ...status, previewTargetId: 'document-b' });
    expect(before?.status.previewTargetId).toBe('document-a');
    expect(after?.status.previewTargetId).toBe('document-b');
    expect(after?.status.browserSessionId).toBe(before?.status.browserSessionId);
  });

  it('snaps mini PiP cards to the nearest safe viewport corner', () => {
    const topLeft = snapPipCorner(30, 80, 120, 240, 400, 850, 48, 34, 12);
    expect(topLeft).toEqual({ x: 12, y: 60 });
    const bottomRight = snapPipCorner(240, 560, 120, 240, 400, 850, 48, 34, 12);
    expect(bottomRight).toEqual({ x: 268, y: 564 });
  });

  it('parses Playbook assistance category, approval pending, and stopped status fields', () => {
    const parsed = parseBrowserLiveStatus({
      available: true,
      mode: 'managed',
      status: 'needs_user',
      assistanceCategory: 'login',
      assistanceStatus: 'open',
      approvalPending: true,
      takeoverPending: false,
      stopped: false,
      url: 'https://drive.beichen.cn/login',
    });
    expect(parsed).toBeDefined();
    expect(parsed!.assistanceCategory).toBe('login');
    expect(parsed!.assistanceStatus).toBe('open');
    expect(parsed!.approvalPending).toBe(true);
    expect(parsed!.takeoverPending).toBe(false);
    expect(parsed!.stopped).toBe(false);

    const invalid = parseBrowserLiveStatus({
      available: true,
      assistanceCategory: 'unknown_cat',
      assistanceStatus: 'bogus',
    });
    expect(invalid?.assistanceCategory).toBeUndefined();
    expect(invalid?.assistanceStatus).toBeUndefined();
  });

  it('identifies sensitive financial origins and resolves Password Book policy copy', () => {
    expect(isSensitiveFinancialOrigin('https://auth.alipay.com')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://ebank.xinghe.cn')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://mybank.icbc.com.cn')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://pay.vendor.example:8443/checkout')).toBe(true);
    expect(isSensitiveFinancialOrigin('https://drive.beichen.cn')).toBe(false);
    expect(isSensitiveFinancialOrigin('https://github.com')).toBe(false);
    expect(isSensitiveFinancialOrigin('')).toBe(false);

    expect(vaultPolicyLabel('ask')).toBe('每次询问');
    expect(vaultPolicyLabel('manual_only')).toBe('仅手动');
    expect(vaultPolicyLabel('auto')).toBe('自动填');
    expect(vaultPolicyLabel(undefined)).toBe('每次询问');
    expect(vaultPolicyHint('manual_only')).toContain('亲自接管');
    expect(vaultPolicyHint('auto')).toContain('自动填入');
  });
});
