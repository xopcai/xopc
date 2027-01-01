// Usage: pnpm exec tsx scripts/verify-connector-browser.mts [--success|--fresh|--skip|--cancel|--blocked|--choice|--slack|--calendar|--drive|--install|--setup|--tools|--drive-read|--slack-read|--calendar-read]
// Deterministic model, real browser/Gateway/SQLite. Discovery and install cases use the real public Store.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');

import { AgentDefaultsSchema } from '../src/agent-config/schema.js';
import { seedTestAgentCatalog } from '../src/agent-catalog/test-support.js';
import { ConfigSchema } from '../src/config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../src/storage/sqlite/connection.js';

import {
  attachStoreComposioToConfig,
  makeStoreComposioDefinition,
} from '../src/connectors/__tests__/test-connector-fixtures.js';

// Run --install with XOPC_TEST_SLOW_AUTH=1 to exercise the former two-minute cutoff.
const mode = process.argv[2] ?? '--success';
const readsByApp: Record<string, [string, string, Record<string, unknown>, Record<string, unknown>, string]> = {
  '--drive-read': ['googledrive','GOOGLEDRIVE_FIND_FILE',{ q:'trashed = false', pageSize:3 },{q:'starred = true',pageSize:1},'再看最近一份加星标的文件'],
  '--slack-read': ['slack','SLACK_SEARCH_MESSAGES',{ query:'to:me',count:3 },{query:'from:me',count:1},'再看我最近发过的消息'],
  '--calendar-read': ['googlecalendar','GOOGLECALENDAR_FIND_EVENT',{query:'planning',max_results:3},{query:'review',max_results:1},'再查下一次评审会议'],
};
const readScenario = readsByApp[mode];
const secondFollowUp = '回到最初的条件，重新查两条';
const secondArgs = readScenario && { ...readScenario[2], [({ slack: 'count', googledrive: 'pageSize' } as Record<string, string>)[readScenario[0]] ?? 'max_results']: 2 };
const scenario = readScenario ? mode.replace('-read','') : mode;
const scenarios: Record<string, [string, string, string]> = {
  '--slack': ['Slack', 'Show my Slack mentions', 'Slack search messages mentions'],
  '--calendar': ['Google Calendar', '明天 Google Calendar 有哪些会议', 'Google Calendar events list'],
  '--drive': ['Google Drive', '最近修改的 Google Drive 文件', 'Google Drive files list recently modified'],
  '--choice': ['Gmail', '哪些未读邮件需要我处理？', 'email unread messages'],
};
assert(
  [
    '--success',
    '--fresh',
    '--skip',
    '--cancel',
    '--blocked',
    '--install',
    '--setup',
    '--tools',
    ...Object.keys(scenarios),
    ...Object.keys(readsByApp),
  ].includes(mode),
);
const success = Boolean(readScenario) || ['--success', '--install', '--setup', '--tools'].includes(mode);
const fresh = mode === '--fresh' || Boolean(scenarios[mode]);
const [app, question, query] = scenarios[scenario] ?? [
  'Gmail',
  '帮我查一下 Gmail 最近三封未读邮件的主题',
  'gmail unread emails',
];
const followUp = readScenario?.[4] ?? '再查一下 Gmail 中最近一封带附件的邮件';

