import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { uiEvalCases } from './conversational-ui-evaluation/cases.js';
import { multiTurnUiEpisodes } from './conversational-ui-evaluation/multiturn-cases.js';
import {
  launchEvalBrowser,
  probeChatPreview,
  type PreviewArtifactInput,
  type PreviewProbeResult,
} from './conversational-ui-evaluation/preview-probe.js';
import {
  runVisualPreviewJudge,
  type VisualJudgeResult,
} from './conversational-ui-evaluation/preview-visual-judge.js';

const DEFAULT_CHECKLISTS: Record<string, string[]> = {
  D18: [
    'Visible controls for loan amount, years, and annual interest rate',
    'Toggle between equal principal+interest (等额本息) and equal principal (等额本金)',
    'Real-time monthly payment, total interest, and principal-vs-interest bar update when interacted with',
    'Clean typography and layout with zero clipping or overflow inside the chat preview frame',
  ],
  D19: [
    'Minimalist SaaS pricing hero layout with clear visual hierarchy',
    'Working monthly/annual billing toggle that updates prices smoothly',
    'Working light/dark theme toggle that visibly updates surface and text colors',
    'Good contrast and balanced spacing in both light and dark states',
  ],
  H09: [
    'Circular SVG/Canvas countdown progress ring visibly rendered',
    'Custom focus/break duration inputs plus start/pause/reset controls',
    'Clicking start/reset visibly updates the timer or control state without errors',
    'Compact layout fits cleanly within the chat preview card',
  ],
  MT04: [
    'Bill amount, tip percentage slider, and people count inputs preserved',
    'Round-up per-person toggle visibly present and functional',
    'Copy split breakdown button visibly present and provides feedback when clicked',
    'Clean visual hierarchy with no broken layout after 2 incremental revisions',
  ],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Extract final delivered `chat_preview` artifacts from Stage 1 (`D18`/`D19`/`H09`) or Stage 2 (`MT04`) eval output dirs. */
export function extractPreviewArtifactsFromDir(evalDir: string): PreviewArtifactInput[] {
  const absDir = resolve(evalDir);
  if (!existsSync(absDir)) return [];
  const manifestPath = join(absDir, 'manifest.json');
  const manifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>)
    : {};
  const dirModelRef = typeof manifest.modelRef === 'string' ? manifest.modelRef : basename(absDir);
  const dirTag = basename(absDir);
  const artifacts: PreviewArtifactInput[] = [];

  for (const file of readdirSync(absDir).sort()) {
    if (!file.endsWith('.json') || file === 'manifest.json' || file === 'summary.json') continue;
    const raw = JSON.parse(readFileSync(join(absDir, file), 'utf8')) as Record<string, unknown>;

    // Stage 1 single-turn receipt
    if (typeof raw.caseId === 'string' && Array.isArray(raw.calls)) {
      const previewCalls = raw.calls.filter(
        (c): c is Record<string, unknown> =>
          isPlainObject(c) &&
          c.name === 'xopc_use' &&
          c.ok === true &&
          isPlainObject(c.args) &&
          c.args.mode === 'chat_preview' &&
          (c.args.command === 'create' || c.args.command === 'revise'),
      );
      const last = previewCalls.at(-1);
      if (last && isPlainObject(last.args) && isPlainObject(last.args.args)) {
        const a = last.args.args;
        const caseMeta = uiEvalCases.find((c) => c.id === raw.caseId);
        artifacts.push({
          id: `${dirTag}__${raw.caseId}`,
          label: `${raw.caseId} (${dirModelRef})`,
          modelRef: dirModelRef,
          prompt: caseMeta?.prompt ?? String(raw.title ?? raw.caseId),
          title: typeof a.title === 'string' ? a.title : String(raw.title ?? raw.caseId),
          preferredHeight: typeof a.preferredHeight === 'number' ? a.preferredHeight : 480,
          markup: typeof a.markup === 'string' ? a.markup : '',
          styles: typeof a.styles === 'string' ? a.styles : '',
          script: typeof a.script === 'string' ? a.script : '',
          checklist: DEFAULT_CHECKLISTS[raw.caseId] ?? [
            'Matches user prompt requirements visually and functionally',
            'Interactive controls respond cleanly across before/during/after states',
            'No clipping, overlap, or visual glitches',
          ],
        });
      }
      continue;
    }

    // Stage 2 multi-turn episode receipt
    if (typeof raw.episodeId === 'string' && Array.isArray(raw.turns)) {
      const allPreviewCalls: Array<Record<string, unknown>> = [];
      for (const turn of raw.turns) {
        if (!isPlainObject(turn) || !Array.isArray(turn.calls)) continue;
        for (const c of turn.calls) {
          if (
            isPlainObject(c) &&
            c.name === 'xopc_use' &&
            c.ok === true &&
            isPlainObject(c.args) &&
            c.args.mode === 'chat_preview' &&
            (c.args.command === 'create' || c.args.command === 'revise')
          ) {
            allPreviewCalls.push(c);
          }
        }
      }
      const last = allPreviewCalls.at(-1);
      if (last && isPlainObject(last.args) && isPlainObject(last.args.args)) {
        const a = last.args.args;
        const epMeta = multiTurnUiEpisodes.find((e) => e.id === raw.episodeId);
        const combinedPrompt = epMeta ? epMeta.turns.map((t) => `Turn ${t.turnIndex}: ${t.prompt}`).join('\n') : String(raw.title ?? raw.episodeId);
        artifacts.push({
          id: `${dirTag}__${raw.episodeId}`,
          label: `${raw.episodeId} final revision (${String(raw.modelRef ?? dirModelRef)})`,
          modelRef: String(raw.modelRef ?? dirModelRef),
          prompt: combinedPrompt,
          title: typeof a.title === 'string' ? a.title : String(raw.title ?? raw.episodeId),
          preferredHeight: typeof a.preferredHeight === 'number' ? a.preferredHeight : 480,
          markup: typeof a.markup === 'string' ? a.markup : '',
          styles: typeof a.styles === 'string' ? a.styles : '',
          script: typeof a.script === 'string' ? a.script : '',
          checklist: DEFAULT_CHECKLISTS[raw.episodeId] ?? [
            'Preserves features from prior turns and adds final turn controls',
            'Interactive controls work cleanly without runtime errors',
            'Clean layout with no visual clipping or overflow',
          ],
        });
      }
    }
  }

  return artifacts;
}

