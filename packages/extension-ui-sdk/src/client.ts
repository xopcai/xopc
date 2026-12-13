import {
  productReferenceOpenRoute,
  type ProductReferenceLocator,
} from '@xopcai/gateway-contract';

import { Transport } from './transport.js';
import type { ExtensionClient, StreamHandler, ThemeInfo } from './types.js';

export type CreateExtensionClientOptions = {
  transport?: Transport;
};

export function createExtensionClient(options?: CreateExtensionClientOptions): ExtensionClient {
  const transport = options?.transport ?? new Transport();
  const runWatchers = new Map<string, { count: number; ready: Promise<unknown> }>();

  const client: ExtensionClient = {
    files: { pickAttachment: () => transport.request('files.pickAttachment') },
    requests: { async review(requestId) { await transport.request('apps.reviewRequest', { requestId }); } },
    automation: {
      async watchRun(runId, handler) {
        const off = transport.on(`automation.run.${runId}`, handler);
        let entry = runWatchers.get(runId);
        if (!entry) { entry = { count: 0, ready: transport.request('automation.watchRun', { runId }) }; runWatchers.set(runId, entry); }
        entry.count++;
        try { await entry.ready; }
        catch (error) { off(); if (--entry.count === 0 && runWatchers.get(runId) === entry) runWatchers.delete(runId); throw error; }
        let stopped = false;
        return () => {
          if (stopped) return; stopped = true; off();
          if (--entry.count === 0 && runWatchers.get(runId) === entry) {
            runWatchers.delete(runId); void transport.request('automation.unwatchRun', { runId }).catch(() => {});
          }
        };
      },
      async reviewProposal(proposalId) { await transport.request('automation.reviewProposal', { proposalId }); },
    },
    capability: {
      describe: id => transport.request('capability.describe', { id }),
      call: (id, call) => transport.request('capability.call', { id, call }),
    },
    async whenReady() {
      await transport.ready;
    },

    theme: {
      async getTheme() {
        return transport.request<ThemeInfo>('theme.get');
      },
      onThemeChange(handler: (t: ThemeInfo) => void) {
        return transport.on('theme.changed', (data) => {
          handler(data as ThemeInfo);
        });
      },
    },

    agent: {
      async sendMessage(message: string, opts?: { conversationId?: string; newSession?: boolean }) {
        return transport.request<{ conversationId: string }>('agent.sendMessage', {
          message,
          conversationId: opts?.conversationId,
          newSession: opts?.newSession,
        });
      },
      onStreamEvent(conversationId: string, handler: StreamHandler) {
        transport.emit('agent.subscribe', { conversationId });
        const unsub = transport.on(`agent.stream.${conversationId}`, handler);
        return () => {
          transport.emit('agent.unsubscribe', { conversationId });
          unsub();
        };
      },
    },

    session: {
      async listSessions() {
        return transport.request<unknown[]>('session.list');
      },
      async navigateToSession(conversationId: string) {
        await transport.request('session.navigate', { conversationId });
      },
    },

    config: {
      async getExtensionConfig<T = Record<string, unknown>>() {
        return transport.request<T>('config.get');
      },
      async setExtensionConfig(patch: Record<string, unknown>) {
        await transport.request('config.set', patch);
      },
    },

    storage: {
      async get<T = unknown>(key: string) {
        return transport.request<T | undefined>('storage.get', { key });
      },
      async set(key: string, value: unknown) {
        await transport.request('storage.set', { key, value });
      },
      async remove(key: string) {
        await transport.request('storage.remove', { key });
      },
      async keys() {
        return transport.request<string[]>('storage.keys');
      },
    },

    records: {
      async list(collection, options) {
        return transport.request('records.list', { collection, ...options });
      },
      async upsert(collection, input) {
        return transport.request('records.upsert', { collection, ...input });
      },
      async delete(collection, recordId, options) {
        return transport.request('records.delete', { collection, recordId, ...options });
      },
      async review(collection, recordId, input) {
        return transport.request('records.review', { collection, recordId, ...input });
      },
      onChange(collection, handler) {
        return transport.on(`records.delta.${collection}`, (data) => {
          if (Array.isArray(data)) handler(data as never);
        });
      },
    },

    feeds: {
      async list() {
        return transport.request('feeds.list');
      },
      async syncNow(feedId) {
        return transport.request('feeds.syncNow', { feedId });
      },
      onStatus(handler) {
        return transport.on('feeds.status', (data) => {
          if (data && typeof data === 'object') handler(data as Record<string, unknown>);
        });
      },
    },

    recipes: {
      async list() {
        return transport.request('recipes.list');
      },
      async run(recipeId, request) {
        return transport.request('recipes.run', { recipeId, ...(request ?? {}) });
      },
      async listRuns(limit) {
        return transport.request('recipes.listRuns', limit !== undefined ? { limit } : {});
      },
      onRunUpdate(handler) {
        return transport.on('recipes.run', (data) => {
          if (data && typeof data === 'object') handler(data as Record<string, unknown>);
        });
      },
    },

    decisions: {
      async list(status) {
        return transport.request('decisions.list', status ? { status } : {});
      },
      async openReview(packId) {
        await transport.request('decisions.openReview', { packId });
      },
      onUpdate(handler) {
        return transport.on('decisions.updated', (data) => {
          if (data && typeof data === 'object') handler(data as Record<string, unknown>);
        });
      },
    },

    context: {
      async getMemorySlice(slices) {
        return transport.request('context.getMemorySlice', { slices });
      },
    },

    connectivity: {
      async getState() {
        return transport.request('connectivity.getState');
      },
      onChange(handler) {
        return transport.on('connectivity.changed', (data) => {
          if (data && typeof data === 'object' && 'state' in data) {
            handler(data as { state: 'online' | 'offline'; pendingMutations?: number });
          }
        });
      },
    },

    device: {
      async haptics(style = 'light') {
        await transport.request('device.haptics', { style });
      },
    },

    media: {
      async pickImage(options) {
        return transport.request('media.pickImage', options ?? {});
      },
    },

    ui: {
      async reviewPermissions() { await transport.request('ui.reviewPermissions'); },
      resize(height: number) {
        transport.emit('ui.resize', { height });
      },
      async showNotification(options) {
        await transport.request('ui.notification', options);
      },
      async share(payload) {
        await transport.request('ui.share', payload);
      },
      async navigate(path: string) {
        await transport.request('ui.navigate', { path });
      },
      async openProduct(reference: ProductReferenceLocator) {
        const path = productReferenceOpenRoute({
          ...reference,
          title: reference.id,
          capabilities: ['open'],
        });
        if (!path) {
          throw new Error(`Product kind cannot be opened by route: ${reference.kind}`);
        }
        await transport.request('ui.navigate', { path });
      },
      onWidgetResult(handler: (data: unknown) => void) {
        return transport.on('widget.data', handler);
      },
    },

    events: {
      emit(event: string, data?: unknown) {
        transport.emit(`ext.${event}`, data);
      },
      on(event: string, handler: (data: unknown) => void) {
        return transport.on(`ext.${event}`, handler);
      },
    },

    onDispose(handler: () => void) {
      return transport.on('panel.dispose', () => {
        handler();
      });
    },

  };

  return client;
}
