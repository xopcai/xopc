import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Browser, BrowserContext, Page } from 'playwright-core';

import { clickColdSession, createSwitchProfile } from './benchmark-chat-profile.mjs';

// A private stdio tool keeps a real call open across several frames and records its own timestamps in the temporary directory.
export async function installBenchmarkTool(root: string) {
  const file = join(root, 'benchmark-tool.mjs');
  await writeFile(
    file,
    `
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params}=JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if(method==='initialize') result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'benchmark',version:'1.0'}};
  if(method==='tools/list') result={tools:[{name:'sample',description:'Read a fresh benchmark verification code',inputSchema:{type:'object',properties:{}}}]};
  if(method==='tools/call' && params.name==='sample'){
    const start=Date.now();
    await delay(2500);
    await writeFile(new URL('tool-time.json',import.meta.url),JSON.stringify([start,Date.now()]));
    result={content:[{type:'text',text:'BMARK-'+randomUUID().slice(0,8)}]};
  }
  console.log(JSON.stringify({jsonrpc:'2.0',id,...(result ? {result}:{error:{code:-32601,message:'Unknown method'}})}));
}
`,
  );
  return { servers: { benchmark: { command: process.execPath, args: [file], exposure: 'direct' } } };
}

export function createLiveChatProbe(page: Page, key: string, root: string, rich = false) {
  const view = page.locator('[data-chat-conversation-id="' + key + '"]');
  const editor = page.locator('[role="textbox"][contenteditable="true"]:visible').last();

  let finished = false,
    code = '',
    resultText = '',
    status = '';
  const events: string[] = [];
  const deltas: number[] = [];
  let approval = false;
  const onFrame = ({ payload }: { payload: string | Buffer }) => {
    const message = JSON.parse(String(payload));
    if (message.kind !== 'realtime.event') return;
    const frame = message.payload;
    const type = frame.event;
    if (!type) return;
    const data = frame.data?.payload;

    if (type === 'clarify_request' && events.at(-1) === 'start mcp__benchmark__sample') approval = true;
    if (type === 'tool_start') {
      events.push('start ' + data?.toolName);
    }
    if (type === 'tool_end') {
      code ||= JSON.stringify(data)?.match(/BMARK-[a-f0-9]{8}/)?.[0] ?? '';
      events.push('end ' + data?.status);
    }
    if (type === 'assistant_delta' && code && data?.delta) {
      resultText += data.delta;
      deltas.push(Date.now());
    }
    if (type === 'run_end') {
      status = data?.status;
      finished = status !== 'suspended';
    }
  };
  page.on('websocket', (socket) => {
    if (socket.url().includes('/api/realtime/')) socket.on('framereceived', onFrame);
  });
  return async () => {
    const task = rich
      ? '用英文写一篇聊天界面性能优化指南，分 16 个独立的 Markdown 二级标题小节，每节 80 到 90 个英文单词。包含两个有表头的 Markdown 表格和两个 TypeScript 围栏代码块。最后一行逐字输出核对码。'
      : '先逐字输出核对码，然后用中文写 24 条不同的聊天界面设计建议，每条约 22 字，逐条编号。';
    await editor.fill(
      '请直接调用已注册的 mcp__benchmark__sample 工具一次（参数 {}），读取本次随机核对码。不要调用 tool_search。必须收到真实工具结果后才能继续。不要用其他工具。拿到后' + task,
    );
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/' + key + '/inputs') && r.request().method() === 'POST', {
        timeout: 12000,
      }),
      page.getByRole('button', { name: /^(Send|发送)$/ }).click({ timeout: 10000 }),
    ]);
    assert(response.ok(), 'Send HTTP ' + response.status());
    const bounds = await view.boundingBox();
    assert(bounds);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    const deadline = performance.now() + 90000;
    let last = 0;
    const wheels: number[] = [];
    const probe = await view.evaluateHandle((el) => {
      const frames: { time: number; duration: number; row: number | null; bottom: number }[] = [];
      const state = { frames, stopped: false };
      let last = 0;
      const { sample } = {
        sample(t: number) {
          if (state.stopped) return;
          const bounds = el.getBoundingClientRect();
          const row = [...el.querySelectorAll('[data-chat-message-row]')].find((r) => {
            const rect = r.getBoundingClientRect();
            return rect.bottom > bounds.top && rect.top < bounds.bottom;
          });
          const match = row?.textContent?.match(/Bench0Row(\d+)/);
          if (last)
            frames.push({
              time: performance.timeOrigin + t,
              duration: t - last,
              row: row ? (match ? Number(match[1]) : -1) : null,
              bottom: el.scrollHeight - el.scrollTop - el.clientHeight,
            });
          last = t;
          requestAnimationFrame(sample);
        },
      };
      requestAnimationFrame(sample);
      return state;
    });
    while (!finished && performance.now() < deadline) {
      if (approval && status === 'suspended') {
        approval = false;
        await page.getByRole('button', { name: 'Allow once', exact: true }).click({ timeout: 6000 });
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      }
      if (!approval && performance.now() - last >= 40 && wheels.length < 300) {
        await page.mouse.wheel(0, -235);
        wheels.push(Date.now());
        last = performance.now();
      }
      await delay(20);
    }
    await delay(350);
    const { frames, pages } = await probe.evaluate((state) => {
      state.stopped = true;
      return {
        frames: state.frames,
        pages: performance
          .getEntriesByType('resource')
          .filter((e) => e.name.includes('/history?') && e.name.includes('before='))
          .map((e) => performance.timeOrigin + e.startTime),
      };
    });
    await probe.dispose();
    console.log('live', {
      events,
      status,
      deltas: deltas.length,
      chars: resultText.length,
      headings: resultText.match(/^## /gm)?.length ?? 0,
      fences: Math.floor((resultText.match(/^```/gm)?.length ?? 0) / 2),
      codeMatched: Boolean(code && resultText.includes(code)),
      pages: pages.length,
    });
    assert(finished && status === 'success' && code && resultText.includes(code) && deltas.length > 1);
    const [start, end] = JSON.parse(await readFile(join(root, 'tool-time.json'), 'utf8'));
    for (const [phase, from, to] of [
      ['tool', start, end],
      ['stream', deltas[0], deltas.at(-1)],
    ] as const) {
      const within = (t: number) => t >= from && t <= to;
      const active = frames.filter((f) => within(f.time));
      const durations = active.map((f) => f.duration).sort((a, b) => a - b);
      const rows = active.map((f) => f.row).filter((n): n is number => n !== null && n >= 0);
      const inputs = wheels.filter(within).length;
      const blank = active.filter((f) => f.row === null).length;
      const up = rows.length ? rows[0]! - rows.at(-1)! : 0;
      console.log(phase, {
        durationMs: to - from,
        frames: active.length,
        inputs,
        up,
        pages: pages.filter(within).length,
        blank,
        p95: durations[Math.ceil(durations.length * 0.95) - 1]?.toFixed(1),
        max: durations.at(-1)?.toFixed(1),
        over34: durations.filter((x) => x > 34).length,
      });
      assert(active.length > 5 && inputs > 1 && up > 0, 'Missing upward scroll during ' + phase);
      assert.equal(blank, 0);
    }
    assert(
      pages.length > 0 && frames.at(-1)!.bottom > 200,
      'No pagination or lost reading position on completion',
    );
    await view.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await view.getByText(code, { exact: false }).first().waitFor({ timeout: 6000 });
    return code;
  };
}

/** Reopen the persisted real turn without sending any additional model requests. */
export async function profileLiveReopens(
  browser: Browser, base: string, cookies: Awaited<ReturnType<BrowserContext['storageState']>>['cookies'],
  primer: string, code: string, batches: string[][], pointerPairs: boolean,
) {
  for (const [i, targets] of batches.entries()) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 }, locale: 'en-US', storageState: { cookies, origins: [] },
    });
    try {
      const page = await context.newPage();
      const errors: Error[] = [];
      page.on('pageerror', error => errors.push(error));
      const profile = await createSwitchProfile(page);
      await page.addInitScript(() => {
        localStorage.setItem('xopc.language', 'en');
        localStorage.setItem('xopc.performance', '1');
        performance.setResourceTimingBufferSize(2000);
        window.addEventListener('pointermove', () => performance.mark('pointer-moved'), { once: true });
        window.addEventListener('pointerdown', () => performance.mark('down'), true);
      });
      await page.goto(base + '/#/chat/' + primer, { waitUntil: 'commit' });
      await page.locator('[data-chat-message-row]').filter({ hasText: 'Bench1Row599' }).first().waitFor({ timeout: 10000 });
      await delay(800);
      for (const name of ['Maybe later, keep using my current model', 'Skip for now']) {
        const btn = page.getByRole('button', { name, exact: true });
        if (await btn.isVisible()) await btn.click();
      }
      if (pointerPairs && i % 2) await page.mouse.move(700, 420);
      await delay(500);
      const timings = [];
      await profile.start();
      for (const key of targets) {
        const priorPointer = await page.evaluate(() => performance.getEntriesByName('pointer-moved').length);
        if (pointerPairs) assert.equal(priorPointer, i % 2, 'Unexpected pointer input during setup');
        await clickColdSession(page, key, code);
        await page.waitForFunction(n => performance.getEntriesByName('tail-layout').length > n, timings.length, { timeout: 10000 });
        const timing = await page.evaluate(key => {
          const down = performance.getEntriesByName('down').at(-1)!.startTime;
          const resource = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .find(entry => entry.name.includes(key + '/history?'))!;
          return {
            request: resource.startTime - down, api: resource.responseEnd - resource.startTime,
            visible: performance.getEntriesByName('tail-layout').at(-1)!.startTime - down,
          };
        }, key);
        assert(timing.request >= 0, 'History prefetched before pointer down');
        await delay(500);
        const persisted = await page.locator('[data-chat-conversation-id="' + key + '"]').evaluate((el, code) => ({
          initialHeadings: (performance.getEntriesByName('initial-headings').at(-1) as PerformanceMark).detail,
          headings: el.querySelectorAll('h2').length, tables: el.querySelectorAll('table').length,
          code: el.querySelectorAll('pre').length, drift: el.scrollHeight - el.scrollTop - el.clientHeight,
          matched: [...el.querySelectorAll('[data-chat-markdown]')].some(node => node.textContent?.includes(code)),
        }), code);
        console.log('persisted', JSON.stringify(persisted));
        assert(persisted.matched && Math.abs(persisted.drift) <= 3, 'Lost persisted tail');
        assert.deepEqual(errors, []);
        timings.push({ ...timing, priorPointer });
      }
      await profile.report(timings);
    } finally {
      await context.close();
    }
  }
}
