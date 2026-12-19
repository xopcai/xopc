// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionWaitView } from '@xopcai/gateway-contract';
import { ConnectionActionBar } from '../connection-action-bar';

const mocked = vi.hoisted(() => ({
  state: { wait: null as ConnectionWaitView | null, isLoading: false, busy: false, error: undefined as string | undefined,
    cancellationError: undefined as string | undefined, act: vi.fn(), dismissError: vi.fn() },
  fetchPlan: vi.fn(),
}));
vi.mock('../use-connection-wait', () => ({ useConnectionWait: () => mocked.state }));
vi.mock('../mcp-setup-action-bar', () => ({ McpSetupActionBar: () => null }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (select: (state: { language: string }) => unknown) => select({ language: 'en' }) }));
vi.mock('@/features/connectors/connectors-api', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/connectors/connectors-api')>(),
  fetchStoreConnectorInstallPlan: mocked.fetchPlan,
}));
vi.mock('@/features/connectors/components/install-connector-dialog', () => ({
  InstallConnectorDialog: ({ onInstalled }: { onInstalled: (instance: { instanceId: string }) => Promise<void> }) => (
    <button type="button" onClick={() => void onInstalled({ instanceId: 'demo-instance' })}>Finish installation</button>
  ),
}));

vi.mock('@/features/extensions/agent-plugin-dialog', () => ({
  AgentPluginDialog: ({ initialSource, connectionFlow }: { initialSource?: string; connectionFlow?: boolean }) =>
    <div role="dialog">{connectionFlow ? initialSource : 'Unexpected navigation'}</div>,
}));

