import { packHistoryText } from './history-text-codec';

self.onmessage = ({ data }: MessageEvent<string[]>) => {
  const results = data.map(packHistoryText);
  self.postMessage(results, { transfer: results.flatMap(bytes => bytes ? [bytes.buffer] : []) });
};
