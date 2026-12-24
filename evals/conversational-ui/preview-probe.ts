import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import {
  CHAT_PREVIEW_RUNTIME_SOURCE,
  CHAT_PREVIEW_RUNTIME_VERSION,
} from '@xopcai/gateway-contract';
import type { Browser, Frame } from 'playwright-core';

export interface PreviewArtifactInput {
  id: string;
  label: string;
  modelRef: string;
  prompt: string;
  title: string;
  preferredHeight: number;
  markup: string;
  styles: string;
  script: string;
  checklist: string[];
}

export interface PreviewRuntimeError {
  kind: 'script_error' | 'unhandled_rejection' | 'csp_violation' | 'console_error' | 'page_error';
  message: string;
}

export interface PreviewInteractionStep {
  stage: 'during' | 'after';
  action: string;
  domTextChanged: boolean;
  styleChanged: boolean;
  screenshotHashChanged: boolean;
}

export interface PreviewProbeResult {
  id: string;
  label: string;
  modelRef: string;
  title: string;
  preferredHeight: number;
  viewport: { width: number; height: number };
  readyReceived: boolean;
  errors: PreviewRuntimeError[];
  metrics: {
    visibleTextLength: number;
    graphicNodeCount: number;
    interactiveControlCount: number;
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    horizontalOverflowPx: number;
  };
  interactions: PreviewInteractionStep[];
  screenshots: {
    beforePath: string;
    duringPath: string;
    afterPath: string;
    beforeHash: string;
    duringHash: string;
    afterHash: string;
  };
  checks: {
    zeroRuntimeErrors: boolean;
    nonBlankRender: boolean;
    noHorizontalOverflow: boolean;
    hasInteractiveControls: boolean;
    interactionMutatedUi: boolean;
  };
  passed: boolean;
  notes: string[];
  elapsedMs: number;
}

function escapeClosingTag(value: string, tag: 'script' | 'style'): string {
  return value.replace(new RegExp(`</${tag}`, 'gi'), `<\\/${tag}`);
}

/**
 * Mirrors xopc's production `buildChatPreviewSrcDoc` (`web/src/features/chat-previews/runtime.ts`)
 * with an added `securitypolicyviolation` listener so CSP violations are captured deterministically.
 */
