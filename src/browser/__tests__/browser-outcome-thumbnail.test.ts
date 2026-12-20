import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearBrowserOutcomeThumbnail,
  getBrowserOutcomeThumbnail,
  latestBrowserOutcome,
  saveBrowserOutcome,
} from '../browser-outcome.js';
import type { ManagedBrowserLiveHandle } from '../drivers/browser-driver.js';
import { ManagedBrowserLiveRuntime, type ManagedBrowserLiveSnapshot } from '../managed-live-runtime.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';

const dirs: string[] = [];
const prevStateDir = process.env.XOPC_STATE_DIR;

function setupDb() {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-outcome-'));
  dirs.push(dir);
  process.env.XOPC_STATE_DIR = dir;
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(join(dir, 'test.db'));
  return createConversation({ agentId: 'main', channel: 'webchat', chatId: 'outcome-test' });
}

afterEach(() => {
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = prevStateDir;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('browser outcome final-frame thumbnail persistence', () => {
  it('retains per-run thumbnails across subsequent runs in the same conversation and reloads from disk', () => {
    const conv = setupDb();
    const frame1 = Uint8Array.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
    const frame2 = Uint8Array.from([0xff, 0xd8, 0x03, 0x04, 0xff, 0xd9]);

    saveBrowserOutcome(conv.key, {
      runId: 'run-1',
      browserSessionId: 'sess-1',
      url: 'https://news.google.com/topstories',
      title: 'Google News',
      outcome: 'completed',
      thumbnail: frame1,
    });
    saveBrowserOutcome(conv.key, {
      runId: 'run-2',
      browserSessionId: 'sess-2',
      url: 'https://kyfw.12306.cn/otn/leftTicket/init',
      title: '12306',
      outcome: 'completed',
      thumbnail: frame2,
    });

    expect(getBrowserOutcomeThumbnail(conv.key, 'run-1')).toEqual(frame1);
    expect(getBrowserOutcomeThumbnail(conv.key, 'run-2')).toEqual(frame2);
    expect(latestBrowserOutcome(conv.key)).toMatchObject({
      runId: 'run-2',
      outcome: 'completed',
      hasThumbnail: true,
    });

    clearBrowserOutcomeThumbnail(conv.key);
    expect(getBrowserOutcomeThumbnail(conv.key, 'run-1')).toBeUndefined();
    expect(getBrowserOutcomeThumbnail(conv.key, 'run-2')).toBeUndefined();
  });

  it('captures a final-frame thumbnail via handle.captureThumbnail when no screencast frame was cached during the run', async () => {
    const conv = setupDb();
    const capturedBytes = Uint8Array.from([0xff, 0xd8, 0xaa, 0xbb, 0xff, 0xd9]);
    const captureThumbnail = vi.fn(async () => capturedBytes);
    const statusUpdates: ManagedBrowserLiveSnapshot[] = [];

    const handle: ManagedBrowserLiveHandle = {
      sessionId: 'sess-fast',
      getViewport: () => ({ width: 1280, height: 720, version: 1 }),
      getUrl: () => 'https://news.google.com/',
      getTitle: async () => 'Google News',
      startScreencast: vi.fn(async () => async () => {}),
      dispatchInput: vi.fn(async () => {}),
      captureThumbnail,
      invalidateRefs: vi.fn(),
    };

    const runtime = new ManagedBrowserLiveRuntime({
      isRunActive: () => true,
      getActiveRunId: () => 'run-fast-1',
      waitForIdle: async () => {},
      pinSession: vi.fn(),
      unpinSession: vi.fn(),
      onStatusChanged: (_convId, snapshot) => { statusUpdates.push(snapshot); },
    });

    try {
      runtime.setSource(conv.key, {
        browserSessionId: 'sess-fast',
        handle,
        url: 'https://news.google.com/',
        title: 'Google News',
        driver: 'extension',
      });

      runtime.finishRun(conv.key, 'run-fast-1', 'success');

      await vi.waitFor(() => {
        expect(captureThumbnail).toHaveBeenCalledTimes(1);
        expect(getBrowserOutcomeThumbnail(conv.key, 'run-fast-1')).toEqual(capturedBytes);
      });

      expect(statusUpdates.some((s) => s.status === 'ended' && s.runId === 'run-fast-1' && s.hasThumbnail === true)).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('does not capture or keep a final-frame thumbnail when the run ended incomplete or aborted', async () => {
    const conv = setupDb();
    const captureThumbnail = vi.fn(async () => Uint8Array.from([0xff, 0xd8, 0xcc, 0xff, 0xd9]));

    const handle: ManagedBrowserLiveHandle = {
      sessionId: 'sess-abort',
      getViewport: () => ({ width: 1280, height: 720, version: 1 }),
      getUrl: () => 'https://example.test/checkout',
      getTitle: async () => 'Checkout',
      startScreencast: vi.fn(async () => async () => {}),
      dispatchInput: vi.fn(async () => {}),
      captureThumbnail,
      invalidateRefs: vi.fn(),
    };

    const runtime = new ManagedBrowserLiveRuntime({
      isRunActive: () => true,
      getActiveRunId: () => 'run-abort-1',
      waitForIdle: async () => {},
      pinSession: vi.fn(),
      unpinSession: vi.fn(),
    });

    try {
      runtime.setSource(conv.key, {
        browserSessionId: 'sess-abort',
        handle,
        url: 'https://example.test/checkout',
        title: 'Checkout',
      });

      runtime.finishRun(conv.key, 'run-abort-1', 'aborted');
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(captureThumbnail).not.toHaveBeenCalled();
      expect(getBrowserOutcomeThumbnail(conv.key, 'run-abort-1')).toBeUndefined();
    } finally {
      runtime.close();
    }
  });
});
