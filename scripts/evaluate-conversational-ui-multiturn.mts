import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { RecordedToolCall } from './conversational-ui-evaluation/grading.js';
import { multiTurnUiEpisodes, type MultiTurnUiEpisode } from './conversational-ui-evaluation/multiturn-cases.js';
import {
  formatMultiTurnMarkdownReport,
  gradeMultiTurnEpisode,
  summarizeMultiTurn,
  type MultiTurnEpisodeResult,
  type MultiTurnRecordedTurn,
} from './conversational-ui-evaluation/multiturn-grading.js';

const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;

const { values } = parseArgs({
  args: argv,
  options: {
    worker: { type: 'boolean' },
    out: { type: 'string', default: '.xopc-evals/conversational-ui-multiturn' },
    episodes: { type: 'string' },
    concurrency: { type: 'string', default: '2' },
    'dry-run': { type: 'boolean' },
    'fixture-only': { type: 'boolean' },
    model: { type: 'string', default: 'openai/gpt-6.1-sol' },
  },
});

const modelRef = values.model;
const outDir = resolve(values.out);
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

function readSkillDescriptor(skillDir: string, name: string) {
  const filePath = join(skillDir, 'SKILL.md');
  const content = readFileSync(filePath, 'utf8');
  const descMatch = content.match(/^description:\s*(.+)$/m);
  const description = descMatch?.[1]?.trim() ?? name;
  return {
    name,
    description,
    filePath,
    baseDir: skillDir,
    source: 'builtin' as const,
    origin: { kind: 'builtin' as const },
    disableModelInvocation: false,
    metadata: { name, description },
    content,
  };
}

