export const BROWSER_NATIVE_HOST_NAME = 'ai.xopc.browser';
export const DEV_BROWSER_NATIVE_HOST_NAME = 'ai.xopc.browser.dev';
export const BROWSER_EXTENSION_ID = 'gopbfhaojnnhiheiikblejnpgmfmkmgd';

export function resolveBrowserNativeHostName(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.XOPC_BROWSER_NATIVE_HOST_NAME?.trim();
  if (explicit) return explicit;
  return env.XOPC_ENV === 'dev' ? DEV_BROWSER_NATIVE_HOST_NAME : BROWSER_NATIVE_HOST_NAME;
}

export function resolveBrowserExtensionId(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.XOPC_BROWSER_EXTENSION_ID?.trim();
  if (explicit) return explicit;
  return BROWSER_EXTENSION_ID;
}
