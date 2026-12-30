// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { VoiceCallSummaryCard } from '../voice-call-summary-card';

describe('VoiceCallSummaryCard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders structured call duration, natural task titles with modal links, and never exposes raw UUIDs or tool names', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);

    try {
      await act(async () => root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <VoiceCallSummaryCard
            language="zh"
            summary={{
              callId: 'call-1',
              durationMs: 154_000,
              language: 'zh',
              tasks: [
                {
                  taskId: '27e99a59-9eaa-4589-afe7-f24464474d01',
                  title: '调研 Fly.io 与 Railway 架构差异',
                  status: 'running',
                  tools: ['web_search', 'web_fetch'],
                },
              ],
              approvals: [
                { requestId: 'req-1', title: '发送周报邮件', decision: 'approved', riskLevel: 'high' },
              ],
              artifacts: [
                { artifactId: 'art-1', kind: 'summary', title: '## 架构对比摘要' },
              ],
              attachmentsCount: 2,
            }}
          />
        </MemoryRouter>,
      ));

      expect(container.textContent).toContain('语音通话 · 2分34秒');
      expect(container.textContent).toContain('调研 Fly.io 与 Railway 架构差异');
      expect(container.textContent).toContain('后台处理中');
      expect(container.textContent).toContain('发送周报邮件');
      expect(container.textContent).toContain('架构对比摘要');
      expect(container.textContent).toContain('通话中共享了 2 张图片');
      expect(container.textContent).not.toContain('27e99a59-9eaa-4589-afe7-f24464474d01');
      expect(container.textContent).not.toContain('web_search');

      const taskLink = container.querySelector('a');
      expect(taskLink?.getAttribute('href')).toContain('task=27e99a59-9eaa-4589-afe7-f24464474d01');

      // Raw UUID or tool ID titles fall back to natural localized labels
      await act(async () => root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <VoiceCallSummaryCard
            language="zh"
            summary={{
              callId: 'call-2',
              durationMs: 45_000,
              language: 'zh',
              tasks: [
                { taskId: '550e8400-e29b-41d4-a716-446655440000', title: '550e8400-e29b-41d4-a716-446655440000', status: 'running' },
                { taskId: 'task-tool-1', title: 'web_search', status: 'suspended' },
              ],
              approvals: [],
              artifacts: [],
              attachmentsCount: 0,
            }}
          />
        </MemoryRouter>,
      ));

      expect(container.textContent).toContain('后台任务 1');
      expect(container.textContent).toContain('后台任务 2');
      expect(container.textContent).not.toContain('550e8400-e29b-41d4-a716-446655440000');
      expect(container.textContent).not.toContain('web_search');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
