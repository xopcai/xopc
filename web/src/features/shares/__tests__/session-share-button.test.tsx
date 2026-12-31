// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionShareButton } from '@/features/shares/session-share-button';
import type {
  HostedPublicationCapabilities,
  SessionShareListItem,
  SessionSharePreview,
  SessionShareResult,
} from '@/features/shares/shares-api';
import { useLocaleStore } from '@/stores/locale-store';

const apiMocks = vi.hoisted(() => ({
  createHostedSessionShare: vi.fn(),
  fetchHostedPublicationCapabilities: vi.fn(),
  fetchHostedSessionShares: vi.fn(),
  fetchHostedShareAuthStatus: vi.fn(),
  fetchSessionSharePreview: vi.fn(),
  refreshHostedSessionShare: vi.fn(),
  renewHostedPublication: vi.fn(),
  revokeHostedSessionShare: vi.fn(),
}));

vi.mock('@/features/shares/shares-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/shares/shares-api')>();
  return {
    ...apiMocks,
    isHostedShareAuthError: actual.isHostedShareAuthError,
  };
});
vi.mock('@/features/settings/models-hub/oauth-provider-connect', () => ({
  OAuthProviderConnect: ({ onConnected }: { onConnected?: () => void }) => (
    <button type="button" data-testid="mock-oauth-connect" onClick={onConnected}>
      Connect OAuth
    </button>
  ),
}));
vi.mock('@/features/shares/share-link-dialog', () => ({
  ReachabilityHint: () => null,
  ShareUrlCopyRows: ({ shareUrl }: { shareUrl: string }) => <div data-testid="share-url">{shareUrl}</div>,
}));

const SAMPLE_PREVIEW: SessionSharePreview = {
  transcriptId: 'transcript-1',
  cutoffSeq: 12,
  metadataUpdatedAt: '2026-12-13T00:00:00Z',
  title: 'Disk cleanup session',
  snapshotAt: '2026-12-13T04:00:00Z',
  messageCount: 4,
  messages: [
    { id: 'm1', role: 'user', markdown: 'Clean C drive', createdAt: '2026-12-13T03:00:00Z', attachmentIds: [] },
    { id: 'm2', role: 'assistant', markdown: 'Cleaned 5.2 GB', createdAt: '2026-12-13T03:01:00Z', attachmentIds: [] },
  ],
  toolActivities: [
    { id: 't1', toolName: 'bash', status: 'completed', createdAt: '2026-12-13T03:00:30Z' },
  ],
  attachmentCandidates: [],
};

const ALLOWED_CAPABILITIES: HostedPublicationCapabilities = {
  protocolVersion: '1',
  kinds: ['session_document'],
  publishing: { allowed: true, managedBy: 'platform_admin' },
};

const DISABLED_CAPABILITIES: HostedPublicationCapabilities = {
  protocolVersion: '1',
  kinds: ['session_document'],
  publishing: { allowed: false, managedBy: 'platform_admin' },
};

const CREATED_HOSTED_SHARE: SessionShareResult = {
  id: 'hosted-share-1',
  kind: 'session',
  delivery: 'hosted',
  shareUrl: 'https://share.xopc.ai/s/hosted-share-1',
  lanUrl: null,
  reachability: 'public',
  reachabilityHint: null,
  expiresAt: '2026-12-14T04:00:00Z',
  maxViews: null,
  fileName: 'Disk cleanup session',
  messageCount: 4,
  attachmentCount: 0,
  snapshotRevision: 1,
  includeToolActivities: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === text,
  );
}