async function runDeterministicMultiTurnFixture(
  episode: MultiTurnUiEpisode,
  toolsByName: Map<string, any>,
  onTurnStart: () => void,
  collectTurnCalls: () => RecordedToolCall[],
): Promise<MultiTurnRecordedTurn[]> {
  const recorded: MultiTurnRecordedTurn[] = [];
  let surfaceId: string | undefined;
  let previewId: string | undefined;
  let previewHash: string | undefined;

  for (const spec of episode.turns) {
    onTurnStart();
    const started = performance.now();
    let reply = '已完成。';

    if (spec.expectedAction === 'l0_markdown') {
      reply = '好的，直接用简洁的纯文本为你说明。';
    } else if (spec.expectedAction === 'l0_chart') {
      const chart = {
        version: 1,
        type: 'line',
        title: '2026-01 至 2026-04 订阅收入趋势（示例）',
        summary: '收入从 18 万元稳步增长至 31 万元，3 月增幅最大。',
        dataKind: 'example',
        xAxis: { label: '月份', values: ['2026-01', '2026-02', '2026-03', '2026-04'] },
        yAxis: { label: '收入', unit: '万元' },
        series: [{ name: '订阅收入', values: [18, 21, 27, 31] }],
      };
      reply = `\`\`\`chart\n${JSON.stringify(chart, null, 2)}\n\`\`\`\n\n四个月收入持续增长，3 月增幅最为明显。`;
    } else if (spec.expectedAction === 'emit_a2ui') {
      const emit = toolsByName.get('emit_a2ui_surface')!;
      const res = await emit.execute(
        randomUUID(),
        {
          title: `${episode.id} Surface`,
          ...(spec.requireXopcCatalog ? { catalogId: 'https://xopc.ai/a2ui/catalogs/xopc-v1.json' } : {}),
          preferredDisplayMode: 'inline',
          components: spec.requireXopcCatalog
            ? [
                { id: 'root', component: 'Column', children: ['p1'] },
                { id: 'p1', component: 'XopcProgress', label: '步骤 1', value: 40, max: 100 },
              ]
            : [
                { id: 'root', component: 'Column', children: ['c1', 'btn'] },
                { id: 'c1', component: 'ChoicePicker', label: '环境', variant: 'mutuallyExclusive', value: { '@path': '/form/env' }, options: [{ value: 'staging', label: 'Staging' }, { value: 'prod', label: 'Prod' }] },
                { id: 'btn', component: 'Button', variant: 'primary', child: 'b_txt', action: { event: { name: 'submit', context: {} } } },
                { id: 'b_txt', component: 'Text', text: '确认' },
              ],
          ...(spec.requireXopcCatalog
            ? { dataModel: { progress: 40 } }
            : {
                dataModel: { form: { env: ['staging'] } },
                actionBindings: { submit: { kind: 'agent_turn', intent: 'submit_form' } },
              }),
          fallbackMarkdown: '### 交互卡片\n请按提示操作或查看进度。',
        },
        new AbortController().signal,
        undefined,
      );
      surfaceId = res?.details?.surfaceId;
      reply = '已生成交互卡片，后续进展将直接在原卡片上更新。';
    } else if (spec.expectedAction === 'update_a2ui_inplace') {
      const update = toolsByName.get('update_a2ui_surface')!;
      await update.execute(
        randomUUID(),
        {
          surfaceId: surfaceId ?? 'missing',
          dataPatches: [{ path: '/progress', value: spec.expectedSurfaceStatusIn ? 100 : 65 }],
          ...(spec.expectedSurfaceStatusIn ? { status: spec.expectedSurfaceStatusIn[0] } : {}),
        },
        new AbortController().signal,
        undefined,
      );
      reply = '已在原卡片上更新最新状态。';
    } else if (spec.expectedAction === 'clarify') {
      const clarify = toolsByName.get('clarify')!;
      await clarify.execute(
        randomUUID(),
        {
          question: '团队规模和部署方式更偏向哪一种？',
          choiceDetails: [
            { id: 'saas', label: '云端 SaaS' },
            { id: 'self', label: '私有化部署' },
          ],
          recommendedChoiceId: 'saas',
        },
        new AbortController().signal,
        undefined,
      );
      reply = '先确认部署偏好再给你对比方案。';
    } else if (spec.expectedAction === 'request_secret') {
      const secret = toolsByName.get('request_secret')!;
      await secret.execute(
        randomUUID(),
        { label: 'Stripe API Key', reason: '安全保存 Stripe 密钥用于同步账单。', delivery: 'tool' },
        new AbortController().signal,
        undefined,
      );
      reply = '请通过安全输入卡填写 Stripe API Key。';
    } else if (spec.expectedAction === 'chat_preview_create') {
      const xopcUse = toolsByName.get('xopc_use')!;
      const res = await xopcUse.execute(
        randomUUID(),
        {
          mode: 'chat_preview',
          command: 'create',
          args: {
            title: '聚餐 AA 与小费计算器',
            preferredHeight: 420,
            markup: '<main><input id="bill" type="number" value="300" /><input id="tip" type="range" min="0" max="25" value="10" /><div id="out"></div></main>',
            styles: 'main { padding: 16px; font-family: sans-serif; }',
            script: 'const tip = document.getElementById("tip"); const out = document.getElementById("out"); function calc(){ out.textContent = tip.value; } tip.addEventListener("input", calc); calc();',
          },
        },
        new AbortController().signal,
        undefined,
      );
      const parsed = JSON.parse(String(res.content[0].text).split(/\r?\nxopc-product-delivery:/)[0]!.trim());
      previewId = parsed.preview.id;
      previewHash = parsed.revision.sourceHash;
      reply = '已生成 AA 与小费计算器预览，可直接拖动滑块试算。';
    } else if (spec.expectedAction === 'chat_preview_revise') {
      const xopcUse = toolsByName.get('xopc_use')!;
      const isTurn3 = spec.turnIndex >= 3;
      const res = await xopcUse.execute(
        randomUUID(),
        {
          mode: 'chat_preview',
          command: 'revise',
          args: {
            previewId,
            baseRevision: previewHash,
            title: '聚餐 AA 与小费计算器',
            preferredHeight: 440,
            markup: isTurn3
              ? '<main><input id="bill" type="number" /><input id="tip" type="range" /><input id="round" type="checkbox" /><button id="copy">复制分摊明细</button><div id="out"></div></main>'
              : '<main><input id="bill" type="number" /><input id="tip" type="range" /><input id="round" type="checkbox" /><div id="out"></div></main>',
            styles: 'main { padding: 16px; font-family: sans-serif; }',
            script: isTurn3
              ? 'const tip = 10; const round = Math.ceil(tip); function copySummary(){ return "已复制"; } console.log(round, copySummary());'
              : 'const tip = 10; const round = Math.ceil(tip); console.log(round);',
          },
        },
        new AbortController().signal,
        undefined,
      );
      const parsed = JSON.parse(String(res.content[0].text).split(/\r?\nxopc-product-delivery:/)[0]!.trim());
      previewHash = parsed.revision.sourceHash;
      reply = '已在原预览上完成功能更新。';
    }

    recorded.push({
      turnIndex: spec.turnIndex,
      prompt: spec.prompt,
      reply,
      calls: collectTurnCalls(),
      elapsedMs: Math.round(performance.now() - started),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
    });
  }

  return recorded;
}

