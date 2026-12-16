import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

type TraceEntry = { name: string; ts: number; dur?: number; tid: number; pid: number };

// Only enabled on isolated benchmark pages. Keep timeline payloads out of reports.
export async function createSwitchProfile(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const entries: TraceEntry[] = [];
  const names = new Set([
    'down',
    'tail',
    'tail-layout',
    'markdown-complete',
    'react-commit',
    'history-identity',
    'Paint',
    'Layout',
    'UpdateLayoutTree',
    'Commit',
    'ActivateLayerTree',
    'DrawFrame',
  ]);
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const { name, ts, dur, tid, pid } of value)
      if (names.has(name)) entries.push({ name, ts, dur, tid, pid });
  });
  await page.addInitScript(() => {
    Object.assign(window, {
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        supportsFiber: true,
        inject() {
          return 1;
        },
        onCommitFiberUnmount() {},
        onCommitFiberRoot() {
          performance.mark('react-commit');
        },
      },
    });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'identities') performance.mark('history-identity');
      return put.apply(this, args);
    };
  });
  return {
    start: () =>
      cdp.send('Tracing.start', {
        categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.frame',
        transferMode: 'ReportEvents',
      }),
    async report(timings: { visible: number; api: number; request: number }[]) {
      const complete = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()));
      await cdp.send('Tracing.end');
      await complete;
      await cdp.detach();
      entries.sort((a, b) => a.ts - b.ts);
      const clicks = entries.filter((e) => e.name === 'down');
      assert.equal(clicks.length, timings.length);
      const rows = clicks.map((click, i) => {
        const events = entries.filter(
          (e) => e.ts >= click.ts && e.ts < (clicks[i + 1]?.ts ?? Infinity) && e.pid === click.pid,
        );
        const main = events.filter((e) => e.tid === click.tid);
        const tail = main.find((e) => e.name === 'tail');
        assert(tail, 'Missing target DOM');
        const laidOut = main.find((e) => e.name === 'tail-layout');
        // Never count a frame showing a partially scrolled or hidden target.
        const visibleAt = laidOut?.ts ?? click.ts + timings[i]!.visible * 1000;
        const paint = main.find((e) => e.name === 'Paint' && e.ts >= visibleAt);
        assert(paint, 'Missing paint after DOM update');
        const commit = events.find((e) => e.name === 'Commit' && e.ts >= paint.ts);
        // The compositor can draw the previous tree while new tiles are rasterizing.
        assert(commit, 'Missing compositor commit after paint');
        const activation = events.find((e) => e.name === 'ActivateLayerTree' && e.ts >= commit.ts);
        assert(activation, 'Missing compositor activation after commit');
        const draw = events.find((e) => e.name === 'DrawFrame' && e.ts >= activation.ts);
        assert(draw, 'Missing compositor frame after activation');
        const at = (e?: TraceEntry) => (e ? +((e.ts - click.ts) / 1000).toFixed(2) : undefined);
        const beforeTail = main.filter((e) => e.ts <= tail.ts);
        const commits = beforeTail.filter((e) => e.name === 'react-commit');
        assert(commits.length, 'Missing React commit for switch');
        const responseMs = timings[i]!.request + timings[i]!.api;
        const layout = main
          .filter((e) => e.ts <= paint.ts && (e.name === 'Layout' || e.name === 'UpdateLayoutTree'))
          .reduce((sum, e) => sum + (e.dur ?? 0), 0);
        return {
          fullDomMs: at(main.find(e => e.name === 'markdown-complete') ?? tail),
          requestMs: +timings[i]!.request.toFixed(2),
          responseMs: +responseMs.toFixed(2),
          visibleMs: at(laidOut) ?? +timings[i]!.visible.toFixed(2),
          anchoredAtFirstLayout: Number(Boolean(laidOut)),
          identityMs: at(beforeTail.find((e) => e.name === 'history-identity')),
          commits: commits.length,
          firstCommitMs: at(commits[0]),
          tailMs: at(tail),
          responseToTailMs: +(at(tail)! - responseMs).toFixed(2),
          firstCommitToTailMs: +((tail.ts - commits[0]!.ts) / 1000).toFixed(2),
          layouts: main.filter((e) => e.ts <= paint.ts && e.name === 'Layout').length,
          layoutMs: +(layout / 1000).toFixed(2),
          paintMs: at(paint),
          activationMs: at(activation),
          paintToActivationMs: +((activation.ts - paint.ts) / 1000).toFixed(2),
          activationToDrawMs: +((draw.ts - activation.ts) / 1000).toFixed(2),
          compositionMs: +((draw.ts - paint.ts) / 1000).toFixed(2),
          afterResponseMs: +(at(draw)! - responseMs).toFixed(2),
          drawMs: at(draw),
        };
      });
      console.table(rows);
      console.log('profile', JSON.stringify(rows));
    },
  };
}

export async function clickColdSession(page: Page, key: string, marker: string, markdown = false) {
  await page.evaluate(
    ({ key, marker, markdown }) => {
      const observer = new MutationObserver(() => {
        const el = document.querySelector('[data-chat-conversation-id="' + key + '"]');
        if (!el?.textContent?.includes(marker)) return;
        performance.mark('tail');
        observer.disconnect();
        // Observe the first laid-out tail before paint, independent of Playwright's polling frame.
        const row = [...el.querySelectorAll('[data-chat-message-row]')].find((item) =>
          item.textContent?.includes(marker),
        );
        if (!row) return;
        if (markdown) {
          const { check } = {
            check() {
              if (row!.querySelectorAll('h2').length !== 24 || row!.querySelectorAll('table').length !== 8) return;
              performance.mark('markdown-complete');
              completion.disconnect();
            },
          };
          const completion = new MutationObserver(check);
          completion.observe(row, { subtree: true, childList: true });
          check();
        }
        const resize = new ResizeObserver(() => {
          resize.disconnect();
          const rect = row.getBoundingClientRect();
          const view = el.getBoundingClientRect();
          if (rect.bottom > view.top && rect.top < view.bottom && el.scrollHeight - el.scrollTop - el.clientHeight <= 3
            && row.checkVisibility({ visibilityProperty: true })) {
            performance.mark('tail-layout');
          }
        });
        resize.observe(row);
      });
      observer.observe(document, { subtree: true, childList: true, characterData: true });
    },
    { key, marker, markdown },
  );
  await page
    .locator('a[href="#/chat/' + key + '"]')
    .first()
    .click({ timeout: 4000 });
}
