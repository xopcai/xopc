/** Real embedded main-model turns over the actual Gateway endpoint transport. */
import { readFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { findSessionInput } from '../src/storage/sqlite/session-input-repository.js';
import { randomUUID, createHash } from 'node:crypto';
import { GatewayServer } from '../src/gateway/server.js';
import { openXopcDatabase, closeXopcDatabase } from '../src/storage/sqlite/connection.js';
import { AgentCatalogRepository } from '../src/agent-catalog/repository.js';
import { AgentDefaultsSchema } from '../src/agent-config/index.js';
import { createConversation } from '../src/storage/sqlite/conversation-repository.js';
import { ComputerRuntime } from '../src/computer/runtime.js';
import { bindComputerAgentTurn, endComputerAgentTurn } from '../src/computer/agent-context.js';
import { createComputerUseTool } from '../src/agent/tools/computer-use-tool.js';
import { computerUseManual } from '../src/agent/tool-manuals/computer.js';
import { runXopcEmbeddedTurn } from '../src/agent/embedded/run-turn.js';
import { InMemoryTranscriptRuntime } from '../src/agent/embedded/transcript-runtime.js';
import { evictAllEmbeddedSessionRunners, drainEmbeddedSessionRunnerShutdowns } from '../src/agent/embedded/session-runner.js';
import { resolveModel } from '../src/providers/index.js';

const root = process.env.XOPC_STATE_DIR!;
const modelRef = process.env.XOPC_PAIR_MODEL_REF || 'ui-benchmark/qwen3.5-plus';
const config = JSON.parse(await readFile(join(root, 'xopc.json'), 'utf8'));
openXopcDatabase({ path: join(root, 'xopc.db') });
const model = resolveModel(modelRef);
if (`${model.provider}/${model.id}` !== modelRef) throw new Error('PAIR_MODEL_IDENTITY_MISMATCH');
const modelOrigin = new URL(model.baseUrl).origin;
const catalog = new AgentCatalogRepository();
catalog.ensureInitialized(AgentDefaultsSchema.parse({ models: { chat: { primary: modelRef },
  ...(model.provider === 'xopc-cloud' ? {} : { computerUse: { primary: modelRef } }) } }));
catalog.create({ id: 'paired-ui', workspace: join(root, 'workspace'), toolAllowlist: ['computer_use', 'tool_manual', 'tool_search'] } as any, { ready: true });
const gateway = new GatewayServer({ port: config.gateway.port, bindHost: '127.0.0.1', bind: 'loopback', configPath: join(root, 'xopc.json'), enableHotReload: false });
await gateway.start();
if (!(gateway as any).server.listening) await once((gateway as any).server, 'listening');
const service = gateway.serviceInstance;
const fixtureOrigins = new Map<string, string>();
const runtime = new ComputerRuntime(service.endpointTools, () => service.currentConfig, owner => fixtureOrigins.get(owner));
const transitionInstruction = process.env.XOPC_PAIR_TRANSITION === '1'
  ? ' For the Increment activation, use ui.act with visualTransition:true and end that exec after the activation so the left-before/right-after image reaches this model. Inspect that image and the native receipt. Do not replace the comparison with an ordinary screenshot in the same exec.'
  : '';
const regionInstruction = process.env.XOPC_PAIR_REGION === '1'
  ? ' After the edit, open a final exec with ui.observe({}) and await ui.emitScreenshot({snapshotId: s.snapshotId, region:{x:16,y:16,width:256,height:120}}) using that fresh snapshot. End that exec with the cropped image attached. Inspect it before closing.'
  : '';
const nativeFetch = globalThis.fetch;
let calls: Array<{ headersMs:number; ok:boolean; httpStatus:number; vision:boolean; transition:boolean; region?:boolean; kind:'main'|'gui'; usage:unknown }> = [];
let usageReads: Promise<void>[] = [];
globalThis.fetch = async (url, init) => {
  const address = new URL(url instanceof Request ? url.url : String(url));
  const method = init?.method ?? (url instanceof Request ? url.method : 'GET');
  if (address.origin !== modelOrigin || method.toUpperCase() !== 'POST' || !/\/(?:chat\/completions|responses)$/.test(address.pathname)) {
    return nativeFetch(url, init);
  }
  const started = performance.now();
  const body = String(init?.body ?? '');
  const response = await nativeFetch(url, init);
  let request: any; try {request=JSON.parse(body);}catch{}
  const kind = request?.tools?.some((t:any)=>['computer_proposal','computer_observation'].includes(t.function?.name)) ? 'gui' : 'main';
  const metric: (typeof calls)[number] = {headersMs:performance.now()-started,ok:response.ok,httpStatus:response.status,
    vision:body.includes('data:image/'),
    transition:body.includes('\\"imageKind\\":\\"before_after\\"') && body.includes('data:image/jpeg;base64,'),kind,usage:null as unknown};
  if (regionInstruction && body.includes('\\"imageKind\\":\\"region\\"')) {
    metric.region = Array.from(body.matchAll(/data:image\/png;base64,([A-Za-z0-9+/]{32})/g), ([, data]) => {
      const header = Buffer.from(data, 'base64');
      return header.toString('ascii', 12, 16) === 'IHDR' && header.readUInt32BE(16) === 256 && header.readUInt32BE(20) === 120;
    }).some(Boolean);
  }
  calls.push(metric);
  usageReads.push(response.clone().text().then(text=>{
    const packets = text.startsWith('data:') ? text.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trim()) : [text];
    for(const packet of packets){try{const parsed=JSON.parse(packet);if(parsed.usage)metric.usage={inputTokens:parsed.usage.prompt_tokens??parsed.usage.input_tokens??null,outputTokens:parsed.usage.completion_tokens??parsed.usage.output_tokens??null,totalTokens:parsed.usage.total_tokens??null};}catch{}}
  }).catch(()=>{}));
  return response;
};
let running = false;
process.on('message', async (message: any) => {
  try {
    if (message.op === 'status') { process.send?.({ id: message.id, value: { endpoints: service.endpointTools.registry.list() } }); return; }
    if (message.op === 'stop') {
      await runtime.shutdown(); evictAllEmbeddedSessionRunners(); await drainEmbeddedSessionRunnerShutdowns();
      await gateway.stop(); closeXopcDatabase(); process.send?.({ id: message.id, value: true }, () => process.exit(0)); return;
    }
    if (message.op === 'public' && !running) {
      running = true; calls = []; usageReads = [];
      const owner = randomUUID(), clientMessageId = randomUUID();
      const headers = {Authorization:`Bearer ${config.gateway.auth.token}`,'Content-Type':'application/json'};
      const baseUrl = `http://127.0.0.1:${config.gateway.port}`;
      const requestedEdit = process.env.XOPC_PAIR_DUAL_PALETTE === '1'
        ? 'In XopcInputBenchmark set Font color to Yellow and Background color to Light Yellow. Save both changes once and verify both saved values.'
        : process.env.XOPC_PAIR_PALETTE === '1'
        ? 'In XopcInputBenchmark choose the exact Font color Yellow, save once, and verify that the saved color is Yellow.'
        : 'In XopcInputBenchmark replace Benchmark text with exactly XOPC NETWORK VERIFIED, click Increment exactly once to reach Input count 1, and verify both values.';
      const task = `Find computer_use with tool_search if necessary, then use it and tool_manual. ${requestedEdit} Close the computer session. Use planner:"agent" and exec; do not use step/run. Await every ui.* call, including emitScreenshot; visual:true already attaches the image. Every exec that acts must first await ui.observe({}) and use that current snapshotId and element refs inside the same exec. Never copy snapshots between exec calls. Only this disposable app is authorized.`
        + (transitionInstruction || regionInstruction || ' Request a final visual:true observation and inspect the screenshot before claiming success.');
      const started = performance.now();
      const response = await fetch(`${baseUrl}/api/sessions/${owner}/inputs`, {method:'POST',headers,body:JSON.stringify({
        kind:'start',clientMessageId,creation:{agentId:'paired-ui',projectId:null,execution:null,temporary:true,model:modelRef,thinkingLevel:'off'},
        input:{content:task},origin:message.claim})});
      const accepted: any = await response.json();
      if(response.status !== 202) throw new Error(`PUBLIC_INPUT_${response.status}: ${JSON.stringify(accepted).slice(0,300)}`);
      let pollingRequests = 0;
      for(let n=0;n<180;n++) {
        await delay(1000);
        const polling = await fetch(`${baseUrl}/api/sessions/${owner}/input-state`,{headers});
        if(polling.status !== 200) throw new Error('PUBLIC_STATE_FAILED');
        await polling.json(); pollingRequests++;
        const input = findSessionInput(owner,clientMessageId);
        if(input && ['completed','failed','cancelled','suspended','interrupted'].includes(input.status)) {
          await Promise.allSettled(usageReads);
          running=false;
          process.send?.({id:message.id,value:{mode:'agent',transport:'public-session-input',elapsedMs:performance.now()-started,
            modelRef,ok:input.status==='completed',error:input.error,modelCalls:calls,cost:null,released:true,
            submission:{httpStatus:response.status,pollingRequests,inputStatus:input.status}}});
          return;
        }
      }
      throw new Error('PUBLIC_TURN_TIMEOUT');
    }
    if (message.op === 'palette-proof' && !running && process.env.XOPC_PAIR_PALETTE_PROOF === '1') {
      running = true;
      const owner = createConversation({ agentId: 'paired-ui', sourceChannel: 'webchat' }, join(root, 'workspace')).key;
      const runId = randomUUID();
      const started = performance.now();
      const desktop = service.endpointTools.registry.get(message.endpointId);
      if (desktop?.kind !== 'desktop') throw new Error('PAIR_DESKTOP_NOT_REGISTERED');
      fixtureOrigins.set(owner, desktop.endpointId);
      service.endpointTools.targets.select(owner, message.endpointId);
      bindComputerAgentTurn(owner, runId, model);
      try {
        const apps = await runtime.execute(owner, { op: 'discover', query: 'XopcInputBenchmark' });
        if (apps.apps?.length !== 1) throw new Error('PAIR_FIXTURE_APP_AMBIGUOUS');
        const opened = await runtime.execute(owner, { op: 'open', appRef: apps.apps[0].appRef, mode: 'control', prepare: true, planner: 'agent' });
        if (opened.status !== 'ready') throw new Error('PAIR_FIXTURE_APP_UNAVAILABLE');
        const program = await runtime.execute(owner, { op: 'exec', code: `
          const initial = await ui.observe({});
          const palette = await ui.resolve({snapshotId:initial.snapshotId, role:'AXPopUpButton', label:'Font color'});
          const selected = await ui.selectOption({snapshotId:initial.snapshotId,ref:palette.ref,label:'Yellow'});
          if (selected.status !== 'selected') throw Error('The selection and menu dismissal were not both observed.');
          const save = await ui.resolve({snapshotId:selected.snapshotId, role:'AXButton', label:'Save'});
          const persisted = await ui.act({snapshotId:selected.snapshotId, action:{kind:'activate',ref:save.ref},
            expect:{kind:'text',text:'Saved color: Yellow'}});
          if (persisted.verification?.status !== 'satisfied') throw Error('Save was not verified.');
          text({saved:true});
        ` }, undefined, { toolCallId: randomUUID() });
        const closed = await runtime.execute(owner, { op: 'close' });
        const receipts = program.receipts ?? [];
        const ok = program.status === 'program_completed' && receipts.length === 3 && receipts.every(receipt => receipt.dispatch === 'completed');
        process.send?.({id:message.id,value:{mode:'agent', transport:'fixture-orchestrated-program', elapsedMs:performance.now()-started,
          ok, error:program.errorCode, programCalls:1, completedInputs:receipts.filter(receipt => receipt.dispatch === 'completed').length,
          released:closed.status === 'stopped', modelCalls:[]}});
      } finally {
        await endComputerAgentTurn(owner, runId);
        fixtureOrigins.delete(owner);
        running = false;
      }
      return;
    }
    if (message.op !== 'run' || running) throw new Error('PAIR_BUSY');
    running = true; calls = []; usageReads = [];
    const owner = createConversation({ agentId: 'paired-ui', sourceChannel: 'webchat' }, join(root, 'workspace')).key;
    const desktop = service.endpointTools.registry.get(message.endpointId);
    if (desktop?.kind !== 'desktop') throw new Error('PAIR_DESKTOP_NOT_REGISTERED');
    fixtureOrigins.set(owner, desktop.endpointId);
    service.endpointTools.targets.select(owner, message.endpointId);
    const runId = randomUUID();
    const base = createComputerUseTool({ runtime, context: () => ({ conversationId: owner, runId }) });
    const toolCalls: Array<{ op: string; durationMs: number; ok: boolean; status?: string; errorCode?: string; scriptError?: string; codeHash?: string }> = [];
    const tool = { ...base, async execute(id: string, args: any, ...rest: any[]) {
      const started = performance.now(); let ok = false; let detail: any; process.send?.({progress:{op:args.op}});
      try { if ((message.mode === 'agent' && ['step','run','observe'].includes(args.op)) || (message.mode === 'gui' && args.op === 'exec')) throw new Error('PAIR_WRONG_PLANNER'); const result = await (base.execute as any)(id, args, ...rest); detail = result.details; await appendFile(join(root,'fixture-tool-debug.jsonl'), JSON.stringify({mode:message.mode,args,detail})+'\n',{mode:0o600}); ok = !result.isError && !detail?.errorCode && detail?.status !== 'program_error'; if (!ok) process.send?.({progress:{op:args.op,status:detail?.status,errorCode:detail?.errorCode,scriptError:detail?.scriptError}}); return result; }
      catch (error) { const rawFailure = error instanceof Error ? error.message : String(error); let failure: unknown = rawFailure.slice(0,250); try { const parsed = JSON.parse(rawFailure); detail = {status:parsed.status,errorCode:parsed.errorCode,scriptError:parsed.scriptError}; failure = detail; } catch {} await appendFile(join(root,'fixture-tool-debug.jsonl'), JSON.stringify({mode:message.mode,args,failure})+'\n',{mode:0o600}); process.send?.({progress:{op:args.op,failure}}); throw error; }
      finally { toolCalls.push({ op: args.op, durationMs: performance.now() - started, ok, status:detail?.status,errorCode:detail?.errorCode,scriptError:detail?.scriptError,
        ...(typeof args.code === 'string' ? { codeHash: createHash('sha256').update(args.code).digest('hex') } : {}) }); }
    } };
    const task = 'In XopcInputBenchmark, replace the Benchmark text field with exactly XOPC NETWORK VERIFIED, then click Increment exactly once so Input count becomes 1. Verify both the exact field value and the counter. Do not click Increment again if it already reads 1. Only use this disposable app; close the computer session when finished.';
    const mode = message.mode === 'agent' ? 'agent' : 'gui';
    const instruction = mode === 'agent'
      ? 'Use open with planner:"agent" and exec for UI operations. Write your own UI JavaScript from actual observations. Await every ui.* call, including emitScreenshot; observe({visual:true}) already attaches the image. After any script failure reopen and inspect current state; never replay completed inputs. Every exec that acts must first await ui.observe({}) and use the returned current snapshotId and element refs in that same exec; never copy snapshot IDs between calls. You may use observed refs from elements directly. Do not call step/run or observe(question).'
        + (transitionInstruction || ' Request visual:true in an observation so you inspect a real screenshot.')
      : 'Use open with planner:"gui" and the existing GUI-model run/step path. Do not call exec. Request an independent observe(question) to inspect the final window visually. Supply narrow native expectations to run and verify both requested states.';
    const started = performance.now();
    const result = await runXopcEmbeddedTurn({ conversationId: owner, runId,
      userMessage: { role: 'user', content: `${task}\nBenchmark protocol: ${instruction}`, timestamp: Date.now() }, model, modelRef,
      tools: [tool], systemPrompt: `You operate a disposable native benchmark app. Continue routine authorized actions autonomously. Never claim success without actual evidence. ${instruction}\n${computerUseManual}`,
      thinkingLevel: 'off', workspaceDir: join(root, 'workspace'), timeoutMs: Number(process.env.XOPC_PAIR_TIMEOUT_MS ?? 180_000),
      transcriptRuntime: new InMemoryTranscriptRuntime({ runtimeId: owner, cwd: join(root, 'workspace') }),
      isWorkspaceTrusted: () => true });
    const elapsedMs = performance.now() - started;
    await Promise.allSettled(usageReads);
    const closed = await runtime.execute(owner, { op: 'close' });
    fixtureOrigins.delete(owner);
    const report = runtime.getReport(owner);
    const value = { mode, elapsedMs, modelRef, ok: result.ok, error: result.errorMessage?.slice(0, 150),
      modelCalls: calls, mainModelRequests:calls.filter(c=>c.kind==='main').length, cost:null, toolCalls, report, released: closed.status === 'stopped',
      guiModelRequests: report?.counters.modelRequests ?? 0 };
    evictAllEmbeddedSessionRunners(); await drainEmbeddedSessionRunnerShutdowns(); running = false;
    process.send?.({ id: message.id, value });
  } catch (error) {
    fixtureOrigins.clear();
    running = false;
    process.send?.({ id: message.id, error: error instanceof Error ? error.message.slice(0, 250) : 'PAIR_GATEWAY_FAILED' });
  }
});
process.send?.({ ready: true });
