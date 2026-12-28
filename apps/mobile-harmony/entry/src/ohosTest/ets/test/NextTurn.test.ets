import { describe, expect, it } from '@ohos/hypium';
import { Driver } from '@kit.TestKit';

import { XopcNextTurnSuggestionResponse } from '../../../main/ets/model/chat';
import { XopcChatRepository } from '../../../main/ets/repository/chatRepository';
import { XopcChatViewModel } from '../../../main/ets/viewmodel/chatViewModel';

class SuggestionRepository extends XopcChatRepository {
  calls: number = 0;

  async nextTurnSuggestion(id: string, locale: string): Promise<XopcNextTurnSuggestionResponse> {
    this.calls++;
    return { status: 'ready', suggestion: { id: 'delayed', conversationId: id, transcriptId: 'current',
      agentId: 'main', locale, prompt: '展开说', expiresAt: Date.now() + 60000 } };
  }
}

export default function nextTurnTest(): void {
  describe('XopcNextTurn', (): void => {
    it('readsOnceAndRejectsDuplicateSelections', 0, async (): Promise<void> => {
      const repository = new SuggestionRepository();
      const chat = new XopcChatViewModel(repository);
      const driver = Driver.create();
      chat.selectedId = 'test';
      chat.transcriptId = 'current';
      chat.connection = 'connected';
      try {
        chat.observeNextTurnSuggestion('zh');
        for (let i = 0; i < 60 && !chat.nextTurnSuggestion; i++) await driver.delayMs(200);
        expect(repository.calls).assertEqual(1);
        expect(chat.acceptNextTurnSuggestion('delayed')).assertEqual('展开说');
        expect(chat.acceptNextTurnSuggestion('delayed')).assertEqual('');
      } finally {
        chat.dispose();
      }
    }, 20000);
  });
}
