import { ensureLocaleLoaded } from './src/i18n/messages';

// Prevent unmocked component fetches from reaching a live local Vite/Gateway
// server (jsdom defaults window.location.origin to http://localhost:3000).
const blockedTestFetch: typeof fetch = (input) => {
  const url = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
  return Promise.reject(new TypeError(`Unmocked fetch blocked in web unit test: ${url}`));
};

globalThis.fetch = blockedTestFetch;

await Promise.all([ensureLocaleLoaded('en'), ensureLocaleLoaded('zh')]);