describe('SessionShareButton', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    useLocaleStore.setState({ language: 'zh' });
    apiMocks.fetchSessionSharePreview.mockResolvedValue(SAMPLE_PREVIEW);
    apiMocks.fetchHostedShareAuthStatus.mockResolvedValue(true);
    apiMocks.fetchHostedPublicationCapabilities.mockResolvedValue(ALLOWED_CAPABILITIES);
    apiMocks.fetchHostedSessionShares.mockResolvedValue([]);
    apiMocks.createHostedSessionShare.mockResolvedValue(CREATED_HOSTED_SHARE);
    apiMocks.renewHostedPublication.mockResolvedValue({
      id: CREATED_HOSTED_SHARE.id,
      expiresAt: '2026-12-15T04:00:00Z',
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function flushAsync() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('completes hosted capability check without self-cancelling when connected', async () => {
    const capabilitiesDeferred = deferred<HostedPublicationCapabilities>();
    apiMocks.fetchHostedPublicationCapabilities.mockReturnValue(capabilitiesDeferred.promise);

    await act(async () => {
      root.render(<SessionShareButton conversationId="conv-1" dialogOpen hideTrigger />);
    });
    await flushAsync();

    // Even after preview + auth status resolve before capabilities, resolving capabilities must finish cleanly.
    await act(async () => {
      capabilitiesDeferred.resolve(ALLOWED_CAPABILITIES);
    });
    await flushAsync();

    expect(document.body.textContent).not.toContain('管理员已暂停你的公网分享能力');
    const createButton = findButtonByText('创建分享');
    expect(createButton).toBeDefined();
    expect(createButton?.disabled).toBe(false);

    const checkbox = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.disabled).toBe(false);

    await act(async () => {
      createButton?.click();
    });
    await flushAsync();

    expect(apiMocks.createHostedSessionShare).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[data-testid="share-url"]')?.textContent).toBe(
      CREATED_HOSTED_SHARE.shareUrl,
    );
  });

  it('loads existing active hosted shares and allows switching to create a new share', async () => {
    const existingHostedShare: SessionShareListItem = {
      ...CREATED_HOSTED_SHARE,
      createdAt: '2026-12-13T03:50:00Z',
      viewCount: 2,
      revoked: false,
      expired: false,
      description: null,
      cutoffSeq: 12,
    };
    apiMocks.fetchHostedSessionShares.mockResolvedValue([existingHostedShare]);

    await act(async () => {
      root.render(<SessionShareButton conversationId="conv-1" dialogOpen hideTrigger />);
    });
    await flushAsync();

    expect(document.body.querySelector('[data-testid="share-url"]')?.textContent).toBe(
      existingHostedShare.shareUrl,
    );

    const newShareButton = findButtonByText('新建分享');
    expect(newShareButton).toBeDefined();
    await act(async () => {
      newShareButton?.click();
    });

    const createButton = findButtonByText('创建分享');
    expect(createButton?.disabled).toBe(false);
    expect(apiMocks.fetchSessionSharePreview).toHaveBeenCalledTimes(1);
  });

  it('shows disabled banner when hosted publishing is paused while keeping controls interactive', async () => {
    apiMocks.fetchHostedPublicationCapabilities.mockResolvedValue(DISABLED_CAPABILITIES);

    await act(async () => {
      root.render(<SessionShareButton conversationId="conv-1" dialogOpen hideTrigger />);
    });
    await flushAsync();

    expect(document.body.textContent).toContain('管理员已暂停你的公网分享能力');
    const createButton = findButtonByText('创建分享');
    expect(createButton?.disabled).toBe(true);

    // Form controls should not be stuck disabled so the user can still switch delivery mode.
    const descriptionInput = document.body.querySelector<HTMLInputElement>('input:not([type="checkbox"])');
    expect(descriptionInput?.disabled).toBe(false);
  });

  it('shows status error instead of admin-paused warning when capabilities check fails', async () => {
    apiMocks.fetchHostedPublicationCapabilities.mockRejectedValue(new Error('Network offline'));

    await act(async () => {
      root.render(<SessionShareButton conversationId="conv-1" dialogOpen hideTrigger />);
    });
    await flushAsync();

    expect(document.body.textContent).not.toContain('管理员已暂停你的公网分享能力');
    expect(document.body.textContent).toContain('暂时无法检查 XOPC 托管分享状态');
    expect(document.body.textContent).toContain('Network offline');
    expect(findButtonByText('创建分享')?.disabled).toBe(true);
  });

  it('shows OAuth reconnect prompt when capabilities check rejects with 401 hosted_share_auth_required', async () => {
    apiMocks.fetchHostedPublicationCapabilities.mockRejectedValue(
      Object.assign(new Error('Connect XOPC Hosted Share before publishing'), {
        status: 401,
        body: { ok: false, error: { code: 'hosted_share_auth_required' } },
      }),
    );

    await act(async () => {
      root.render(<SessionShareButton conversationId="conv-1" dialogOpen hideTrigger />);
    });
    await flushAsync();

    expect(document.body.querySelector('[data-testid="mock-oauth-connect"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('暂时无法检查 XOPC 托管分享状态');
  });
});
