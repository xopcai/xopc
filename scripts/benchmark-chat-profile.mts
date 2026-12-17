import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

type TraceEntry = {
  name: string;
  ts: number;
  dur?: number;
  tid: number;
  pid: number;
  tdur?: number;
  frame?: number;
  tree?: number;
};
type ChromeEvent = TraceEntry & {
  args?: { layerTreeId?: number; data?: { frameId?: number }; frameId?: number; frameSeqId?: number };
};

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
    'empty-commit',
    'target-commit',
    'history-fetch',
    'history-json',
    'history-identity',
    'BeginMainThreadFrame',
    'BeginFrame',
    'WebFrameWidgetImpl::BeginMainFrame',
    'Paint',
    'Blink.ForcedStyleAndLayout.UpdateTime',
    'Layout',
    'UpdateLayoutTree',
    'Commit',
    'ActivateLayerTree',
    'DrawFrame',
  ]);
  cdp.on('Tracing.dataCollected', ({ value }) => {
    // Playwright types tracing values as string dictionaries. Chrome emits
    // numeric timestamps and per-event args objects over the CDP connection.
    for (const { name, ts, dur, tid, pid, tdur, args } of value as unknown as ChromeEvent[]) {
      if (!names.has(name)) continue;
      entries.push({ name, ts, dur, tid, pid, tdur, tree: args?.layerTreeId,
        frame: args?.data?.frameId ?? args?.frameId ?? args?.frameSeqId });
    }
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
          const target = (window as Window & { profileTarget?: string }).profileTarget;
          const view = target && document.querySelector('[data-chat-conversation-id="' + target + '"]');
          if (view) performance.mark(view.querySelector('[data-chat-message-row]') ? 'target-commit' : 'empty-commit');
        },
      },
    });
    // Resource Timing can finish while Chrome still has the response queued.
    // Mark when JS actually receives the headers and when JSON is available.
    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await originalFetch(...args);
      const target = (window as Window & { profileTarget?: string }).profileTarget;
      if (target && response.url.includes('/' + target + '/history?')) {
        performance.mark('history-fetch');
        const json = response.json.bind(response);
        response.json = async () => {
          const data = await json();
          performance.mark('history-json');
          return data;
        };
      }
      return response;
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const target = (window as Window & { profileTarget?: string }).profileTarget;
      if (target && this.name === 'identities' && String(args[1]).endsWith(':' + target)) {
        performance.mark('history-identity');
      }
      return put.apply(this, args);
    };
  });
  return {
    start: () =>
      cdp.send('Tracing.start', {
        categories: 'blink,disabled-by-default-devtools.timeline,devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.frame',
        transferMode: 'ReportEvents',
      }),
    async report(timings: { visible: number; api: number; request: number; priorPointer?: number }[]) {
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
        // Match the source frame and layer tree. An unrelated pending tree can
        // activate between the target's paint and the target's activation.
        const frame = main.findLast(e => e.name === 'BeginMainThreadFrame' && e.ts <= paint.ts);
        assert(frame?.frame != null && frame.tree != null, 'Missing source frame for paint');
        const tree = events.filter(e => e.tree === frame.tree);
        const commit = tree.find(e => e.name === 'Commit' && e.ts >= paint.ts);
        assert(commit, 'Missing compositor commit after paint');
        const activation = tree.find(e => e.name === 'ActivateLayerTree' && e.ts >= commit.ts
          && e.frame != null && e.frame >= frame.frame!);
        assert(activation, 'Missing compositor activation after commit');
        const previous = tree.findLast(e => e.name === 'DrawFrame' && e.ts < activation.ts);
        const draw = tree.find(e => e.name === 'DrawFrame' && e.ts >= activation.ts);
        assert(draw, 'Missing compositor frame after activation');
        const at = (e?: TraceEntry) => (e ? +((e.ts - click.ts) / 1000).toFixed(2) : undefined);
        const beforeTail = main.filter((e) => e.ts <= tail.ts);
        const commits = beforeTail.filter((e) => e.name === 'react-commit');
        assert(commits.length, 'Missing React commit for switch');
        const responseMs = timings[i]!.request + timings[i]!.api;
        const headers = beforeTail.find(e => e.name === 'history-fetch');
        const json = beforeTail.find(e => e.name === 'history-json');
        assert(headers && json, 'Missing history delivery marks');
        const afterJson = commits.find(e => e.ts >= json.ts);
        assert(afterJson, 'Missing history render commit');
        const target = beforeTail.find(e => e.name === 'target-commit');
        assert(target, 'Missing first React commit containing a target message');
        const empty = beforeTail.filter(e => e.name === 'empty-commit' && e.ts < target.ts);
        const blocked = beforeTail.filter(e => e.name === 'WebFrameWidgetImpl::BeginMainFrame'
          && e.ts <= headers.ts && e.tdur != null)
          .reduce((total, e) => total + Math.max(0, (e.dur ?? 0) - e.tdur!), 0);
        const forced = main.filter(e => e.name === 'Blink.ForcedStyleAndLayout.UpdateTime' && e.ts <= paint.ts);
        const duration = (events: TraceEntry[]) =>
          +(events.reduce((sum, e) => sum + (e.dur ?? 0), 0) / 1000).toFixed(2);
        const afterTarget = main.filter(e => e.ts > target.ts && e.ts <= paint.ts);
        const layout = main
          .filter((e) => e.ts <= paint.ts && (e.name === 'Layout' || e.name === 'UpdateLayoutTree'))
          .reduce((sum, e) => sum + (e.dur ?? 0), 0);
        return {
          priorPointer: timings[i]!.priorPointer,
          drawBetweenCommitAndActivation: Number(previous != null && previous.ts >= commit.ts),
          previousDrawMs: at(previous),
          fullDomMs: at(main.find(e => e.name === 'markdown-complete')),
          requestMs: +timings[i]!.request.toFixed(2),
          responseMs: +responseMs.toFixed(2),
          headersMs: at(headers),
          responseToHeadersMs: +(at(headers)! - responseMs).toFixed(2),
          headersToJsonMs: +((json.ts - headers.ts) / 1000).toFixed(2),
          jsonMs: at(json),
          responseToJsonMs: +(at(json)! - responseMs).toFixed(2),
          firstFrameMs: at(main.find(e => e.name === 'WebFrameWidgetImpl::BeginMainFrame')),
          forcedLayoutMs: duration(forced),
          postCommitForcedMs: duration(forced.filter(e => e.ts > target.ts)),
          postCommitLayoutMs: duration(afterTarget.filter(e => e.name === 'Layout' || e.name === 'UpdateLayoutTree')),
          postCommitCommits: afterTarget.filter(e => e.name === 'react-commit').length,
          frameOffCpuMs: +(blocked / 1000).toFixed(2),
          // The first root commit can still have an empty virtual list.
          postJsonCommitMs: at(afterJson),
          responseToCommitMs: +(at(afterJson)! - responseMs).toFixed(2),
          lastCommitBeforeTailMs: at(commits.at(-1)),
          jsonToCommitMs: +((afterJson.ts - json.ts) / 1000).toFixed(2),
          commitToTailMs: +((tail.ts - afterJson.ts) / 1000).toFixed(2),
          visibleMs: at(laidOut) ?? +timings[i]!.visible.toFixed(2),
          anchoredAtFirstLayout: Number(Boolean(laidOut)),
          identityMs: at(beforeTail.find((e) => e.name === 'history-identity')),
          commits: commits.length,
          empty: empty.length,
          postJsonEmpty: empty.filter(e => e.ts >= json.ts).length,
          targetCommitMs: at(target),
          // The root mark immediately preceding target belongs to the same commit.
          preContentCommits: commits.filter(e => e.ts <= target.ts).length - 1,
          jsonToTargetCommitMs: +((target.ts - json.ts) / 1000).toFixed(2),
          responseToTargetCommitMs: +(at(target)! - responseMs).toFixed(2),
          targetCommitToPaintMs: +((paint.ts - target.ts) / 1000).toFixed(2),
          firstCommitMs: at(commits[0]),
          tailMs: at(tail),
          responseToTailMs: +(at(tail)! - responseMs).toFixed(2),
          firstCommitToTailMs: +((tail.ts - commits[0]!.ts) / 1000).toFixed(2),
          layouts: main.filter((e) => e.ts <= paint.ts && e.name === 'Layout').length,
          layoutMs: +(layout / 1000).toFixed(2),
          paintMs: at(paint),
          frameCommitMs: at(commit),
          exactFrame: Number(activation.frame === frame.frame),
          vsyncsAfterActivation: tree.filter(e => e.name === 'BeginFrame' && e.ts > activation.ts && e.ts < draw.ts).length,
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
      Object.assign(window, { profileTarget: key });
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
        performance.mark('initial-headings', { detail: row.querySelectorAll('h2').length });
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
