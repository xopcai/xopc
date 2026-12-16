import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

import { build, preview } from 'vite';

const { chromium, _electron } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
const directory = await mkdtemp(join(resolve('web'), '.long-chat-'));
let server: Awaited<ReturnType<typeof preview>> | undefined;
try {
  await writeFile(join(directory, 'index.html'), '<!doctype html><div id="root"></div><script type="module" src="./fixture.tsx"></script>');
  await writeFile(join(directory, 'fixture.css'), '@import "../src/styles/globals.css"; @source "../src";');
  await writeFile(join(directory, 'fixture.tsx'), `
import { useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { ExtensionProvider } from '@/features/extensions/extension-provider';
import { createAgentStreamMessagingCallbacks, readStreamingBubbleFromStore } from '@/features/chat/messages/agent-stream-messaging-callbacks';
import { useChatSessionShell } from '@/features/chat/rendering/use-chat-render-state';
import { selectDisplayMessages } from '@/features/chat/session/chat-session-view';
import { pinChatHistory } from '@/features/chat/session/history-residency';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { MessageList } from '@/features/chat/messages/message-list';
import { ChatTimelinePanel } from '@/features/chat/timeline/chat-timeline-panel';
import { ChatTimelineRail } from '@/features/chat/timeline/chat-timeline-rail';
import { useChatScrollViewport } from '@/features/chat/scroll/use-chat-scroll-viewport';
import { chatVirtualScroll } from '@/features/chat/scroll/chat-virtual-scroll';
import './fixture.css';
import { ensureLocaleLoaded } from '@/i18n/messages';
await Promise.all([ensureLocaleLoaded('en'), ensureLocaleLoaded('zh')]);

const history = Array.from({ length: 1000 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user', turnId: 'turn-' + (i >> 1), renderKey: 'row-' + i, timestamp: 1700000000000 + i * 10000,
  content: [{ type: 'text', text: '消息 ' + i + (i % 2 ? ' **说明**\\n\\n' + '这里是测试内容。'.repeat(30) : '') }],
}));
const items = Array.from({ length: 5000 }, (_, i) => ({
  kind: 'turn', role: 'user', id: 't-' + i, preview: '问题 ' + i, displayIndex: 2 * i,
}));
const labels = { title: 'Timeline', turn: 'Turn {{count}}' };
const noop = () => {};
pinChatHistory('bench');
const store = () => useChatSessionStore.getState();
store().setFocusedConversationId('bench');
store().mergeCommittedFromServer('bench', history.slice(-50), true, undefined, undefined, '950');

window.cycle = () => {
  for (let i = 0; i < 20; i++) {
    const key = 'cold-' + i;
    store().setFocusedConversationId(key);
    const messages = Array.from({ length: 500 }, (_, n) => ({
      role: 'user', timestamp: n + 1, content: [{ type: 'text', text: JSON.parse(JSON.stringify(
        '消息'.repeat(512) + key + '-' + n)) }],
    }));
    store().mergeCommittedFromServer(key, messages, false);
  }
  store().setFocusedConversationId('bench');
  return Object.values(store().sessions).reduce((n, s) => n + s.messages.length, 0);
};
window.stream = async () => {
  const callbacks = createAgentStreamMessagingCallbacks({
    chatId: 'bench', beforeAssistantDelta: noop, shouldApplyStreamUpdate: () => true,
    reconcileHydratedAssistantText: false, fq: { makeOnClarifyRequest: () => noop },
  });
  store().updateSessionMessages('bench', rows => [...rows, {
    role: 'user', timestamp: 1700020000000, content: [{ type: 'text', text: 'stream' }],
  }]);
  callbacks.onToken('Start ');
  await new Promise(resolve => setTimeout(resolve, 250));
  const viewport = document.querySelector('#viewport');
  const intervals = [], bursts = [], paints = [];
  let priorLength = 0, priorUpdate = 0;
  let last = 0;
  for (let n = 0; n < 180; n++) {
    const now = await new Promise(resolve => requestAnimationFrame(resolve));
    const size = viewport.querySelector('#chat-message-1001')?.textContent?.length ?? 0;
    if (size > priorLength) {
      if (priorUpdate) paints.push(now - priorUpdate);
      priorLength = size;
      priorUpdate = now;
    }
    if (last) intervals.push(now - last);
    last = now;
    const start = performance.now();
    for (let i = 0; i < 16; i++) callbacks.onToken('字');
    bursts.push(performance.now() - start);
    viewport.scrollTop = viewport.scrollHeight;
  }
  const expected = 'Start ' + '字'.repeat(2880);
  const start = performance.now();
  const bubble = readStreamingBubbleFromStore('bench');
  const readMs = performance.now() - start;
  return { intervals, bursts, paints, readMs, complete: bubble.content.at(-1).text === expected };
};

const review = location.search.includes('review');
const varied = location.search.includes('varied');
const body = i => {
  if (!varied) return ('历史编号' + i + '。本段用于验证分页内容完整性。').repeat(400);
  let seed = i;
  const lines = [];
  for (let n = 0; n < 80; n++) {
    let line = '历史编号' + i + '。第' + n + '段。';
    for (let j = 0; j < 70; j++) {
      seed = Math.imul(seed, 1664525) + 1013904223 | 0;
      line += String.fromCharCode(0x4e00 + ((seed >>> 10) % 2000));
    }
    lines.push(line + '。');
  }
  return lines.join('');
};
const answer = '连续输出文本用于测试保持历史阅读位置。'.repeat(25000);
window.review = async () => {
  const anchor = () => document.querySelector('[data-message-render-key="row-950"]');
  const top = anchor().getBoundingClientRect().top;
  const samples = [], durations = [], drifts = [];
  const callbacks = createAgentStreamMessagingCallbacks({
    chatId: 'bench', beforeAssistantDelta: noop, shouldApplyStreamUpdate: () => true,
    reconcileHydratedAssistantText: false, fq: { makeOnClarifyRequest: () => noop },
  });
  store().updateSessionMessages('bench', rows => [...rows, {
    role: 'user', timestamp: 1700020000000, content: [{ type: 'text', text: 'stream' }],
  }]);
  callbacks.onToken(answer, 'live', 0);
  let last = 0, offset = answer.length;
  for (let n = 0; n < 240; n++) {
    const now = await new Promise(resolve => requestAnimationFrame(resolve));
    if (last) samples.push(now - last);
    last = now;
    drifts.push(Math.abs((anchor()?.getBoundingClientRect().top ?? -99999) - top));
    const start = performance.now();
    for (let i = 0; i < 32; i++) callbacks.onToken('字', 'live', offset++);
    durations.push(performance.now() - start);
    if (n % 6 === 0) {
      const page = Array.from({ length: 50 }, (_, j) => {
        const i = 1950 - n / 6 * 50 + j;
        return { role: i % 2 ? 'assistant' : 'user', timestamp: 1600000000000 + i, renderKey: 'old-' + i,
          content: [{ type: 'text', text: i % 2 ? JSON.parse(JSON.stringify(body(i))) : '问题' + i }] };
      });
      flushSync(() => store().prependHistoryMessages('bench', page, n < 234, String(1950 - n / 6 * 50)));
    }
  }
  const viewport = document.querySelector('#viewport');
  const move = async () => {
    for (let n = 0; n < 90; n++) {
      const now = await new Promise(resolve => requestAnimationFrame(resolve));
      samples.push(now - last);
      last = now;
      viewport.scrollTop += n < 45 ? -12 : 12;
      callbacks.onToken('字', 'live', offset++);
    }
  };
  await move();
  const final = store().sessions.bench.streamingMsg;
  const before = viewport.scrollTop;
  store().finalizeStreamingTurn('bench', { ...final, progressiveRender: false });
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return { samples, durations, drift: Math.max(...drifts), completionDrift: viewport.scrollTop - before };
};
window.checkReview = () => {
  const rows = store().sessions.bench.messages;
  return rows.length === 2052 && rows.slice(0, 2000).every((row, i) =>
    row.content[0].text === (i % 2 ? body(i) : '问题' + i))
    && rows.at(-1).content[0].text === answer + '字'.repeat(7770);
};
const switching = location.search.includes('switch');
if (switching) {
  for (const key of ['a', 'b']) {
    store().mergeCommittedFromServer(key, history.slice(-200).map(row => ({
      ...row, renderKey: key + row.renderKey,
      content: [{ type: 'text', text: key + row.content[0].text }],
    })), false);
  }
}
function SwitchFixture() {
  const [key, select] = useState('a');
  const list = useChatSessionShell(key).messages;
  const scroll = useChatScrollViewport({ hasToken: true, showSessionLoading: false, conversationId: key,
    chatMessages: list, streaming: false, hasMore: false, loadingMore: false, loadMoreMessages: noop });
  window.selectSession = next => flushSync(() => {
    store().setFocusedConversationId(next);
    select(next);
  });
  return <div ref={scroll.scrollRef} id="viewport" onScroll={scroll.onScroll}
    style={{height:720,width:850,overflowY:'auto',overflowAnchor:'none'}}>
    <MessageList key={key} messages={list} scrollRef={scroll.scrollRef} conversationId={key}
      streaming={false} progress={null} reasoningLevel="on" registerListContentRef={scroll.registerListContentRef} />
  </div>;
}
function Fixture() {
  const fallback = useRef(null);
  const session = useChatSessionShell('bench');
  const list = selectDisplayMessages({ ...session, viewConversationId: 'bench', conversationId: 'bench' });
  const scroll = useChatScrollViewport({ hasToken: review, showSessionLoading: false, conversationId: 'bench',
    chatMessages: list, streaming: session.streaming, hasMore: false, loadingMore: false, loadMoreMessages: noop });
  const viewport = review ? scroll.scrollRef : fallback;
  const [active, setActive] = useState(9998);
  window.grow = n => flushSync(() => useChatSessionStore.getState().prependHistoryMessages(
    'bench', history.slice(-n, -list.length), n < history.length,
  ));
  window.selectTurn = n => flushSync(() => setActive(n));
  window.compact = () => {
    flushSync(() => store().compactHistoryAtBottom('bench'));
    const slice = store().sessions.bench;
    return { count: slice.messages.length, cursor: slice.beforeCursor };
  };
  window.jump = index => chatVirtualScroll(viewport.current)?.reveal(index);
  return <div style={{display:'flex',height:720}}>
    <ChatTimelinePanel items={items} labels={labels} activeMessageIndex={active} onSelectMessage={noop}
      openLabel="Open timeline" closeLabel="Close timeline" currentLabel="Current" />
    <div ref={viewport} id="viewport" onScroll={review ? scroll.onScroll : undefined} style={{width:850,overflowY:'auto',overflowAnchor:'none'}}>
      <MessageList messages={list} scrollRef={viewport} conversationId="bench" hasMoreHistory={list.length < history.length}
        streaming={session.streaming} progress={null} reasoningLevel="on" registerListContentRef={review ? scroll.registerListContentRef : noop} />
    </div>
    <ChatTimelineRail items={items} labels={labels} activeMessageIndex={active} onSelectMessage={noop} />
  </div>;
}
createRoot(document.getElementById('root')).render(<MemoryRouter><ExtensionProvider>{switching ? <SwitchFixture /> : <Fixture />}</ExtensionProvider></MemoryRouter>);
`);
  const outDir = join(directory, 'dist');
  const config = { configFile: resolve('web/vite.config.ts'), root: directory, logLevel: 'error' as const };
  await build({ ...config, build: { outDir, rollupOptions: { input: join(directory, 'index.html') } } });
  server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0, open: false } });
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const switching = process.argv.includes('--switch');
  for (const engine of ['chrome', 'electron']) {
    const main = join(directory, 'main.cjs');
    await writeFile(main, `
      const { app, BrowserWindow } = require('electron');
      app.setPath('userData', __dirname);
      app.whenReady().then(() => {
        global.win = new BrowserWindow({ width: 1440, height: 850, show: false, webPreferences: { backgroundThrottling: false } });
        global.win.loadURL('about:blank');
      });
    `);
    const electron = engine === 'electron' ? await _electron.launch({ args: [main] }) : undefined;
    const browser = !electron ? await chromium.launch({ channel: 'chrome' }) : undefined;
    try {
      const page = electron ? await electron.firstWindow() : await browser!.newPage({ viewport: { width: 1440, height: 850 } });
      const errors: string[] = [];
      page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
      await page.goto(url + (switching ? '?switch' : process.argv.includes('--review') ? (process.argv.includes('--varied') ? '?review&varied' : '?review') : ''));
      await page.waitForSelector('[data-chat-message-row]');
      await page.waitForTimeout(400);
      if (switching) {
        const result = await page.evaluate(async () => {
          const view = document.querySelector('#viewport')!;
          const commits: number[] = [];
          const tails: number[] = [];
          const tailFrames: number[] = [];
          const frames: number[] = [];
          let blankFrames = 0;
          for (let n = 0; n < 22; n++) {
            const key = n % 2 ? 'a' : 'b';
            await new Promise(requestAnimationFrame);
            const start = performance.now();
            (window as any).selectSession(key);
            void view.scrollHeight;
            if (n >= 2) commits.push(performance.now() - start);
            for (let i = 0; i < 30; i++) {
              await new Promise(requestAnimationFrame);
              const tail = view.querySelector('[data-message-render-key="' + key + 'row-999"]');
              if (tail?.textContent?.includes(key + '消息 999') && tail.checkVisibility({ visibilityProperty: true })
                && tail.getBoundingClientRect().top < view.getBoundingClientRect().bottom
                && view.scrollHeight - view.clientHeight - view.scrollTop <= 2) {
                if (n >= 2) {
                  tails.push(performance.now() - start);
                  tailFrames.push(i + 1);
                }
                break;
              }
            }
            await new Promise(requestAnimationFrame);
          }
          const startingTop = view.scrollTop;
          view.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }));
          let prior = await new Promise<number>(resolve => requestAnimationFrame(resolve));
          for (let n = 0; n < 120; n++) {
            view.scrollTop -= 120;
            const now = await new Promise<number>(resolve => requestAnimationFrame(resolve));
            frames.push(now - prior);
            prior = now;
            const rect = view.getBoundingClientRect();
            if (![...view.querySelectorAll('[data-chat-message-row]')].some(el => {
              const row = el.getBoundingClientRect();
              return row.bottom > rect.top && row.top < rect.bottom;
            })) blankFrames++;
          }
          return { commits, tails, tailFrames, frames, blankFrames, distance: startingTop - view.scrollTop };
        });
        const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
        console.log(engine, { switchCommitP95: p95(result.commits), tailVisibleP95: p95(result.tails),
          tailFramesP95: p95(result.tailFrames), frameP95: p95(result.frames), framesOver34: result.frames.filter(ms => ms > 34).length,
          blankFrames: result.blankFrames, distance: result.distance });
        assert.equal(result.tails.length, 20);
        assert.ok(p95(result.tailFrames) <= 3, 'Initial tail positioning took more than three frames');
        assert.equal(result.blankFrames, 0);
        assert.ok(result.distance > 10000);
        assert.deepEqual(errors, []);
        continue;
      }
      if (process.argv.includes('--review')) {
        const cdp = await page.context().newCDPSession(page);
        const heap = async () => {
          await cdp.send('HeapProfiler.collectGarbage');
          const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
          return (usedSize + backingStorageSize) / 1048576;
        };
        await page.evaluate(() => (window as any).jump(0));
        await page.locator('#chat-message-0').waitFor();
        await page.waitForTimeout(500);
        const initial = await heap();
        const { samples, durations, drift, completionDrift } = await page.evaluate(() => (window as any).review());
        await page.waitForTimeout(1200);
        const retainedMiB = await heap() - initial;
        const complete = await page.evaluate(() => (window as any).checkReview());
        const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
        console.log(engine, { retainedMiB, frameP95: p95(samples), burstP95: p95(durations),
          framesOver34: samples.filter((ms: number) => ms > 34).length, drift, completionDrift, complete });
        const start = Date.now();
        await page.evaluate(() => (window as any).jump(2051));
        await page.waitForFunction(() => document.querySelector('#chat-message-2051')?.textContent?.includes('字'.repeat(7770)));
        await page.waitForTimeout(300);
        console.log(engine, { tailMs: Date.now() - start - 300, tailMiB: await heap() - initial });
        await page.evaluate(() => (window as any).jump(1001));
        await page.locator('#chat-message-1001').getByText('历史编号1001', { exact: false }).first().waitFor();
        if (!process.argv.includes('--measure-only')) {
          assert.ok(complete && drift <= 2 && Math.abs(completionDrift) <= 2);
          if (!process.argv.includes('--varied')) assert.ok(retainedMiB < 12);
          assert.deepEqual(errors, []);
        }
        continue;
      }
      if (process.argv.includes('--stream')) {
        const cdp = await page.context().newCDPSession(page);
        const heap = async () => {
          await cdp.send('HeapProfiler.collectGarbage');
          return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
        };
        const initial = await heap();
        const retained = await page.evaluate(() => (window as any).cycle());
        const after = await heap();
        await page.evaluate(() => (window as any).grow(1000));
        await page.waitForTimeout(400);
        if (!process.argv.includes('--measure-only')) {
          await page.evaluate(() => (window as any).jump(999));
          await page.locator('#chat-message-999').waitFor();
          await page.waitForTimeout(350);
          const tail = page.locator('[data-message-render-key="row-999"]');
          const top = await tail.evaluate(row => row.getBoundingClientRect().top);
          const compacted = await page.evaluate(() => (window as any).compact());
          assert.deepEqual(compacted, { count: 50, cursor: '950' });
          await page.waitForTimeout(400);
          const drift = await tail.evaluate(row => row.getBoundingClientRect().top) - top;
          console.log(engine, { compacted, drift });
          assert.ok(Math.abs(drift) <= 2);
          await page.evaluate(() => (window as any).grow(1000));
          await page.waitForTimeout(400);
        }
        const samples = await page.evaluate(() => (window as any).stream()) as {
          intervals: number[]; paints: number[]; bursts: number[]; readMs: number; complete: boolean;
        };
        const percentile = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
        console.log(engine, { initial, after, deltaMiB: after - initial, retained,
          textUpdates: samples.paints.length, textUpdateP95: percentile(samples.paints),
          burstP95: percentile(samples.bursts), frameIntervalP95: percentile(samples.intervals),
          framesOver34: samples.intervals.filter(ms => ms > 34).length, readMs: samples.readMs, complete: samples.complete });
        assert.ok(samples.complete);
        await page.waitForFunction(() => document.querySelector('#viewport')?.textContent?.includes('Start ' + '字'.repeat(2880)), null, { timeout: 8000 });
        if (!process.argv.includes('--measure-only')) assert.ok(retained <= 450);
        assert.deepEqual(errors, []);
        continue;
      }
      if (!process.argv.includes('--measure-only')) {
        await page.locator('#chat-message-49').waitFor();
        await page.evaluate(() => (window as any).jump(0));
        await page.locator('#chat-message-0').waitFor();
        await page.waitForTimeout(250);
        // The first separator disappears on prepend. Measure the actual text, not its wrapper.
        const anchor = page.locator('[data-message-render-key="row-950"]').getByText('消息 950', { exact: true });
        const top = await anchor.evaluate(row => row.getBoundingClientRect().top);
        await page.evaluate(() => (window as any).grow(100));
        await page.waitForTimeout(300);
        const drift = await anchor.evaluate(row => row.getBoundingClientRect().top) - top;
        console.log(engine, { anchorDriftPx: drift });
        assert.ok(Math.abs(drift) <= 2);
        await page.reload();
        await page.locator('#chat-message-49').waitFor();
        await page.waitForTimeout(400);
      }
      const prepends: number[] = [];
      const highlights: number[] = [];
      for (let round = 0; round < 3; round++) {
        if (round) {
          await page.reload();
          await page.waitForSelector('[data-chat-message-row]');
          await page.waitForTimeout(400);
        }
        const samples = await page.evaluate(async () => {
          const fixture = window as any;
          const viewport = document.querySelector('#viewport')!;
          const times: number[] = [];
          for (let count = 100; count <= 1000; count += 50) {
            const start = performance.now();
            fixture.grow(count);
            void viewport.scrollHeight;
            times.push(performance.now() - start);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          }
          const updates: number[] = [];
          for (let i = 0; i < 50; i++) {
            const start = performance.now();
            fixture.selectTurn(2 * (i % 25));
            void viewport.scrollHeight;
            updates.push(performance.now() - start);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          }
          return { times, updates };
        });
        prepends.push(...samples.times);
        highlights.push(...samples.updates);
      }
      const p95 = (samples: number[]) => samples.sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1];
      const result = {
        rows: await page.locator('#viewport [data-chat-message-row]').count(),
        ticks: await page.locator('.chat-timeline-scroll button').count(),
        prependP95: p95(prepends),
        activeTurnP95: p95(highlights),
      };
      console.log(engine, result);
      if (!process.argv.includes('--measure-only')) {
        assert.ok(result.rows > 0 && result.rows < 80 && result.ticks > 20 && result.ticks < 150);
        await page.locator('.chat-timeline-scroll').evaluate(rail => { rail.scrollTop = rail.scrollHeight; });
        await page.getByRole('button', { name: 'Turn 5000: 问题 4999', exact: true }).waitFor();
        for (const index of [0, 500, 999]) {
          await page.evaluate(index => (window as any).jump(index), index);
          await page.locator('#chat-message-' + index).waitFor();
        }
        if (engine === 'chrome') {
          await page.setViewportSize({ width: 390, height: 844 });
          await page.getByRole('button', { name: 'Open timeline' }).click();
          const dialog = page.getByRole('dialog');
          await dialog.getByText('问题 0', { exact: true }).waitFor();
          assert.ok(await dialog.getByRole('button').count() < 80);
          await dialog.locator('[data-virtuoso-scroller]').evaluate(rail => { rail.scrollTop = rail.scrollHeight; });
          await dialog.getByText('问题 4999', { exact: true }).click();
          await dialog.waitFor({ state: 'hidden' });
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await electron?.close();
    }
  }
} finally {
  await server?.close();
  await rm(directory, { recursive: true, force: true });
}
