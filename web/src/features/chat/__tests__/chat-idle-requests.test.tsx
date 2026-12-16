// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useAssistantUnread } from '@/features/assistant/use-assistant-unread';
import { ProductAutomationFeedback } from '@/features/automations/product-automation-feedback';
import { DeviceInteractionPanel } from '@/features/endpoint-tools/device-interaction-panel';
import { ChatExecutionTargetPill } from '@/features/endpoint-tools/chat-execution-target-pill';
import { useExecutionTarget } from '@/features/endpoint-tools/execution-device-picker';
import { dispatchGatewayRealtimeEvent } from '@/features/gateway/dispatch-realtime-event';
import { UnderstandingRefreshCoordinator } from '@/features/work-discovery/understanding-refresh-coordinator';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { useGatewayStore } from '@/stores/gateway-store';

import { useAsyncHandles } from '../async-handles/use-async-handles';
import { McpSetupActionBar } from '../connections/mcp-setup-action-bar';
import { useConnectionWait } from '../connections/use-connection-wait';
import { SessionPreparationStatus } from '../session/session-preparation-status';
import { useSessionUnreadAck } from '../session/use-session-unread-ack';

vi.mock('../session/local-session-drafts', () => ({ readLocalSessionDraft: async () => undefined }));
vi.mock('@/lib/fetch', () => ({ apiFetch: vi.fn(), fetchJson: vi.fn() }));

const id = '11111111-2222-4333-8444-555555555555';
const target = vi.mocked(apiFetch);
const json = vi.mocked(fetchJson);
let root: Root;
let container: HTMLDivElement;

function Chat() {
  useAssistantUnread();
  useAssistantUnread();
  useSessionUnreadAck(id);
  useExecutionTarget(id);
  return <>
    <ChatExecutionTargetPill conversationId={id} />
    <ProductAutomationFeedback eventType="session.transcript.updated" source="sessions" payloadKey="conversationId" payloadValue={id} />
    <UnderstandingRefreshCoordinator />
  </>;
}

async function signal(name: string, detail: unknown) {
  await act(async () => dispatchGatewayRealtimeEvent(name, detail));
}

async function idle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  useGatewayStore.setState({ conversationId: 'browser' });
  container = document.createElement('div');
  root = createRoot(container);
  json.mockReset().mockResolvedValue({ payload: null, items: [], sources: [] });
  target.mockReset().mockImplementation(async () => Response.json({ ok: true, payload: null }));
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><Chat /></SWRConfig>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  useGatewayStore.setState({ conversationId: undefined });
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('performs one initial read per resource and no periodic reads in an idle chat', async () => {
  await idle();
  expect(target).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/targets/' + id + '?optional=1'));
  expect(json).toHaveBeenCalledTimes(3);
  for (const path of ['/sessions/unread-summary', '/user-model/refresh', '/automation-runs/product-events']) {
    expect(json.mock.calls.filter(([url]) => String(url).includes(path))).toHaveLength(1);
  }
});

it('ignores unrelated changes and shares target updates between the picker and the header', async () => {
  await signal('session.endpoint.target.changed', { conversationId: 'other' });
  await signal('endpoint.registry.changed', {});
  expect(target).toHaveBeenCalledTimes(1);
  target.mockResolvedValueOnce(Response.json({ ok: true, payload: { endpointId: 'device', expiresAt: Date.now() + 60_000 } }));
  await signal('session.endpoint.target.changed', { conversationId: id });
  expect(target).toHaveBeenCalledTimes(2);
  const pill = container.querySelector('[data-chat-execution-target]');
  expect(pill?.getAttribute('title')).not.toMatch(/offline|离线/);
  await idle();
  expect(pill?.getAttribute('title')).toMatch(/offline|离线/);
  expect(target).toHaveBeenCalledTimes(2);
  await signal('endpoint.registry.changed', {});
  expect(target).toHaveBeenCalledTimes(3);
});

it('refreshes silent automation runs, recovers incomplete snapshots and shares the reconnect read', async () => {
  json.mockClear();
  await signal('session.automation.queued', { conversationId: 'other' });
  await signal('session.transcript_updated', { key: 'other' });
  expect(json).not.toHaveBeenCalled();
  await signal('session.automation.queued', { conversationId: id });
  expect(json.mock.calls[0][0]).toContain('/automation-runs/product-events');
  await signal('session.unread.updated', { domain: 'assistant' });
  expect(json.mock.calls[1][0]).toContain('/sessions/unread-summary');
  await signal('session.unread.updated', { domain: 'conversations', conversationId: id });
  expect(json.mock.calls[2][0]).toContain('/sessions/unread-summary');
  await signal('understanding.refresh.updated', {});
  expect(json.mock.calls[3][0]).toContain('/user-model/refresh');
  await idle();
  expect(json).toHaveBeenCalledTimes(4);
  await signal('gateway-realtime-connected', {});
  expect(json).toHaveBeenCalledTimes(7);
  expect(target).toHaveBeenCalledTimes(2);
});