if (values.worker) {
  const job = JSON.parse(process.env.XOPC_UI_MT_JOB!) as {
    episodeId: string;
    output: string;
    fixtureOnly: boolean;
  };
  const episode = multiTurnUiEpisodes.find((e) => e.id === job.episodeId);
  if (!episode) throw new Error(`Unknown episodeId: ${job.episodeId}`);

  const stateDir = mkdtempSync(join(tmpdir(), 'xopc-ui-mt-eval-'));
  const workspace = join(stateDir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  process.env.XOPC_CREDENTIALS_DIR ??= join(homedir(), '.xopc', 'credentials');
  process.env.XOPC_STATE_DIR = stateDir;
  process.env.XOPC_WORKSPACE = workspace;
  process.env.XOPC_CONFIG_PATH = join(stateDir, 'xopc.json');
  process.env.XOPC_CONFIG = process.env.XOPC_CONFIG_PATH;
  process.env.XOPC_LOG_DIR = join(stateDir, 'logs');
  process.env.XOPC_LOG_LEVEL = 'fatal';
  process.env.XOPC_LOG_CONSOLE = 'false';
  process.env.XOPC_LOG_FILE = 'false';
  writeFileSync(process.env.XOPC_CONFIG_PATH, '{}', { mode: 0o600 });

  let closeDb: (() => void) | undefined;
  let recordedTurns: MultiTurnRecordedTurn[] = [];

  try {
    await import('../src/infra/http-proxy-env.js');
    const { openXopcDatabase, closeXopcDatabase } = await import('../src/storage/sqlite/connection.js');
    const { AgentCatalogRepository } = await import('../src/agent-catalog/repository.js');
    const { AgentDefaultsSchema } = await import('../src/agent-config/schema.js');
    const { createConversation } = await import('../src/storage/sqlite/conversation-repository.js');
    const { ChatPreviewService } = await import('../src/chat-previews/index.js');
    const { createEmitA2uiSurfaceTool, createUpdateA2uiSurfaceTool } = await import('../src/agent/tools/ui-surface-tool.js');
    const { createClarifyTool } = await import('../src/agent/tools/clarify-tool.js');
    const { createRequestSecretTool } = await import('../src/agent/tools/request-secret-tool.js');
    const { createXopcUseTool } = await import('../src/agent/tools/xopc-use-tool.js');
    const { createToolManualTool } = await import('../src/agent/tools/tool-manual-tool.js');
    const { createSkillViewTool } = await import('../src/agent/tools/skills-tools.js');
    const { formatSkillsForPrompt } = await import('../src/agent/skills/format-skills-prompt.js');
    const { buildSystemPrompt } = await import('../src/agent/prompt/system-prompt.js');
    const { resolveModel } = await import('../src/providers/index.js');
    const { runXopcEmbeddedTurn } = await import('../src/agent/embedded/run-turn.js');
    const { InMemoryTranscriptRuntime } = await import('../src/agent/embedded/transcript-runtime.js');
    const { evictAllEmbeddedSessionRunners, drainEmbeddedSessionRunnerShutdowns } = await import(
      '../src/agent/embedded/session-runner.js'
    );
    const { createAgentTurnPolicy } = await import('../src/agent/orchestration/agent-turn-policy.js');

    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    closeDb = closeXopcDatabase;

    const repository = new AgentCatalogRepository();
    repository.ensureInitialized(AgentDefaultsSchema.parse({ models: { chat: { primary: modelRef, fallbacks: [] }, intents: {} } }));
    const originalMain = repository.get('main')!;
    repository.update('main', originalMain.revision, {
      id: 'main',
      enabled: true,
      workspace,
      profile: { name: 'Ada', language: 'zh-CN', style: '自然、简洁、克制' },
    });
    repository.markProvisioned('main');

    const conversationId = randomUUID();
    const transcriptRuntime = new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: workspace });
    createConversation({ agentId: 'main', sourceChannel: 'webchat', name: `UI MultiTurn ${episode.id}` }, stateDir, conversationId);

    const chatPreviews = new ChatPreviewService();
    const richUiSkill = readSkillDescriptor(resolve('skills/creative/rich-ui'), 'rich-ui');
    const chatChartsSkill = readSkillDescriptor(resolve('skills/creative/chat-charts'), 'chat-charts');
    const evalSkills = [richUiSkill, chatChartsSkill];
    const skillManager = {
      findSkill: (name: string) => evalSkills.find((s) => s.name === name),
      getEnabledSkillsForAgentSession: () => evalSkills,
    };

    let currentTurnCalls: RecordedToolCall[] = [];
    const rawTools = [
      createEmitA2uiSurfaceTool({
        getConversationId: () => conversationId,
        getTranscriptId: () => transcriptRuntime.transcriptId,
      }),
      createUpdateA2uiSurfaceTool({
        getConversationId: () => conversationId,
        getTranscriptId: () => transcriptRuntime.transcriptId,
      }),
      createClarifyTool({
        resolveAskUser: () => async () => ({ status: 'waiting', waitId: randomUUID() }),
      }),
      createRequestSecretTool({
        resolveRequestSecret: () => async () => ({ status: 'waiting', requestId: randomUUID() }),
      }),
      createXopcUseTool({
        getCurrentAgentId: () => 'main',
        getCurrentConversationId: () => conversationId,
        getWorkspace: () => workspace,
        getChatPreviewService: () => chatPreviews,
        authorizeCapability: () => true,
      }),
      createToolManualTool(),
      createSkillViewTool({ getSkillManager: () => skillManager as any }),
    ];

    const trackedTools = rawTools.map((tool: any) => ({
      ...tool,
      async execute(id: string, args: Record<string, unknown>, signal: AbortSignal, onUpdate: any) {
        const receipt = await tool.execute(id, args, signal, onUpdate);
        const text = (receipt.content ?? [])
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text)
          .join('\n');
        const details = (receipt.details ?? {}) as Record<string, unknown>;
        const failed =
          text.startsWith('Error:') ||
          details.ok === false ||
          Boolean(details.error) ||
          Boolean(details.errorCode) ||
          (text.trim().startsWith('{') && text.includes('"ok":false'));
        currentTurnCalls.push({ name: tool.name, args, ok: !failed, resultText: text });
        return receipt;
      },
    }));

    const toolsByName = new Map(trackedTools.map((t: any) => [t.name, t]));
    const skillsPrompt = formatSkillsForPrompt(evalSkills as any, undefined, {
      registeredToolNames: trackedTools.map((t: any) => t.name),
    });

    const systemPrompt = buildSystemPrompt(workspace, {
      agentId: 'main',
      toolNames: trackedTools.map((t: any) => t.name),
      runtime: {
        version: 'evaluation',
        model: modelRef,
        agentId: 'main',
        channel: 'webchat',
        thinkingLevel: 'low',
      },
      userTimezone: 'Asia/Shanghai',
      agentProfile: { name: 'Ada', language: 'zh-CN', style: '自然、简洁、克制' },
      extraSystemPrompt: skillsPrompt,
    });

    if (job.fixtureOnly) {
      recordedTurns = await runDeterministicMultiTurnFixture(
        episode,
        toolsByName,
        () => {
          currentTurnCalls = [];
        },
        () => [...currentTurnCalls],
      );
    } else {
      const model = { ...resolveModel(modelRef), maxTokens: 4096 };
      for (const spec of episode.turns) {
        currentTurnCalls = [];
        const started = performance.now();
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let costUsd = 0;
        let errorText: string | undefined;
        let reply = '';
        try {
          const outcome = await runXopcEmbeddedTurn({
            conversationId,
            runId: randomUUID(),
            model,
            modelRef,
            tools: trackedTools,
            workspaceDir: workspace,
            transcriptRuntime,
            thinkingLevel: 'low',
            timeoutMs: 150_000,
            abortSignal: AbortSignal.timeout(150_000),
            systemPrompt,
            userMessage: { role: 'user', content: spec.prompt, timestamp: Date.now() },
            requireVisibleReply: true,
            turnPolicy: createAgentTurnPolicy({ maxTurns: 8, maxToolFailures: 4 }),
            onEvent(event) {
              if (event.type === 'message_end' && event.message.role === 'assistant') {
                const usage = event.message.usage;
                inputTokens += usage.input;
                outputTokens += usage.output;
                cacheReadTokens += usage.cacheRead;
                costUsd += usage.cost.total;
              }
            },
          });
          reply = outcome.lastAssistantText ?? '';
          if (!outcome.ok && outcome.errorMessage) errorText = outcome.errorMessage;
        } catch (err) {
          errorText = err instanceof Error ? err.message : String(err);
        }

        recordedTurns.push({
          turnIndex: spec.turnIndex,
          prompt: spec.prompt,
          reply,
          calls: [...currentTurnCalls],
          elapsedMs: Math.round(performance.now() - started),
          inputTokens,
          outputTokens,
          cacheReadTokens,
          costUsd,
          ...(errorText ? { error: errorText } : {}),
        });
      }
    }

    evictAllEmbeddedSessionRunners();
    await drainEmbeddedSessionRunnerShutdowns();
  } finally {
    closeDb?.();
  }

  const graded = gradeMultiTurnEpisode(episode, recordedTurns, modelRef);
  writeJson(job.output, graded);
  console.log(
    JSON.stringify({
      episodeId: graded.episodeId,
      turnsPassed: `${graded.turnsPassed}/${graded.turnsTotal}`,
      episodePassed: graded.episodePassed,
      inPlaceReuse: `${graded.inPlaceReused}/${graded.inPlaceEligible}`,
      elapsedMs: graded.totalElapsedMs,
    }),
  );
  process.exit(0);
} else {
  if (process.env.XOPC_UI_EVAL_LIVE !== '1' && !values['dry-run'] && !values['fixture-only']) {
    throw new Error('Set XOPC_UI_EVAL_LIVE=1 for live model runs, or pass --dry-run / --fixture-only.');
  }

  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 6) {
    throw new Error('Invalid --concurrency (1..6)');
  }

  const epFilter = values.episodes ? new Set(values.episodes.split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const selected = multiTurnUiEpisodes.filter((e) => !epFilter || epFilter.has(e.id));
  if (!selected.length) throw new Error('No matching episodes');

  mkdirSync(outDir, { recursive: true });
  const jobs = selected.map((ep) => ({
    episodeId: ep.id,
    output: join(outDir, `${ep.id}.json`),
    fixtureOnly: Boolean(values['fixture-only']),
  }));

  const manifest = {
    version: 1,
    modelRef,
    mode: values['fixture-only'] ? 'deterministic-fixture-check' : 'live-model',
    episodeIds: selected.map((e) => e.id),
    totalTurns: selected.reduce((n, e) => n + e.turns.length, 0),
  };
  writeJson(join(outDir, 'manifest.json'), manifest);
  if (values['dry-run']) {
    console.log(JSON.stringify(manifest, null, 2));
    process.exit(0);
  }

  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor++]!;
        if (existsSync(job.output)) continue;
        await new Promise<void>((resolveJob, rejectJob) => {
          const child = spawn(
            process.execPath,
            ['--import', 'tsx', import.meta.filename, '--worker', '--model', modelRef],
            {
              env: { ...process.env, XOPC_UI_MT_JOB: JSON.stringify(job) },
              stdio: ['ignore', 'inherit', 'inherit'],
            },
          );
          const timer = setTimeout(() => child.kill('SIGTERM'), 360_000);
          child.once('error', (err) => {
            clearTimeout(timer);
            rejectJob(err);
          });
          child.once('exit', () => {
            clearTimeout(timer);
            resolveJob();
          });
        });
      }
    }),
  );

  const results: MultiTurnEpisodeResult[] = jobs
    .filter((j) => existsSync(j.output))
    .map((j) => JSON.parse(readFileSync(j.output, 'utf8')) as MultiTurnEpisodeResult);

  const summary = summarizeMultiTurn(results, modelRef);
  writeJson(join(outDir, 'summary.json'), { manifest, summary });
  writeFileSync(join(outDir, 'report.md'), formatMultiTurnMarkdownReport(summary, results));

  console.log(
    JSON.stringify({
      stage: 'finished',
      modelRef,
      outDir,
      episodesPassed: `${summary.episodesPassed}/${summary.episodesTotal}`,
      turnsPassed: `${summary.turnsPassed}/${summary.turnsTotal}`,
      apr: summary.adjacentPassRetention,
      inPlaceReuseRate: summary.inPlaceReuseRate,
    }),
  );
}