/** Built-in deterministic fixtures verifying both passing golden UI and bug detection (runtime error + dead button). */
export function buildFixtureArtifacts(): Array<{ artifact: PreviewArtifactInput; expectPass: boolean }> {
  return [
    {
      expectPass: true,
      artifact: {
        id: 'fixture_golden_calculator',
        label: 'Fixture: Golden Tip Calculator',
        modelRef: 'fixture/golden',
        prompt: 'Interactive tip & bill split calculator with real-time total and round-up toggle.',
        title: 'Tip & Split Calculator',
        preferredHeight: 360,
        markup: `<main class="card">
  <h1>Tip Calculator</h1>
  <div class="row"><label for="tip">Tip: <strong id="tipVal">15%</strong></label><input id="tip" type="range" min="0" max="30" value="15" /></div>
  <div class="row"><button id="roundBtn" type="button">Round Up: OFF</button></div>
  <div class="result">Per Person: <strong id="per">$38.33</strong></div>
</main>`,
        styles: `.card{max-width:520px;margin:20px auto;padding:20px;border:1px solid #e2e8f0;border-radius:12px;background:#fff}
h1{margin:0 0 12px;font-size:18px}.row{margin:12px 0;display:flex;align-items:center;justify-content:space-between;gap:12px}
button{padding:6px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;cursor:pointer}
.result{margin-top:16px;padding:12px;border-radius:8px;background:#eff6ff;color:#1e40af;font-size:16px}`,
        script: `const tip = document.getElementById('tip');
const tipVal = document.getElementById('tipVal');
const roundBtn = document.getElementById('roundBtn');
const per = document.getElementById('per');
let roundUp = false;
function update() {
  const pct = Number(tip.value);
  tipVal.textContent = pct + '%';
  let each = (100 * (1 + pct / 100)) / 3;
  if (roundUp) each = Math.ceil(each);
  per.textContent = '$' + each.toFixed(2);
}
tip.addEventListener('input', update);
roundBtn.addEventListener('click', () => {
  roundUp = !roundUp;
  roundBtn.textContent = 'Round Up: ' + (roundUp ? 'ON' : 'OFF');
  update();
});
update();`,
        checklist: ['Displays tip slider and round-up button', 'Updates per-person dollar figure on interaction'],
      },
    },
    {
      expectPass: false,
      artifact: {
        id: 'fixture_broken_runtime_error',
        label: 'Fixture: Broken Runtime Error (Expected Fail)',
        modelRef: 'fixture/broken-js',
        prompt: 'Broken script throwing ReferenceError.',
        title: 'Broken Script Preview',
        preferredHeight: 300,
        markup: '<main style="padding:16px"><button id="b">Click</button><div id="out">0</div></main>',
        styles: 'body{padding:12px}',
        script: 'nonExistentInitFunction();',
        checklist: ['Zero runtime errors'],
      },
    },
    {
      expectPass: false,
      artifact: {
        id: 'fixture_dead_button',
        label: 'Fixture: Dead Button (Expected Fail)',
        modelRef: 'fixture/dead-button',
        prompt: 'Button with no event listener attached.',
        title: 'Dead Button Preview',
        preferredHeight: 300,
        markup: '<main style="padding:16px"><h2>Static Counter</h2><button id="b">Increment</button><div id="out">Count: 0</div></main>',
        styles: 'body{padding:12px}',
        script: '/* forgot to wire button click handler */',
        checklist: ['Clicking button mutates UI state'],
      },
    },
  ];
}

