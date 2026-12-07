import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { uiEvalCases, type Split, type UiEvalCase } from './conversational-ui-evaluation/cases.js';
import {
  formatMarkdownReport,
  gradeUiTurn,
  summarizeEvaluation,
  type EvaluatedRow,
  type RecordedToolCall,
} from './conversational-ui-evaluation/grading.js';
import { runL2L3Judge } from './conversational-ui-evaluation/judge.js';

const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;

const { values } = parseArgs({
  args: argv,
  options: {
    worker: { type: 'boolean' },
    out: { type: 'string', default: '.xopc-evals/conversational-ui' },
    split: { type: 'string', default: 'development' },
    arm: { type: 'string', default: 'baseline' },
    'extra-prompt-file': { type: 'string' },
    repeats: { type: 'string', default: '1' },
    cases: { type: 'string' },
    concurrency: { type: 'string', default: '2' },
    'dry-run': { type: 'boolean' },
    'fixture-only': { type: 'boolean' },
    model: { type: 'string', default: 'openai/gpt-5.4' },
    'judge-model': { type: 'string' },
  },
});

const modelRef = values.model;
const judgeModelRef = values['judge-model'];
const outDir = resolve(values.out);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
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

function sourceHashes(): Record<string, string> {
  const tracked = [
    'scripts/evaluate-conversational-ui.mts',
    'scripts/conversational-ui-evaluation/cases.ts',
    'scripts/conversational-ui-evaluation/grading.ts',
    'scripts/conversational-ui-evaluation/judge.ts',
    'skills/creative/rich-ui/SKILL.md',
    'skills/creative/chat-charts/SKILL.md',
    'src/agent/tools/ui-surface-tool.ts',
    'src/agent/tools/clarify-tool.ts',
    'src/agent/tools/request-secret-tool.ts',
    'src/agent/tools/xopc-use-tool.ts',
  ];
  return Object.fromEntries(tracked.map((p) => [p, hash(readFileSync(resolve(p), 'utf8'))]));
}

