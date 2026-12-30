import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

import type { APIRequestContext, Browser, BrowserContext } from 'playwright-core';

const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
const productionUrl = 'https://app.xopc.ai';

interface AdaProfile {
  agentId: string;
  conversationId: string;
  state: string;
}

export function requiredEnv(key: string): string {
  const value = process.env[key]?.trim();
  assert(value, `Set ${key}`);
  return value;
}

export function webEntry(html: string): string {
  const entry = html.match(/<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  assert(entry, 'Web index.html has no Vite entry script');
  return entry;
}

async function jsonResponse<T>(request: APIRequestContext, path: string): Promise<T> {
  const deadline = Date.now() + 120_000;
  do {
    const response = await request.get(path, { timeout: 45_000, maxRedirects: 0 });
    if (response.ok()) return await response.json() as T;
    assert.equal(response.status(), 503, `${path.split('?')[0]} returned HTTP ${response.status()}`);
    await delay(2000);
  } while (Date.now() < deadline);
  throw new Error(`${path.split('?')[0]} remained unavailable after the Cell wake window`);
}

export async function launchBrowser(): Promise<Browser> {
  return await chromium.launch({ headless: true, channel: process.env.XOPC_BROWSER_CHANNEL || undefined });
}

export async function verifyAda(
  context: BrowserContext,
  profile: AdaProfile,
  expectedEntry: string,
  expectedCommit?: string,
): Promise<void> {
  assert(profile.state === 'ready' && profile.conversationId && profile.agentId, 'Ada must be set up and ready');
  if (expectedCommit) {
    const identity = await jsonResponse<{ payload: { buildCommit: string } }>(context.request,
      `/api/eval/runtime-identity?agentId=${encodeURIComponent(profile.agentId)}`);
    assert.equal(identity.payload.buildCommit, expectedCommit, 'The smoke workspace is still on a different Cell build');
  }

  const page = await context.newPage();
  const marker = `ADA_RELEASE_${randomUUID().replaceAll('-', '')}`;
  const prompt = `Connectivity check. Reply with exactly ${marker} and nothing else. Do not use tools.`;
  const ticketStatuses: number[] = [];
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/api/realtime/tickets') ticketStatuses.push(response.status());
  });
  try {
    const [document, ticket] = await Promise.all([
      page.goto('/#/assistant'),
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/realtime/tickets'
        && response.request().method() === 'POST' && response.status() < 500
        && ![408, 429].includes(response.status()), { timeout: 75_000 }),
    ]);
    assert(document && document.ok(), 'Ada did not load');
    assert(ticket.ok(), `Realtime ticket returned HTTP ${ticket.status()}`);
    const composer = page.locator('[contenteditable="true"]').first();
    await composer.waitFor({ timeout: 60_000 });
    const entry = await page.locator('script[type="module"][src^="/assets/index-"]').getAttribute('src', { timeout: 10_000 });
    assert.equal(entry, expectedEntry, 'The browser loaded a different Web build');
    await composer.fill(prompt);
    const inputPath = `/api/sessions/${encodeURIComponent(profile.conversationId)}/inputs`;
    const [input] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === inputPath
        && response.request().method() === 'POST', { timeout: 60_000 }),
      composer.press('Enter'),
    ]);
    assert(input.ok(), `Ada input returned HTTP ${input.status()}`);
    assert.equal(input.request().postDataJSON().origin?.type, 'endpoint', 'Ada input did not use a realtime endpoint claim');

    const answer = page.locator('[data-chat-find-text] .assistant-markdown-content')
      .filter({ hasText: marker });
    const reply = page.locator('article').filter({ has: answer });
    await reply.getByRole('button', { name: 'Copy plain text', exact: true }).waitFor({ state: 'attached', timeout: 120_000 });
    assert(await answer.first().isVisible(), 'The completed Ada reply is not visible');
  } catch (error) {
    throw new Error(`Ada browser smoke failed (realtime ticket statuses: ${ticketStatuses.join(', ') || 'none'})`, { cause: error });
  } finally {
    await page.close();
  }
}

async function verifyProduction(mode: 'preflight' | 'verify'): Promise<void> {
  const workspaceId = requiredEnv('XOPC_ADA_SMOKE_WORKSPACE_ID');
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({
      baseURL: productionUrl,
      storageState: requiredEnv('XOPC_ADA_SMOKE_STORAGE_STATE_PATH'),
      locale: 'en-US',
    });
    await context.addInitScript(() => localStorage.setItem('xopc.language', 'en'));
    const bootstrap = await jsonResponse<{
      tenant: { workspaceId: string };
      access?: { allowed: boolean };
      cell: { endpointId: string; activeGeneration: number };
    }>(context.request, '/api/cloud/bootstrap');
    assert.equal(bootstrap.tenant.workspaceId, workspaceId, 'Smoke login is outside the dedicated workspace');
    assert(bootstrap.access?.allowed && bootstrap.cell.activeGeneration > 0, 'Canary workspace must have Cloud access and an existing Cell');
    const profile = await jsonResponse<{ payload: AdaProfile | null }>(context.request, '/api/assistant');
    assert(profile.payload?.state === 'ready', 'The dedicated smoke workspace must have a configured Ada');
    if (mode === 'preflight') {
      console.log(bootstrap.cell.endpointId);
      return;
    }
    await verifyAda(context, profile.payload, requiredEnv('XOPC_CLOUD_WEB_ENTRY'), requiredEnv('XOPC_BUILD_COMMIT'));
    console.log('Production Ada browser smoke passed on the expected Web and Cell commit');
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  const mode = process.argv[2];
  assert(mode === 'preflight' || mode === 'verify', 'Expected preflight or verify');
  await verifyProduction(mode);
}
