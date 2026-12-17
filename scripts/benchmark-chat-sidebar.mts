import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright-core';

export async function prepareSidebarProbe(page: Page) {
  await page.addInitScript((projects) => {
    localStorage.setItem('xopc-web-sidebar-session-view', projects ? 'projects' : 'recent');
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.app-sidebar-nav-scroll a[href^="#/chat/"]:not([href^="#/chat/new"])')) return;
      performance.mark('first-session');
      observer.disconnect();
    });
    observer.observe(document, { subtree: true, childList: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) performance.mark('sidebar-long-task', { detail: entry.duration });
    }).observe({ type: 'longtask', buffered: true });
  }, process.argv.includes('--projects'));
}

export async function measureSidebar(page: Page, count: number) {
  let sidebar = page.locator('.app-sidebar-nav-scroll:visible').first();
  await sidebar.locator('a[href^="#/chat/"]:not([href^="#/chat/new"])').first().waitFor();
  const sample = () => sidebar.evaluate((el) => {
    const links = el.querySelectorAll('a[href^="#/chat/"]:not([href^="#/chat/new"])');
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const requests = resources.filter(r => new URL(r.name).pathname === '/api/sessions');
    const tasks = performance.getEntriesByName('sidebar-long-task') as PerformanceMark[];
    return {
      ms: Math.round(performance.now()),
      first: Math.round(performance.getEntriesByName('first-session')[0]!.startTime),
      requests: requests.length,
      bytes: requests.reduce((n, r) => n + r.decodedBodySize, 0),
      histories: resources.filter(r => new URL(r.name).pathname.endsWith('/history')).length,
      rows: links.length, height: el.scrollHeight, top: el.scrollTop,
      longTasks: tasks.length,
      maxTask: Math.max(0, ...tasks.map(e => e.detail)),
    };
  });
  console.log('initial', JSON.stringify(await sample()));
  if (process.argv.includes('--trace')) console.log('lists', await page.evaluate(() =>
    (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter(r => new URL(r.name).pathname === '/api/sessions')
      .map(r => [new URL(r.name).search, Math.round(r.startTime), Math.round(r.responseEnd)])));
  if (process.argv.includes('--projects')) {
    const project = sidebar.locator('section[aria-label="Sidebar benchmark"]');
    const rows = project.locator('a[href^="#/chat/"]');
    const more = project.getByRole('button', { name: 'Show 20 more', exact: true });
    const all = project.getByRole('button', { name: 'View all', exact: true });
    const dialog = page.getByRole('dialog');
    const results = dialog.locator('a[href^="#/chat/"]');
    const sizes: number[] = [];
    const expectRows = async (n: number) => {
      await rows.nth(n - 1).waitFor({ state: 'attached', timeout: 5000 });
      assert.equal(await rows.count(), n);
      sizes.push(n);
    };
    await expectRows(5);
    await more.click();
    await expectRows(25);
    const before = await sample();
    await sidebar.hover();
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 160);
    await delay(250);
    const after = await sample();
    assert(after.top > before.top, 'Project list did not scroll');
    assert.equal(after.requests, before.requests, 'Wheel expanded a project');
    await expectRows(25);
    await more.click();
    await expectRows(45);
    await all.click();
    const search = dialog.getByRole('searchbox');
    const last = 'Benchmark ' + (count - 1);
    await search.fill(last);
    await dialog.getByText(last, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await results.count(), 1);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await expectRows(45);
    await project.getByRole('button', { name: 'Collapse', exact: true }).click();
    await expectRows(5);
    console.log('project', JSON.stringify({ sizes, wheelRequests: after.requests - before.requests, search: last }));
    await all.click();
    await results.nth(20).waitFor({ state: 'attached' });
    sidebar = dialog.locator('[data-sidebar-scrollport]');
  }
  await delay(1200);
  console.log('settled', JSON.stringify(await sample()));
  const bounds = await sidebar.boundingBox();
  assert(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.65);
  const frames = await sidebar.evaluate(async (el) => {
    const times: number[] = [];
    const start = performance.now();
    let prev = 0;
    let blank = 0;
    let peak = 0;
    const bounds = el.getBoundingClientRect();
    const visited = new Set<string>();
    while (performance.now() - start < 3800) {
      const t = await new Promise<number>(resolve => requestAnimationFrame(resolve));
      if (prev) times.push(t - prev);
      prev = t;
      const link = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      if (link?.closest('[data-sidebar-window]') && !link.closest('.sidebar-hover-row')) {
        const next = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2 + 10);
        if (!next?.closest('.sidebar-hover-row')) blank++;
      }
      const href = link?.closest('a')?.getAttribute('href');
      if (href) visited.add(href);
      peak = Math.max(peak, el.scrollTop);
      el.scrollTop += performance.now() - start < 2600 ? 112 : -112;
    }
    times.sort((a, b) => a - b);
    return {
      frames: times.length, peak, visited: visited.size, blank,
      p95: +times[Math.ceil(0.95 * times.length) - 1]!.toFixed(2),
      max: +times.at(-1)!.toFixed(2),
      over34: times.filter(t => t > 34).length,
    };
  });
  console.log('scroll', JSON.stringify(frames));
  console.log('end', JSON.stringify(await sample()));
  assert(frames.peak > 500 && frames.visited > 5);
  assert.equal(frames.blank, 0);
  await sidebar.evaluate(el => { el.scrollTop = 0; });
  await delay(150);
  for (const direction of [1, -1]) {
    const before = await sample();
    for (let i = 0; i < 36; i++) await page.mouse.wheel(0, direction * 130);
    await delay(150);
    const after = await sample();
    console.log(direction > 0 ? 'wheelDown' : 'wheelUp', JSON.stringify(after));
    assert((after.top - before.top) * direction > 500);
    assert(after.histories - before.histories <= 1, 'Wheel scrolling prefetched passing chats');
  }
  const exhaust = process.argv.includes('--exhaust');
  if (exhaust) {
    const traversal = await sidebar.evaluate(async (el, count) => {
      const seen = new Set<string>();
      const start = performance.now();
      let maxRows = 0;
      let lastProgress = start;
      let duplicates = 0;
      while (performance.now() - lastProgress < 3000 && seen.size < count) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const links = Array.from(el.querySelectorAll('a[href^="#/chat/"]:not([href^="#/chat/new"])'), a => a.getAttribute('href'));
        const before = seen.size;
        maxRows = Math.max(maxRows, links.length);
        if (links.length !== new Set(links).size) duplicates++;
        for (const href of links) if (href) seen.add(href);
        if (seen.size > before) lastProgress = performance.now();
        el.scrollTop += 240;
      }
      el.scrollTop = el.scrollHeight;
      return { distinct: seen.size, maxRows, duplicates, ms: Math.round(performance.now() - start) };
    }, count);
    console.log('traversal', JSON.stringify(traversal), JSON.stringify(await sample()));
    assert.equal(traversal.distinct, count);
    assert.equal(traversal.duplicates, 0);
    assert(traversal.maxRows <= 120, 'Too many sidebar rows mounted');
  }
  const links = sidebar.locator('a[href^="#/chat/"]:not([href^="#/chat/new"]):not([aria-current])');
  const link = exhaust ? links.last() : links.first();
  const id = (await link.getAttribute('href'))!.split('/').at(-1);
  await link.click();
  await page.locator('[data-chat-conversation-id="' + id + '"] [data-chat-message-row]').first().waitFor();
  if (process.argv.includes('--projects')) await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 3000 });
  console.log('navigation ok');
}
