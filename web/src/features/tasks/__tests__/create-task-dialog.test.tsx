// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTask } from '@/features/tasks/home-api';
import {
  buildDefineTaskChatHref,
  CreateTaskDialog,
  DEFINE_TASK_SKILL_NAME,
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

describe('CreateTaskDialog', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('keeps acceptance criteria collapsed initially and submits structured checklist criteria including draft text', async () => {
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
      expect(dialog?.textContent).toContain('添加验收标准');
      expect(document.body.querySelector('input[aria-label="新增验收标准"]')).toBeNull();

      const titleInput = document.body.querySelector<HTMLInputElement>('#new-task-title')!;
      const bodyInput = document.body.querySelector<HTMLTextAreaElement>('#new-task-body')!;
      await act(async () => {
        setInputValue(titleInput, '重构新建任务弹窗');
        setInputValue(bodyInput, '采用 Linear 轻画布风格');
      });

      const expandButton = [...document.body.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('添加验收标准'))!;
      await act(async () => expandButton.click());

      const criterionInput = document.body.querySelector<HTMLInputElement>('input[aria-label="新增验收标准"]')!;
      await act(async () => {
        setInputValue(criterionInput, '输出结构化对比表格');
      });
      await act(async () => {
        criterionInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(dialog?.textContent).toContain('输出结构化对比表格');

      await act(async () => {
        setInputValue(criterionInput, '附带原始来源链接');
      });

      const submitButton = document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => submitButton.click());

      expect(createTask).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
        title: '重构新建任务弹窗',
        body: '采用 Linear 轻画布风格',
        projectId: 'proj-1',
        priority: 'normal',
        activation: { mode: 'capture', phase: 'ready' },
        contract: expect.objectContaining({
          objective: '采用 Linear 轻画布风格',
          acceptanceCriteria: ['输出结构化对比表格', '附带原始来源链接'],
          acceptancePolicy: 'verified_then_review',
        }),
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

      const titleInput = document.body.querySelector<HTMLInputElement>('#new-task-title')!;
      await act(async () => {
        setInputValue(titleInput, 'Ship light canvas dialog');
      });
      await act(async () => {
        titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      });

      expect(createTask).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Ship light canvas dialog',
        contract: expect.objectContaining({
          objective: 'Ship light canvas dialog',
          acceptanceCriteria: [],
          acceptancePolicy: 'manual',
        }),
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

      const titleInput = document.body.querySelector<HTMLInputElement>('#new-task-title')!;
      const bodyInput = document.body.querySelector<HTMLTextAreaElement>('#new-task-body')!;
      await act(async () => {
        setInputValue(titleInput, '重构认证模块');
        setInputValue(bodyInput, '需要补齐端到端回归测试');
      });

      const defineButton = [...document.body.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('在对话中完善'))!;
      await act(async () => defineButton.click());

      expect(createTask).not.toHaveBeenCalled();
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onDefineInChat).toHaveBeenCalledWith({
        title: '重构认证模块',
        body: '需要补齐端到端回归测试',
        projectId: 'proj-1',
        projectName: '核心产品',
        priority: 'normal',
        criteria: [],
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