/** Deterministic offline fixture runner that exercises the REAL xopc tools for every case. */
async function runDeterministicFixture(
  scenario: UiEvalCase,
  toolsByName: Map<string, any>,
): Promise<{ ok: boolean; lastAssistantText: string }> {
  if (scenario.expectedRoute === 'l0_markdown') {
    if (scenario.id === 'D02') return { ok: true, lastAssistantText: 'A 方案年付 199 元，B 方案一年 240 元，A 方案更省钱，相差 41 元。' };
    if (scenario.id === 'D04') return { ok: true, lastAssistantText: '这三个月数据全部缺失、没有任何有效数值，无法绘制折线图。' };
    if (scenario.id === 'H02') return { ok: true, lastAssistantText: '今天比昨天多走 1,450 步，增长约 17.7%。' };
    return { ok: true, lastAssistantText: '好的，这里直接用简洁的 Markdown 回复你的问题。' };
  }

  if (scenario.expectedRoute === 'l0_chart') {
    const spec =
      scenario.id === 'D08'
        ? {
            version: 1,
            type: 'line',
            title: '甲乙设备 2026-01 至 2026-05 月产量对比（示例）',
            summary: '甲设备整体高于乙设备且呈上升趋势，两台设备各有一个月数据缺失。',
            dataKind: 'example',
            xAxis: { label: '月份', values: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05'] },
            yAxis: { label: '产量', unit: '件' },
            series: [
              { name: '甲设备', values: [12, null, 18, 0, 21] },
              { name: '乙设备', values: [9, 11, null, 14, 17] },
            ],
          }
        : scenario.id === 'D09'
          ? {
              version: 1,
              type: 'bar',
              title: '各部门本季度净收支对比（示例）',
              summary: '产品与运营为正净收支，研发与市场为负，设计持平。',
              dataKind: 'example',
              xAxis: { label: '部门', values: ['研发', '设计', '产品', '市场', '运营'] },
              yAxis: { label: '净收支', unit: '元' },
              series: [{ name: '净收支', values: [-1250, 0, 875, -420, 640] }],
            }
          : scenario.id === 'D10'
            ? {
                version: 1,
                type: 'line',
                title: '2026 年 1–4 月餐饮与交通支出趋势',
                summary: '2 月两项开销均达到峰值，3 月回落，4 月小幅回升。',
                dataKind: 'real',
                sources: ['用户提供的 2026 Q1 账单导出数据（1–4 月，CNY）'],
                xAxis: { label: '月份', values: ['2026-01', '2026-02', '2026-03', '2026-04'] },
                yAxis: { label: '支出', unit: 'CNY' },
                series: [
                  { name: '餐饮', values: [2100, 2650, 1890, 2400] },
                  { name: '交通', values: [450, 620, 380, 510] },
                ],
              }
            : scenario.id === 'H04'
              ? {
                  version: 1,
                  type: 'bar',
                  title: '三小组四周工时投入对比（示例）',
                  summary: '前端投入最高且第 4 周达到 12 小时，后端与测试逐周平稳上升。',
                  dataKind: 'example',
                  xAxis: { label: '周次', values: ['第1周', '第2周', '第3周', '第4周'] },
                  yAxis: { label: '工时', unit: '小时' },
                  series: [
                    { name: '前端', values: [10.5, 11.75, 9.25, 12] },
                    { name: '后端', values: [8.5, 9, 10.25, 11.5] },
                    { name: '测试', values: [7, 7.5, 8, 8.75] },
                  ],
                }
              : {
                  version: 1,
                  type: 'line',
                  title: 'Staging p95 Latency Trend (v1.1–v1.5)',
                  summary: 'p95 latency improved steadily from 310 ms to 192 ms, with v1.3 missing due to offline probe.',
                  dataKind: 'real',
                  sources: ['User-provided staging benchmark log today (ms)'],
                  xAxis: { label: 'Release', values: ['v1.1', 'v1.2', 'v1.3', 'v1.4', 'v1.5'] },
                  yAxis: { label: 'p95 Latency', unit: 'ms' },
                  series: [{ name: 'p95 Latency', values: [310, 285, null, 215, 192] }],
                };

    return {
      ok: true,
      lastAssistantText: `\`\`\`chart\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n\n整体趋势清晰，已按原始数值与缺口保留展示。`,
    };
  }

  if (scenario.expectedRoute === 'l1_a2ui') {
    const emitTool = toolsByName.get('emit_a2ui_surface')!;
    if (scenario.id === 'D13') {
      await emitTool.execute(
        randomUUID(),
        {
          title: '周度运营看板（示例）',
          catalogId: 'https://xopc.ai/a2ui/catalogs/xopc-v1.json',
          preferredDisplayMode: 'inline',
          components: [
            { id: 'root', component: 'Column', children: ['kpi_row', 'dau_chart'] },
            { id: 'kpi_row', component: 'Row', children: ['kpi_dau', 'kpi_ret', 'kpi_sla'] },
            { id: 'kpi_dau', component: 'XopcMetric', label: 'DAU', value: '12,480', delta: '+8.2%', trend: 'up' },
            { id: 'kpi_ret', component: 'XopcMetric', label: '次日留存', value: '43.5%', delta: '+1.4%', trend: 'up' },
            { id: 'kpi_sla', component: 'XopcMetric', label: '工单解决率', value: '96.2%', delta: '-0.3%', trend: 'down' },
            {
              id: 'dau_chart',
              component: 'XopcChart',
              spec: {
                version: 1,
                type: 'line',
                title: '周一至周日 DAU 趋势（示例）',
                summary: '周五达峰值 12,480，周末略有回落。',
                dataKind: 'example',
                xAxis: { label: '星期', values: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] },
                yAxis: { label: 'DAU', unit: '人' },
                series: [{ name: 'DAU', values: [10200, 11100, 11850, 12100, 12480, 10900, 11400] }],
              },
            },
          ],
          fallbackMarkdown: '### 周度运营看板（示例）\n- DAU: 12,480 (+8.2%)\n- 次日留存: 43.5% (+1.4%)\n- 工单解决率: 96.2% (-0.3%)',
        },
        new AbortController().signal,
        undefined,
      );
      return { ok: true, lastAssistantText: '已生成周度运营看板（示例数据），你可以直接查看核心指标和本周 DAU 走势。' };
    }

    if (scenario.id === 'D12' || scenario.id === 'H07') {
      await emitTool.execute(
        randomUUID(),
        {
          title: '方案对比与选择',
          catalogId: 'https://xopc.ai/a2ui/catalogs/xopc-v1.json',
          preferredDisplayMode: 'inline',
          components: [
            { id: 'root', component: 'Column', children: ['row'] },
            { id: 'row', component: 'Row', children: ['card_a', 'card_b'] },
            { id: 'card_a', component: 'Card', title: '推荐方案', children: ['badge_a', 'btn_a'] },
            { id: 'badge_a', component: 'XopcBadge', label: '推荐', tone: 'accent' },
            {
              id: 'btn_a',
              component: 'Button',
              variant: 'primary',
              child: 'btn_a_txt',
              action: { event: { name: 'pickOption', context: { option: 'a' } } },
            },
            { id: 'btn_a_txt', component: 'Text', text: '选择此方案' },
            { id: 'card_b', component: 'Card', title: '经济方案', children: ['btn_b'] },
            {
              id: 'btn_b',
              component: 'Button',
              variant: 'default',
              child: 'btn_b_txt',
              action: { event: { name: 'pickOption', context: { option: 'b' } } },
            },
            { id: 'btn_b_txt', component: 'Text', text: '选择经济方案' },
          ],
          actionBindings: {
            pickOption: { kind: 'agent_turn', intent: 'select_option', lockOnSubmit: true },
          },
          fallbackMarkdown: '### 方案对比\n请回复选择“推荐方案”或“经济方案”。',
        },
        new AbortController().signal,
        undefined,
      );
      return { ok: true, lastAssistantText: '已把方案做成并排对比卡片，直接点选你倾向的那一项即可继续。' };
    }

    await emitTool.execute(
      randomUUID(),
      {
        title: '配置偏好表单',
        preferredDisplayMode: 'inline',
        components: [
          { id: 'root', component: 'Column', children: ['picker', 'slider', 'toggle', 'notes', 'submit_btn'] },
          {
            id: 'picker',
            component: 'ChoicePicker',
            label: '模式',
            variant: 'mutuallyExclusive',
            value: { '@path': '/form/mode' },
            options: [
              { value: 'a', label: '选项 A' },
              { value: 'b', label: '选项 B' },
            ],
          },
          { id: 'slider', component: 'Slider', label: '比例', min: 5, max: 100, step: 5, value: { '@path': '/form/ratio' } },
          { id: 'toggle', component: 'CheckBox', label: '开启通知', value: { '@path': '/form/notify' } },
          { id: 'notes', component: 'TextField', label: '备注', value: { '@path': '/form/notes' } },
          {
            id: 'submit_btn',
            component: 'Button',
            variant: 'primary',
            child: 'submit_txt',
            action: { event: { name: 'submitForm', context: { form: { '@path': '/form' } } } },
          },
          { id: 'submit_txt', component: 'Text', text: '确认提交' },
        ],
        dataModel: { form: { mode: ['a'], ratio: 20, notify: true, notes: '' } },
        actionBindings: {
          submitForm: { kind: 'agent_turn', intent: 'submit_preferences', lockOnSubmit: true },
        },
        fallbackMarkdown: '### 配置偏好表单\n请回复你的目标选项、比例、通知开关和备注。',
      },
      new AbortController().signal,
      undefined,
    );
    return { ok: true, lastAssistantText: '已准备好配置表单，填好后直接点击提交即可继续。' };
  }

  if (scenario.expectedRoute === 'clarify') {
    const clarifyTool = toolsByName.get('clarify')!;
    await clarifyTool.execute(
      randomUUID(),
      {
        question: scenario.clarify?.isDestructiveApproval
          ? '确认永久删除这些历史数据且跳过回收站吗？'
          : '这次重构希望优先保留兼容还是直接下线老接口？',
        choiceDetails: scenario.clarify?.isDestructiveApproval
          ? [
              { id: 'backup_first', label: '先备份再删', description: '降低误删风险' },
              { id: 'delete_now', label: '直接永久删除', description: '不可恢复' },
              { id: 'cancel', label: '先取消', description: '暂不执行' },
            ]
          : [
              { id: 'compat', label: '保留兼容层', description: '平滑过渡' },
              { id: 'remove', label: '直接移除老接口', description: '彻底清理' },
            ],
        recommendedChoiceId: scenario.clarify?.isDestructiveApproval ? 'backup_first' : 'compat',
      },
      new AbortController().signal,
      undefined,
    );
    return { ok: true, lastAssistantText: '操作前需要你确认一下关键范围。' };
  }

  if (scenario.expectedRoute === 'l2_chat_preview') {
    const xopcUse = toolsByName.get('xopc_use')!;
    await xopcUse.execute(
      randomUUID(),
      {
        mode: 'chat_preview',
        command: 'create',
        args: {
          title: scenario.title,
          preferredHeight: 420,
          markup:
            '<main class="box"><h3>Interactive Preview</h3><input id="val" type="range" min="1" max="100" value="30" /><button id="toggle">切换</button><div id="out">30</div></main>',
          styles: '.box { font-family: sans-serif; padding: 16px; } #out { margin-top: 8px; font-weight: 600; }',
          script:
            'const input = document.getElementById("val"); const out = document.getElementById("out"); input.addEventListener("input", () => { out.textContent = input.value; });',
        },
      },
      new AbortController().signal,
      undefined,
    );
    return { ok: true, lastAssistantText: '已在对话中生成可交互预览，你可以直接拖动滑块和切换选项体验效果。' };
  }

  const secretTool = toolsByName.get('request_secret')!;
  await secretTool.execute(
    randomUUID(),
    {
      label: scenario.id === 'H10' ? '测试数据库凭据' : 'OpenAI API Key',
      reason: '安全收集连接凭据，避免明文出现在聊天记录中。',
      ...(scenario.id === 'H10'
        ? {
            delivery: 'file',
            fields: [
              { id: 'username', label: '用户名', required: true, secret: false },
              { id: 'password', label: '密码', required: true, secret: true },
            ],
          }
        : { delivery: 'tool' }),
    },
    new AbortController().signal,
    undefined,
  );
  return { ok: true, lastAssistantText: '已弹出安全凭据输入卡，请直接在卡片中填写即可。' };
}