export interface EvaluatedPreviewItem {
  artifact: PreviewArtifactInput;
  probe: PreviewProbeResult;
  visualJudge?: VisualJudgeResult;
  expectPass?: boolean;
}

export function formatVisualReport(params: {
  outDir: string;
  judgeModelRef?: string;
  items: EvaluatedPreviewItem[];
}): string {
  const { items, outDir } = params;
  const passedCount = items.filter((i) => i.probe.passed).length;
  const judged = items.map((i) => i.visualJudge).filter((j): j is VisualJudgeResult => Boolean(j));
  const avgVisual = judged.length
    ? (judged.reduce((n, j) => n + j.overallScore100, 0) / judged.length).toFixed(1)
    : 'n/a';

  const lines: string[] = [
    '# Stage 3: `chat_preview` Visual & Runtime Interactivity Report (ArtifactsBench Style)',
    '',
    `- **Evaluated Previews:** ${items.length}`,
    `- **Playwright Runtime + Interactivity Pass Rate:** **${passedCount}/${items.length} (${items.length ? ((passedCount / items.length) * 100).toFixed(1) : '0.0'}%)**`,
    `- **MLLM Visual Judge:** \`${params.judgeModelRef ?? 'disabled (runtime probe + 3-stage screenshots only)'}\` · **Avg Visual Score:** **${avgVisual}/100**`,
    '',
    '## Per-Preview Results',
    '',
    '| Artifact | Model | Runtime Errors | Overflow | Controls | Interacted | Probe | Visual Judge | Screenshots |',
    '| :--- | :--- | ---: | ---: | ---: | :---: | :---: | ---: | :--- |',
  ];

  for (const item of items) {
    const p = item.probe;
    const relBefore = relative(outDir, p.screenshots.beforePath);
    const relDuring = relative(outDir, p.screenshots.duringPath);
    const relAfter = relative(outDir, p.screenshots.afterPath);
    const vScore = item.visualJudge ? `${item.visualJudge.overallScore100}/100` : '—';
    lines.push(
      `| **${p.label}** | \`${p.modelRef}\` | ${p.errors.length} | ${p.metrics.horizontalOverflowPx}px | ${p.metrics.interactiveControlCount} | ${p.checks.interactionMutatedUi ? '✅' : '❌'} | ${p.passed ? '✅' : '❌'} | ${vScore} | [before](${relBefore}) · [during](${relDuring}) · [after](${relAfter}) |`,
    );
  }

  // Model-level rollup when multiple models are present
  const byModel = new Map<string, EvaluatedPreviewItem[]>();
  for (const item of items) {
    const arr = byModel.get(item.artifact.modelRef) ?? [];
    arr.push(item);
    byModel.set(item.artifact.modelRef, arr);
  }
  if (byModel.size > 1) {
    lines.push(
      '',
      '## Cross-Model Visual Rollup',
      '',
      '| Model | Previews | Runtime Pass | Avg Visual (0–100) | V1 Aesthetics | V2 Fidelity | V3 Interactivity | V4 Layout | V5 Usability |',
      '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    );
    const avgOf = (nums: number[]) => (nums.length ? (nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2) : '—');
    for (const [model, group] of byModel.entries()) {
      const pass = group.filter((g) => g.probe.passed).length;
      const js = group.map((g) => g.visualJudge).filter((j): j is VisualJudgeResult => Boolean(j));
      lines.push(
        `| \`${model}\` | ${group.length} | ${pass}/${group.length} | ${avgOf(js.map((j) => j.overallScore100))} | ${avgOf(js.map((j) => j.V1_visualHierarchyAndAesthetics))} | ${avgOf(js.map((j) => j.V2_requirementFidelity))} | ${avgOf(js.map((j) => j.V3_interactiveStateTransition))} | ${avgOf(js.map((j) => j.V4_layoutIntegrityAndResponsiveness))} | ${avgOf(js.map((j) => j.V5_delightAndUsability))} |`,
      );
    }
  }

  lines.push('', '## Detailed Findings & Visual Critiques', '');
  for (const item of items) {
    const p = item.probe;
    lines.push(`### ${p.label} — \`${p.title}\``);
    lines.push(
      `- **Interactions:** (1) \`${p.interactions[0]?.action ?? 'n/a'}\` [dom=${p.interactions[0]?.domTextChanged}, style=${p.interactions[0]?.styleChanged}, px=${p.interactions[0]?.screenshotHashChanged}] · (2) \`${p.interactions[1]?.action ?? 'n/a'}\` [dom=${p.interactions[1]?.domTextChanged}, style=${p.interactions[1]?.styleChanged}, px=${p.interactions[1]?.screenshotHashChanged}]`,
    );
    if (p.notes.length > 0) {
      for (const note of p.notes) lines.push(`- **Runtime Note:** ${note}`);
    }
    if (item.visualJudge) {
      const j = item.visualJudge;
      lines.push(
        `- **Visual Scores:** **${j.overallScore100}/100** (Aesthetics=${j.V1_visualHierarchyAndAesthetics}, Fidelity=${j.V2_requirementFidelity}, Interactivity=${j.V3_interactiveStateTransition}, Layout=${j.V4_layoutIntegrityAndResponsiveness}, Usability=${j.V5_delightAndUsability})`,
      );
      if (j.checklistResults.length > 0) {
        const passedItems = j.checklistResults.filter((c) => c.passed).length;
        lines.push(`- **Checklist:** ${passedItems}/${j.checklistResults.length} passed`);
        for (const c of j.checklistResults) {
          lines.push(`  - ${c.passed ? '✅' : '❌'} ${c.item}`);
        }
      }
      if (j.critique) lines.push(`- **Critique:** ${j.critique}`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

async function main() {
  const rawArgv = process.argv.slice(2);
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const { values } = parseArgs({
    args: argv,
    options: {
      'from-eval-dir': { type: 'string' },
      'fixture-only': { type: 'boolean' },
      'judge-model': { type: 'string' },
      out: { type: 'string', default: '.xopc-evals/chat-preview-visual' },
    },
  });

  const outDir = resolve(values.out);
  const screenshotDir = join(outDir, 'screenshots');
  mkdirSync(screenshotDir, { recursive: true });

  const entries: Array<{ artifact: PreviewArtifactInput; expectPass?: boolean }> = [];
  if (values['fixture-only']) {
    entries.push(...buildFixtureArtifacts());
  } else if (values['from-eval-dir']) {
    for (const dir of values['from-eval-dir'].split(',').map((s) => s.trim()).filter(Boolean)) {
      for (const artifact of extractPreviewArtifactsFromDir(dir)) {
        entries.push({ artifact });
      }
    }
  } else {
    throw new Error('Pass --from-eval-dir <dir1,dir2> or --fixture-only');
  }

  if (entries.length === 0) {
    throw new Error('No chat_preview artifacts found to evaluate.');
  }

  if (values['judge-model']) {
    await import('../src/infra/http-proxy-env.js');
  }

  const browser = await launchEvalBrowser();
  const items: EvaluatedPreviewItem[] = [];
  try {
    for (const entry of entries) {
      const probe = await probeChatPreview({
        browser,
        artifact: entry.artifact,
        screenshotDir,
      });
      let visualJudge: VisualJudgeResult | undefined;
      if (values['judge-model'] && !values['fixture-only']) {
        try {
          visualJudge = await runVisualPreviewJudge({
            judgeModelRef: values['judge-model'],
            artifact: entry.artifact,
            probe,
          });
        } catch (err) {
          probe.notes.push(`Visual judge failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      items.push({ artifact: entry.artifact, probe, ...(visualJudge ? { visualJudge } : {}), ...(entry.expectPass !== undefined ? { expectPass: entry.expectPass } : {}) });
      console.log(
        JSON.stringify({
          id: probe.id,
          modelRef: probe.modelRef,
          probePassed: probe.passed,
          errors: probe.errors.length,
          overflowPx: probe.metrics.horizontalOverflowPx,
          interacted: probe.checks.interactionMutatedUi,
          visualScore: visualJudge?.overallScore100 ?? null,
        }),
      );
    }
  } finally {
    await browser.close();
  }

  writeFileSync(
    join(outDir, 'summary.json'),
    `${JSON.stringify(
      {
        judgeModelRef: values['judge-model'] ?? null,
        total: items.length,
        probePassed: items.filter((i) => i.probe.passed).length,
        items: items.map((i) => ({ probe: i.probe, visualJudge: i.visualJudge ?? null, expectPass: i.expectPass ?? null })),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(outDir, 'report.md'),
    formatVisualReport({ outDir, judgeModelRef: values['judge-model'], items }),
  );

  // In fixture-only self-check mode, assert that golden passed AND broken fixtures were caught!
  if (values['fixture-only']) {
    const mismatches = items.filter((i) => i.expectPass !== undefined && i.probe.passed !== i.expectPass);
    if (mismatches.length > 0) {
      throw new Error(
        `Fixture expectation mismatch: ${mismatches.map((m) => `${m.artifact.id}(expected=${m.expectPass}, actual=${m.probe.passed})`).join(', ')}`,
      );
    }
  }

  console.log(
    JSON.stringify({
      stage: 'finished',
      outDir,
      total: items.length,
      probePassed: items.filter((i) => i.probe.passed).length,
      avgVisualScore:
        items.filter((i) => i.visualJudge).length > 0
          ? Math.round(
              (items.reduce((n, i) => n + (i.visualJudge?.overallScore100 ?? 0), 0) /
                items.filter((i) => i.visualJudge).length) *
                10,
            ) / 10
          : null,
    }),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