it('uses unread snapshots from the socket and only writes an acknowledgement on focus', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  json.mockClear();
  target.mockClear();
  await signal('session.unread.updated', {
    domain: 'conversations', conversationId: id, transcriptId: 't', lastSeq: 18, unreadCount: 1,
  });
  await signal('session.unread.updated', {
    domain: 'assistant', conversationId: 'assistant', transcriptId: 'a', lastSeq: 8, unreadCount: 1,
  });
  expect(target).not.toHaveBeenCalled();
  focus.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(target).toHaveBeenCalledExactlyOnceWith('/api/sessions/' + id + '/read', {
    method: 'POST', body: JSON.stringify({ transcriptId: 't', lastSeq: 18 }),
  });
  await signal('realtime-gap', { topic: 'run:unrelated' });
  expect(json).not.toHaveBeenCalled();
});

function WaitingChat() {
  useAsyncHandles(id);
  useConnectionWait(id);
  return <><SessionPreparationStatus conversationId={id} /><McpSetupActionBar conversationId={id} /></>;
}

it('does not poll pending connections, async tasks, or preparation and coalesces duplicate topic events', async () => {
  container = document.createElement('div');
  await act(async () => root.unmount());
  root = createRoot(container);
  target.mockReset().mockImplementation(async () => Response.json({ payload: { preparation: {
    operationId: 'op', revision: 1, state: 'preparing', lastError: null,
  } } }));
  json.mockReset().mockImplementation(async url => {
    if (String(url).includes('connection-wait')) return { payload: { revision: 4, wait: { needs: [] } } };
    if (String(url).includes('/mcp/setup')) return { payload: { setup: {
      setupId: 's', version: 1, serverId: 'test', phase: 'approval_required', expiresAt: Date.now() + 30_000,
    } } };
    return { payload: { running: [], interrupted: [] } };
  });
  await act(async () => root.render(<MemoryRouter><SWRConfig value={{ provider: () => new Map() }}>
    <WaitingChat />
  </SWRConfig></MemoryRouter>));
  expect(json).toHaveBeenCalledTimes(3);
  expect(target).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/input-state'));
  expect(container.textContent).toMatch(/Preparing conversation|正在准备/);
  json.mockClear();
  await idle();
  expect(container.textContent).toMatch(/expired|已过期/);
  await signal('session.input-state', { conversationId: id, preparation: {
    operationId: 'op', revision: 2, state: 'ready', lastError: null,
  } });
  expect(container.textContent).not.toMatch(/Preparing conversation|正在准备/);
  await signal('session.transcript_updated', { key: id });
  await signal('session.connection-wait.changed', { conversationId: id, revision: 4 });
  await signal('session.async-handles.changed', { conversationId: 'other' });
  await signal('session.mcp-setup.changed', { conversationId: 'other' });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await idle();
  expect(json).not.toHaveBeenCalled();
  for (const name of ['session.connection-wait.changed', 'session.async-handles.changed']) {
    await signal(name, { conversationId: id, revision: 5 });
    await signal(name, { conversationId: id, revision: 5 });
  }
  await signal('session.mcp-setup.changed', { conversationId: id });
  await idle();
  expect(json).toHaveBeenCalledTimes(3);
  expect(target).toHaveBeenCalledTimes(1);
  await signal('gateway-realtime-connected', {});
  expect(json).toHaveBeenCalledTimes(6);
  expect(target).toHaveBeenCalledTimes(2);
});

it('keeps device input idle and refreshes only for its own interaction events and reconnect', async () => {
  const form = { requestId: 'form-1', message: 'Choose a folder', deadlineAt: Date.now() + 180_000, inputSchema: {} };
  json.mockReset().mockResolvedValueOnce({ payload: [] }).mockResolvedValueOnce({ payload: [form] })
    .mockResolvedValue({ payload: [] });
  await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}>
    <DeviceInteractionPanel conversationId={id} />
  </SWRConfig>));
  await idle();
  await signal('session.endpoint.interactions.changed', { conversationId: 'other' });
  expect(json).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/interactions/' + id));
  await signal('session.endpoint.interactions.changed', { conversationId: id });
  expect(container.textContent).toContain(form.message);
  await idle();
  expect(json).toHaveBeenCalledTimes(2);
  await signal('session.endpoint.interactions.changed', { conversationId: id });
  expect(container.textContent).not.toContain(form.message);
  await signal('gateway-realtime-connected', {});
  expect(json).toHaveBeenCalledTimes(4);
});