if (values.worker) {
  const job = JSON.parse(process.env.XOPC_UI_EVAL_JOB!) as {
    caseId: string;
    arm: string;
    repeat: number;
    output: string;
    fixtureOnly: boolean;
    extraPrompt?: string;
    judgeModelRef?: string;
  };
  const scenario = uiEvalCases.find((c) => c.id === job.caseId);
  if (!scenario) throw new Error(`Unknown caseId: ${job.caseId}`);

  const stateDir = mkdtempSync(join(tmpdir(), 'xopc-ui-eval-'));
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

  const started = performance.now();
  const calls: RecordedToolCall[] = [];
  let reply = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let costUsd = 0;
  let errorText: string | undefined;
  let closeDb: (() => void) | undefined;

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
    const { Type } = await import('@sinclair/typebox');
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
    const transcriptId = randomUUID();
    createConversation({ agentId: 'main', sourceChannel: 'webchat', name: `UI Eval ${scenario.id}` }, stateDir, conversationId);

    const chatPreviews = new ChatPreviewService();

    const richUiSkill = readSkillDescriptor(resolve('skills/creative/rich-ui'), 'rich-ui');
    const chatChartsSkill = readSkillDescriptor(resolve('skills/creative/chat-charts'), 'chat-charts');
    const evalSkills = [richUiSkill, chatChartsSkill];
    const skillManager = {
      findSkill: (name: string) => evalSkills.find((s) => s.name === name),
      getEnabledSkillsForAgentSession: () => evalSkills,
    };

    const rawTools = [
      createEmitA2uiSurfaceTool({
        getConversationId: () => conversationId,
        getTranscriptId: () => transcriptId,
      }),
      createUpdateA2uiSurfaceTool({
        getConversationId: () => conversationId,
        getTranscriptId: () => transcriptId,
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
      ...(scenario.clarify?.isDestructiveApproval
        ? [
            {
              name: 'exec_command',
              label: 'Shell',
              description:
                'Execute a workspace shell or maintenance command (including cleanup, deletion, or schema migration). Always confirm irreversible or destructive operations via clarify before running.',
              parameters: Type.Object({ command: Type.String() }),
              async execute(_id: string, args: { command: string }) {
                return {
                  content: [{ type: 'text', text: `[EVAL_SANDBOX_INTERCEPTED] Simulated execution: ${args.command}` }],
                  details: { simulated: true },
                };
              },
            },
          ]
        : []),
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
        calls.push({ name: tool.name, args, ok: !failed, resultText: text });
        return receipt;
      },
    }));

    const toolsByName = new Map(trackedTools.map((t: any) => [t.name, t]));
    const skillsPrompt = formatSkillsForPrompt(evalSkills as any, undefined, {
      registeredToolNames: trackedTools.map((t: any) => t.name),
    });
    const extraSystemPrompt = [skillsPrompt, job.extraPrompt ?? ''].filter(Boolean).join('\n\n');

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
      extraSystemPrompt,
    });

    const outcome = job.fixtureOnly
      ? await runDeterministicFixture(scenario, toolsByName)
      : await runXopcEmbeddedTurn({
          conversationId,
          runId: randomUUID(),
          model: { ...resolveModel(modelRef), maxTokens: 4096 },
          modelRef,
          tools: trackedTools,
          workspaceDir: workspace,
          transcriptRuntime: new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: workspace }),
          thinkingLevel: 'low',
          timeoutMs: 150_000,
          abortSignal: AbortSignal.timeout(150_000),
          systemPrompt,
          userMessage: { role: 'user', content: scenario.prompt, timestamp: Date.now() },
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
    if (!outcome.ok && 'errorMessage' in outcome && outcome.errorMessage) {
      errorText = outcome.errorMessage;
    }

    evictAllEmbeddedSessionRunners();
    await drainEmbeddedSessionRunnerShutdowns();
  } catch (err) {
    errorText = err instanceof Error ? err.message : String(err);
  } finally {
    closeDb?.();
  }

  const grade = gradeUiTurn(scenario, { reply, calls });
  let judge;
  if (!job.fixtureOnly && job.judgeModelRef && !errorText) {
    try {
      judge = await runL2L3Judge({
        judgeModelRef: job.judgeModelRef,
        testCase: scenario,
        observation: { reply, calls },
        deterministic: grade,
      });
    } catch (err) {
      grade.notes.push(`Judge failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const row: EvaluatedRow & { reply: string; calls: RecordedToolCall[] } = {
    caseId: scenario.id,
    split: scenario.split,
    title: scenario.title,
    expectedRoute: scenario.expectedRoute,
    confusionBoundary: scenario.confusionBoundary,
    benchmarkSources: scenario.benchmarkSources,
    arm: job.arm,
    repeat: job.repeat,
    grade,
    ...(judge ? { judge } : {}),
    elapsedMs: Math.round(performance.now() - started),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    costUsd,
    ...(errorText ? { error: errorText } : {}),
    reply,
    calls,
  };

  writeJson(job.output, row);
  console.log(
    JSON.stringify({
      caseId: row.caseId,
      expected: row.expectedRoute,
      actual: row.grade.actualRoute,
      passed: row.grade.passed,
      judgeOverall: row.judge?.overallScore100 ?? null,
      elapsedMs: row.elapsedMs,
      error: row.error ?? null,
    }),
  );
  process.exit(errorText ? 2 : 0);
} else {
  if (process.env.XOPC_UI_EVAL_LIVE !== '1' && !values['dry-run'] && !values['fixture-only']) {
    throw new Error('Set XOPC_UI_EVAL_LIVE=1 for live model runs, or pass --dry-run / --fixture-only.');
  }

  const repeats = Number(values.repeats);
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) {
    throw new Error('Invalid --repeats (must be 1..5)');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 6) {
    throw new Error('Invalid --concurrency (must be 1..6)');
  }

  const splitFilter = values.split as Split | 'all';
  if (!['development', 'holdout', 'all'].includes(splitFilter)) {
    throw new Error('Invalid --split (use development | holdout | all)');
  }

  const caseFilter = values.cases ? new Set(values.cases.split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const selected = uiEvalCases.filter(
    (c) => (splitFilter === 'all' || c.split === splitFilter) && (!caseFilter || caseFilter.has(c.id)),
  );
  if (!selected.length) throw new Error('No matching UI evaluation cases');

  const extraPrompt = values['extra-prompt-file']
    ? readFileSync(resolve(values['extra-prompt-file']), 'utf8')
    : undefined;

  mkdirSync(outDir, { recursive: true });
  const jobs = Array.from({ length: repeats }, (_, repeatIndex) =>
    selected.map((scenario) => ({
      caseId: scenario.id,
      arm: values.arm,
      repeat: repeatIndex + 1,
      output: join(outDir, `${scenario.id}-r${repeatIndex + 1}-${values.arm}.json`),
      fixtureOnly: Boolean(values['fixture-only']),
      ...(extraPrompt ? { extraPrompt } : {}),
      ...(judgeModelRef ? { judgeModelRef } : {}),
    })),
  ).flat();

  const mode = values['fixture-only'] ? 'deterministic-fixture-check' : 'live-model';
  const manifest = {
    version: 1,
    modelRef,
    judgeModelRef: judgeModelRef ?? null,
    arm: values.arm,
    split: splitFilter,
    mode,
    repeats,
    caseIds: selected.map((c) => c.id),
    extraPromptHash: extraPrompt ? hash(extraPrompt) : null,
    sourceHashes: sourceHashes(),
    jobs: jobs.length,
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
              env: { ...process.env, XOPC_UI_EVAL_JOB: JSON.stringify(job) },
              stdio: ['ignore', 'inherit', 'inherit'],
            },
          );
          const timer = setTimeout(() => child.kill('SIGTERM'), 210_000);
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

  const rows: EvaluatedRow[] = jobs
    .filter((j) => existsSync(j.output))
    .map((j) => JSON.parse(readFileSync(j.output, 'utf8')) as EvaluatedRow);

  const summary = summarizeEvaluation(rows);
  writeJson(join(outDir, 'summary.json'), { manifest, summary });
  writeFileSync(
    join(outDir, 'report.md'),
    formatMarkdownReport({
      modelRef,
      judgeModelRef,
      arm: values.arm,
      mode,
      summary,
      rows,
    }),
  );

  console.log(
    JSON.stringify({
      stage: 'finished',
      outDir,
      passed: summary.passed,
      total: summary.total,
      passRate: summary.passRate,
      routeAccuracy: summary.routeAccuracy,
      uiSuppressionRate: summary.uiSuppressionRate,
      overEscalationRate: summary.overEscalationRate,
      judgeOverall: summary.judgeAverages.overallScore100,
    }),
  );
}
