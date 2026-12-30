// @vitest-environment jsdom
import type {
  BrowserInputFormStartData,
  BrowserInputFormView,
  BrowserTakeoverView,
} from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/features/chat/messages/messages.types';

import * as api from '../browser-interaction-api';
import { BrowserInputCard } from '../browser-input-card';
import { BrowserInputModalHost } from '../browser-input-modal-host';
import { useBrowserInteractionStore } from '../browser-interaction-store';
import { BrowserTakeoverCard } from '../browser-takeover-card';
import { TurnBrowserInteractions } from '../turn-browser-interactions';
import * as control from '../../managed-browser-control';

vi.mock('../browser-interaction-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../browser-interaction-api')>();
  return {
    ...actual,
    peekBrowserInputForm: vi.fn(),
    startBrowserInputForm: vi.fn(),
    stageBrowserInputFormPage: vi.fn(),
    submitBrowserInputForm: vi.fn(),
    openBrowserTakeover: vi.fn(),
  };
});

vi.mock('../../managed-browser-control', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../managed-browser-control')>();
  return {
    ...actual,
    openBrowserActivity: vi.fn(),
  };
});

function makeFormView(overrides: Partial<BrowserInputFormView> = {}): BrowserInputFormView {
  const now = Date.now();
  return {
    formId: 'form-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tc-1',
    revision: 1,
    title: '登录 GitHub',
    siteOrigin: 'https://github.com',
    siteHost: 'github.com',
    category: 'credential',
    mode: 'form',
    status: 'init',
    saveOffered: true,
    expiresAt: now + 600_000,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeTakeoverView(overrides: Partial<BrowserTakeoverView> = {}): BrowserTakeoverView {
  const now = Date.now();
  return {
    assistanceId: 'tk-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tc-tk-1',
    revision: 1,
    kind: 'payment',
    title: '确认支付',
    message: '请核对收款方与金额后完成支付',
    amountText: '¥128.00',
    phase: 'pending',
    site: 'checkout.stripe.com',
    url: 'https://checkout.stripe.com/c/pay/123',
    driver: 'playwright',
    browserSessionId: 'bsess-1',
    expiresAt: now + 600_000,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('browser interaction cards (browser_takeover + browser_request_input)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useBrowserInteractionStore.setState({
      inputFormsById: {},
      takeoversById: {},
      activeTakeoverByConversation: {},
      modal: null,
    });
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders BrowserTakeoverCard across pending, in_progress, completed, and expired phases and opens right workspace on click', async () => {
    const tk = makeTakeoverView();
    vi.mocked(api.openBrowserTakeover).mockResolvedValue({
      takeover: { ...tk, revision: 2, phase: 'controlling' },
    });

    await act(async () => root.render(<BrowserTakeoverCard takeover={tk} zh />));
    expect(container.textContent).toContain('确认支付');
    expect(container.textContent).toContain('¥128.00');
    const payBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('去支付'));
    expect(payBtn).toBeDefined();

    await act(async () => payBtn!.click());
    expect(api.openBrowserTakeover).toHaveBeenCalledWith('tk-1', {
      conversationId: 'conv-1',
      autoAcquireControl: true,
    });
    expect(control.openBrowserActivity).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ browserSessionId: 'bsess-1', assistanceId: 'tk-1' }),
      true,
    );

    await act(async () => root.render(<BrowserTakeoverCard takeover={{ ...tk, phase: 'in_progress' }} zh />));
    expect(container.textContent).toContain('继续支付');

    await act(async () => root.render(<BrowserTakeoverCard takeover={{ ...tk, phase: 'completed' }} zh />));
    expect(container.textContent).toContain('已完成');
    expect(container.querySelector('button')).toBeNull();

    await act(async () => root.render(<BrowserTakeoverCard takeover={{ ...tk, phase: 'expired' }} zh />));
    expect(container.textContent).toContain('已失效');
  });

  it('supports Vault login selection and anti-phishing generic credential binding', async () => {
    const form = makeFormView({ mode: 'selection' });
    const startData: BrowserInputFormStartData = {
      formId: 'form-1',
      revision: 1,
      title: '登录 GitHub',
      siteOrigin: 'https://github.com',
      siteHost: 'github.com',
      category: 'credential',
      mode: 'selection',
      saveOffered: true,
      sensitiveOrigin: false,
      expiresAt: Date.now() + 600_000,
      fields: [
        { key: 'account', purpose: 'account', control: 'text', label: '账号', required: true },
        { key: 'password', purpose: 'password', control: 'secret', label: '密码', required: true },
      ],
      savedAccountsPrompt: '选择一个已保存账号登录 github.com',
      savedAccounts: [
        { itemId: 'login-1', revision: 1, label: 'GitHub 个人号', hint: 'jo***@example.com', hasTotp: true },
      ],
      vaultCredentials: [
        { itemId: 'cred-1', revision: 1, title: '通用开发账号', accountHint: 'de***@corp.com', website: 'github.com', owner: 'self' },
      ],
    };
    vi.mocked(api.peekBrowserInputForm).mockResolvedValue(startData);
    vi.mocked(api.submitBrowserInputForm).mockResolvedValue({
      state: 'submitted',
      view: { ...form, revision: 2, status: 'filled', pickedSummary: [{ label: '账号', hint: 'jo***@example.com' }] },
      fields: [{ key: 'account', status: 'filled' }, { key: 'password', status: 'filled' }],
    });

    await act(async () => {
      root.render(
        <>
          <BrowserInputCard form={form} zh />
          <BrowserInputModalHost conversationId="conv-1" />
        </>,
      );
    });

    expect(api.peekBrowserInputForm).toHaveBeenCalledWith('form-1');
    expect(container.textContent).toContain('GitHub 个人号');
    expect(container.textContent).toContain('通用开发账号');

    // Clicking generic credential opens anti-phishing bind confirmation dialog.
    const bindBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('通用开发账号'));
    await act(async () => bindBtn!.click());
    expect(document.body.textContent).toContain('请核对当前网站域名以防钓鱼');

    // Clicking confirm binds and fills.
    const confirmBind = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认绑定并填入'));
    await act(async () => confirmBind!.click());
    expect(api.submitBrowserInputForm).toHaveBeenCalledWith('form-1', {
      mode: 'bind_credential',
      credentialId: 'cred-1',
      expectedRevision: 1,
    });
  });

  it('validates email inline inside direct_form modal before submitting', async () => {
    const form = makeFormView({
      formId: 'form-email',
      title: '填写联系邮箱',
      category: 'personal_info',
      mode: 'form',
    });
    vi.mocked(api.startBrowserInputForm).mockResolvedValue({
      formId: 'form-email',
      revision: 1,
      title: '填写联系邮箱',
      siteOrigin: 'https://example.com',
      siteHost: 'example.com',
      category: 'personal_info',
      mode: 'form',
      saveOffered: true,
      sensitiveOrigin: false,
      expiresAt: Date.now() + 600_000,
      fields: [
        { key: 'email', purpose: 'email', control: 'text', label: '邮箱', required: true, keyboard: 'email' },
      ],
    });

    await act(async () => {
      root.render(
        <>
          <BrowserInputCard form={form} zh />
          <BrowserInputModalHost conversationId="conv-1" />
        </>,
      );
    });

    const fillBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('去填写'));
    await act(async () => fillBtn!.click());

    const input = document.querySelector<HTMLInputElement>('#browser-input-field-email');
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'not-an-email');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const submitBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('填入并继续'));
    await act(async () => submitBtn!.click());
    expect(document.body.textContent).toContain('请输入有效的电子邮箱地址');
    expect(api.submitBrowserInputForm).not.toHaveBeenCalled();
  });

  it('supports multi-page personal_info selection, staging, and final submission', async () => {
    const form = makeFormView({
      formId: 'form-pi',
      title: '填写收货信息',
      category: 'personal_info',
      mode: 'selection',
    });
    const startData: BrowserInputFormStartData = {
      formId: 'form-pi',
      revision: 1,
      title: '填写收货信息',
      siteOrigin: 'https://shop.example.com',
      siteHost: 'shop.example.com',
      category: 'personal_info',
      mode: 'selection',
      saveOffered: true,
      sensitiveOrigin: false,
      expiresAt: Date.now() + 600_000,
      fields: [
        { key: 'name', purpose: 'name', control: 'text', label: '姓名', required: true },
        { key: 'phone', purpose: 'phone', control: 'text', label: '手机号', required: true },
      ],
      selectionPages: [
        {
          pageId: 'page_0',
          purpose: 'name',
          prompt: '选择姓名',
          otherLabel: '使用其他姓名',
          fieldKeys: ['name'],
          options: [{ optionId: 'pi:name-1', hint: '张*', detail: '本人' }],
        },
        {
          pageId: 'page_1',
          purpose: 'phone',
          prompt: '选择手机号',
          otherLabel: '使用其他手机号',
          fieldKeys: ['phone'],
          options: [{ optionId: 'pi:phone-1', hint: '138****8000', detail: '本人' }],
        },
      ],
    };
    vi.mocked(api.peekBrowserInputForm).mockResolvedValue(startData);
    vi.mocked(api.submitBrowserInputForm).mockResolvedValue({
      state: 'submitted',
      view: { ...form, revision: 2, status: 'filled' },
      fields: [{ key: 'name', status: 'filled' }, { key: 'phone', status: 'filled' }],
    });

    await act(async () => root.render(<BrowserInputCard form={form} zh />));

    expect(container.textContent).toContain('1 / 2');
    const opt1 = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('张*'));
    await act(async () => opt1!.click());

    const nextBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('下一个'));
    await act(async () => nextBtn!.click());

    expect(container.textContent).toContain('2 / 2');
    const opt2 = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('138****8000'));
    await act(async () => opt2!.click());

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('提交并填入'));
    await act(async () => submitBtn!.click());

    expect(api.submitBrowserInputForm).toHaveBeenCalledWith('form-pi', {
      mode: 'selections',
      selections: [
        { pageId: 'page_0', optionId: 'pi:name-1' },
        { pageId: 'page_1', optionId: 'pi:phone-1' },
      ],
    });
  });

  it('TurnBrowserInteractions renders zero cards for ordinary browser tool calls and only renders takeover/request_input', async () => {
    const ordinaryBrowserMessage: Message = {
      turnId: 'run-1',
      role: 'assistant',
      timestamp: Date.now(),
      content: [
        {
          type: 'tool_use',
          id: 't1',
          name: 'browser',
          status: 'done',
          result: JSON.stringify({ ok: true, url: 'https://example.com' }),
        },
        {
          type: 'tool_use',
          id: 't2',
          name: 'browser_request_input',
          status: 'done',
          details: { ok: true, status: 'auto_filled' },
        },
      ],
    };

    await act(async () => {
      root.render(<TurnBrowserInteractions message={ordinaryBrowserMessage} conversationId="conv-1" zh />);
    });
    expect(container.querySelector('[data-turn-browser-interactions]')).toBeNull();

    const interactiveMessage: Message = {
      turnId: 'run-2',
      role: 'assistant',
      timestamp: Date.now(),
      content: [
        {
          type: 'tool_use',
          id: 't3',
          name: 'browser_takeover',
          status: 'done',
          details: { ok: true, status: 'waiting', takeoverView: makeTakeoverView() },
        },
      ],
    };

    await act(async () => {
      root.render(<TurnBrowserInteractions message={interactiveMessage} conversationId="conv-1" zh />);
    });
    expect(container.querySelector('[data-browser-takeover-card="tk-1"]')).not.toBeNull();

    const externalMcpMessage: Message = {
      turnId: 'run-3',
      role: 'assistant',
      timestamp: Date.now(),
      content: [
        {
          type: 'tool_use',
          id: 't4',
          name: 'mcp__xopc__xopc_browser_request_input',
          status: 'done',
          result: JSON.stringify({ ok: true, status: 'waiting', formView: makeFormView({ formId: 'form-mcp-1' }) }),
        },
        {
          type: 'tool_use',
          id: 't5',
          name: 'xopc_browser_takeover',
          status: 'done',
          result: { structuredContent: { ok: true, status: 'waiting', takeoverView: makeTakeoverView({ assistanceId: 'tk-mcp-1' }) } },
        },
      ],
    };

    await act(async () => {
      root.render(<TurnBrowserInteractions message={externalMcpMessage} conversationId="conv-1" zh />);
    });
    expect(container.querySelector('[data-browser-input-card="form-mcp-1"]')).not.toBeNull();
    expect(container.querySelector('[data-browser-takeover-card="tk-mcp-1"]')).not.toBeNull();
  });
});
