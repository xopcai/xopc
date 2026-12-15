import { describe, it, expect } from '@ohos/hypium';
import { XopcChatRow } from '../../../main/ets/model/chat';
import { XopcChatStreamBuffer } from '../../../main/ets/common/chatStreamBuffer';
import { chatPresentationRows } from '../../../main/ets/common/chatPresentation';
import { reduceChatStream } from '../../../main/ets/common/chatStream';
import { XopcMarkdownStreamParser } from '../../../main/ets/common/markdownStreamParser';

export default function longChatTest(): void {
  describe('XopcLongChat', (): void => {
    it('keepsHistoricalRowsStableDuringBatchedRendering', 0, (): void => {
      const history: XopcChatRow[] = [];
      for (let i = 0; i < 10000; i++) history.push({ id: 'm' + i, role: 'user', text: '消息 ' + i });
      const prefix = chatPresentationRows(history.slice(0, -1), undefined, '');
      const buffer = new XopcChatStreamBuffer();
      const parser = new XopcMarkdownStreamParser();
      let live: XopcChatRow | undefined;
      const durations: number[] = [];
      const started = Date.now();
      for (let frame = 0; frame < 120; frame++) {
        const before = Date.now();
        for (let token = 0; token < 16; token++) {
          buffer.append('answer', live?.text || '', { messageId: 'answer', offset: frame * 16 + token,
            delta: '字', textSurface: 'conversation' });
        }
        live = reduceChatStream(live, 'assistant_delta', buffer.drain()[0], 'run');
        const rows = prefix.concat(chatPresentationRows(history.slice(-1), live, 'run'));
        parser.parse(live.text);
        durations.push(Date.now() - before);
        expect(rows.length).assertEqual(10001);
        expect(rows[0] === history[0]).assertTrue();
      }
      durations.sort((a: number, b: number): number => a - b);
      console.info('LongChatBench batches=120 elapsedMs=' + (Date.now() - started) + ' batchP95Ms=' + durations[113]);
      expect(live?.text.length).assertEqual(1920);
    });
  });
}
