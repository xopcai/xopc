// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { isCloudModeEnabledMock, apiFetchMock } = vi.hoisted(() => ({
  isCloudModeEnabledMock: vi.fn(() => true),
  apiFetchMock: vi.fn(),
}));

vi.mock('@/lib/cloud-mode', () => ({
  isCloudModeEnabled: isCloudModeEnabledMock,
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: apiFetchMock,
}));

vi.mock('@/lib/url', () => ({
  apiUrl: (path: string) => path,
}));

import { CloudChannelWebhookCard } from '../cloud-webhook-card';

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('CloudChannelWebhookCard', () => {
  const fetchMock = vi.fn();
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    isCloudModeEnabledMock.mockReturnValue(true);
    fetchMock.mockReset();
    apiFetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders nothing outside Cloud Mode or for unsupported channels', async () => {
    isCloudModeEnabledMock.mockReturnValue(false);
    root = createRoot(container);
    await act(async () => {
      root?.render(<CloudChannelWebhookCard channelId="telegram" config={{}} language="zh" />);
    });
    expect(container.innerHTML).toBe('');

    isCloudModeEnabledMock.mockReturnValue(true);
    await act(async () => {
      root?.render(<CloudChannelWebhookCard channelId="weixin" config={{}} language="zh" />);
    });
    expect(container.innerHTML).toBe('');
  });

  it('enables 1-click Telegram Cloud Wake Webhook and writes webhookUrl + webhookSecret into config', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true, routes: [] }, { status: 200 }))
      .mockResolvedValueOnce(
        Response.json(
          {
            ok: true,
            route: {
              hookId: 'whk_tg_demo_123456',
              channel: 'telegram',
              targetPath: '/webhooks/telegram',
              label: 'telegram Cloud Wake',
              publicUrl: 'https://app.xopc.ai/webhooks/t/whk_tg_demo_123456',
              triggerCount: 0,
              lastTriggeredAt: null,
            },
          },
          { status: 201 },
        ),
      );
    apiFetchMock.mockResolvedValueOnce(Response.json({ ok: true }, { status: 200 }));
    const onConfigUpdated = vi.fn();

    root = createRoot(container);
    await act(async () => {
      root?.render(
        <CloudChannelWebhookCard
          channelId="telegram"
          config={{ accounts: { default: { botToken: '123:ABC', dmPolicy: 'pairing' } } }}
          language="zh"
          onConfigUpdated={onConfigUpdated}
        />,
      );
    });
    await flushMicrotasks();

    const enableBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('一键开启云端 Webhook 唤醒'),
    );
    expect(enableBtn).toBeTruthy();

    await act(async () => {
      enableBtn!.click();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('https://app.xopc.ai/webhooks/t/whk_tg_demo_123456');
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = apiFetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/config');
    expect(init.method).toBe('PATCH');
    const parsed = JSON.parse(init.body) as {
      channels: {
        telegram: { accounts: { default: { botToken: string; webhookUrl: string; webhookSecret: string } } };
      };
    };
    expect(parsed.channels.telegram.accounts.default.botToken).toBe('123:ABC');
    expect(parsed.channels.telegram.accounts.default.webhookUrl).toBe(
      'https://app.xopc.ai/webhooks/t/whk_tg_demo_123456',
    );
    expect(parsed.channels.telegram.accounts.default.webhookSecret).toMatch(/^[0-9a-f]{48}$/);
    expect(onConfigUpdated).toHaveBeenCalledTimes(1);
  });

  it('revokes an existing Slack wake webhook cleanly', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json(
          {
            ok: true,
            routes: [
              {
                hookId: 'whk_slack_999',
                channel: 'slack',
                targetPath: '/slack/events',
                label: 'slack Cloud Wake',
                publicUrl: 'https://app.xopc.ai/webhooks/t/whk_slack_999',
                triggerCount: 5,
                lastTriggeredAt: Date.now(),
              },
            ],
          },
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ ok: true, deleted: true }, { status: 200 }));

    root = createRoot(container);
    await act(async () => {
      root?.render(<CloudChannelWebhookCard channelId="slack" config={{}} language="zh" />);
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('https://app.xopc.ai/webhooks/t/whk_slack_999');
    expect(container.textContent).toContain('已累计唤醒投递 5 次');

    const revokeBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('撤销此唤醒地址'),
    );
    expect(revokeBtn).toBeTruthy();

    await act(async () => {
      revokeBtn!.click();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('一键生成云端唤醒 Webhook');
  });

  it('supports named Telegram accounts, preserves sibling accounts, and keeps created route for sync retry if PATCH fails', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true, routes: [] }, { status: 200 }))
      .mockResolvedValueOnce(
        Response.json(
          {
            ok: true,
            route: {
              hookId: 'whk_tg_personal',
              channel: 'telegram',
              targetPath: '/webhooks/telegram/personal',
              label: 'telegram Cloud Wake',
              publicUrl: 'https://app.xopc.ai/webhooks/t/whk_tg_personal',
              triggerCount: 0,
              lastTriggeredAt: null,
            },
          },
          { status: 201 },
        ),
      );
    apiFetchMock.mockResolvedValueOnce(
      Response.json({ error: { message: 'Cell temporarily waking' } }, { status: 503 }),
    );

    root = createRoot(container);
    await act(async () => {
      root?.render(
        <CloudChannelWebhookCard
          channelId="telegram"
          config={{
            accounts: {
              personal: { botToken: '111:PERSONAL' },
              work: { botToken: '222:WORK' },
            },
          }}
          language="zh"
        />,
      );
    });
    await flushMicrotasks();

    const enableBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('一键开启云端 Webhook 唤醒'),
    );
    await act(async () => {
      enableBtn!.click();
    });
    await flushMicrotasks();

    // Requested named targetPath /webhooks/telegram/personal
    const createCall = fetchMock.mock.calls[1] as [string, { body: string }];
    expect(JSON.parse(createCall[1].body)).toMatchObject({
      channel: 'telegram',
      targetPath: '/webhooks/telegram/personal',
    });

    // Preserved sibling work account in PATCH payload
    const [, patchInit] = apiFetchMock.mock.calls[0] as [string, { body: string }];
    const patchBody = JSON.parse(patchInit.body) as {
      channels: { telegram: { accounts: Record<string, Record<string, unknown>> } };
    };
    expect(patchBody.channels.telegram.accounts.work).toEqual({ botToken: '222:WORK' });
    expect(patchBody.channels.telegram.accounts.personal.webhookUrl).toBe(
      'https://app.xopc.ai/webhooks/t/whk_tg_personal',
    );

    // Kept route visible and rendered Sync retry button + error message
    expect(container.textContent).toContain('https://app.xopc.ai/webhooks/t/whk_tg_personal');
    expect(container.textContent).toContain('同步写入 Telegram 配置');
    expect(container.textContent).toContain('Cell temporarily waking');
  });
});