export function buildEvaluationPreviewSrcDoc(
  input: Pick<PreviewArtifactInput, 'markup' | 'styles' | 'script'>,
  channel: string,
): string {
  const runtime = `(() => {
    const channel = ${JSON.stringify(channel)};
    const bufferedErrors = [];
    const send = (type, detail = {}) => parent.postMessage({
      source: ${JSON.stringify(CHAT_PREVIEW_RUNTIME_SOURCE)},
      version: ${JSON.stringify(CHAT_PREVIEW_RUNTIME_VERSION)}, channel, type, ...detail
    }, '*');
    const resize = () => send('resize', { height: Math.max(120, Math.min(2000,
      Math.ceil(document.documentElement.getBoundingClientRect().height))) });
    const report = (diagnostic) => { bufferedErrors.push(diagnostic); send('error', { diagnostic }); };
    addEventListener('error', (event) => report({
      kind: 'script_error', message: String(event.message || 'Script error')
    }));
    addEventListener('unhandledrejection', (event) => report({
      kind: 'unhandled_rejection', message: String(event.reason?.message || event.reason || 'Unhandled rejection')
    }));
    document.addEventListener('securitypolicyviolation', (event) => report({
      kind: 'csp_violation', message: String(event.violatedDirective || 'csp') + ': ' + String(event.blockedURI || '')
    }));
    addEventListener('DOMContentLoaded', () => {
      resize(); new ResizeObserver(resize).observe(document.documentElement);
      setTimeout(() => {
        send('ready');
        bufferedErrors.forEach((diagnostic) => send('error', { diagnostic }));
      }, 100);
    });
  })();`;

  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<style>html,body{margin:0;min-height:100%;background:#fff;color:#111827;font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}*{box-sizing:border-box}${escapeClosingTag(input.styles, 'style')}</style>
</head><body>${input.markup}
<script>${escapeClosingTag(runtime, 'script')}</script>
<script>${escapeClosingTag(input.script, 'script')}</script>
</body></html>`;
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

/** Launch headless Chromium using Chrome channel if installed, falling back to bundled Chromium. */
export async function launchEvalBrowser(): Promise<Browser> {
  const { chromium } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
  try {
    return await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    return await chromium.launch({ headless: true });
  }
}

interface FrameSnapshot {
  text: string;
  bodyStyleSig: string;
  visibleTextLength: number;
  graphicNodeCount: number;
  interactiveControlCount: number;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
}

async function inspectFrame(frame: Frame): Promise<FrameSnapshot> {
  return frame.evaluate(() => {
    const g = globalThis as any;
    const doc = g.document;
    const body = doc.body;
    const html = doc.documentElement;
    const text = String(body?.innerText ?? '').replace(/\s+/g, ' ').trim();
    const cs = body ? g.getComputedStyle(body) : null;
    const htmlCs = g.getComputedStyle(html);
    const bodyStyleSig = [
      cs?.backgroundColor ?? '',
      cs?.color ?? '',
      htmlCs.backgroundColor,
      htmlCs.color,
      html.className,
      body?.className ?? '',
      html.getAttribute('data-theme') ?? '',
      body?.getAttribute('data-theme') ?? '',
    ].join('|');

    const controls = Array.from(
      doc.querySelectorAll('button, input, select, textarea, [role="button"], [role="switch"], [role="tab"]'),
    ).filter((el: any) => {
      const rect = el.getBoundingClientRect();
      const s = g.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    });

    const graphics = doc.querySelectorAll('svg, canvas').length;

    return {
      text,
      bodyStyleSig,
      visibleTextLength: text.length,
      graphicNodeCount: graphics,
      interactiveControlCount: controls.length,
      scrollWidth: Math.ceil(html.scrollWidth),
      clientWidth: Math.ceil(html.clientWidth),
      scrollHeight: Math.ceil(html.scrollHeight),
    };
  });
}

/** Trigger one realistic user interaction inside the sandboxed preview iframe. */
async function performAutoInteraction(frame: Frame, stepIndex: number): Promise<string> {
  return frame.evaluate((idx: number) => {
    const g = globalThis as any;
    const doc = g.document;
    const all: any[] = Array.from(
      doc.querySelectorAll('input[type="range"], input[type="checkbox"], input[type="radio"], button, [role="button"], [role="switch"], [role="tab"], input[type="number"], input[type="text"]'),
    );
    const ranges: any[] = [];
    const checkboxes: any[] = [];
    const buttons: any[] = [];
    const numbers: any[] = [];
    for (const el of all) {
      const rect = el.getBoundingClientRect();
      const s = g.getComputedStyle(el);
      if (!(rect.width > 0 && rect.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled)) {
        continue;
      }
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(el.type || '').toLowerCase();
      if (tag === 'input' && type === 'range') ranges.push(el);
      else if (tag === 'input' && (type === 'checkbox' || type === 'radio')) checkboxes.push(el);
      else if (tag === 'input') numbers.push(el);
      else buttons.push(el);
    }

    // Step 0 ("during"): prefer adjusting a range slider or clicking the first toggle/button
    if (idx === 0) {
      if (ranges.length > 0) {
        const slider = ranges[0]!;
        const min = Number(slider.min || '0');
        const max = Number(slider.max || '100');
        const cur = Number(slider.value || String(min));
        const target = Math.abs(max - cur) > Math.abs(cur - min) ? Math.round((cur + max) / 2) : Math.round((cur + min) / 2);
        slider.value = String(target);
        slider.dispatchEvent(new g.Event('input', { bubbles: true }));
        slider.dispatchEvent(new g.Event('change', { bubbles: true }));
        return `adjust range#${slider.id || '0'} from ${cur} to ${target}`;
      }
      if (buttons.length > 0) {
        const btn = buttons[0]!;
        btn.click();
        return `click button "${String(btn.innerText || btn.getAttribute('aria-label') || '0').trim().slice(0, 30)}"`;
      }
      if (checkboxes.length > 0) {
        checkboxes[0]!.click();
        return `toggle checkbox#${checkboxes[0]!.id || '0'}`;
      }
      if (numbers.length > 0) {
        const num = numbers[0]!;
        const next = String((Number(num.value) || 10) + 5);
        num.value = next;
        num.dispatchEvent(new g.Event('input', { bubbles: true }));
        num.dispatchEvent(new g.Event('change', { bubbles: true }));
        return `edit input#${num.id || '0'} to ${next}`;
      }
      return 'no interactive control found';
    }

    // Step 1 ("after"): prefer a distinct button/checkbox/second slider so we exercise a second control
    if (buttons.length > 1) {
      const btn = buttons[1]!;
      btn.click();
      return `click button "${String(btn.innerText || btn.getAttribute('aria-label') || '1').trim().slice(0, 30)}"`;
    }
    if (buttons.length === 1 && ranges.length > 0) {
      const btn = buttons[0]!;
      btn.click();
      return `click button "${String(btn.innerText || btn.getAttribute('aria-label') || '0').trim().slice(0, 30)}"`;
    }
    if (checkboxes.length > 0) {
      checkboxes[0]!.click();
      return `toggle checkbox#${checkboxes[0]!.id || '0'}`;
    }
    if (ranges.length > 1) {
      const slider = ranges[1]!;
      const min = Number(slider.min || '0');
      const max = Number(slider.max || '100');
      const cur = Number(slider.value || String(min));
      const target = Math.abs(max - cur) > Math.abs(cur - min) ? Math.round((cur + max) / 2) : Math.round((cur + min) / 2);
      slider.value = String(target);
      slider.dispatchEvent(new g.Event('input', { bubbles: true }));
      slider.dispatchEvent(new g.Event('change', { bubbles: true }));
      return `adjust range#${slider.id || '1'} from ${cur} to ${target}`;
    }
    if (buttons.length === 1) {
      const btn = buttons[0]!;
      btn.click();
      return `click button "${String(btn.innerText || btn.getAttribute('aria-label') || '0').trim().slice(0, 30)}"`;
    }
    return 'no secondary interactive control found';
  }, stepIndex);
}

