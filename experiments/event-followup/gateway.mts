import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const developerHome = process.env.HOME;
const root = await mkdtemp(join(tmpdir(), 'event-gateway-'));
const token = randomUUID();
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address() as { port: number };
socket.close();
const config = join(root, 'xopc.json');
Object.assign(process.env, {
  XOPC_STATE_DIR: root,
  XOPC_CONFIG: config,
  XOPC_CONFIG_PATH: config,
  XOPC_WORKSPACE: root,
  XOPC_CREDENTIALS_DIR: join(root, 'credentials'),
  PI_CODING_AGENT_DIR: join(root, 'pi'),
  HOME: root,
});
delete process.env.XOPC_EVENT_CENTER;
const connectedTest=process.argv.includes('--connected');
delete process.env.COMPOSIO_WEBHOOK_SECRET;
const reviewTest = process.env.XOPC_EVENT_REVIEW_TEST === '1';
delete process.env.XOPC_EVENT_FOLLOWUPS;
const migrationTest=connectedTest&&process.argv.includes('--migrate');
if(migrationTest){
 process.env.XOPC_EVENT_FIXTURE_TOKEN='fixture-only';
 process.env.XOPC_EVENT_FOLLOWUPS=JSON.stringify([{id:'pilot',gmail:{
  account:'old',thread:'fixture01',address:'test@example.org',token:'XOPC_EVENT_FIXTURE_TOKEN'
 }}]);
}
const replyTest = process.env.XOPC_EVENT_REPLY_TEST;
delete process.env.XOPC_EVENT_GITHUB_SEND;
delete process.env.XOPC_EVENT_GITHUB_WRITERS;
if (reviewTest && replyTest) {
  process.env.XOPC_EVENT_GITHUB_SEND = '1';
  process.env.XOPC_EVENT_GITHUB_WRITERS = JSON.stringify({ replay: 'XOPC_EVENT_TEST_WRITER_TOKEN' });
  process.env.XOPC_EVENT_TEST_WRITER_TOKEN = 'isolated-writer';
}
if (reviewTest) {
  process.env.XOPC_EVENT_FIXTURE_TOKEN = 'fake';
  process.env.XOPC_EVENT_FOLLOWUPS = JSON.stringify([
    {
      id: 'replay',
      github: {
        account: 'demo',
        owner: 'test',
        repo: 'repo',
        repositoryId: 81,
        number: 418,
        watch: true,
        token: 'XOPC_EVENT_FIXTURE_TOKEN',
      },
      slack: { account: 'default', team: 'T1', channel: 'DHTTP1', owner: 'UOWNER' },
    },
  ]);
}
let child: ChildProcess | undefined;
let evaluations = 0;
let recalled = false;
let interactive = false;
const model = httpServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
  }
  const body = JSON.parse(raw);
  const prompt = JSON.stringify(body.messages?.at(-1)?.content);
  const eventId = prompt?.replaceAll('\\', '').match(/"eventId":"([^"]+)"/)?.[1];
  if (eventId) {
    evaluations++;
    if (evaluations === 2) recalled = prompt.includes('observed');
  }
  const task = prompt?.includes('reviewTask');
  const review = prompt?.includes('pullRequest') && eventId;
  if (task)
    console.log(
      'Review pass',
      prompt.includes('a'.repeat(40)) && prompt.includes('c'.repeat(40)) ? 'incremental' : 'full',
    );
  const content = task
    ? JSON.stringify({ summary: 'Inspected queue', covered: ['queue.ts'], findings: [] })
    : review
      ? JSON.stringify(
          !prompt.includes('reviewResult')
            ? { review: { scope: 'general' } }
            : {
                items: [{ eventId, decision: 'execute', evidenceRefs: [] }],
                presentation: prompt.includes('R9')
                  ? { kind: 'draft', thread: 'T7', text: 'Draft feedback for R9' }
                  : { kind: 'message', text: 'Review A completed' },
              },
        )
      : eventId
        ? JSON.stringify({
            items: [{ eventId, decision: evaluations === 1 ? 'observe' : 'ask_user', evidenceRefs: [] }],
            presentation:
              evaluations === 1 ? { kind: 'silent', reason: 'observed' } : { kind: 'question', text: 'Review T42' },
          })
        : 'OK';
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const subscribe =
    !interactive &&
    prompt?.includes(connectedTest?'Please watch Gmail':'Please watch T42') &&
    body.tools?.some((t: { function?: { name: string } }) => t.function?.name === 'event_subscribe');
  if (subscribe) {
    assert(!JSON.stringify(body.messages).includes('evidenceRefs'));
    interactive = true;
  }
  const proposal = connectedTest?{version:2,purpose:'Interactive email subscription',mode:'immediate',
    selectors:[{definition:'gmail.thread',type:'message.received',scope:{threadId:'fixture01'}}]}:{
    resource: 'T42',
    purpose: 'Interactive proposal',
    selectors: [{ source: 'tasks', type: 'task.changed.v2' }],
  };
  const tool = {
    index: 0,
    id: 'evt_call',
    type: 'function',
    function: { name: 'event_subscribe', arguments: JSON.stringify(proposal) },
  };
  for (const choice of subscribe
    ? [
        { delta: { role: 'assistant', tool_calls: [tool] }, finish_reason: null },
        { delta: {}, finish_reason: 'tool_calls' },
      ]
    : [
        { delta: { role: 'assistant', content }, finish_reason: null },
        { delta: {}, finish_reason: 'stop' },
      ]) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'fixture',
          model: 'fixture',
          created: 1,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, ...choice }],
        }) +
        '\n\n',
    );
  }
  res.end('data: [DONE]\n\n');
}).listen(0, '127.0.0.1');
await once(model, 'listening');
try {
  const { ConfigSchema } = await import('../../src/config/schema.js');
  const { openXopcDatabase, closeXopcDatabase, getSqliteDatabase } = await import('../../src/storage/sqlite/index.js');
  const { seedTestAgentCatalog } = await import('../../src/agent-catalog/test-support.js');
  const { createConversation } = await import('../../src/storage/sqlite/conversation-repository.js');
  await writeFile(
    config,
    JSON.stringify(
      ConfigSchema.parse({
        ...(reviewTest
          ? {
              channels: {
                slack: {
                  enabled: true,
                  mode: 'http',
                  botToken: 'xoxb-test-bot',
                  appToken: 'xapp-1-AAPP1-test-app',
                  signingSecret: 'fixture',
                  webhookPath: '/slack/fixture',
                  dmPolicy: 'open',
                },
              },
            }
          : {}),
        ...(connectedTest ? {connectors:{instances:{'composio-gmail':{
          xopcConnector:{managed:true,connectorId:'composio-gmail',enabled:true},
          runtime:{type:'composio',role:'toolkit',toolkit:'gmail'},
        }}}}:{}),
        gateway: { port, auth: { mode: 'token', token } },
      }),
    ),
  );
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const { AgentDefaultsSchema } = await import('../../src/agent-config/schema.js');
  const route = { primary: 'event-test/fixture', fallbacks: [] };
  await writeFile(
    join(root, 'models.json'),
    JSON.stringify({
      providers: {
        'event-test': {
          baseUrl: 'http://127.0.0.1:' + (model.address() as { port: number }).port + '/v1',
          api: 'openai-completions',
          apiKey: 'fake-test-key',
          models: [{ id: 'fixture', name: 'fixture', contextWindow: 256000, maxTokens: 4096 }],
        },
      },
    }),
  );
  const defaults = AgentDefaultsSchema.parse({
    models: {
      chat: route,
      background: route,
      intents: Object.fromEntries(
        ['fast', 'reasoning', 'coding', 'review', 'vision', 'understanding'].map((k) => [k, route]),
      ),
    },
  });
  seedTestAgentCatalog({ defaults, agents: [{ id: 'main', enabled: true, workspace: root }] });
  const session = () => createConversation({ agentId: 'main', sourceChannel: 'webchat' }, root).key;
  const key = session(),
    other = session();
  getSqliteDatabase().exec(`INSERT INTO tasks(task_id,title,phase,priority,source,created_at,updated_at)
    VALUES ('T42','Example','active','normal','user',1,1)`);
  const previous = session();
  if (reviewTest) {
    const { appendTranscriptEntry } = await import('../../src/storage/sqlite/transcript-repository.js');
    appendTranscriptEntry(previous, {
      role: 'user',
      content: 'Review https://github.com/test/repo/pull/418',
      timestamp: Date.now(),
    });
  }
  if(connectedTest){
    const {upsertConnectorInstallation,upsertConnectorConnection}=await import('../../src/storage/sqlite/connector-repository.js');
    const {reconcileConnectorAccount}=await import('../../src/storage/sqlite/connector-account-repository.js');
    const {addComposioBackend}=await import('../../src/connectors/composio-backends.js');
    addComposioBackend({id:'fixture',mode:'managed',label:'Fixture'});
    const connectorId='composio-gmail',principalId='local-owner',identity={email:'test@example.org'};
    upsertConnectorInstallation({id:connectorId+'-'+principalId,connectorId,principalId,enabled:true,maxScope:'read',allowedAgentIds:[],
      selectedAccountIds:null,confirmationPolicy:'writes'});
    upsertConnectorConnection({id:'mail',connectorId,principalId,provider:'composio',providerConnectionId:'fixture-mail',
      status:'active',identity,isDefault:true,metadata:{providerPrincipalId:'fixture-owner'}});
    reconcileConnectorAccount({connectionId:'mail',backendId:'fixture',identityKey:'gmail:test@example.org',identity});
  }
  closeXopcDatabase();
  const base = `http://127.0.0.1:${port}`;
  const start = async () => {
    child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        ...(reviewTest ? ['--import', './experiments/event-followup/followup-fixture.mjs'] : []),
        ...(connectedTest?['--import','./experiments/event-followup/connected-fixture.mjs']:[]),
        'src/cli/bin.ts',
        'gateway',
        '--port',
        String(port),
        '--no-hot-reload',
      ],
      { stdio: 'inherit', env: process.env },
    );
    for (let attempt = 0; attempt < 900; attempt++) {
      if (child.exitCode !== null) throw new Error('Gateway exited early');
      if (
        await fetch(base + '/health').then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await delay(150);
    }
  };
  await start();
  const call = async (id: string, body?: unknown, auth = true) =>
    fetch(base + '/api/sessions/' + id + '/event-subscriptions', {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(auth ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  assert.equal((await call(key, undefined, false)).status, 401);
  const spec = {
    mode: 'immediate',
    resource: 'T42',
    purpose: 'Notify when blocked',
    selectors: [{ source: 'tasks', type: 'task.changed.v2' }],
  };
  const endpoint = base + '/api/sessions/' + other + '/event-subscriptions';
  const request = async (url: string, method = 'GET', data?: unknown) =>
    fetch(url, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'If-Match': '"3"' },
      body: data ? JSON.stringify(data) : undefined,
    });
  assert.equal((await request(base + '/api/event-sources')).status, 200);
  const summary = await (await request(base + '/api/sessions/' + key + '/context-summary')).json();
  assert.equal(summary.summary.eventSubscriptionsEnabled, true);
  assert.deepEqual((await (await call(key)).json()).subscriptions, []);
  console.log('PASS default event center → eligible Context panel → no automatic subscription');
  assert.equal((await request(endpoint + '/preview', 'POST', spec)).status, 200);
  const spare = await (await call(other, { action: 'propose', spec })).json();
  const path = endpoint + '/' + spare.id;
  for (const [url, method] of [
    [base + '/api/event-sources', 'GET'],
    [endpoint, 'GET'],
    [endpoint, 'POST'],
    [endpoint + '/preview', 'POST'],
    [endpoint + '/cancel', 'POST'],
    [path, 'GET'],
    [path, 'PATCH'],
    [path, 'DELETE'],
    [path + '/history', 'GET'],
  ]) {
    assert.equal((await fetch(url, { method })).status, 401);
  }
  const wrongPath = path.replace(other, key);
  assert.equal((await request(wrongPath)).status, 404);
  assert.equal((await request(wrongPath + '/history')).status, 404);
  assert.equal((await request(wrongPath, 'PATCH', { action: 'activate', revision: 1 })).status, 409);
  assert.equal((await request(wrongPath, 'DELETE')).status, 409);
  assert.equal((await request(path)).status, 200);
  assert.equal((await request(path + '/history')).status, 200);
  assert.equal((await request(path, 'PATCH', { action: 'activate', revision: 1 })).status, 200);
  assert.equal((await request(path, 'PATCH', { action: 'pause', revision: 2 })).status, 200);
  assert.equal((await request(path, 'DELETE')).status, 200);
  assert.equal((await request(endpoint + '/cancel', 'POST', { targets: [{ id: spare.id, revision: 3 }] })).status, 200);
  if(connectedTest){
    const sources=(await (await call(key)).json()).sources;
    const mail=sources.find((s:{source:string})=>s.source==='gmail.thread');
    assert.equal(mail.accounts.length,1);
    assert(!JSON.stringify(sources).includes('fixture-mail'));
    const spec={version:2,mode:'immediate',purpose:'Notify of thread changes',selectors:[
      {definition:mail.source,type:mail.type,accountRef:mail.accounts[0].accountRef,scope:{threadId:'fixture01'}}]};
    assert.equal((await call(other,{action:'propose',spec})).status,409);
    const preview=await (await call(key,{action:'preview',spec})).json();
    assert.equal(preview.preview,true,JSON.stringify(preview));
    const {id,planDigest}=await (await call(key,{action:'propose',spec})).json();
    assert.equal(preview.planDigest,planDigest);
    assert.equal((await call(key,{id,revision:1,action:'activate'})).status,409);
    assert.equal((await call(key,{id,revision:1,action:'activate',planDigest})).status,200);
    console.log('PASS account-scoped preview → confirmed activation');
    if (process.env.XOPC_UI_STATIC_ROOT) {
      const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
        const auth = await context.request.post(base + '/api/browser-session', {
          headers: {Authorization:'Bearer '+token,Origin:base,'Content-Type':'application/json','Sec-Fetch-Site':'same-origin'},
        });
        assert(auth.ok());
        const page=await context.newPage();
        page.setDefaultTimeout(18000);
        await page.addInitScript(()=>localStorage.setItem('xopc.language','en'));
        const later=page.getByRole('button',{name:'Maybe later',exact:true});
        await page.addLocatorHandler(later,async()=>{await later.click();});
        await page.goto(base+'/#/chat/'+other,{waitUntil:'domcontentloaded'});
        const editor=page.locator('[role="textbox"][contenteditable="true"]:visible').last();
        await editor.click();
        await editor.fill('Please watch Gmail thread fixture01.');
        await page.getByRole('button',{name:/^(Send|发送)$/}).click();
        for(let i=0;i<60;i++){
          if((await (await call(other)).json()).subscriptions?.[0]?.state==='draft')break;
          await delay(250);
        }
        assert(interactive,'Agent did not receive event_subscribe');
        assert.equal((await (await call(other)).json()).subscriptions?.[0]?.state,'draft');
        await page.getByRole('button',{name:'Chat info'}).click();
        await page.getByText(/test@example.org/).first().waitFor();
        await page.getByText('gmail:fixture01',{exact:true}).waitFor();
        await page.getByRole('button',{name:'activate',exact:true}).click();
        await page.getByRole('button',{name:'pause',exact:true}).waitFor();
        page.once('dialog',dialog=>void dialog.accept());
        await page.getByRole('button',{name:'cancel',exact:true}).click();
        await page.getByText('Ask in chat to follow a task.').waitFor();
        console.log('PASS Chrome chat → event_subscribe → account and thread preview → activate → cancel');
      } finally {await browser.close();}
    }
    let state;
    for(let i=0;i<90;i++){
      await delay(1000);
      state=await (await call(key)).json();
      if(state.recent.length && state.recent[0].state==='silent')break;
      if(['degraded','unsupported'].includes(state.subscriptions[0].watch.status))break;
    }
    assert.equal(state.recent[0]?.state,'silent',JSON.stringify(state));
    assert.equal(evaluations,1);
    assert.equal(state.subscriptions[0].watch.status,'live');
    assert.equal((await call(key,{id,revision:2,action:'pause'})).status,200);
    assert.equal((await call(key,{id,revision:3,action:'resume',planDigest})).status,200);
    assert.equal((await call(key,{id,revision:4,action:'cancel'})).status,200);
    assert.equal((await (await call(key)).json()).subscriptions.length,0);
    console.log('PASS authenticated Gateway → connector baseline → next poll → silent receipt → pause/resume/cancel');
    if(migrationTest){
      const previous=await (await call(key,{action:'propose',spec:{purpose:'Legacy mail',resource:'gmail:old:fixture01',
        selectors:[{source:'extension:followups:pilot.gmail',type:'gmail.thread.message'}]}})).json();
      assert.equal((await call(key,{action:'activate',id:previous.id,revision:1})).status,200);
      const action={action:'migrate',id:previous.id,revision:2};
      assert.equal((await call(other,action)).status,409);
      const preview=await (await call(key,action)).json();
      const replacement=preview.subscriptions.find((s:{migration:string})=>s.migration==='preview');
      assert.equal(replacement.state,'draft');
      const switched=await (await call(key,{action:'activate',id:replacement.id,revision:1,planDigest:replacement.planDigest})).json();
      const active=(view:{subscriptions:Array<{id:string;state:string}>})=>view.subscriptions.filter(s=>s.state==='active').map(s=>s.id);
      assert.deepEqual(active(switched),[replacement.id]);
      const rolledBack=await (await call(key,{action:'rollbackMigration',id:replacement.id,revision:2})).json();
      assert.deepEqual(active(rolledBack),[previous.id]);
      console.log('PASS owner-only migration → confirmed cutover → manual rollback');
    }
  }else if (!reviewTest) {
    const preview = await call(key, { action: 'preview', spec });
    assert.equal(preview.status, 200, await preview.text());
    const { id, revision } = await (await call(key, { action: 'propose', spec })).json();
    const activation = { id, revision, action: 'activate' };
    assert.equal((await call(other, activation)).status, 409);
    assert.equal((await call(key, activation)).status, 200);
    assert.equal((await call(key, activation)).status, 200);
    const state = await (await call(key)).json();
    assert.equal(state.subscriptions.length, 1);
    assert.equal(state.subscriptions[0].state, 'active');
    assert.equal((await call(key, { id, revision, action: 'pause' })).status, 409);
    for (const expectedVersion of [1, 2]) {
      if (expectedVersion === 2 && child) {
        child.kill('SIGTERM');
        await once(child, 'exit');
        await start();
      }
      const patch = await fetch(base + '/api/tasks/T42', {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion, title: 'Example ' + expectedVersion }),
      });
      assert.equal(patch.status, 200, await patch.text());
      const expected = expectedVersion === 1 ? 'silent' : 'waiting_user';
      let recent;
      for (let attempt = 0; attempt < 60; attempt++) {
        await delay(250);
        recent = (await (await call(key)).json()).recent;
        if (recent[0]?.state === expected || recent[0]?.state === 'failed') break;
      }
      assert.equal(recent[0]?.state, expected, JSON.stringify({ recent, evaluations }));
      const messages = async () =>
        (
          await (
            await fetch(base + '/api/sessions/' + key + '/messages', { headers: { Authorization: 'Bearer ' + token } })
          ).json()
        ).payload.messages;
      const rows = await messages();
      assert.equal(rows.length, expectedVersion - 1);
      assert.deepEqual(await messages(), rows);
      if (rows.length) {
        assert.match(JSON.stringify(rows), /Review T42/);
        assert.doesNotMatch(JSON.stringify(rows), /observed|evidenceRefs/);
      }
    }
    assert.equal(evaluations, 2);
    assert(recalled);
    if (process.env.XOPC_EVENT_TEST_SIMULATOR && process.env.XOPC_EVENT_TEST_RUN) {
      const env = {
        ...process.env,
        TEST_RUNNER_XOPC_EVENT_TEST_KEY: key,
        TEST_RUNNER_XOPC_E2E_GATEWAY_TOKEN: token,
        TEST_RUNNER_XOPC_E2E_GATEWAY_URL: base,
      };
      const runner = spawn(
        'xcodebuild',
        [
          '-xctestrun',
          process.env.XOPC_EVENT_TEST_RUN,
          '-destination',
          'platform=iOS Simulator,id=' + process.env.XOPC_EVENT_TEST_SIMULATOR,
          '-parallel-testing-enabled',
          'NO',
          '-only-testing:XopcMobileUITests/EventSubscriptionDeliveryUITests',
          'test-without-building',
        ],
        { env: { ...env, HOME: developerHome }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let result = '';
      for (const stream of [runner.stdout, runner.stderr])
        stream.on('data', (data) => {
          result += String(data);
        });
      const [exit] = await once(runner, 'exit');
      console.log(result.replaceAll(token, '[fixture]').slice(-3200));
      assert.equal(exit, 0);
      assert.match(result, /Executed 1 test, with 0 failures/);
      assert.doesNotMatch(result, /Test Case .* skipped/);
    }
    if (process.env.XOPC_UI_STATIC_ROOT) {
      const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
        const auth = await context.request.post(base + '/api/browser-session', {
          headers: {
            Authorization: 'Bearer ' + token,
            Origin: base,
            'Content-Type': 'application/json',
            'Sec-Fetch-Site': 'same-origin',
          },
        });
        assert(auth.ok(), 'Auth HTTP ' + auth.status());
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        page.on('pageerror', (err) => console.log('Test page error', err.name));
        page.on('response', (r) => {
          if (r.url().endsWith('/inputs')) console.log('Test chat input status', r.status());
        });
        await page.addInitScript(() => localStorage.setItem('xopc.language', 'en'));
        const later = page.getByRole('button', { name: 'Maybe later', exact: true });
        await page.addLocatorHandler(later, async () => {
          await later.click();
        });
        await page.goto(base + '/#/chat/' + key, { waitUntil: 'domcontentloaded' });
        await page.getByText('Review T42', { exact: false }).first().waitFor();
        const editor = page.locator('[role="textbox"][contenteditable="true"]:visible').last();
        await editor.click();
        await editor.fill('Yes please, only give me a summary.');
        await page.getByRole('button', { name: /^(Send|发送)$/ }).click();
        const messagesUrl = base + '/api/sessions/' + key + '/messages';
        for (let i = 0; i < 60; i++) {
          const rows = (await (await request(messagesUrl)).json()).payload.messages;
          if (rows.length === 3) break;
          await delay(250);
        }
        const after = (await (await request(messagesUrl)).json()).payload.messages;
        assert.equal(after.length, 3);
        assert.match(JSON.stringify(after[1]), /only give me a summary/);
        assert.match(JSON.stringify(after[2]), /OK/);
        for (let i = 0; i < 40; i++) {
          if ((await (await call(key)).json()).recent[0]?.state === 'answered') break;
          await delay(250);
        }
        const finalState = (await (await call(key)).json()).recent[0].state;
        if (finalState !== 'answered') {
          const { DatabaseSync } = await import('node:sqlite');
          const probe = new DatabaseSync(join(root, 'xopc.db'), { readOnly: true });
          try {
            console.log(
              'Fixture projection',
              probe
                .prepare(
                  "SELECT seq,role,entry_kind,json_extract(payload_json,'$.metadata.hiddenFromClient') AS hidden FROM transcript_entries ORDER BY seq",
                )
                .all(),
            );
          } finally {
            probe.close();
          }
        }
        assert.equal(finalState, 'answered');
        assert.equal(evaluations, 2);
        console.log('PASS question → ordinary user turn → answered');
        await page.getByRole('button', { name: 'Chat info' }).click();
        await page.getByText('tasks · task.changed.v2', { exact: true }).waitFor();
        page.once('dialog', (dialog) => void dialog.accept());
        await page.getByRole('button', { name: 'cancel', exact: true }).click();
        await page.getByText('Ask in chat to follow a task.').waitFor();
        console.log('PASS Chrome result and Context panel cancellation');
        await page.getByRole('button', { name: 'Chat info' }).click();
        await editor.fill('Please watch T42 and let me know if I need to decide.');
        await page.getByRole('button', { name: /^(Send|发送)$/ }).click();
        for (let i = 0; i < 60; i++) {
          if ((await (await call(key)).json()).subscriptions?.[0]?.state === 'draft') break;
          await delay(250);
        }
        assert(interactive, 'Agent did not receive event_subscribe');
        const draft = (await (await call(key)).json()).subscriptions?.[0];
        assert.equal(draft?.state, 'draft');
        await page.getByRole('button', { name: 'Chat info' }).click();
        await page.getByText('Interactive proposal', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'activate', exact: true }).click();
        await page.getByRole('button', { name: 'pause', exact: true }).waitFor();
        page.once('dialog', (dialog) => void dialog.accept());
        await page.getByRole('button', { name: 'cancel', exact: true }).click();
        await page.getByText('Ask in chat to follow a task.').waitFor();
        console.log('PASS ordinary chat → event_subscribe → explicit activation → cancellation');
      } catch (error) {
        const page = browser.contexts()[0]?.pages()[0];
        if (page)
          console.log('Test dialog', (await page.locator('[role="dialog"]').allTextContents()).join(' ').slice(0, 180));
        throw error;
      } finally {
        await browser.close();
      }
    } else {
      assert.equal((await call(key, { id, revision: 2, action: 'cancel' })).status, 200);
    }
    assert.equal((await (await call(key)).json()).subscriptions.length, 0);
    console.log('PASS authenticated Gateway → silent → restart → recall → single publication → cancel');
  }
  if (reviewTest) {
    const sources = (await (await request(base + '/api/event-sources')).json()).sources
      .filter((x: { resource?: string }) => x.resource)
      .map(({ source, type }: { source: string; type: string }) => ({ source, type }));
    assert.equal(sources.length, 2);
    const draft = await (
      await call(other, {
        action: 'propose',
        spec: {
          resource: 'github:demo:81:418',
          purpose: 'review',
          selectors: sources,
          mode: 'immediate',
          discovery: {},
        },
      })
    ).json();
    assert.equal((await call(other, { action: 'activate', id: draft.id, revision: 1 })).status, 200);
    const ts = String(Math.floor(Date.now() / 1000));
    const raw = JSON.stringify({
      type: 'event_callback',
      event_id: 'Ev1',
      api_app_id: 'AAPP1',
      team_id: 'T1',
      authorizations: [{ is_bot: true, team_id: 'T1', user_id: 'UBOT' }],
      event: {
        type: 'message',
        channel_type: 'im',
        channel: 'DHTTP1',
        user: 'UALICE',
        text: '<@UOWNER> please review <https://github.com/test/repo/pull/418>',
        ts: ts + '.01',
      },
    });
    const post = () =>
      fetch(base + '/slack/fixture', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-slack-request-timestamp': ts,
          'x-slack-signature':
            'v0=' +
            createHmac('sha256', 'fixture')
              .update('v0:' + ts + ':' + raw)
              .digest('hex'),
        },
        body: raw,
      });
    const response = await post();
    assert.equal(response.status, 200, await response.text());
    assert.equal((await post()).status, 200);
    const until = async (key: string, test: (v: any) => boolean) => {
      let v;
      for (let i = 0; i < 135; i++) {
        v = await (await call(key)).json();
        if (test(v)) return v;
        await delay(250);
      }
      throw new Error('No progress: ' + JSON.stringify(v));
    };
    const q = (await until(other, (v) => v.choices?.[0]?.complete)).choices[0];
    assert.equal(q.candidates[0].id, previous);
    if (process.env.XOPC_UI_STATIC_ROOT) {
      const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
        const auth = await context.request.post(base + '/api/browser-session', {
          headers: {
            Authorization: 'Bearer ' + token,
            Origin: base,
            'Content-Type': 'application/json',
            'Sec-Fetch-Site': 'same-origin',
          },
        });
        assert(auth.ok());
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        await page.goto(base + '/#/chat/' + other, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Chat info' }).click();
        await page.getByText(previous.slice(0, 8), { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Follow here', exact: true }).click();
        await page.getByText(previous.slice(0, 8), { exact: true }).waitFor({ state: 'hidden' });
        console.log('PASS Chrome → history candidate → binding');
      } finally {
        await browser.close();
      }
    } else
      assert.equal(
        (
          await call(other, {
            action: 'choose',
            choice: q.id,
            stamp: q.stamp,
            mode: 'bind',
            destination: previous,
            transcript: q.candidates[0].transcript,
          })
        ).status,
        200,
      );
    await until(previous, (v) => v.recent?.[0]?.state === 'published');
    await writeFile(join(root, 'next-head'), '1');
    await until(previous, (v) => v.recent?.[0]?.text?.includes('Draft feedback for R9'));
    const rows = (await (await request(base + '/api/sessions/' + previous + '/messages')).json()).payload.messages;
    assert.equal(rows.length, 3);
    assert.match(JSON.stringify(rows), /Draft feedback for R9/);
    console.log('PASS signed Slack replay → history choice → A..H review → T7 draft');
    if (replyTest) {
      const initial = (await (await call(previous)).json()).replies[0];
      assert.equal(initial.state, 'draft');
      const body = 'Checked the revised queue.';
      if (process.env.XOPC_UI_STATIC_ROOT) {
        const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
        const browser = await chromium.launch({ channel: 'chrome', headless: true });
        try {
          const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
          const auth = await context.request.post(base + '/api/browser-session', {
            headers: {
              Authorization: 'Bearer ' + token,
              Origin: base,
              'Content-Type': 'application/json',
              'Sec-Fetch-Site': 'same-origin',
            },
          });
          assert(auth.ok());
          const page = await context.newPage();
          page.setDefaultTimeout(12000);
          await page.goto(base + '/#/chat/' + previous, { waitUntil: 'domcontentloaded' });
          await page.getByRole('button', { name: 'Chat info' }).click();

          await page.getByRole('textbox', { name: 'Reply body' }).fill(body);
          await page.getByRole('button', { name: 'Preview reply' }).click();
          await page.getByText('demo → test/repo #418 · T7').waitFor();
          page.once('dialog', async (dialog) => {
            assert(dialog.message().includes(body));
            await dialog.accept();
          });
          await page.getByRole('button', { name: 'Send to GitHub' }).click();
          if (replyTest === 'lost') {
            await page.getByText(/Delivery unknown/).waitFor();
            await page.getByRole('button', { name: 'Check receipt' }).click();
          }
          await page.getByRole('link', { name: /Sent · 92|Verified delivery · 92/ }).waitFor();
          console.log('PASS Chrome approval and receipt');
        } finally {
          await browser.close();
        }
      } else {
        const a = (await (await call(previous, { action: 'prepareReply', batch: initial.batch, body })).json())
          .replies[0];
        const send = { action: 'sendReply', key: a.approval.key, digest: a.digest };
        assert.equal((await call(other, send)).status, 409);
        assert.equal((await call(previous, send, false)).status, 401);
        if (replyTest === 'crash') {
          const stopped = once(child!, 'exit');
          await assert.rejects(call(previous, send));
          assert.equal((await stopped)[0], 77);
          await start();
          assert.equal((await call(previous, send)).status, 409);
          await until(previous, (v) => v.replies?.[0]?.state === 'sent');
          console.log('PASS crash after remote commit → automatic reconciliation on restart');
        } else {
          const attempts = await Promise.all([call(previous, send), call(previous, send)]);
          assert.deepEqual(attempts.map((a) => a.status).sort(), [200, 409]);
        }
        if (replyTest === 'lost') {
          assert.equal((await (await call(previous)).json()).replies[0].state, 'unknown');
          await call(previous, { ...send, action: 'checkReply' });
        }
      }
      const sent = (await (await call(previous)).json()).replies[0];
      assert.equal(sent.state, 'sent');
      assert.equal(sent.receipt.id, '92');
      assert.equal(sent.receipt.via, ['lost', 'crash'].includes(replyTest) ? 'reconciliation' : 'response');
      assert.equal(
        (await call(previous, { action: 'sendReply', key: sent.approval.key, digest: sent.digest })).status,
        409,
      );
      const lines = (await readFile(join(root, 'reply-log'), 'utf8')).trim().split('\n');
      assert.equal(lines.length, 1);
      assert.equal(JSON.parse(lines[0]).body, sent.approval.body);
      console.log('PASS GitHub reply, exactly one local POST, receipt via', sent.receipt.via);
    } else assert.deepEqual((await (await call(previous)).json()).replies, []);
  }
} finally {
  model.close();
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  await rm(root, { recursive: true, force: true });
}
