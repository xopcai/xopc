import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const harmonyRoot = path.resolve(import.meta.dirname, '..');

function source(relativePath: string): string {
  return fs.readFileSync(path.join(harmonyRoot, relativePath), 'utf8');
}

describe('Harmony chat live execution status bar', () => {
  it('renders a non-tappable bottom marquee status bar with the agent avatar and removes execution detail sheets', () => {
    const stepsView = source('entry/src/main/ets/view/ChatStepsView.ets');
    const contentView = source('entry/src/main/ets/view/ChatMessageContent.ets');
    const chatView = source('entry/src/main/ets/view/ChatView.ets');

    expect(stepsView).toContain('XopcAssistantAvatar');
    expect(stepsView).toContain('chatLiveDisplayLines');
    expect(stepsView).toContain('TextOverflow.MARQUEE');
    expect(stepsView).not.toContain('onShowDetail');
    expect(stepsView).not.toContain('chat-waiting-dots-');
    expect(stepsView).not.toContain("Text('●')");

    expect(contentView).not.toContain('onShowExecution');
    expect(chatView).not.toContain('ChatExecutionDetailView');
    expect(chatView).not.toContain('executionDetailSheet');
    expect(chatView).not.toContain("id: 'execution'");
    expect(chatView).not.toContain('chat-execution-summary-');
  });

  it('keeps narration separated from confirmed answer text', () => {
    const contentView = source('entry/src/main/ets/view/ChatMessageContent.ets');
    const richContent = source('entry/src/main/ets/common/chatRichContent.ets');

    expect(contentView).toContain('chatIsAnswerBlock(block, !!this.row.live)');
    expect(richContent).toContain("block.presentation === 'pending' || block.presentation === 'narration'");
  });
});
