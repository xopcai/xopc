import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Response } from 'playwright-core';

import { launchBrowser, requiredEnv, webEntry } from './cloud-ada-browser-smoke.mts';

const origin = 'https://app.xopc.ai';
const webRoot = requiredEnv('WEB_ROOT');
const artifactHtml = await readFile(join(webRoot, 'index.html'), 'utf8');
const entry = webEntry(artifactHtml);
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const expectedEntryDigest = digest(await readFile(join(webRoot, entry.slice(1))));

function edgeHtml(html: string): string {
  return html.split('\n').map(line => line.trim()).filter(line => line
    && line !== '<meta name="xopc-cloud-mode" content="true" />'
    && line !== '<script src="/__xopc_cloud_mode.js"></script>').join('\n');
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ locale: 'en-US' });
  await page.addInitScript(() => localStorage.setItem('xopc.language', 'en'));

  async function verifyPage(navigate: () => Promise<Response | null>): Promise<void> {
    const [script, html] = await Promise.all([
      page.waitForResponse(response => response.url() === `${origin}${entry}`, { timeout: 30_000 }),
      navigate(),
    ]);
    assert(html && html.ok() && script.ok(), 'The production Web document and entry must load successfully');
    assert.match(html.headers()['cache-control'] ?? '', /\b(?:no-cache|no-store|max-age=0)\b/,
      'Production HTML must revalidate on refresh');
    const servedHtml = await html.text();
    assert.equal(edgeHtml(servedHtml), edgeHtml(artifactHtml), 'Cloud Edge served HTML from a different Web artifact');
    assert.equal(digest(await script.body()), expectedEntryDigest, 'Cloud Edge served a different Web entry script');
    await page.getByRole('textbox', { name: /^(?:Email|邮箱地址)$/ }).waitFor({ timeout: 30_000 });
  }

  await verifyPage(() => page.goto(`${origin}/#/assistant`));
  await verifyPage(() => page.reload());
  console.log(`Production Web opened and refreshed with the verified entry ${entry}`);
} finally {
  await browser.close();
}
