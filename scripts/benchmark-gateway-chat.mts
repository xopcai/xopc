/**
 * Run after pnpm run build:ci. Only synthetic sessions in an isolated Gateway.
 * pnpm exec tsx scripts/benchmark-gateway-chat.mts [--messages] [--latency] [--wheel] [--trace] [--profile] [--switch-only]
 * --case=standard|tools|markdown|mixed changes the end of each seeded transcript.
 * --sidebar=1000 [--projects] [--exhaust] measures startup and scroll with many recent sessions.
 * --pressure=8 runs eight CPU workers while measuring. Keep one CPU free.
 * --early-scroll moves up during the first Markdown frame and checks the reading position.
 * --early-scroll --banner also alternates a 41px shell banner after the initial scroll.
 * --inline-banner toggles 33px above the list to test tail following or --early-scroll.
 * --messages writes displayed extension messages instead of context records.
 * --profile collects Chrome rendering events and React commits across the cold switches.
 * --rounds=12 repeats --profile --switch-only with fresh Gateways, databases and browsers.
 * drawMs is the pointerdown-to-DrawFrame budget. The initial page and Playwright
 * visibility polls are reported separately and never enter that percentile.
 * --live uses a paid DeepSeek call and an isolated local MCP tool instead of synthetic writes.
 * --live --rich asks for a long Markdown answer including tables and code.
 * --pointer-pairs alternates untouched contexts and a neutral pointer move over the primer.
 * --live --forks=16 measures first visits to distinct Gateway forks of one real answer in the same tab.
 * --live --reopen=4 also profiles four new browser contexts opening that completed result.
 * --latency adds 40ms in Chrome only. --wheel also drives native wheel input.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Browser } from 'playwright-core';

import { measureSidebar, prepareSidebarProbe } from './benchmark-chat-sidebar.mjs';
import { applyPressure, benchmarkTail, markdownAnswer, withMarkdown, withTools } from './benchmark-chat-workloads.mjs';
import { clickColdSession, createSwitchProfile } from './benchmark-chat-profile.mjs';
import { createLiveChatProbe, installBenchmarkTool, profileLiveReopens } from './benchmark-chat-live.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
const live = process.argv.includes('--live');
const rich = process.argv.includes('--rich');
assert(!rich || live, '--rich requires --live');
if (live) assert(process.env.DEEPSEEK_API_KEY, 'Set DEEPSEEK_API_KEY to run the paid live benchmark');
const stats = (ms: number[]) => {
  assert(ms.length > 0);
  const values = [...ms].sort((a, b) => a - b);
  const rank = (p: number) => +values[Math.ceil(values.length * p) - 1].toFixed(2);
  return { n: values.length, median: rank(0.5), p95: rank(0.95), max: rank(1) };
};
const forks = Number(process.argv.find(arg => arg.startsWith('--forks='))?.slice(8) ?? 0);
const pointerPairs = process.argv.includes('--pointer-pairs');
const reopens = Number(process.argv.find(arg => arg.startsWith('--reopen='))?.slice(9) ?? 0);
assert(Number.isInteger(forks) && forks >= 0 && forks <= 16 && (!forks || live),
  'Use --live --forks=1..16');
assert(!pointerPairs || (reopens > 0 && reopens % 2 === 0), '--pointer-pairs requires an even --reopen count');
assert(Number.isInteger(reopens) && reopens >= 0 && reopens <= 20 && (!reopens || live), 'Expected --live --reopen=0..20');
const earlyScroll = process.argv.includes('--early-scroll');
const banner = process.argv.includes('--banner');
const inlineBanner = process.argv.includes('--inline-banner');
assert(!inlineBanner || (withMarkdown && !banner && !process.argv.includes('--profile')),
  'Use --inline-banner with Markdown and without --banner or --profile');
assert(!banner || earlyScroll, '--banner requires --early-scroll');
assert(!earlyScroll || (withMarkdown && !process.argv.includes('--profile')), 'Use --early-scroll with Markdown and without profiling');
const rounds = process.argv.find((arg) => arg.startsWith('--rounds='));
const sidebarArg = process.argv.find(arg => arg.startsWith('--sidebar='));
const sidebarCount = Number(sidebarArg?.slice('--sidebar='.length) ?? 0);
if (sidebarArg) {
  assert(!live && !rounds && !earlyScroll && !process.argv.includes('--profile'), 'Run --sidebar separately from chat profiles');
  assert(sidebarCount >= 50 && sidebarCount <= 10000 && Number.isInteger(sidebarCount), 'Use --sidebar=50..10000');
}
if (rounds) {
  assert(!live, 'Repeated profiling is for synthetic sessions only');
  const count = Number(rounds.slice('--rounds='.length));
  assert(Number.isSafeInteger(count) && count > 0, 'Expected a positive number of rounds');
  const samples: Record<string, number>[] = [];
  for (let round = 1; round <= count; round++) {
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', process.argv[1]!, '--profile', '--switch-only',
      ...process.argv.slice(2).filter((arg) => !arg.startsWith('--rounds=')),
    ], { encoding: 'utf8' });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Cold switch round ' + round + ' failed');
    const profile = result.stdout.match(/^profile (.+)$/m);
    assert(profile, 'Missing cold switch profile');
    samples.push(...JSON.parse(profile[1]!));
  }
  const summary = Object.fromEntries(Object.keys(samples[0]!).map((name) => {
    const values = samples.map((row) => row[name]!).filter(value => name !== 'previousDrawMs' || value != null);
    assert(values.every(Number.isFinite), 'Incomplete samples for ' + name);
    return [name, stats(values)];
  }));
  console.table(summary);
  console.log('coverage', {
    switches: samples.length,
    anchoredOnFirstLayout: samples.filter((row) => row.anchoredAtFirstLayout === 1).length,
    drawnUnder50ms: samples.filter((row) => row.drawMs! < 50).length,
  });
  console.log('summary', JSON.stringify(summary));
  process.exit(0);
}

// Seed with the same schema and catalog implementation as the running build.
// A parallel source edit must not silently change later rounds' databases.
const fromBuild = (name: string) => import(new URL('../dist/src/' + name + '.js', import.meta.url).href);
const { seedTestAgentCatalog } = await fromBuild('agent-catalog/test-support') as typeof import('../src/agent-catalog/test-support.js');
const { AgentDefaultsSchema } = await fromBuild('agent-config/schema') as typeof import('../src/agent-config/schema.js');
const { ConfigSchema } = await fromBuild('config/schema') as typeof import('../src/config/schema.js');
const {
  closeXopcDatabase,
  ensureSessionRecord,
  openXopcDatabase,
  patchSessionMetadata,
  replaceTranscriptRows,
} = await fromBuild('storage/sqlite/index') as typeof import('../src/storage/sqlite/index.js');

const root = await mkdtemp(join(tmpdir(), 'xopc-gateway-chat-'));
const workspace = join(root, 'workspace');
const token = randomUUID();
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const address = socket.address();
assert(address && typeof address !== 'string');
const port = address.port;
socket.close();
const base = 'http://127.0.0.1:' + port;
const headers = { Authorization: 'Bearer ' + token, Origin: base, 'Content-Type': 'application/json' };
const count = sidebarCount ? 2 : live ? 600 : 10000;
const keys = Array.from({ length: sidebarCount || (live ? 1 : 9) }, () => randomUUID());
const pressure: import('node:worker_threads').Worker[] = [];
let browser: Browser | undefined;
let gateway: ReturnType<typeof spawn> | undefined;
let logs = '';
const trace = process.argv.includes('--trace');
const latency = process.argv.includes('--latency') ? 40 : 0;
const writeMessages = process.argv.includes('--messages');
try {
  assert(!live || (!withTools && !withMarkdown), 'Use --case only with synthetic switches');
  await mkdir(workspace);
  Object.assign(process.env, {
    XOPC_STATE_DIR: root,
    XOPC_CONFIG: join(root, 'xopc.json'),
    XOPC_CONFIG_PATH: join(root, 'xopc.json'),
    XOPC_WORKSPACE: workspace,
    XOPC_CREDENTIALS_DIR: join(root, 'credentials'),
    PI_CODING_AGENT_DIR: join(root, 'pi'),
    XOPC_LOG_LEVEL: 'warn',
  });
  await writeFile(
    join(root, 'xopc.json'),
    JSON.stringify(
      ConfigSchema.parse({
        ...(live ? { mcp: await installBenchmarkTool(root) } : {}),
        gateway: { port, auth: { mode: 'token', token } },
      }),
    ),
  );
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const route = { primary: live ? 'deepseek/deepseek-flash' : 'openai/gpt-4o', fallbacks: [] };
  seedTestAgentCatalog({
    defaults: AgentDefaultsSchema.parse({
      ...(live
        ? { tools: { mcp__benchmark__sample: { mode: 'allow' } }, runtime: { thinkingLevel: 'off', maxTurns: 4 } }
        : {}),
      models: {
        chat: route,
        background: route,
        intents: Object.fromEntries(
          ['fast', 'reasoning', 'coding', 'review', 'vision', 'understanding'].map((k) => [k, route]),
        ),
      },
    }),
    agents: [
      {
        id: 'main',
        enabled: true,
        workspace,
        ...(live ? { toolAllowlist: ['mcp__benchmark__sample'] } : {}),
        profile: { name: 'Main' },
      },
    ],
  });
  const start = Date.now() - count * 1000;
  const primer = reopens || forks ? randomUUID() : undefined;
  let projectId: string | undefined;
  if (sidebarCount && process.argv.includes('--projects')) {
    const { ProjectStore } = await fromBuild('projects/project-store') as typeof import('../src/projects/project-store.js');
    projectId = new ProjectStore().create({ name: 'Sidebar benchmark' }).id;
  }
  const seeds = (primer ? [...keys, primer] : keys).entries();
  // Keep the initial chat in the newest sidebar page.
  for (const [n, key] of sidebarCount ? [...seeds].reverse() : seeds) {
    ensureSessionRecord(key, workspace, { agentId: 'main', sourceChannel: 'webchat', sourceChatId: key, projectId });
    replaceTranscriptRows(
      key,
      Array.from({ length: count }, (_, i) => {
        const timestamp = start + i * 1000;
        const tool = !live && benchmarkTail(i, count - 1, timestamp);
        if (tool) return tool;
        const text = !live && withMarkdown && i === count - 1 ? markdownAnswer('Bench' + n + 'Row' + i) :
          'Bench' +
          n +
          'Row' +
          i +
          (i % 2
            ? '\n\n**进度**\n\n' + '这是一段较长的消息，用于验证连续翻页时的实际性能。'.repeat(live ? 1 : 13)
            : ' 问题');
        if (live && i % 2)
          return {
            role: 'assistant' as const,
            timestamp,
            content: [{ type: 'text' as const, text }],
            api: 'openai-completions' as const,
            provider: 'deepseek',
            model: 'deepseek-flash',
            stopReason: 'stop' as const,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          };
        return { role: i % 2 ? ('assistant' as const) : ('user' as const), timestamp, content: text };
      }),
    );
    patchSessionMetadata(key, { name: 'Benchmark ' + n });
  }
  closeXopcDatabase();
  const started = performance.now();
  gateway = spawn(
    process.execPath,
    ['dist/src/cli/bin.js', 'gateway', '--port', String(port), '--no-hot-reload'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: root } },
  );
  for (const pipe of [gateway.stdout, gateway.stderr])
    pipe!.on('data', (chunk) => {
      logs = (logs + chunk).slice(-5000);
    });
  let ready = false;
  for (let i = 0; i < 300; i++) {
    assert.equal(gateway.exitCode, null);
    if (
      await fetch(base + '/health', { signal: AbortSignal.timeout(1000) }).then(
        (r) => r.ok,
        () => false,
      )
    ) {
      ready = true;
      break;
    }
    await delay(100);
  }
  assert(ready, 'Gateway startup timed out');
  console.log('healthMs', Math.round(performance.now() - started));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  const auth = await context.request.post(base + '/api/browser-session', {
    headers: { ...headers, 'Sec-Fetch-Site': 'same-origin' },
  });
  assert(auth.ok(), 'Auth HTTP ' + auth.status());
  const page = await context.newPage();
  const runLive = live ? createLiveChatProbe(page, keys[0]!, root, rich) : undefined;
  const profile = !live && process.argv.includes('--profile') ? await createSwitchProfile(page) : undefined;
  const errors: string[] = [];
  if (latency) {
    const devtools = await context.newCDPSession(page);
    await devtools.send('Network.enable');
    await devtools.send('Network.emulateNetworkConditions', {
      offline: false,
      latency,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }
  let realtime = false;
  page.on('websocket', (socket) => {
    if (socket.url().includes('/api/realtime/'))
      socket.on('framereceived', () => {
        realtime = true;
      });
  });
  page.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  if (trace)
    page.on('response', (r) => {
      if (r.url().includes('/api/')) console.log(r.status(), r.url().split('/api/')[1].split('?')[0]);
    });
  await page.addInitScript(() => {
    localStorage.setItem('xopc.language', 'en');
    localStorage.setItem('xopc.performance', '1');
    performance.setResourceTimingBufferSize(5000);
    window.addEventListener('pointerdown', () => performance.mark('down'), true);
    window.addEventListener('session-updated', () => performance.mark('session-updated'));
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-chat-scroll-viewport]')) {
        performance.mark('viewport');
        observer.disconnect();
      }
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  const timings: { visible: number; api: number; request: number }[] = [];
  if (sidebarCount) await prepareSidebarProbe(page);
  await applyPressure(pressure);
  for (const [n, key] of (sidebarCount ? keys.slice(0, 1) : keys).entries()) {
    if (n === 1) await profile?.start();
    if (!n) await page.goto(base + '/#/chat/' + key, { waitUntil: 'commit' });
    else {
      await clickColdSession(page, key, 'Bench' + n + 'Row' + (count - 1), withMarkdown);
      // A moving sidebar can put an unvisited link under the pointer long
      // enough to trigger its hover prefetch. Leave immediately after release.
      await page.mouse.move(700, 420);
    }
    try {
      const handle = await page.waitForFunction(
        ({ key, n, count, earlyScroll }) => {
          const el = document.querySelector('[data-chat-conversation-id="' + key + '"]');
          if (!el || el.scrollHeight - el.scrollTop - el.clientHeight > 3) return;
          const tail = [...el.querySelectorAll('[data-chat-message-row]')].find((row) =>
            row.textContent?.includes('Bench' + n + 'Row' + (count - 1)),
          );
          if (
            !tail ||
            !tail.checkVisibility({ visibilityProperty: true }) ||
            tail.getBoundingClientRect().top >= el.getBoundingClientRect().bottom
          )
            return;
          const down = n ? performance.getEntriesByName('down').at(-1)!.startTime : 0;
          const end = performance.now();
          const history = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).find((r) =>
            r.name.includes(key + '/history?'),
          );
          if (!history) return;
          if (earlyScroll && n) {
            const marker = [...tail.querySelectorAll('strong')]
              .find(node => node.textContent === 'Bench' + n + 'Row' + (count - 1));
            const pending = tail.querySelectorAll('h2').length < 24;
            el.dispatchEvent(new WheelEvent('wheel', { deltaY: -160 }));
            el.scrollTop -= 160;
            performance.mark('reading-' + n, {
              detail: { pending, top: marker?.getBoundingClientRect().top, distance: el.scrollHeight - el.scrollTop - el.clientHeight },
            });
          }
          return {
            visible: end - down,
            tailDom: n ? (performance.getEntriesByName('tail').at(-1)?.startTime ?? end) - down : undefined,
            request: history.startTime - down,
            api: history.responseEnd - history.startTime,
            render: end - history.responseEnd,
          };
        },
        { key, n, count, earlyScroll },
        { timeout: 10000 },
      );
      const timing = await handle.jsonValue();
      if (!n || trace) console.log(n ? 'switch ' + n : 'first', timing);
      if (n) {
        assert(timing.request >= 0, 'Session ' + n + ' history started ' + timing.request + ' ms relative to pointer down');
        timings.push(timing);
      }
    } catch (e) {
      console.log(page.url(), (await page.locator('body').innerText()).slice(0, 900));
      throw e;
    }
    if (!n) {
      if (trace)
        console.log(
          'startup',
          await page.evaluate(() => {
            const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
            const assets = entries.filter((r) => r.name.includes('/assets/'));
            return {
              viewport: performance.getEntriesByName('viewport')[0]?.startTime,
              assets: assets.length,
              latest: assets
                .sort((a, b) => b.responseEnd - a.responseEnd)
                .slice(0, 6)
                .map((r) => [r.name.split('/').at(-1), Math.round(r.startTime), Math.round(r.responseEnd)]),
              requests: entries
                .filter((r) => r.name.includes('/api/'))
                .slice(0, 9)
                .map((r) => [
                  r.name.split('/').at(-1)?.split('?')[0],
                  Math.round(r.startTime),
                  Math.round(r.responseEnd),
                ]),
            };
          }),
        );
      if (trace)
        console.log(
          'waterfall',
          await page.evaluate(() =>
            (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
              .filter((r) => /browser-session|chat-page|en-bundle|index-.*js|history\?/.test(r.name))
              .map((r) => [
                r.name.split('/').at(-1)?.slice(0, 48),
                Math.round(r.startTime),
                Math.round(r.responseEnd),
                r.transferSize,
              ])
              .slice(0, 70),
          ),
        );
      await delay(800);
      for (const name of ['Maybe later, keep using my current model', 'Skip for now']) {
        const btn = page.getByRole('button', { name, exact: true });
        if (await btn.isVisible()) await btn.click();
      }
      if (trace) console.log((await page.locator('body').innerText()).slice(0, 800));
    }
    if (n && inlineBanner) {
      await delay(240);
      const delta = await page.locator('[data-chat-viewport-banners]').first().evaluate((banners, show) => {
        const before = banners.getBoundingClientRect().height;
        if (show) {
          const status = document.createElement('div');
          status.dataset.benchmarkStatus = '';
          status.style.height = '33px';
          banners.append(status);
        } else banners.querySelector('[data-benchmark-status]')?.remove();
        return banners.getBoundingClientRect().height - before;
      }, Boolean(n % 2));
      assert.equal(delta, n % 2 ? 33 : -33, 'Inline status did not shift the list');
      await delay(260);
    } else if (n && banner) {
      await delay(240);
      const delta = await page.locator('[data-app-top-chrome]').first().evaluate((chrome, show) => {
        const view = document.querySelector('[data-chat-scroll-viewport]')!;
        const before = view.getBoundingClientRect().top;
        (chrome as HTMLElement).style.paddingTop = show ? '41px' : '';
        return view.getBoundingClientRect().top - before;
      }, Boolean(n % 2));
      assert.equal(delta, n % 2 ? 41 : -41, 'Banner did not resize the chat viewport');
      await delay(260);
    } else await delay(500);
    if (withTools || withMarkdown) {
      const shape = await page.locator('[data-chat-conversation-id="' + key + '"]').evaluate(el => ({
        headings: el.querySelectorAll('h2').length, tables: el.querySelectorAll('table').length,
        logs: el.querySelectorAll('[data-assistant-process-toggle], [data-assistant-work-log]').length,
        drift: el.scrollHeight - el.scrollTop - el.clientHeight,
      }));
      if (!n) console.log('shape', shape);
      if (n && earlyScroll) {
        const reading = await page.evaluate(({ n, count }) => {
          const { detail } = performance.getEntriesByName('reading-' + n)[0] as PerformanceMark;
          const marker = [...document.querySelectorAll('[data-chat-message-row] strong')]
            .find(node => node.textContent === 'Bench' + n + 'Row' + (count - 1));
          return { ...detail, shift: (marker?.getBoundingClientRect().top ?? Infinity) - detail.top };
        }, { n, count });
        console.log('reading', JSON.stringify(reading));
        assert(reading.distance >= 150 && Math.abs(reading.shift) <= 2, 'Markdown prepend shifted the reading position');
      } else assert(shape.drift <= 3, 'Tail drifted after measurement');
      if (withMarkdown) assert(shape.headings >= 24 && shape.tables >= 8, 'Incomplete Markdown');
      if (withTools) {
        assert(shape.logs, 'Missing tool activity');
        if (!n) {
          const history = await page.evaluate(() => performance.getEntriesByType('resource')
            .find(entry => entry.name.includes('/history?'))?.name);
          assert(history && history.startsWith(base + '/api/sessions/' + key + '/history?'));
          const wire = await (await context.request.get(history)).json();
          const tools = wire.session.messages.flatMap((message: { toolCalls?: unknown[] }) => message.toolCalls ?? []);
          console.log('toolCount', tools.length);
          assert.equal(tools.length, 20);
          const viewport = page.locator('[data-chat-conversation-id="' + key + '"]');
          const toggle = viewport.locator('[data-assistant-process-toggle]').last();
          await toggle.evaluate(btn => (btn as HTMLButtonElement).click());
          await viewport.locator('[data-assistant-work-log]').first().waitFor({ state: 'attached', timeout: 3000 });
          await toggle.evaluate(btn => (btn as HTMLButtonElement).click());
        }
      }
    }
    if (trace && n === 1)
      console.log('metrics', await page.evaluate(() => (window as any).__xopcJourneyMetrics?.().slice(-14)));
  }
  await profile?.report(timings);
  if (!live && !sidebarCount)
    console.log('switch', stats(timings.map((t) => t.visible)), 'history', stats(timings.map((t) => t.api)));
  if (sidebarCount) await measureSidebar(page, sidebarCount);
  else if (runLive) {
    const code = await runLive();
    if (primer) {
      const cookies = (await context.storageState()).cookies;
      await page.close();
      if (reopens) {
        await profileLiveReopens(browser, base, cookies, primer, code,
          Array.from({ length: reopens }, () => [keys[0]!]), pointerPairs);
      }
      const targets: string[] = [];
      for (let i = 0; i < forks; i++) {
        const targetKey = randomUUID();
        const response = await context.request.post(base + '/api/sessions/' + keys[0] + '/fork', {
          headers, data: { targetKey },
        });
        assert(response.ok(), 'Fork HTTP ' + response.status());
        const fork = await response.json();
        assert(fork.conversationId === targetKey && fork.rowCount > count, 'Missing persisted turn in fork');
        targets.push(targetKey);
      }
      if (forks) await profileLiveReopens(browser, base, cookies, primer, code, [targets], false);
    }
  } else if (!process.argv.includes('--switch-only')) {
    const key = keys.at(-1)!;
    const view = page.locator('[data-chat-conversation-id="' + key + '"]');
    const bounds = await view.boundingBox();
    assert(bounds);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    for (const [phase, writerKey] of [
      ['same', key],
      ['other', keys[0]],
      ['idle', ''],
      ['wheel', key],
    ] as const) {
      if (phase === 'wheel' && !process.argv.includes('--wheel')) continue;
      await page.evaluate(() => performance.clearMarks('session-updated'));
      let stopped = false;
      const writes: number[] = [];
      let refreshRequests = 0;
      const track = (request: import('playwright-core').Request) => {
        const path = new URL(request.url()).pathname;
        if (
          path === '/api/sessions' ||
          path === '/api/sidebar/chat-list' ||
          path.endsWith('/next-turn-suggestion') ||
          /-generation\/sessions\/[^/]+\/jobs$/.test(path)
        )
          refreshRequests++;
      };
      page.on('request', track);
      const write = async () => {
        while (!stopped && writerKey) {
          const start = performance.now();
          const response = await fetch(
            base + '/api/sessions/' + writerKey + '/transcript/' + (writeMessages ? 'custom-message' : 'context'),
            {
              method: 'POST',
              headers,
              body: JSON.stringify(
                writeMessages
                  ? { customType: 'benchmark', display: true, content: 'Visible update ' + writes.length }
                  : { id: randomUUID(), text: 'Background update ' + writes.length },
              ),
            },
          );
          await response.text();
          assert(response.ok, 'Write HTTP ' + response.status);
          writes.push(performance.now() - start);
          await delay(Math.max(0, 50 - (performance.now() - start)));
        }
      };
      let writeFailure: unknown;
      const writing = write().catch((error) => {
        writeFailure = error;
      });
      try {
        await delay(100);
        if (phase === 'wheel') {
          await view.evaluate((el) => {
            el.scrollTop = 1800;
          });
          await delay(150);
          const samples = view.evaluate(async (el) => {
            const frames: number[] = [];
            let blank = 0;
            const start = performance.now();
            let last = 0;
            while (performance.now() - start < 1400) {
              const time = await new Promise<number>(requestAnimationFrame);
              if (last) frames.push(time - last);
              last = time;
              const rect = el.getBoundingClientRect();
              const visible = [...el.querySelectorAll('[data-chat-message-row]')].some((row) => {
                const bounds = row.getBoundingClientRect();
                return bounds.bottom > rect.top && bounds.top < rect.bottom;
              });
              if (!visible) blank++;
            }
            const pages = performance
              .getEntriesByType('resource')
              .filter(
                (r) => r.startTime >= start && r.name.includes('/history?') && r.name.includes('before='),
              ).length;
            return { frames, pages, blank };
          });
          for (let i = 0; i < 36; i++) await page.mouse.wheel(0, -160);
          const { frames, pages, blank } = await samples;
          console.log('wheel', {
            writes: writes.length,
            pages,
            blank,
            frame: stats(frames),
            over34: frames.filter((ms) => ms > 34).length,
          });
          assert(pages > 0, 'Wheel did not trigger pagination');
          assert.equal(blank, 0);
          continue;
        }
        const result = await view.evaluate(async (el) => {
          const start = performance.now();
          const frames: number[] = [],
            loads: number[] = [],
            drifts: number[] = [];
          let last = 0,
            blank = 0;
          const { frame } = {
            async frame() {
              const now = await new Promise<number>(requestAnimationFrame);
              if (last) frames.push(now - last);
              last = now;
              if (now - start > 15000)
                throw Error(
                  'Pagination stalled ' +
                    JSON.stringify({ loads, top: el.scrollTop, content: el.textContent?.slice(0, 80) }),
                );
              const rect = el.getBoundingClientRect();
              const row = [...el.querySelectorAll<HTMLElement>('[data-chat-message-row]')].find((r) => {
                const b = r.getBoundingClientRect();
                return b.bottom > rect.top && b.top < rect.bottom;
              });
              if (!row) blank++;
              return row;
            },
          };
          el.dispatchEvent(new WheelEvent('wheel', { deltaY: -200 }));
          for (let i = 0; i < 12; i++) {
            for (let j = 0; j < 4; j++) {
              el.scrollTop = Math.max(800, el.scrollTop - (el.scrollTop - 800) / (4 - j));
              await frame();
            }
            for (let j = 0; j < 5; j++) await frame();
            // Capture the future reading line in the overscan before crossing the threshold.
            // Sampling only after an extra frame would miss a single-frame prepend.
            const target = 320;
            const delta = el.scrollTop - target;
            const line = el.getBoundingClientRect().top - delta;
            const first = [...el.querySelectorAll<HTMLElement>('[data-chat-message-row]')].find(
              (r) => r.getBoundingClientRect().bottom > line,
            );
            if (!first) throw Error('Missing anchor');
            const anchor = first.dataset.messageRenderKey;
            const index = Number(first.dataset.chatMessageIndex);
            const y = first.getBoundingClientRect().top + delta;
            const t = performance.now();
            el.scrollTop = target;
            let current: HTMLElement | undefined;
            do {
              await frame();
              current = [...el.querySelectorAll<HTMLElement>('[data-chat-message-row]')].find(
                (r) => r.dataset.messageRenderKey === anchor,
              );
            } while (!current || Number(current.dataset.chatMessageIndex) <= index);
            loads.push(performance.now() - t);
            for (let j = 0; j < 6; j++) await frame();
            const after = [...el.querySelectorAll<HTMLElement>('[data-chat-message-row]')].find(
              (r) => r.dataset.messageRenderKey === anchor,
            );
            drifts.push(after ? Math.abs(after.getBoundingClientRect().top - y) : 9999);
          }
          const api = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .filter((r) => r.startTime >= start && r.name.includes('/history?') && r.name.includes('before='))
            .map((r) => r.responseEnd - r.startTime);
          return { loads, api, drifts, blank, frames };
        });
        stopped = true;
        await writing;
        // Include trailing revalidations and keep them out of the next sample.
        if (writerKey) await delay(600);
        const notifications = await page.evaluate(() => performance.getEntriesByName('session-updated').length);
        if (writeMessages && writerKey) {
          assert(notifications >= 12, 'Missing realtime session notifications during writes');
          assert(refreshRequests < writes.length * (writerKey === key ? 3 : 1), 'Excessive background refreshes');
        }
        console.log(phase, {
          writes: writes.length,
          notifications,
          refreshRequests,
          api: stats(result.api),
          load: stats(result.loads),
          drift: stats(result.drifts),
          blank: result.blank,
          frame: stats(result.frames),
          over34: result.frames.filter((ms) => ms > 34).length,
        });
        assert.equal(result.api.length, 12);
        assert.equal(result.blank, 0);
        assert.ok(Math.max(...result.drifts) <= 2, 'History moved by more than two pixels');
        if (writerKey) assert(writes.length >= 12);
      } finally {
        page.off('request', track);
        stopped = true;
        await writing;
        if (writeFailure) throw writeFailure;
      }
    }
  }
  assert(pressure.every(worker => worker.threadId !== -1), 'CPU pressure expired before measurement finished');
  assert(realtime, 'No Gateway realtime frames received');
  assert.deepEqual(errors, []);
} catch (error) {
  if (!live) console.error(logs.replaceAll(token, '[redacted]').replace(/Token:.*/g, '[redacted]'));
  throw error;
} finally {
  await Promise.all(pressure.map(worker => worker.terminate()));
  await browser?.close();
  if (gateway && gateway.exitCode === null && !gateway.signalCode) {
    const done = once(gateway, 'exit');
    gateway.kill('SIGTERM');
    const timer = setTimeout(() => gateway?.kill('SIGKILL'), 5000);
    await done;
    clearTimeout(timer);
  }
  await rm(root, { recursive: true, force: true });
}
