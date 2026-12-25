import { describe, expect, it } from 'vitest';

import { xopcDeepLinkTarget, xopcDeepLinkToRoute } from '../deep-link.js';

describe('xopcDeepLinkToRoute', () => {
  it('maps product and settings links to main-window routes', () => {
    expect(xopcDeepLinkToRoute('xopc://open?kind=local_app&id=app%2Freading+list')).toBe(
      '/open?kind=local_app&id=app%2Freading+list',
    );
    expect(xopcDeepLinkToRoute('xopc://open?kind=note&id=note-1')).toBe('/notes/note-1');
    expect(xopcDeepLinkToRoute('xopc://open?kind=session&key=agent:coder:chat_123'))
      .toBe('/chat/agent%3Acoder%3Achat_123');
    expect(xopcDeepLinkToRoute('xopc://settings/appearance?tab=theme')).toBe(
      '/settings/appearance?tab=theme',
    );
    expect(xopcDeepLinkToRoute('xopc://cloud/model-connected?request_id=request-1')).toBe(
      '/settings/capabilities/models',
    );
    expect(xopcDeepLinkToRoute(
      'xopc://cloud/model-connected?request_id=request-1&return_path=%2Fchat%3Fonboarding%3D1',
    )).toBe('/chat?onboarding=1');
    expect(xopcDeepLinkToRoute('xopc://cloud/tunnel-connected?request_id=request-2')).toBe(
      '/settings/remote-access?tab=public',
    );
    expect(xopcDeepLinkToRoute(
      'xopc://cloud/tunnel-connected?request_id=request-2&return_path=%2Fsettings%2Fremote-access%3Ftab%3Dpublic',
    )).toBe('/settings/remote-access?tab=public');
  });

  it('maps a website prompt to a new chat draft without auto-sending it', () => {
    expect(xopcDeepLinkToRoute(
      'xopc://chat/new?draft=%E5%B8%AE%E6%88%91%E6%95%B4%E7%90%86%E4%B8%8B%E4%B8%80%E6%AD%A5&autoSend=1',
    )).toBe(
      '/chat/new?draft=%E5%B8%AE%E6%88%91%E6%95%B4%E7%90%86%E4%B8%8B%E4%B8%80%E6%AD%A5&projectScope=none',
    );
  });

  it('maps store agent install deep links to the capabilities agents confirmation route', () => {
    expect(xopcDeepLinkToRoute('xopc://store/install?type=agent&name=pr-reviewer')).toBe(
      '/capabilities/agents?storeInstall=pr-reviewer',
    );
    expect(xopcDeepLinkToRoute('xopc://store/install?type=agent&name=pr-reviewer&version=1.2.3')).toBe(
      '/capabilities/agents?storeInstall=pr-reviewer&storeVersion=1.2.3',
    );
    expect(xopcDeepLinkToRoute('xopc://store/install?type=agent&name=../escape')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://store/install?type=unknown&name=pr-reviewer')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://store/install?type=agent&name=pr-reviewer&version=bad')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://user:pass@store/install?type=agent&name=pr-reviewer')).toBeNull();
  });

  it('rejects malformed and unsupported links', () => {
    expect(xopcDeepLinkToRoute('xopc://open?kind=local_app')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://open?kind=unknown&id=item-1')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://open?kind=file&id=file-1')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://unknown/path')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://chat/new')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://chat/existing?draft=hello')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://user:secret@chat/new?draft=hello')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://chat/new?draft=hello#fragment')).toBeNull();
    expect(xopcDeepLinkToRoute(`xopc://chat/new?draft=${encodeURIComponent('x'.repeat(4_097))}`)).toBeNull();
    expect(xopcDeepLinkToRoute(`xopc://chat/new?draft=${encodeURIComponent('hello\u0000world')}`)).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://cloud/model-connected')).toBeNull();
    expect(xopcDeepLinkToRoute('xopc://cloud/tunnel-connected')).toBeNull();
    expect(xopcDeepLinkToRoute(
      'xopc://cloud/model-connected?request_id=request-1&return_path=%2F%2Fevil.example',
    )).toBe('/settings/capabilities/models');
    expect(xopcDeepLinkToRoute('https://example.com')).toBeNull();
  });

  it('focuses an existing renderer for OAuth completion instead of replacing wizard state', () => {
    expect(xopcDeepLinkTarget(
      'xopc://cloud/model-connected?request_id=request-1&return_path=%2Fchat',
    )).toEqual({ route: '/chat', focusOnlyWhenReady: true });
    expect(xopcDeepLinkTarget(
      'xopc://cloud/tunnel-connected?request_id=request-2&return_path=%2Fsettings%2Fremote-access%3Ftab%3Dpublic',
    )).toEqual({ route: '/settings/remote-access?tab=public', focusOnlyWhenReady: true });
    expect(xopcDeepLinkTarget('xopc://settings/appearance')).toEqual({
      route: '/settings/appearance',
    });
  });
});
