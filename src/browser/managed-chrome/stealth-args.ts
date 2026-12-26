import { isCloudCellMode } from '../../gateway/security/cloud-edge-assertion.js';

export interface ManagedChromeLaunchArgsOptions {
  userDataDir: string;
  windowMode: 'headed' | 'headless';
  proxyServerUrl?: string;
  locale?: string;
  windowSize?: { width: number; height: number };
  startMinimized?: boolean;
  /** Optional initial URL (defaults to `about:blank` so the initial target is committed immediately). */
  initialUrl?: string;
  /** Add Linux container-safe Chromium flags (`--no-sandbox`, `--disable-dev-shm-usage`, `--disable-gpu`). Defaults to `true` in Linux Cloud Cell mode. */
  containerSafe?: boolean;
}

/**
 * Build anti-detection, high-performance launch flags for a dedicated managed
 * real Chrome/Chromium process connected via native browser-level CDP.
 *
 * Intentionally omits `--enable-automation`, `--disable-web-security`, and
 * `--ignore-certificate-errors`.
 */
export function buildManagedChromeLaunchArgs(options: ManagedChromeLaunchArgsOptions): string[] {
  const width = options.windowSize?.width ?? 1280;
  const height = options.windowSize?.height ?? 800;
  const containerSafe = options.containerSafe ?? (process.platform === 'linux' && isCloudCellMode());

  const args: string[] = [
    '--remote-debugging-port=0',
    `--user-data-dir=${options.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-ipc-flooding-protection',
    '--disable-popup-blocking',
    '--disable-component-update',
    '--metrics-recording-only',
    '--password-store=basic',
    '--use-mock-keychain',
    `--window-size=${width},${height}`,
  ];

  if (options.windowMode === 'headless') {
    args.push('--headless=new');
  }

  if (containerSafe) {
    args.push(
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-crash-reporter',
      '--disable-breakpad',
    );
  }

  if (options.proxyServerUrl) {
    args.push(`--proxy-server=${options.proxyServerUrl}`);
    // Force Chromium to route loopback/localhost through NetworkGuardProxy as well
    // so unauthorized loopback SSRF is blocked unless explicitly allowlisted.
    args.push('--proxy-bypass-list=<-loopback>');
  }

  if (options.locale && options.locale !== 'auto') {
    args.push(`--lang=${options.locale}`);
  }

  args.push(options.initialUrl ?? 'about:blank');

  return args;
}
