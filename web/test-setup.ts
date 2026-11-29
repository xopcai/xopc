import { ensureLocaleLoaded } from './src/i18n/messages';

await Promise.all([ensureLocaleLoaded('en'), ensureLocaleLoaded('zh')]);
