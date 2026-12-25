/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { ComposerToolbar } from '@/features/chat/composer/composer-toolbar';
import { messages } from '@/i18n/messages';

vi.mock('@/features/chat/api/registry-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/chat/api/registry-api')>(),
  prefetchAgentRuntimeModels: vi.fn(),
}));

const AGENTS: ChatAgentOption[] = [
  { id: 'researcher', name: '研究智能体', description: '深度调研与资料整理' },
  { id: 'claude-1', name: 'Claude Architect', description: '系统设计与代码评审', execution: 'claude' },
  { id: 'codex-1', name: 'Codex Builder', description: '快速实现与测试验证', execution: 'codex' },
  { id: 'agy-1', name: 'Antigravity', description: '跨工具协作助手', execution: 'agy' },
  { id: 'coder', name: '编程助手', description: '编写、调试与重构代码' },
];

describe('ChatAgentSelector in ComposerToolbar', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = '';
  });

  it('renders to the left of the model selector and supports handoff + blank chat actions', async () => {
    const onChange = vi.fn();
    const onStartBlankChat = vi.fn();
    const chat = messages('zh').chat;

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ComposerToolbar
            disabled={false}
            sending={false}
            streaming={false}
            runBusy={false}
            chat={chat}
            hasDraft={false}
            attachmentCount={0}
            maxAttachments={10}
            onPickFiles={vi.fn()}
            thinkingLevel="medium"
            onThinkingChange={vi.fn()}
            voiceActive={false}
            onStartVoiceInput={vi.fn()}
            voiceConversationEnabled={false}
            onStartVoiceConversation={vi.fn()}
            onSend={vi.fn()}
            onAbort={vi.fn()}
            sessionModel="openai/gpt-5"
            showModelSelector
            onModelChange={vi.fn()}
            modelDisabled={false}
            agentSelector={
              <ChatAgentSelector
                items={AGENTS}
                value="researcher"
                placeholder={chat.agentPlaceholder}
                newChatLabel={chat.handoffSelectorHint}
                searchPlaceholder={chat.agentSearchPlaceholder}
                noMatches={chat.agentNoMatches}
                variant="composer"
                contentSide="top"
                contentAlign="start"
                onChange={onChange}
                onStartBlankChat={onStartBlankChat}
                blankChatLabel={chat.handoffBlankChatTooltip}
              />
            }
          />
        </MemoryRouter>,
      );
    });

    const buttons = [...container.querySelectorAll('button')];
    const agentIndex = buttons.findIndex((b) => b.hasAttribute('data-chat-agent-selector-trigger'));
    const modelIndex = buttons.findIndex((b) => (b.getAttribute('aria-label') ?? '').startsWith(`${chat.modelConfigLabel}:`));
    expect(agentIndex).toBeGreaterThan(-1);
    expect(modelIndex).toBeGreaterThan(agentIndex);

    const agentButton = buttons[agentIndex];
    expect(agentButton).toBeDefined();
    await act(async () => {
      agentButton.click();
    });

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.className).toContain('w-[min(22rem,calc(100vw-2rem))]');
    expect(dialog?.className).not.toContain('radix-popover-trigger-width');
    expect(dialog?.textContent).toContain('Claude Architect');
    expect(dialog?.textContent).toContain(chat.handoffSelectorHint);

    // Click right-side blank chat action for Claude Architect without triggering handoff onChange.
    const blankBtn = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${chat.handoffBlankChatTooltip} · Claude Architect"]`,
    );
    expect(blankBtn).not.toBeNull();
    await act(async () => {
      blankBtn?.click();
    });
    expect(onStartBlankChat).toHaveBeenCalledWith('claude-1');
    expect(onChange).not.toHaveBeenCalled();

    // Re-open and click main row for Codex Builder to trigger handoff onChange.
    await act(async () => {
      agentButton.click();
    });
    const codexRow = [...document.querySelectorAll<HTMLButtonElement>('[role="option"] button')].find((b) =>
      b.textContent?.includes('Codex Builder'),
    );
    expect(codexRow).toBeDefined();
    await act(async () => {
      codexRow?.click();
    });
    expect(onChange).toHaveBeenCalledWith('codex-1');
  });

  it('portals its scrollable agent list inside an enclosing modal dialog', async () => {
    const chat = messages('zh').chat;
    await act(async () => {
      root.render(
        <MemoryRouter>
          <div role="dialog" data-testid="enclosing-dialog">
            <ChatAgentSelector
              items={AGENTS}
              value="researcher"
              placeholder={chat.agentPlaceholder}
              searchPlaceholder={chat.agentSearchPlaceholder}
              noMatches={chat.agentNoMatches}
              onChange={vi.fn()}
            />
          </div>
        </MemoryRouter>,
      );
    });

    const dialog = container.querySelector<HTMLElement>('[data-testid="enclosing-dialog"]');
    const trigger = dialog?.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });

    const scrollRegion = dialog?.querySelector<HTMLElement>('[data-select-scroll-region]');
    expect(scrollRegion).not.toBeNull();
    expect(scrollRegion?.className).toContain('overflow-y-auto');
  });

  it('surfaces host-detected unconnected external runtimes with one-click connect inside the selector', async () => {
    const onQuickConnect = vi.fn();
    const onManage = vi.fn();
    const chat = messages('zh').chat;
    const singleAgent: ChatAgentOption[] = [
      { id: 'main', name: '默认助手', description: '通用个人助手' },
    ];

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ChatAgentSelector
            items={singleAgent}
            value="main"
            placeholder={chat.agentPlaceholder}
            searchPlaceholder={chat.agentSearchPlaceholder}
            noMatches={chat.agentNoMatches}
            variant="composer"
            onChange={vi.fn()}
            connectableExternalKinds={['claude', 'codex']}
            onQuickConnectExternal={onQuickConnect}
            onManageExternalRuntimes={onManage}
          />
        </MemoryRouter>,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });

    const quickConnectSection = document.querySelector('[data-chat-agent-selector-quick-connect]');
    expect(quickConnectSection).not.toBeNull();
    const claudeBtn = document.querySelector<HTMLButtonElement>('[data-quick-connect-runtime="claude"]');
    expect(claudeBtn).not.toBeNull();
    await act(async () => {
      claudeBtn?.click();
    });
    expect(onQuickConnect).toHaveBeenCalledWith('claude');
  });

  it('shows a compact external agents promo entry when no external agent is connected or detected', async () => {
    const onManage = vi.fn();
    const chat = messages('zh').chat;
    const singleAgent: ChatAgentOption[] = [
      { id: 'main', name: '默认助手', description: '通用个人助手' },
    ];

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ChatAgentSelector
            items={singleAgent}
            value="main"
            placeholder={chat.agentPlaceholder}
            searchPlaceholder={chat.agentSearchPlaceholder}
            noMatches={chat.agentNoMatches}
            variant="composer"
            onChange={vi.fn()}
            connectableExternalKinds={[]}
            onManageExternalRuntimes={onManage}
          />
        </MemoryRouter>,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]');
    await act(async () => {
      trigger?.click();
    });

    const promoBtn = document.querySelector<HTMLButtonElement>('[data-chat-agent-selector-external-promo] button');
    expect(promoBtn).not.toBeNull();
    await act(async () => {
      promoBtn?.click();
    });
    expect(onManage).toHaveBeenCalledTimes(1);
  });

  it('supports ArrowDown/ArrowUp and Enter to pick an agent', async () => {
    const onChange = vi.fn();
    const chat = messages('zh').chat;

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ChatAgentSelector
            items={AGENTS}
            value="researcher"
            placeholder={chat.agentPlaceholder}
            searchPlaceholder={chat.agentSearchPlaceholder}
            noMatches={chat.agentNoMatches}
            variant="composer"
            onChange={onChange}
          />
        </MemoryRouter>,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]');
    await act(async () => {
      trigger?.click();
    });

    const searchInput = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    await act(async () => {
      searchInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      searchInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      searchInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledExactlyOnceWith('codex-1');
  });
});
