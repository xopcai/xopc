import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { extractResult, ResultExtractionInput } from './result-extraction.js';

const require = createRequire(import.meta.url);
export type Extraction = Awaited<ReturnType<typeof extractResult>>;

/** Shared by Space indexing and interactive task result reads, with identical parser limits. */
export function startResultExtraction(input: ResultExtractionInput, maxChars?: number) {
  const bundle = new URL('./result-extraction.bundle.js', import.meta.url);
  const compiled = new URL('./result-extraction.js', import.meta.url);
  const source = [bundle, compiled].find((url) => existsSync(fileURLToPath(url)))?.href
    ?? new URL('./result-extraction.ts', import.meta.url).href;
  const worker = new Worker(`
    const { workerData, parentPort } = require('node:worker_threads');
    (async () => {
      const module = workerData.tsx
        ? await require(workerData.tsx).tsImport(workerData.source, workerData.source)
        : await import(workerData.source);
      const result = await module.extractResult(workerData.input);
      if (!result.unsupported && workerData.maxChars) result.text = result.text.slice(0, workerData.maxChars);
      parentPort.postMessage(result);
    })().catch(error => { throw error; });
  `, { eval: true, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256 },
    workerData: { source, input, maxChars, ...(source.endsWith('.ts') ? { tsx: require.resolve('tsx/esm/api') } : {}) } });
  const result = new Promise<Extraction>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Document parser stopped before returning a result')));
  });
  const deadline = setTimeout(() => void worker.terminate(), 45_000);
  deadline.unref();
  return { worker, result: result.finally(() => {
    clearTimeout(deadline);
    void worker.terminate();
  }) };
}
