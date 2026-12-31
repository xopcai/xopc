import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BrowserConfigSchema } from '../../../config/schema/browser.js';
import { maskPasswordBulletsInAriaSnapshot, PASSWORD_BULLET_MASK } from '../action-delta.js';
import { BrowserCodeEngine } from '../browser-engine.js';
import { GuardedPageController } from '../guarded-page.js';
import { PlaywrightLiveHandle } from '../playwright-live-handle.js';

describe('Orca-inspired P0 enhancements: ref self-healing, blind-spot labeling, 404 auth notice, console delta & password AX mask', () => {
  let server: Server;
  let baseUrl = '';
  let browser: Browser;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/private-404') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Not Found</title></head><body>
          <h1>404 Not Found</h1>
          <p>This repository may be private.</p>
          <a href="/login">Sign in</a>
        </body></html>`);
        return;
      }
      if (url === '/plain-404') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Missing</title></head><body>
          <h1>404 Page Not Found</h1>
          <a href="/docs/getting-started">Read docs</a>
        </body></html>`);
        return;
      }
      if (url === '/forbidden-403') {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Forbidden</title></head><body><h1>403 Forbidden</h1></body></html>');
        return;
      }
      if (url === '/other-page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Other</title></head><body><button type="button">Save Draft</button></body></html>');
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
        <html>
          <head><title>P0 Enhancements Fixture</title></head>
          <body>
            <div id="btn-slot">
              <button id="rerender-btn" type="button">Save Draft</button>
            </div>
            <div id="dup-inputs">
              <input id="dup-a" type="text" placeholder="Filter" />
              <input id="dup-b" type="text" placeholder="Filter" />
            </div>
            <div id="unique-input-slot">
              <input id="unique-field" type="text" placeholder="Project Name" />
            </div>

            <label for="secret-pwd">Secret Password</label>
            <input id="secret-pwd" type="password" value="TwentyTwoCharPassword!" />

            <!-- Blind-spot controls -->
            <button id="svg-icon-btn" type="button" style="width:32px;height:32px;">
              <svg width="20" height="20" viewBox="0 0 20 20"><title>Download Report</title><rect width="20" height="20"/></svg>
            </button>
            <span id="tooltip-chip" data-tooltip="Archive Item" style="cursor:pointer;display:inline-block;padding:4px 8px;">
              <svg width="14" height="14"><rect width="14" height="14"/></svg>
            </span>
            <table>
              <tr>
                <td><a id="hrefless-row-link" style="display:inline-block;width:16px;height:16px;cursor:pointer;"></a></td>
                <td>Quarterly Budget</td>
              </tr>
            </table>

            <button id="console-err-btn" type="button">Emit Console Error</button>
            <button id="print-btn" type="button">Print Page</button>
            <button id="passkey-btn" type="button">Sign In With Passkey</button>
            <input id="hidden-file" type="file" style="display:none" />
            <button id="upload-trigger-btn" type="button">Choose Attachment</button>
            <button id="open-popup-btn" type="button">Open Popup</button>
            <div id="uploaded-name">none</div>
            <div id="status">init</div>

            <script>
              const status = document.getElementById('status');
              window.replaceSaveButton = () => {
                const slot = document.getElementById('btn-slot');
                slot.innerHTML = '';
                const fresh = document.createElement('button');
                fresh.id = 'rerender-btn-v2';
                fresh.type = 'button';
                fresh.textContent = 'Save Draft';
                fresh.onclick = () => { status.textContent = 'saved-after-rerender'; };
                slot.appendChild(fresh);
              };
              window.replaceUniqueInput = () => {
                const slot = document.getElementById('unique-input-slot');
                slot.innerHTML = '';
                const fresh = document.createElement('input');
                fresh.id = 'unique-field-v2';
                fresh.type = 'text';
                fresh.placeholder = 'Project Name';
                slot.appendChild(fresh);
              };
              window.replaceFirstDupInput = () => {
                const el = document.getElementById('dup-a');
                const fresh = document.createElement('input');
                fresh.id = 'dup-a-v2';
                fresh.type = 'text';
                fresh.placeholder = 'Filter';
                el.replaceWith(fresh);
              };
              document.getElementById('svg-icon-btn').onclick = () => { status.textContent = 'svg-clicked'; };
              document.getElementById('tooltip-chip').onclick = () => { status.textContent = 'tooltip-clicked'; };
              document.getElementById('hrefless-row-link').onclick = () => { status.textContent = 'row-link-clicked'; };
              document.getElementById('console-err-btn').onclick = () => { console.error('Widget hydration failed: code 502'); };
              document.getElementById('print-btn').onclick = () => { window.print(); status.textContent = 'print-called'; };
              document.getElementById('passkey-btn').onclick = () => {
                if (navigator.credentials && typeof navigator.credentials.get === 'function') {
                  // Call the real BROWSER_RUNTIME_GUARD_INIT_SCRIPT-wrapped WebAuthn get() API.
                  void navigator.credentials.get({
                    publicKey: {
                      challenge: new Uint8Array([1, 2, 3, 4]),
                      rpId: location.hostname,
                      timeout: 60000,
                    },
                  }).catch(() => {});
                }
              };
              const hiddenFile = document.getElementById('hidden-file');
              hiddenFile.onchange = () => {
                const f = hiddenFile.files && hiddenFile.files[0];
                document.getElementById('uploaded-name').textContent = f ? f.name : 'none';
              };
              document.getElementById('upload-trigger-btn').onclick = () => { hiddenFile.click(); };
              document.getElementById('open-popup-btn').onclick = () => {
                window.open('/other-page', 'oauthPopup', 'popup=yes,width=480,height=600');
              };
            </script>
          </body>
        </html>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((r) => server?.close(() => r()));
  });

  async function createSession(options?: { stubPendingWebAuthn?: boolean }) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    if (options?.stubPendingWebAuthn) {
      // Keep navigator.credentials.get() pending before BROWSER_RUNTIME_GUARD_INIT_SCRIPT wraps it
      // so headless Chromium on 127.0.0.1 does not race-reject with SecurityError before delta inspection.
      await context.addInitScript(() => {
        if (navigator.credentials) {
          navigator.credentials.get = () => new Promise(() => {});
        }
      });
    }
    const page = await context.newPage();
      const config = BrowserConfigSchema.parse({
      enabled: true,
      security: {
        allowedPrivateHosts: ['127.0.0.1'],
        domainPolicy: { mode: 'open', protectedPaymentPatterns: true },
        consequentialActions: 'allow',
        uploads: 'allow',
      },
    });
    const liveHandle = new PlaywrightLiveHandle('sess-orca-p0', {
      getPage: () => page,
      getTabs: () => controller.getTabsSummary(),
      getActiveTabId: () => controller.getActiveTabId(),
    });
    const controller = new GuardedPageController({
      taskKey: 'conv-orca-p0',
      sessionId: 'sess-orca-p0',
      driverKind: 'playwright',
      context,
      initialPage: page,
      config,
      liveHandle,
    });
    await controller.installRouteGuard();
    const engine = new BrowserCodeEngine();
    return {
      controller,
      engine,
      cleanup: async () => {
        controller.markClosed();
        await liveHandle.dispose();
        await context.close();
      },
    };
  }

  it('normalizes variable-length password bullets in ARIA snapshots', () => {
    const raw = [
      '- textbox "Username": alice',
      '- textbox "Password": ••••••••••••••••••••••',
      '- textbox "PIN": "●●●●"',
      '- paragraph: bullet list • item',
    ].join('\n');
    const masked = maskPasswordBulletsInAriaSnapshot(raw);
    expect(masked).toContain(`- textbox "Password": ${PASSWORD_BULLET_MASK}`);
    expect(masked).toContain(`- textbox "PIN": "${PASSWORD_BULLET_MASK}"`);
    expect(masked).toContain('- textbox "Username": alice');
    expect(masked).toContain('- paragraph: bullet list • item');
  });

  it('recovers detached refs on same-URL re-render, refuses ambiguous duplicate inputs or cross-URL navigation, and labels blind-spot controls', async () => {
    const sess = await createSession();
    try {
      const r = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
          const obs = await page.observe();

          const saveBtn = obs.elements.find(e => e.name === 'Save Draft');
          const uniqueInput = obs.elements.find(e => e.name === 'Project Name');
          const dupInputs = obs.elements.filter(e => e.name === 'Filter');
          const svgBtn = obs.elements.find(e => e.name === 'Download Report');
          const tooltipChip = obs.elements.find(e => e.name === 'Archive Item');
          const rowLink = obs.elements.find(e => e.name === 'Quarterly Budget');

          // 1. Trigger framework-like DOM replacement on the same URL.
          await page.evaluate(() => {
            window.replaceSaveButton();
            window.replaceUniqueInput();
            window.replaceFirstDupInput();
          });

          // Detached named button and unique input should self-heal seamlessly.
          await page.ref(saveBtn.ref).click();
          const afterSave = await page.locator('#status').textContent();

          await page.ref(uniqueInput.ref).fill('Orca-XOPC');
          const uniqueVal = await page.locator('#unique-field-v2').inputValue();

          // Duplicate detached input must NOT silently rebind (unique-only safety rule).
          let dupErr = '';
          try {
            await page.ref(dupInputs[0].ref).fill('unsafe');
          } catch (e) {
            dupErr = String(e.message || e);
          }

          // 2. Blind-spot controls should be clickable via their observed refs.
          await page.ref(svgBtn.ref).click();
          const afterSvg = await page.locator('#status').textContent();
          await page.ref(tooltipChip.ref).click();
          const afterTooltip = await page.locator('#status').textContent();
          await page.ref(rowLink.ref).click();
          const afterRowLink = await page.locator('#status').textContent();

          // 3. ariaSnapshot masks the 22-char password to a fixed 8-bullet mask.
          const aria = await page.ariaSnapshot();

          // 4. Cross-URL navigation must NOT recover refs from the previous URL.
          await page.goto(${JSON.stringify(`${baseUrl}/other-page`)}, { waitUntil: 'load' });
          let crossUrlErr = '';
          try {
            await page.ref(saveBtn.ref).click();
          } catch (e) {
            crossUrlErr = String(e.message || e);
          }

          return {
            foundSvg: Boolean(svgBtn),
            foundTooltip: Boolean(tooltipChip),
            foundRowLink: Boolean(rowLink),
            afterSave,
            uniqueVal,
            dupErr,
            afterSvg,
            afterTooltip,
            afterRowLink,
            aria,
            crossUrlErr,
          };
        `,
      });
      if (!r.ok) throw new Error(r.text);
      const val = r.value as Record<string, unknown>;
      expect(val.foundSvg).toBe(true);
      expect(val.foundTooltip).toBe(true);
      expect(val.foundRowLink).toBe(true);
      expect(val.afterSave).toBe('saved-after-rerender');
      expect(val.uniqueVal).toBe('Orca-XOPC');
      expect(String(val.dupErr)).toMatch(/stale|no longer attached/i);
      expect(val.afterSvg).toBe('svg-clicked');
      expect(val.afterTooltip).toBe('tooltip-clicked');
      expect(val.afterRowLink).toBe('row-link-clicked');
      expect(String(val.aria)).not.toContain('•'.repeat(22));
      expect(String(val.crossUrlErr)).toMatch(/stale|no longer attached/i);
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('surfaces HTTP 404 sign-in prompt, plain 404, HTTP 403 auth error, and console errors in [Delta]', async () => {
    const sess = await createSession();
    try {
      // 404 with visible Sign in link -> not-found-sign-in-prompt AuthNotice.
      const r404Auth = await sess.engine.run(sess.controller, {
        code: `await page.goto(${JSON.stringify(`${baseUrl}/private-404`)}, { waitUntil: 'load' });`,
      });
      expect(r404Auth.ok).toBe(true);
      expect(r404Auth.factsHeader).toContain('HTTP 404');
      expect(r404Auth.factsHeader).toContain('AuthNotice: 404 shows sign-in prompt');

      // Plain 404 without sign-in link -> HTTP 404 without AuthNotice.
      const r404Plain = await sess.engine.run(sess.controller, {
        code: `await page.goto(${JSON.stringify(`${baseUrl}/plain-404`)}, { waitUntil: 'load' });`,
      });
      expect(r404Plain.ok).toBe(true);
      expect(r404Plain.factsHeader).toContain('HTTP 404');
      expect(r404Plain.factsHeader).not.toContain('AuthNotice:');

      // HTTP 403 -> http-auth-error AuthNotice.
      const r403 = await sess.engine.run(sess.controller, {
        code: `await page.goto(${JSON.stringify(`${baseUrl}/forbidden-403`)}, { waitUntil: 'load' });`,
      });
      expect(r403.ok).toBe(true);
      expect(r403.factsHeader).toContain('HTTP 403');
      expect(r403.factsHeader).toContain('AuthNotice: HTTP 403 auth/permission error');

      // Console error surfaces in [Delta: Console errors: ...].
      const rConsole = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(baseUrl)}, { waitUntil: 'load' });
          await page.locator('#console-err-btn').click();
        `,
      });
      expect(rConsole.ok).toBe(true);
      expect(rConsole.factsHeader).toContain('Console errors:');
      expect(rConsole.factsHeader).toContain('Widget hydration failed: code 502');
    } finally {
      await sess.cleanup();
    }
  }, 20_000);

  it('suppresses print/file-chooser dialogs, supports button-triggered upload, detects pending passkeys, and tracks popup openerTabId', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xopc-p0-upload-'));
    const sampleFile = join(tmpDir, 'quarterly-report.txt');
    writeFileSync(sampleFile, 'hello-xopc-upload', 'utf8');
    const sess = await createSession({ stubPendingWebAuthn: true });
    try {
      // 1. Stray click on upload trigger suppresses OS file picker & reports BlockedFileChooser in [Delta].
      const rBlockedChooser = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/`)}, { waitUntil: 'load' });
          await page.locator('#upload-trigger-btn').click();
          await page.waitForTimeout(150);
        `,
      });
      expect(rBlockedChooser.ok).toBe(true);
      expect(rBlockedChooser.factsHeader).toContain('BlockedFileChooser:');

      // 2. ref.setInputFiles() on the trigger button (not <input type="file">) catches filechooser and uploads safely.
      const rButtonUpload = await sess.engine.run(sess.controller, {
        code: `
          const obs = await page.observe();
          const uploadBtn = obs.elements.find(e => e.name === 'Choose Attachment');
          await page.ref(uploadBtn.ref).setInputFiles([${JSON.stringify(sampleFile)}]);
          return await page.locator('#uploaded-name').textContent();
        `,
      });
      if (!rButtonUpload.ok) throw new Error(rButtonUpload.text);
      expect(rButtonUpload.value).toBe('quarterly-report.txt');
      expect(rButtonUpload.factsHeader).not.toContain('BlockedFileChooser:');

      // 3. window.print() is suppressed and surfaced in [Delta: BlockedPrint: ...].
      const rPrint = await sess.engine.run(sess.controller, {
        code: `
          await page.locator('#print-btn').click();
          return await page.locator('#status').textContent();
        `,
      });
      expect(rPrint.ok).toBe(true);
      expect(rPrint.value).toBe('print-called');
      expect(rPrint.factsHeader).toContain('BlockedPrint:');

      // 4. Pending WebAuthn/Passkey prompt surfaces in [Delta: Passkey: ...].
      const rPasskey = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/`)}, { waitUntil: 'load' });
          await page.locator('#passkey-btn').click();
        `,
      });
      expect(rPasskey.ok).toBe(true);
      expect(rPasskey.factsHeader).toContain('Passkey: pending WebAuthn get prompt');

      // 5. Popup tab exposes openerTabId in page.tabs(), and closing it returns active focus directly to its opener tab.
      const rPopup = await sess.engine.run(sess.controller, {
        code: `
          await page.goto(${JSON.stringify(`${baseUrl}/`)}, { waitUntil: 'load' });
          const openerTab = (await page.tabs()).find(t => t.active);
          await page.locator('#open-popup-btn').click();
          await page.waitForTimeout(250);
          const tabs = await page.tabs();
          const popupTab = tabs.find(t => t.openerTabId === openerTab.id);
          await page.switchTab(popupTab.id);
          const closed = await page.closeTab(popupTab.id);
          return {
            openerId: openerTab.id,
            popupOpenerId: popupTab?.openerTabId,
            activeAfterClose: closed.activeTabId,
          };
        `,
      });
      if (!rPopup.ok) throw new Error(rPopup.text);
      const pv = rPopup.value as Record<string, unknown>;
      expect(pv.popupOpenerId).toBe(pv.openerId);
      expect(pv.activeAfterClose).toBe(pv.openerId);
    } finally {
      await sess.cleanup();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 25_000);
});
