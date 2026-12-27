import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  localizeApprovalGrantLabel,
  localizeApprovalImpact,
  localizeApprovalOperation,
  localizeApprovalQuestion,
  localizeApprovalRationale,
  localizeApprovalTarget,
} from '../entry/src/main/ets/model/approvalLocalization.ets';

describe('Harmony approval i18n localization', () => {
  it('localizes external message approval in Chinese and preserves English', () => {
    expect(localizeApprovalOperation('Send external message via send_media', true)).toBe('通过 send_media 发送外部消息');
    expect(localizeApprovalOperation('Send external message via send_media', false)).toBe('Send external message via send_media');
    expect(localizeApprovalRationale('External message delivery affects recipients outside your local session.', true))
      .toBe('对外发送消息会影响当前本地会话以外的接收者。');
    expect(localizeApprovalRationale('External message delivery affects recipients outside your local session.', false))
      .toBe('External message delivery affects recipients outside your local session.');
    expect(localizeApprovalImpact('Sends content to an external recipient or channel.', true))
      .toBe('将向外部接收者或渠道发送内容。');
    expect(localizeApprovalImpact('Sends content to an external recipient or channel.', false))
      .toBe('Sends content to an external recipient or channel.');
  });

  it('localizes file, MCP, high-risk command, browser, and location approvals', () => {
    expect(localizeApprovalOperation('Edit file outside workspace: /tmp/a.txt (+2 more)', true))
      .toBe('编辑工作区外的文件：/tmp/a.txt（另含 2 个）');
    expect(localizeApprovalOperation('Run MCP tool: mcp__github__create_issue', true))
      .toBe('运行 MCP 工具：mcp__github__create_issue');
    expect(localizeApprovalOperation('Execute high-risk MCP tool: mcp__github__delete_repo', true))
      .toBe('执行高风险 MCP 工具：mcp__github__delete_repo');
    expect(localizeApprovalOperation('Use device location once', true))
      .toBe('单次使用设备位置');
    expect(localizeApprovalRationale('Force push rewrites remote Git history', true))
      .toBe('强制推送会改写远程 Git 历史记录');
    expect(localizeApprovalImpact('Fill saved 2FA code "GitHub" (alice@example.com)', true))
      .toBe('填入已保存的双重验证码「GitHub」（alice@example.com）');
    expect(localizeApprovalTarget('⚠️ High-risk command — review carefully before approving\nrm -rf /tmp/foo', true))
      .toBe('⚠️ 高风险命令，请仔细核对后再批准\nrm -rf /tmp/foo');
    expect(localizeApprovalQuestion('Allow this browser task to visit example.com?', true))
      .toBe('允许此次浏览器任务访问 example.com 吗？');
    expect(localizeApprovalQuestion('Allow using iPhone’s precise location to find nearby coffee shops? (One-time)', true))
      .toBe('允许单次使用「iPhone」的精确位置来查找附近的 coffee shop 吗？');
    expect(localizeApprovalGrantLabel('Allow sending to telegram:12345 this session', true))
      .toBe('本会话允许向 telegram:12345 发送消息');
    expect(localizeApprovalGrantLabel('Allow pnpm test in the current workspace', true))
      .toBe('在当前工作区允许执行：pnpm test');
    expect(localizeApprovalGrantLabel('Allow edit on src/app.ts this session', true))
      .toBe('本会话允许对 src/app.ts 执行编辑');
    expect(localizeApprovalOperation('Approve command', true)).toBe('批准执行命令');
    expect(localizeApprovalOperation('Approve file changes', true)).toBe('批准文件变更');
    expect(localizeApprovalOperation('Approve bash', true)).toBe('批准使用 bash');
    expect(localizeApprovalImpact('Submit (Enter): "提交订单"', true)).toBe('回车提交「提交订单」');
    expect(localizeApprovalImpact('Double click: "确认"', true)).toBe('双击「确认」');
  });

  it('keeps browser approval strings localized in both base and zh_CN resource tables', () => {
    const baseStrings = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../entry/src/main/resources/base/element/string.json'), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };
    const zhStrings = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../entry/src/main/resources/zh_CN/element/string.json'), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };

    const baseKeys = new Set(baseStrings.string.map((entry) => entry.name));
    const zhKeys = new Set(zhStrings.string.map((entry) => entry.name));

    for (const key of [
      'clarify_browser_confirm_title',
      'clarify_browser_vault_fill_title',
      'clarify_browser_open_site_title',
      'clarify_browser_submit_form_title',
      'clarify_browser_upload_files_title',
      'clarify_browser_vault_approve',
      'clarify_browser_vault_deny',
      'clarify_browser_approve_once',
    ]) {
      expect(baseKeys.has(key)).toBe(true);
      expect(zhKeys.has(key)).toBe(true);
    }

    const cardSource = readFileSync(
      resolve(import.meta.dirname, '../entry/src/main/ets/view/ClarificationCard.ets'),
      'utf8',
    );
    expect(cardSource).not.toContain("'确认使用密码本填入'");
    expect(cardSource).not.toContain("'确认后继续'");
    expect(cardSource).not.toContain("'允许本次填入'");
  });
});