/**
 * Render one `chat_preview` inside a real CSP-enforced sandboxed iframe in headless Playwright,
 * capture 3-stage temporal screenshots (before / during / after), and verify runtime interactivity.
 */
export async function probeChatPreview(params: {
  browser: Browser;
  artifact: PreviewArtifactInput;
  screenshotDir: string;
  viewportWidth?: number;
}): Promise<PreviewProbeResult> {
  const started = performance.now();
  const { browser, artifact } = params;
  const width = params.viewportWidth ?? 860;
  const height = Math.max(240, Math.min(760, Math.round(artifact.preferredHeight || 480)));
  const artifactShotDir = join(params.screenshotDir, artifact.id.replace(/[^a-zA-Z0-9._-]/g, '_'));
  mkdirSync(artifactShotDir, { recursive: true });

  const beforePath = join(artifactShotDir, 'before.png');
  const duringPath = join(artifactShotDir, 'during.png');
  const afterPath = join(artifactShotDir, 'after.png');

  const errors: PreviewRuntimeError[] = [];
  const channel = `eval-${artifact.id}`;
  const srcDoc = buildEvaluationPreviewSrcDoc(artifact, channel);
  const hostHtml = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;padding:16px;background:#f8fafc;}iframe{display:block;width:${width}px;height:${height}px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;}</style>
</head><body>
<iframe id="preview-frame" sandbox="allow-scripts"></iframe>
<script>
window.__previewEvents = [];
window.addEventListener('message', (e) => {
  if (e.data && e.data.channel === ${JSON.stringify(channel)}) {
    window.__previewEvents.push(e.data);
  }
});
</script>
</body></html>`;

  const hostServer = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(hostHtml);
  });
  await new Promise<void>((resolveListen) => hostServer.listen(0, '127.0.0.1', resolveListen));
  const address = hostServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const context = await browser.newContext({ viewport: { width: width + 40, height: height + 40 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  try {
    page.on('pageerror', (err) => {
      errors.push({ kind: 'page_error', message: err.message });
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push({ kind: 'console_error', message: msg.text() });
      }
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((doc: string) => {
      const iframe = (globalThis as any).document.getElementById('preview-frame');
      iframe.srcdoc = doc;
    }, srcDoc);

    // Wait for the preview runtime's ready signal (up to 3s)
    await page
      .waitForFunction(
        () =>
          Array.isArray((globalThis as any).__previewEvents) &&
          (globalThis as any).__previewEvents.some((e: any) => e.type === 'ready'),
        undefined,
        { timeout: 3000 },
      )
      .catch(() => {});
    await page.waitForTimeout(250);

    const iframeEl = await page.$('#preview-frame');
    const frame = await iframeEl?.contentFrame();
    if (!frame) {
      throw new Error('Failed to attach to sandboxed chat_preview iframe');
    }

    // Stage 1: BEFORE screenshot & baseline DOM inspection
    const beforeSnap = await inspectFrame(frame);
    const beforeBuf = await iframeEl!.screenshot({ path: beforePath });
    const beforeHash = sha256(beforeBuf);

    // Stage 2: DURING interaction
    const action1 = await performAutoInteraction(frame, 0);
    await page.waitForTimeout(350);
    const duringSnap = await inspectFrame(frame);
    const duringBuf = await iframeEl!.screenshot({ path: duringPath });
    const duringHash = sha256(duringBuf);

    // Stage 3: AFTER secondary interaction
    const action2 = await performAutoInteraction(frame, 1);
    await page.waitForTimeout(350);
    const afterSnap = await inspectFrame(frame);
    const afterBuf = await iframeEl!.screenshot({ path: afterPath });
    const afterHash = sha256(afterBuf);

    // Collect runtime errors emitted via postMessage bridge
    const previewEvents = await page.evaluate(() => ((globalThis as any).__previewEvents ?? []) as Array<any>);
    const readyReceived = previewEvents.some((e) => e.type === 'ready');
    for (const ev of previewEvents) {
      if (ev.type === 'error' && ev.diagnostic) {
        const kind = ev.diagnostic.kind;
        errors.push({
          kind: kind === 'unhandled_rejection' || kind === 'csp_violation' ? kind : 'script_error',
          message: String(ev.diagnostic.message ?? 'Unknown runtime error'),
        });
      }
    }

    const interactions: PreviewInteractionStep[] = [
      {
        stage: 'during',
        action: action1,
        domTextChanged: duringSnap.text !== beforeSnap.text,
        styleChanged: duringSnap.bodyStyleSig !== beforeSnap.bodyStyleSig,
        screenshotHashChanged: duringHash !== beforeHash,
      },
      {
        stage: 'after',
        action: action2,
        domTextChanged: afterSnap.text !== duringSnap.text || afterSnap.text !== beforeSnap.text,
        styleChanged: afterSnap.bodyStyleSig !== duringSnap.bodyStyleSig || afterSnap.bodyStyleSig !== beforeSnap.bodyStyleSig,
        screenshotHashChanged: afterHash !== duringHash || afterHash !== beforeHash,
      },
    ];

    const horizontalOverflowPx = Math.max(0, beforeSnap.scrollWidth - beforeSnap.clientWidth);
    const checks = {
      zeroRuntimeErrors: errors.length === 0,
      nonBlankRender: beforeSnap.visibleTextLength >= 10 || beforeSnap.graphicNodeCount > 0,
      noHorizontalOverflow: horizontalOverflowPx <= 4,
      hasInteractiveControls: beforeSnap.interactiveControlCount >= 1,
      interactionMutatedUi: interactions.some(
        (step) => step.domTextChanged || step.styleChanged || step.screenshotHashChanged,
      ),
    };

    const notes: string[] = [];
    if (!checks.zeroRuntimeErrors) notes.push(`Captured ${errors.length} runtime/CSP error(s): ${errors[0]!.message}`);
    if (!checks.nonBlankRender) notes.push('Preview rendered blank (no visible text or SVG/Canvas geometry).');
    if (!checks.noHorizontalOverflow) notes.push(`Horizontal overflow detected (${horizontalOverflowPx}px).`);
    if (!checks.hasInteractiveControls) notes.push('No visible interactive controls found inside preview.');
    if (!checks.interactionMutatedUi) notes.push('Scripted interactions produced zero DOM, style, or visual change (possible dead controls).');

    return {
      id: artifact.id,
      label: artifact.label,
      modelRef: artifact.modelRef,
      title: artifact.title,
      preferredHeight: height,
      viewport: { width, height },
      readyReceived,
      errors,
      metrics: {
        visibleTextLength: beforeSnap.visibleTextLength,
        graphicNodeCount: beforeSnap.graphicNodeCount,
        interactiveControlCount: beforeSnap.interactiveControlCount,
        scrollWidth: beforeSnap.scrollWidth,
        clientWidth: beforeSnap.clientWidth,
        scrollHeight: beforeSnap.scrollHeight,
        horizontalOverflowPx,
      },
      interactions,
      screenshots: {
        beforePath,
        duringPath,
        afterPath,
        beforeHash,
        duringHash,
        afterHash,
      },
      checks,
      passed: Object.values(checks).every(Boolean),
      notes,
      elapsedMs: Math.round(performance.now() - started),
    };
  } finally {
    await context.close();
    hostServer.close();
  }
}
