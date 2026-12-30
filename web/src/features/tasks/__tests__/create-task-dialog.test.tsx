// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTask } from '@/features/tasks/home-api';
import {
  buildDefineTaskChatHref,
  CreateTaskDialog,
  DEFINE_TASK_SKILL_NAME,
  deriveTaskTitleFromGoal,
} from '../create-task-dialog';

vi.mock('@/features/tasks/home-api', () => ({
  createTask: vi.fn(),
}));

vi.mock('@/stores/activity-store', () => ({
  showActivity: vi.fn(),
}));

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('CreateTaskDialog (Goal-First)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('derives short titles from multi-sentence goals and submits expected output files', async () => {
    expect(deriveTaskTitleFromGoal('调研 Fly.io 架构。并整理成对比文档')).toBe('调研 Fly.io 架构');
    vi.mocked(createTask).mockResolvedValue({} as never);
    const onOpenChange = vi.fn();
    const onCreated = vi.fn();

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      await act(async () => root.render(
        <CreateTaskDialog
          open
          onOpenChange={onOpenChange}
          language="zh"
          projects={[{ id: 'proj-1', name: '核心产品' }]}
          agents={[{ id: 'coder', name: 'coder', isDefault: false } as never]}
          defaultProjectId="proj-1"
          onCreated={onCreated}
        />,
      ));

      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain('核心产品');

      const goalInput = document.body.querySelector<HTMLTextAreaElement>('#new-task-goal')!;
      await act(async () => {
        setInputValue(goalInput, '重构新建任务弹窗。采用 Goal-First 极简设计');
      });

      const filesToggle = [...document.body.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('预期文件'))!;
      await act(async () => filesToggle.click());
      const filesInput = document.body.querySelector<HTMLInputElement>('#new-task-files')!;
      await act(async () => {
        setInputValue(filesInput, 'docs/spec.md, reports/out.csv');
      });

      const submitButton = document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => submitButton.click());

      expect(createTask).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
        title: '重构新建任务弹窗',
        body: '重构新建任务弹窗。采用 Goal-First 极简设计',
        projectId: 'proj-1',
        priority: 'normal',
        activation: { mode: 'start' },
        contract: {
          objective: '重构新建任务弹窗。采用 Goal-First 极简设计',
          expectedOutputs: ['docs/spec.md', 'reports/out.csv'],
          constraints: [],
          outputDestinations: [],
        },
      }));
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onCreated).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('submits via Cmd+Enter shortcut from anywhere in the dialog', async () => {
    vi.mocked(createTask).mockResolvedValue({} as never);
    const onOpenChange = vi.fn();
    const onCreated = vi.fn();

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      await act(async () => root.render(
        <CreateTaskDialog
          open
          onOpenChange={onOpenChange}
          language="en"
          projects={[]}
          agents={[]}
          onCreated={onCreated}
        />,
      ));

      const goalInput = document.body.querySelector<HTMLTextAreaElement>('#new-task-goal')!;
      await act(async () => {
        setInputValue(goalInput, 'Ship light canvas dialog');
      });
      await act(async () => {
        goalInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      });

      expect(createTask).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Ship light canvas dialog',
        contract: {
          objective: 'Ship light canvas dialog',
          expectedOutputs: [],
          constraints: [],
          outputDestinations: [],
        },
      }));
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('hands off current draft to define-task chat when user clicks define in chat', async () => {
    const onOpenChange = vi.fn();
    const onCreated = vi.fn();
    const onDefineInChat = vi.fn();

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      await act(async () => root.render(
        <CreateTaskDialog
          open
          onOpenChange={onOpenChange}
          language="zh"
          projects={[{ id: 'proj-1', name: '核心产品' }]}
          agents={[]}
          defaultProjectId="proj-1"
          onCreated={onCreated}
          onDefineInChat={onDefineInChat}
        />,
      ));

      const goalInput = document.body.querySelector<HTMLTextAreaElement>('#new-task-goal')!;
      await act(async () => {
        setInputValue(goalInput, '重构认证模块。需要补齐端到端回归测试');
      });

      const defineButton = [...document.body.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('在对话中完善'))!;
      await act(async () => defineButton.click());

      expect(createTask).not.toHaveBeenCalled();
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onDefineInChat).toHaveBeenCalledWith({
        title: '重构认证模块',
        body: '重构认证模块。需要补齐端到端回归测试',
        projectId: 'proj-1',
        projectName: '核心产品',
        priority: 'normal',
      });

      const href = buildDefineTaskChatHref(onDefineInChat.mock.calls[0][0], 'zh');
      expect(href).toContain('projectId=proj-1');
      expect(href).toContain(`skill=${DEFINE_TASK_SKILL_NAME}`);
      expect(decodeURIComponent(href)).toContain('重构认证模块');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