const observed = { toolCalls: 0, errors: [] as string[] };
const model = createServer(async (req, res) => {
  try {
    if (req.url === '/authorize') {
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<form method="post" action="/approve"><button>Authorize fixture</button></form>');
      return;
    }
    if (req.url === '/approve' && req.method === 'POST') {
      await writeFile(join(root, 'approved'), 'yes');
      res.end('Approved');
      return;
    }
    let source = '';
    for await (const chunk of req) source += chunk;
    const body = JSON.parse(source),
      text = JSON.stringify(body.messages ?? []);
    assert(!/PRIVATE_(BODY|PREVIEW|MIME)_MARKER/.test(source), 'Private connector data reached model input');
    const tools = (body.tools ?? []).map((t: any) => t.function ?? t);
    let toolCalls: unknown[] | undefined;
    let content = '邮件查询';
    if (tools.some((t: { name: string }) => t.name === 'xopc_require_connection') && text.includes(question)) {
      const results = body.messages.filter((m: any) => m.role === 'tool');
      const last = JSON.stringify(results.at(-1)?.content ?? '');
      const ref = [...last.replaceAll('\\', '').matchAll(/"candidateRef"\s*:\s*"([^"]+)"/gi)]
        .map((match) => match[1])
        .find((value) => value?.toLowerCase().includes(app.toLowerCase().replaceAll(' ', '-')));
      if (mode === '--slack') assert(!tools.some((tool: any) => tool.name.includes('slack_search_messages')));
      const read = tools.find((t: any) => t.name.toUpperCase().endsWith(readScenario?.[1] ?? 'GMAIL_FETCH_EMAILS'));
      let call: { name: string; args: unknown } | undefined;
      if (readScenario && text.includes(secondFollowUp)) {
        if (last.includes('demo-509') && last.includes('demo-510')) content = 'demo-509 demo-510';
        else if (read) call = { name: read.name, args: secondArgs };
        else call = { name: 'tool_search', args: { query } };
      } else if (success && text.includes(followUp)) {
        if (last.includes('demo-417')) content = 'demo-417';
        else if (read) call = { name: read.name, args: readScenario?.[3] ?? { query: 'has:attachment', max_results: 1 } };
        else call = { name: 'tool_search', args: { query } };
      } else if (!results.length) call = { name: 'tool_search', args: { query } };
      else if (results.length === 1 && ref)
        call = {
          name: 'xopc_require_connection',
          args: {
            requirements: [{ candidateRef: ref }],
            purpose: question,
            checkpoint: { completedSteps: [], pendingSteps: [question] },
          },
        };
      else if (success && results.length === 2) call = { name: 'tool_search', args: { query } };
      else if (success && results.length === 3 && read)
        call = { name: read.name, args: readScenario?.[2] ?? { query: 'is:unread', max_results: 3 } };
      else if (success) content = last.match(/demo-\d+/g)?.join(' ') ?? 'Missing results';
      else content = '测试结束';
      if (call) {
        console.log('Model tool request', call.name, results.length);
        assert(++observed.toolCalls <= (readScenario ? 8 : 6));
        assert(
          tools.some((t: any) => t.name === call.name),
          'Missing ' + call.name,
        );
        toolCalls = [
          {
            index: 0,
            id: 'call_' + randomUUID(),
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ];
      }
    }
    const envelope = {
      id: randomUUID(),
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: 'lab',
      choices: [
        {
          index: 0,
          delta: toolCalls ? { role: 'assistant', tool_calls: toolCalls } : { role: 'assistant', content },
          finish_reason: null,
        },
      ],
    };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(`data: ${JSON.stringify(envelope)}\n\n`);
    res.write(
      `data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta: {}, finish_reason: toolCalls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  } catch (error) {
    console.error(String(error));
    observed.errors.push(String(error));
    res.writeHead(500).end();
  }
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
const modelAddress = model.address();
assert(modelAddress && typeof modelAddress !== 'string');
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const address = listener.address();
assert(address && typeof address !== 'string');
const port = address.port;
await new Promise<void>((r) => listener.close(() => r()));
const root = await mkdtemp(join(tmpdir(), 'xopc-connector-browser-'));
const evidence = resolve(
  process.env.XOPC_CONNECTOR_EVIDENCE ?? join(tmpdir(), 'xopc-connector-browser', mode.slice(2)),
);
await mkdir(evidence, { recursive: true });
console.log('Evidence', evidence);
const token = randomUUID(),
  base = `http://127.0.0.1:${port}`;
delete process.env.XOPC_COMPOSIO_API_KEY;
delete process.env.COMPOSIO_API_KEY;
Object.assign(process.env, {
  XOPC_CREDENTIALS_DIR: join(root, 'credentials'),
  XOPC_STATE_DIR: root,
  XOPC_CONFIG_PATH: join(root, 'xopc.json'),
  XOPC_WORKSPACE: root,
  PI_CODING_AGENT_DIR: join(root, 'pi'),
  XOPC_LOG_LEVEL: 'warn',
  XOPC_LOG_CONSOLE: 'false',
});
const config = ConfigSchema.parse({ gateway: { port, auth: { mode: 'token', token } } });
if (!fresh && !readScenario && mode !== '--install')
  attachStoreComposioToConfig(config, [makeStoreComposioDefinition('gmail', 'gmail')]);
await writeFile(join(root, 'xopc.json'), JSON.stringify(config));
await writeFile(
  join(root, 'models.json'),
  JSON.stringify({
    providers: {
      'connector-lab': {
        baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`,
        api: 'openai-completions',
        apiKey: 'synthetic-test-key',
        models: [
          {
            id: 'lab',
            name: 'Connector controlled model',
            input: ['text'],
            reasoning: false,
            contextWindow: 128000,
            maxTokens: 2048,
          },
        ],
      },
    },
  }),
);
const route = { primary: 'connector-lab/lab', fallbacks: [] };
openXopcDatabase();
seedTestAgentCatalog({
  defaults: AgentDefaultsSchema.parse({
    models: {
      chat: route,
      background: route,
      intents: Object.fromEntries(
        ['fast', 'reasoning', 'coding', 'review', 'vision', 'understanding'].map((k) => [k, route]),
      ),
    },
    runtime: { maxTurns: 8, timeoutMs: 90000 },
  }),
  agents: [{ id: 'main', enabled: true, workspace: root, profile: { name: 'Main' } }],
});
closeXopcDatabase();
const preload = success ? ['--import', './scripts/connector-browser-fixture.mjs'] : [];
if (success)
  Object.assign(process.env, {
    ...(mode === '--setup' ? {} : { XOPC_COMPOSIO_API_KEY: 'synthetic' }),
    XOPC_TEST_TOOLKIT: readScenario?.[0] ?? 'gmail',
    XOPC_TEST_MISSING_TOOLS: mode === '--tools' ? '1' : '0',
    XOPC_TEST_OAUTH: 'http://127.0.0.1:' + modelAddress.port + '/authorize',
  });
const child = spawn(
  process.execPath,
  [...preload, 'dist/src/cli/bin.js', 'gateway', '--port', String(port), '--no-hot-reload'],
  { cwd: resolve('.'), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
);
let logs = '',
  browser: Browser | undefined;
child.stdout.on('data', (chunk) => {
  logs += chunk;
});
child.stderr.on('data', (chunk) => {
  logs += chunk;
});
try {
  let ready = false;
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) throw new Error(`Gateway exited: ${logs.slice(-3000)}`);
    try {
      if ((await fetch(base + '/health', { signal: AbortSignal.timeout(1000) })).ok) {
        ready = true;
        break;
      }
    } catch {
      /* Gateway is starting. */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert(ready, logs.slice(-3000));
  browser = await chromium.launch({ headless: true, channel: process.env.XOPC_BROWSER_CHANNEL });
  const context = await browser.newContext({ viewport: { width: 1365, height: 1000 }, locale: 'zh-CN' });
  await context.addInitScript(() => localStorage.setItem('xopc.language', 'zh'));
  const auth = await context.request.post(base + '/api/browser-session', {
    headers: { Authorization: `Bearer ${token}`, Origin: base, 'Sec-Fetch-Site': 'same-origin' },
  });
  assert(auth.ok(), `${auth.status()}: ${await auth.text()}`);
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (error) => observed.errors.push(error.message));
  page.on('response', async (response) => {
    if (response.url().includes('/connection-wait')) {
      const body = await response.json().catch(() => undefined);
      const wait = body?.payload?.snapshot?.wait ?? body?.payload?.wait;
      console.log(
        'Wait',
        response.status(),
        wait?.phase,
        wait?.needs?.map((need: { phase: string }) => need.phase),
      );
    }
  });
  await page.goto(base + '/#/chat');
  for (let i = 0; i < 40; i++) {
    const later = page.getByRole('button', { name: /Maybe later|稍后再说|暂时不/, exact: true }).first();
    const skip = page.getByRole('button', { name: /Skip for now|暂时跳过|暂时略过|先跳过/, exact: true }).first();
    if (await later.isVisible()) await later.click({ timeout: 1000 }).catch(() => {});
    if (await skip.isVisible()) await skip.click({ timeout: 1000 }).catch(() => {});
    if (await page.locator('[contenteditable="true"]').first().isVisible()) break;
    await page.waitForTimeout(250);
  }
  const composer = page.locator('[contenteditable="true"]').first();
  await composer.click();
  await page.keyboard.insertText(question);
  await page.getByRole('button', { name: /^(Send|发送)$/ }).click();
  const capture = (name: string) => page.screenshot({ path: join(evidence, name + '.png') });
  const skip = page.getByRole('button', { name: /^(Skip connection|跳过连接)$/ });
  await skip.waitFor();
  await capture('initial');
  const url = page.url();
  await page.reload();
  await skip.waitFor();
  if (mode === '--choice') {
    await page.getByText('这次使用哪个邮箱？', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Outlook', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Gmail', exact: true }).click();
    await capture('selection');
  }
  if (mode === '--cancel') {
    await page.getByRole('button', { name: /^(Cancel this objective|取消这个目标)$/ }).click();
  } else if (mode === '--calendar-read') {
    await page.getByRole('button', {name:'Google Calendar (Composio OAuth)',exact:true}).click();
    await page.getByRole('button', {name:'连接 Google Calendar (Composio OAuth)',exact:true}).click();
    await page.getByText(/正在等待 Google Calendar/).waitFor();
    await capture('clicked');
  } else if (mode !== '--skip') {
    const install = fresh || Boolean(readScenario) || mode === '--install';
    await page.getByRole('button', { name: (install ? '一键安装 ' : '连接 ') + app, exact: true }).click();
    if (readScenario || mode === '--install') {
      await page.getByRole('dialog').getByRole('button', { name: '连接', exact: true }).click();
    }
    if (mode === '--calendar')
      await page
        .getByRole('dialog')
        .getByText(/Token \/ API Key/)
        .first()
        .waitFor();
    else if (fresh)
      await page
        .getByText(/登录 XOPC Cloud 即可连接应用|Sign in to XOPC Cloud to connect apps/)
        .first()
        .waitFor();
    if (mode === '--setup') {
      await page.getByRole('button', { name: /使用自己的 Composio 项目/ }).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type=password]').fill('synthetic-key-e2e');
      await dialog.getByRole('button', { name: '验证并使用新项目' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '连接 Gmail', exact: true }).click();
    }
    if (mode === '--success' || mode === '--setup')
      await page.getByText(/正在等待 Gmail 完成授权|Waiting for Gmail authorization/).waitFor();
    if (mode === '--blocked')
      await page
        .getByText(/登录 XOPC Cloud 即可连接应用/)
        .first()
        .waitFor();
    await capture('clicked');
  }
  if (success) {
    const popup = context.pages().find((p) => p !== page) ?? (await context.waitForEvent('page'));
    if (mode === '--success') {
      await page.reload();
      await page.getByText(/正在等待 Gmail 完成授权|Waiting for Gmail authorization/).waitFor();
    }
    if (mode === '--install' && process.env.XOPC_TEST_SLOW_AUTH === '1') {
      await popup.getByText('Authorize fixture').waitFor();
      await page.waitForTimeout(130_000);
      assert(!popup.isClosed(), 'Authorization popup closed early');
      assert.equal((await page.getByText(/Connection authorization timed out|授权等待已结束/).count()), 0);
      await capture('still-waiting');
    }
    await popup.getByText('Authorize fixture').click();
    if (mode === '--tools') {
      await page.getByText(/应用工具暂不可用/).waitFor();
      await capture('missing-tools');
      await page.getByRole('button', { name: '查看详情', exact: true }).click();
      await writeFile(join(root, 'tools-ready'), 'yes');
      await page.getByRole('dialog').getByRole('button', { name: '重试检查', exact: true }).click();
    }
    await page.getByText('demo-815 demo-216 demo-392', { exact: true }).first().waitFor();
    await capture('resumed');
    await composer.click();
    await page.keyboard.insertText(followUp);
    await page.getByRole('button', { name: /^(Send|发送)$/ }).click();
    await page.getByText('demo-417', { exact: true }).first().waitFor();
    if (readScenario) {
      await composer.click();
      await page.keyboard.insertText(secondFollowUp);
      await page.getByRole('button', { name: /^(Send|发送)$/ }).click();
      await page.getByText('demo-509 demo-510', { exact: true }).first().waitFor();
    }
    const reads = (await readFile(join(root, 'reads'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    if (readScenario) {
      if (mode === '--slack-read') {
        assert.deepEqual(reads.shift(), { slug: 'SLACK_TEST_AUTH', args: {}, options: { account: 'ca_fixture' } });
      }
      assert.deepEqual(reads,[readScenario[2],readScenario[3],secondArgs].map(args=>({slug:readScenario[1],args,options:{account:'ca_fixture'}})));
    } else assert.deepEqual(reads, [
      { slug: 'GMAIL_FETCH_EMAILS', args: { query: 'is:unread', max_results: 3, verbose: false, include_payload: false }, options: { account: 'ca_fixture' } },
      {
        slug: 'GMAIL_FETCH_EMAILS',
        args: { query: 'has:attachment', max_results: 1, verbose: false, include_payload: false },
        options: { account: 'ca_fixture' },
      },
    ]);
  } else if (mode === '--skip' || mode === '--blocked') {
    await skip.click();
    await page.getByText('测试结束', { exact: true }).first().waitFor();
  }
  if (!fresh) await skip.waitFor({ state: 'hidden' });
  await capture('result');
  assert.equal(page.url(), url);
  const db = new DatabaseSync(join(root, 'xopc.db'), { readOnly: true });
  if (success) {
    assert.equal(db.prepare("SELECT count(*) AS n FROM transcript_entries WHERE payload_json LIKE '%PRIVATE_%_MARKER%'").get()?.n, 0);
    assert(!/PRIVATE_(BODY|PREVIEW|MIME)_MARKER/.test(await page.locator('body').innerText()));
  }
  const facts = {
    waits: db
      .prepare("SELECT status,json_extract(data_json,'$.resolution') AS resolution FROM session_connection_waits")
      .all(),
    accounts: db.prepare('SELECT status FROM connector_connections').all(),
    resumes: db.prepare("SELECT status FROM session_inputs WHERE kind='connection_resume'").all(),
    successNotice: (await page.getByText(/Gmail 已连接|Gmail is connected/).count()) > 0,
    errors: observed.errors,
  };
  db.close();
  await writeFile(join(evidence, 'facts.json'), JSON.stringify(facts, null, 2));
  console.log(facts);
  assert.deepEqual(facts.errors, []);
  assert.equal(facts.waits.length, 1);
  assert.equal(facts.waits[0].status, fresh ? 'open' : 'closed');
  assert.equal(facts.resumes.length, fresh || mode === '--cancel' ? 0 : 1);
  assert.equal(facts.accounts.filter((row) => row.status === 'active').length, success ? 1 : 0);
  if (facts.resumes.length) assert.equal(facts.resumes[0].status, 'completed');
  if (!fresh)
    assert.equal(facts.waits[0].resolution, success ? 'continued' : mode === '--cancel' ? 'cancelled' : 'skipped');
  assert(!facts.successNotice, 'Chat should not display first-connection onboarding');
} catch (error) {
  for (const page of browser?.contexts()[0]?.pages() ?? []) {
    if (!page.url().includes('/#/')) continue;
    console.error((await page.locator('body').innerText()).slice(-800));
    await page.screenshot({ path: join(evidence, 'failure.png') });
  }
  throw error;
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 5000))]);
  if (child.exitCode === null) child.kill('SIGKILL');
  model.closeAllConnections();
  await new Promise<void>((r) => model.close(() => r()));
  await rm(root, { recursive: true, force: true });
}
process.exit(0);
