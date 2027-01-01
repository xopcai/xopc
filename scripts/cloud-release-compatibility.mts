import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { launchBrowser, requiredEnv, verifyAda, webEntry } from './cloud-ada-browser-smoke.mts';

const candidateImage = requiredEnv('XOPC_CANDIDATE_CELL_IMAGE');
const candidateWeb = await realpath(requiredEnv('XOPC_CANDIDATE_WEB_ROOT'));
const candidateCommit = process.env.XOPC_BUILD_COMMIT;
const previousImage = process.env.XOPC_PREVIOUS_CELL_IMAGE;
const previousWeb = process.env.XOPC_PREVIOUS_WEB_ROOT;
assert(!previousImage || Boolean(previousWeb), 'Provide XOPC_PREVIOUS_WEB_ROOT alongside XOPC_PREVIOUS_CELL_IMAGE');
assert(process.getuid && process.getgid, 'Cloud release fixtures require a Unix runner');
const fixtureUser = `${process.getuid()}:${process.getgid()}`;

const cases = previousImage && previousWeb
  ? [
      { label: 'previous Web → candidate Cell', image: candidateImage, web: await realpath(previousWeb) },
      { label: 'candidate Web → previous Cell', image: previousImage, web: candidateWeb },
    ]
  : previousWeb
    ? [{ label: 'previous Web → candidate Cell', image: candidateImage, web: await realpath(previousWeb) }]
    : [{ label: 'candidate pair', image: candidateImage, web: candidateWeb }];

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

const model = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const lastUser = body.messages?.filter((message: { role: string }) => message.role === 'user').at(-1);
    const marker = JSON.stringify(lastUser ?? '').match(/ADA_RELEASE_[a-f0-9]{32}/)?.[0];
    const base = { id: randomUUID(), object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'release' };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: marker ?? 'Ready.' }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  } catch {
    response.writeHead(400).end();
  }
});
model.listen(0, '0.0.0.0');
await once(model, 'listening');
const address = model.address();
assert(address && typeof address !== 'string');

try {
  const browser = await launchBrowser();
  try {
    for (const fixture of cases) {
      const state = await mkdtemp(join(tmpdir(), 'xopc-cloud-release-'));
      const token = randomUUID();
      const container = `xopc-release-${randomUUID().slice(0, 8)}`;
      let started = false;
      try {
        await writeFile(join(state, 'xopc.json'), JSON.stringify({
          gateway: { port: 18790, auth: { mode: 'token', token }, dangerouslyAllowHostHeaderOriginFallback: true },
        }));
        await writeFile(join(state, 'models.json'), JSON.stringify({ providers: { 'release-fixture': {
          baseUrl: `http://host.docker.internal:${address.port}/v1`, api: 'openai-completions', apiKey: 'release-fixture',
          models: [{ id: 'release', name: 'Release fixture', input: ['text'], reasoning: false, maxTokens: 1024 }],
        } } }));
        docker('run', '--detach', '--name', container, '--entrypoint', 'node', '--user', fixtureUser,
          '--add-host', 'host.docker.internal:host-gateway', '--publish', '127.0.0.1::18790',
          '--mount', `type=bind,src=${await realpath(state)},dst=/release-state`,
          '--mount', `type=bind,src=${fixture.web},dst=/release-web,readonly`,
          '-e', 'XOPC_CLOUD_CELL=false', '-e', 'XOPC_DISABLE_AUTOMATIONS=1', '-e', 'XOPC_LOG_CONSOLE=true',
          '-e', 'HOME=/release-state', '-e', 'XOPC_HOME=/release-state',
          '-e', 'XDG_CONFIG_HOME=/release-state/config', '-e', 'XDG_CACHE_HOME=/release-state/cache',
          '-e', 'NODE_COMPILE_CACHE=/release-state/node-cache',
          '-e', 'XOPC_STATE_DIR=/release-state', '-e', 'XOPC_CONFIG_PATH=/release-state/xopc.json',
          '-e', 'XOPC_WORKSPACE=/release-state/workspace', '-e', 'XOPC_UI_STATIC_ROOT=/release-web',
          fixture.image, '/app/dist/gateway/server/index.js', 'gateway', '--bind', 'lan', '--port', '18790', '--no-hot-reload');
        started = true;
        const baseURL = `http://${docker('port', container, '18790/tcp')}`;
        let ready = false;
        for (let attempt = 0; attempt < 90; attempt++) {
          try { ready = (await fetch(`${baseURL}/health`, { signal: AbortSignal.timeout(1000) })).ok; } catch { /* Starting. */ }
          if (ready) break;
          if (docker('inspect', '--format', '{{.State.Running}}', container) !== 'true') break;
          await delay(1000);
        }
        assert(ready, `Gateway fixture failed to start (${fixture.label})`);

        const context = await browser.newContext({ baseURL, locale: 'en-US' });
        try {
          await context.addInitScript(() => localStorage.setItem('xopc.language', 'en'));
          const auth = await context.request.post('/api/browser-session', {
            headers: { Authorization: `Bearer ${token}`, Origin: baseURL, 'Sec-Fetch-Site': 'same-origin' },
          });
          assert(auth.ok(), `Fixture browser login returned HTTP ${auth.status()}`);
          const provision = await context.request.post('/api/assistant', {
            headers: { Authorization: `Bearer ${token}` }, data: { model: 'release-fixture/release' },
          });
          assert(provision.ok(), `Fixture Ada setup returned HTTP ${provision.status()}: ${await provision.text()}`);
          const profile = await provision.json();
          const entry = webEntry(await readFile(join(fixture.web, 'index.html'), 'utf8'));
          await verifyAda(context, profile.payload, entry, fixture.image === candidateImage ? candidateCommit : undefined);
          console.log(`Ada browser smoke passed (${fixture.label})`);
        } finally {
          await context.close();
        }
      } catch (error) {
        if (started) {
          try { console.error(docker('logs', '--tail', '30', container)); } catch { /* Container logs unavailable. */ }
        }
        throw error;
      } finally {
        if (started) {
          try { docker('rm', '-f', container); } catch { /* Container already removed. */ }
        }
        await rm(state, { recursive: true, force: true });
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  model.close();
}
