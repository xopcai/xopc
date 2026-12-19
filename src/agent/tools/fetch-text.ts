import { lookup } from 'node:dns';
import { Agent as HttpAgent, fetch } from 'undici';

import { checkUrlSafety, checkWebsiteBlocklist, type WebsiteBlocklistConfig } from './url-safety.js';

const MAX_RESPONSE_BYTES = 6_000_000;

/** Validate each redirect and the address actually used for the connection, returning raw bytes. */
export async function fetchPublicResponse(
  input: string,
  blocklist: WebsiteBlocklistConfig | undefined,
  signal?: AbortSignal,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<{ buffer: Buffer; contentType: string; url: string }> {
  const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(25_000)]);
  const dispatcher = new HttpAgent({
    connect: {
      lookup(hostname, options, callback) {
        lookup(hostname, { all: true }, (error, addresses) => {
          if (error) { callback(error, '', 4); return; }
          if (!addresses.length || addresses.some(item => !checkUrlSafety(`http://${item.family === 6 ? `[${item.address}]` : item.address}`).safe)) {
            callback(new Error('DNS resolved to a non-public address'), '', 4); return;
          }
          if (options.all) callback(null, addresses);
          else callback(null, addresses[0]!.address, addresses[0]!.family);
        });
      },
    },
  });
  try {
    let url = input;
    for (let redirects = 0; redirects <= 5; redirects++) {
      deadline.throwIfAborted();
      const safety = checkUrlSafety(url);
      if (!safety.safe) throw new Error(`Blocked: ${safety.reason}`);
      const blocked = checkWebsiteBlocklist(url, blocklist);
      if (blocked) throw new Error(`Blocked: ${blocked.message}`);
      const response = await fetch(url, {
        signal: deadline,
        redirect: 'manual',
        dispatcher,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/pdf,application/json,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7',
        },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) throw new Error('Redirect has no location');
        url = new URL(location, url).href;
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
      const contentType = response.headers.get('content-type') ?? '';
      const reader = response.body?.getReader();
      if (!reader) return { buffer: Buffer.alloc(0), contentType, url };
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        for (;;) {
          deadline.throwIfAborted();
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > maxBytes) throw new Error('Response too large');
          chunks.push(Buffer.from(chunk.value));
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return { buffer: Buffer.concat(chunks), contentType, url };
    }
    throw new Error('Too many redirects');
  } finally {
    await dispatcher.close();
  }
}

/** Validate each redirect and the address actually used for the connection, returning decoded UTF-8 text. */
export async function fetchPublicText(input: string, blocklist: WebsiteBlocklistConfig | undefined, signal?: AbortSignal) {
  const fetched = await fetchPublicResponse(input, blocklist, signal, 6_000_000);
  return {
    text: fetched.buffer.toString('utf8'),
    contentType: fetched.contentType,
    url: fetched.url,
  };
}
