// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  update: vi.fn(),
  form: {
    enabled: true, driverKind: 'cdp', headless: false, executablePath: '/custom/chromium',
    cdpEndpoint: 'http://localhost:9222', visualFallback: true,
    maxNodes: 180, maxCharacters: 12000, actionTimeoutMs: 30000, sessionTimeoutMs: 900000,
    allowedPrivateHosts: 'intranet.example', crossDomainNavigation: 'allow',
    consequentialActions: 'deny', uploads: 'deny',
    windowMode: 'headed', startMinimized: true, chromeChannel: 'auto', attachChannel: 'auto',
    attachUserDataDir: '', attachPort: '', profileStorage: 'existing', profileName: '',
    domainPolicyMode: 'open', domainAllowlist: '', domainDenylist: '',
    protectedPaymentPatterns: true, localChromeDomains: '',
  },
}));
vi.mock('../use-browser-settings-form', () => ({
  useBrowserSettingsForm: () => ({ form: fixture.form, update: fixture.update, dirty: false, autosaveStatus: 'idle' }),
}));
vi.mock('../browser-settings-route-layout', () => ({ BrowserSettingsRouteLayout: ({ children }: { children: ReactNode }) => children }));
vi.mock('../browser-status-panel', () => ({ BrowserStatusPanel: () => null }));
vi.mock('../browser-vault-panel', () => ({ BrowserVaultPanel: () => <div data-testid="vault-panel">Vault</div> }));
vi.mock('../browser-playbooks-panel', () => ({ BrowserPlaybooksPanel: () => <div data-testid="playbooks-panel">Playbooks</div> }));

import { AgentBrowserSettingsPage } from '../browser-settings-page';
import { useLocaleStore } from '@/stores/locale-store';

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  fixture.update.mockClear();
  fixture.form.enabled = true;
  fixture.form.driverKind = 'cdp';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it('keeps custom CDP field visible on the connection tab and switches cleanly across the 3 tabs without mutating config', async () => {
  await act(async () => root.render(<MemoryRouter><AgentBrowserSettingsPage /></MemoryRouter>));
  expect(container.querySelector<HTMLInputElement>('input[value="http://localhost:9222"]')?.value).toBe('http://localhost:9222');
  expect(container.querySelector('[data-testid="vault-panel"]')).toBeNull();
  expect(container.textContent).not.toContain('File uploads');
  expect(fixture.update).not.toHaveBeenCalled();

  const assetsTab = [...container.querySelectorAll('[role="tab"]')].find((b) => b.textContent?.includes('Vault & playbooks')) as HTMLButtonElement;
  await act(async () => assetsTab.click());
  expect(container.querySelector('[data-testid="vault-panel"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="playbooks-panel"]')).not.toBeNull();

  const securityTab = [...container.querySelectorAll('[role="tab"]')].find((b) => b.textContent?.includes('Security & advanced')) as HTMLButtonElement;
  await act(async () => securityTab.click());
  expect(container.textContent).toContain('File uploads');
  expect(container.textContent).toContain('Action timeout (seconds)');
  expect(container.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('30');

  const budgetsToggle = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Observation budgets')) as HTMLButtonElement;
  await act(async () => budgetsToggle.click());
  expect(container.textContent).toContain('Semantic node limit');
  expect(fixture.update).not.toHaveBeenCalled();
});

it('restores a linked access panel directly onto the security tab without changing values', async () => {
  await act(async () => root.render(<MemoryRouter initialEntries={['/?browser-access=1&browser-private-hosts=1&conversationId=existing']}><AgentBrowserSettingsPage /></MemoryRouter>));
  expect(container.querySelector('textarea')?.value).toBe('intranet.example');
  expect(container.textContent).toContain('File uploads');
  expect(fixture.update).not.toHaveBeenCalled();
});

it('collapses tabs into a calm disabled notice when browser control is turned off', async () => {
  fixture.form.enabled = false;
  await act(async () => root.render(<MemoryRouter><AgentBrowserSettingsPage /></MemoryRouter>));
  expect(container.querySelector('[role="tablist"]')).toBeNull();
  expect(container.textContent).toContain('Browser control is off');
  expect(container.querySelector('[data-testid="vault-panel"]')).toBeNull();
});