describe('single connection action area', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const render = async () => { await act(async () => root.render(<MemoryRouter><ConnectionActionBar conversationId="one" /></MemoryRouter>)); };
  const click = async (text: string) => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === text);
    expect(button, text).toBeTruthy();
    await act(async () => button!.click());
  };
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    mocked.state.isLoading = false;
    mocked.state.busy = false;
    mocked.state.error = undefined;
    mocked.state.cancellationError = undefined;
    mocked.state.wait = {
      id: 'wait', conversationId: 'one', transcriptId: 'instance', principalId: 'local-owner', agentId: 'main', objectiveId: 'objective', objectiveRevision: 1, objectiveUpdatedAt: 1,
      originInputId: 'input', originRunId: 'run', summary: 'Summarize unread email from last week', status: 'open', phase: 'needs_connection', version: 1, createdAt: 1, updatedAt: 1,
      needs: [{ key: 'gmail', target: { type: 'connector', connectorId: 'composio-gmail' }, label: 'Gmail', capabilities: ['email.read'], phase: 'connect', authorizationMode: 'browser', accounts: [] }],
    };
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
  it('opens the reviewed Store plugin version in the current conversation', async () => {
    mocked.state.wait!.needs = [{
      key: 'store-plugin:notion-office', target: { type: 'plugin', packageName: 'notion-office', version: '1.2.3' },
      label: 'Notion', capabilities: ['tools'], phase: 'install', authorizationMode: 'desktop', accounts: [],
    }];
    mocked.state.act.mockResolvedValueOnce(true);
    await render();
    await click('Install Notion');
    expect(mocked.state.act).toHaveBeenCalledWith('connect', 'store-plugin:notion-office');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector('[role="dialog"]')?.textContent).toBe('store:notion-office@1.2.3');
    });
  });

  it('keeps cancellation failure visible when execution has already removed the waiting bar', async () => {
    mocked.state.wait = null;
    mocked.state.cancellationError = 'Cancellation was not confirmed';
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Cancellation was not confirmed');
    await click('Close');
    expect(mocked.state.dismissError).toHaveBeenCalledOnce();
  });
  it('explains queued recovery and leaves cancellation available', async () => {
    Object.assign(mocked.state.wait!, { phase: 'queued', status: 'queued', recoveryStage: 'queued', queueBlocked: true });
    await render();
    expect(container.textContent).toContain('Connected, waiting to continue');
    expect(container.textContent).toContain('Waiting for the current execution to finish');
    expect(container.textContent).not.toContain('Waiting for connection');
    await click('Cancel this objective');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('cancel');
  });
  it('shows verification feedback without blocking cancellation during an in-flight action', async () => {
    mocked.state.wait!.recoveryStage = 'checking_tools';
    mocked.state.busy = true;
    await render();
    expect(container.textContent).toContain('Connected, checking tools');
    await click('Cancel this objective');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('cancel');
  });
  it('explains an interrupted message barrier instead of claiming an execution is still running', async () => {
    Object.assign(mocked.state.wait!, { phase: 'queued', status: 'queued', queueBlocked: true, blockedInputId: 'correction' });
    await render();
    expect(container.textContent).toContain('Resend the requirement or remove the interrupted message');
    expect(container.textContent).not.toContain('Waiting for the current execution to finish');
    await click('Cancel this objective');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('cancel');
  });
  it('offers a check retry after a recovery interruption', async () => {
    mocked.state.wait!.recoveryError = 'restart_interrupted';
    await render();
    expect(container.textContent).toContain('objective saved');
    await click('Retry check');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('check');
  });
  it('asks for one account explicitly and submits its ID only after confirmation', async () => {
    mocked.state.wait!.needs[0] = { ...mocked.state.wait!.needs[0], phase: 'choose_account', accounts: [
      { id: 'work', label: 'Work · mic@company.test' }, { id: 'personal', label: 'Personal · mic@example.test' },
    ] };
    await render();
    const choices = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(choices).toHaveLength(2);
    expect(choices.every(choice => !choice.checked)).toBe(true);
    const confirm = [...container.querySelectorAll('button')].find(button => button.textContent === 'Use selected account and continue')!;
    expect(confirm.disabled).toBe(true);
    await act(async () => choices[0].click());
    expect(mocked.state.act).not.toHaveBeenCalled();
    await click('Use selected account and continue');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('select_account', 'gmail', 'work');
    expect(container.textContent).toContain('this objective only');
    expect(container.textContent).not.toContain('Let the agent decide');
  });
  it('never submits a removed candidate and clears the choice for a revised objective', async () => {
    mocked.state.wait!.needs[0] = { ...mocked.state.wait!.needs[0], phase: 'choose_account', accounts: [
      { id: 'work', label: 'Work' }, { id: 'personal', label: 'Personal' },
    ] };
    await render();
    await act(async () => container.querySelector<HTMLInputElement>('input[value="work"]')!.click());
    mocked.state.wait!.needs[0].accounts = [{ id: 'personal', label: 'Personal' }];
    await render();
    await click('Use selected account and continue');
    expect(mocked.state.act).not.toHaveBeenCalled();
    mocked.state.wait!.objectiveRevision += 1;
    await render();
    expect(container.querySelector<HTMLInputElement>('input[type="radio"]')!.checked).toBe(false);
  });
  it('opens another connection from the account question without answering it', async () => {
    mocked.state.wait!.needs[0] = { ...mocked.state.wait!.needs[0], phase: 'choose_account', accounts: [
      { id: 'work', label: 'Work' }, { id: 'personal', label: 'Personal' },
    ] };
    await render();
    await click('Connect another account');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('connect', 'gmail');
  });
  it('keeps the composer area empty while a first visit checks for connection needs', async () => {
    mocked.state.wait = null;
    mocked.state.isLoading = true;
    await render();
    expect(container.childElementCount).toBe(0);

    mocked.state.isLoading = false;
    await render();
    expect(container.childElementCount).toBe(0);

    // An uncached session switch must not briefly insert a placeholder either.
    mocked.state.isLoading = true;
    await act(async () => root.render(<MemoryRouter><ConnectionActionBar key="two" conversationId="two" /></MemoryRouter>));
    expect(container.childElementCount).toBe(0);
  });
  it('shows a connection need when it arrives after the initial check', async () => {
    const wait = mocked.state.wait;
    mocked.state.wait = null;
    mocked.state.isLoading = true;
    await render();
    expect(container.childElementCount).toBe(0);

    mocked.state.wait = wait;
    mocked.state.isLoading = false;
    await render();
    expect(container.querySelector('section')?.textContent).toContain('Connect Gmail');
    await click('Connect Gmail');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('connect', 'gmail');
  });
  it('retains a known connection action while loading instead of replacing it with a placeholder', async () => {
    await render();
    const section = container.querySelector('section');
    mocked.state.isLoading = true;
    await render();
    expect(container.querySelector('section')).toBe(section);
    expect(container.textContent).toContain('Connect Gmail');
  });
  it('keeps a single current action through repeated updates and clears it when resolved', async () => {
    for (let version = 1; version < 11; version++) { mocked.state.wait!.version = version; await render(); }
    expect(document.querySelectorAll('section[aria-label="Waiting for connection"]')).toHaveLength(1);
    await click('Connect Gmail');
    expect(mocked.state.act).toHaveBeenCalledWith('connect', 'gmail');
    mocked.state.wait = null; await render();
    expect(document.querySelector('section')).toBeNull();
  });
  it('lets the user skip without launching authorization', async () => {
    await render(); await click('Skip connection');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('skip');
  });
  it('does not render a second continue action after the connection is ready', async () => {
    mocked.state.wait!.phase = 'ready';
    mocked.state.wait!.needs[0].phase = 'ready';
    await render();
    expect(container.querySelector('section')).toBeNull();
    expect(mocked.state.act).not.toHaveBeenCalled();
  });
  it('requires an explicit scope confirmation for a delayed objective', async () => {
    mocked.state.wait!.phase = 'review_scope'; mocked.state.wait!.needs[0].phase = 'ready';
    await render(); await click('Confirm and continue');
    expect(mocked.state.act).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('last week');
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(node => node.textContent === 'Confirm and continue') as HTMLButtonElement;
    await act(async () => confirm.click());
    expect(mocked.state.act).toHaveBeenCalledWith('confirm_scope');
  });
  it('shows a tool retry instead of authorization when a connected app lacks its capability', async () => {
    mocked.state.wait!.needs[0] = { ...mocked.state.wait!.needs[0], phase: 'blocked', connectionId: 'account',
      capabilityError: 'Required message tools unavailable', reason: 'Required message tools unavailable', accounts: [{ id: 'account', label: 'User' }] };
    await render();
    expect(container.textContent).toContain('App tools unavailable');
    await click('Details');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('without reconnecting');
    expect([...dialog.querySelectorAll('button')].some(button => button.textContent === 'Connect')).toBe(false);
    await click('Retry check');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('check');
  });
  it('groups multiple apps behind one action area and keeps closing the dialog separate from cancellation', async () => {
    mocked.state.wait!.needs.push({ key: 'calendar', target: { type: 'connector', connectorId: 'composio-googlecalendar' }, label: 'Google Calendar', capabilities: ['calendar.read'], phase: 'connect', authorizationMode: 'browser', accounts: [] });
    await render(); await click('Details');
    expect(document.querySelectorAll('section')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Google Calendar');
    await act(async () => (document.querySelector('[aria-label="Close"]') as HTMLButtonElement).click());
    expect(mocked.state.act).not.toHaveBeenCalled();
    expect(document.querySelector('section')).not.toBeNull();
  });
  it('opens the reviewed Store installer and resumes the preserved objective after installation', async () => {
    mocked.state.act.mockResolvedValue(true);
    mocked.state.wait!.needs[0] = {
      key: 'store-demo',
      target: {
        type: 'store-connector', packageName: 'demo-connector', connectorId: 'demo-connector', version: '1.0.0',
        sha256: 'a'.repeat(64), reviewHash: 'b'.repeat(64), description: 'Demo tools',
      },
      label: 'Demo Connector', capabilities: ['tools'], phase: 'install', authorizationMode: 'desktop', accounts: [],
    };
    mocked.fetchPlan.mockResolvedValue({
      packageName: 'demo-connector', version: '1.0.0', reviewHash: 'b'.repeat(64), permissions: {}, requiresRestart: false,
      definition: {
        id: 'demo-connector', version: '1.0.0', displayName: 'Demo Connector', description: 'Demo tools', category: 'custom',
        kind: 'mcp', source: 'store', capabilities: ['tools'], auth: { mode: 'none' }, setup: {},
        runtime: { type: 'mcp', serverId: 'demo' }, provenance: { packageName: 'demo-connector', sha256: 'a'.repeat(64) },
      },
    });

    await render();
    await click('Install Demo Connector');
    expect(mocked.fetchPlan).toHaveBeenCalledWith('demo-connector', '1.0.0');
    await click('Finish installation');
    expect(mocked.state.act).toHaveBeenCalledWith('install_complete', 'store-demo', undefined, undefined, 'demo-instance');
  });

  it('shows inline multi-source switch buttons for same-domain alternatives and switches in one click', async () => {
    mocked.state.wait!.needs = [{
      key: 'composio-googlecalendar:default',
      target: { type: 'connector', connectorId: 'composio-googlecalendar' },
      label: 'Google Calendar',
      capabilities: ['calendar.read'],
      phase: 'connect',
      authorizationMode: 'browser',
      accounts: [],
      alternatives: [{ candidateRef: 'composio-outlook', label: 'Outlook' }],
    }];

    await render();
    expect(container.textContent).toContain('Or switch to:');
    await click('Outlook');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith(
      'replace_source',
      'composio-googlecalendar:default',
      undefined,
      'composio-outlook',
    );
  });

  it('shows Reopen button and safety microcopy while awaiting authorization', async () => {
    mocked.state.wait!.needs[0] = {
      ...mocked.state.wait!.needs[0],
      phase: 'authorizing',
    };
    await render();
    expect(container.textContent).toContain('Waiting for Gmail authorization…');
    expect(container.textContent).toContain('Always asks before sending, editing, or deleting anything. Disconnect at any time.');
    await click('Reopen');
    expect(mocked.state.act).toHaveBeenCalledExactlyOnceWith('reopen', 'gmail');
  });
});
