export const COMPUTER_PRIMARY_KEYS: readonly string[] = [
  'return', 'tab', 'escape', 'up', 'down', 'left', 'right', 'space', 'delete', 'backspace', 'home', 'end', 'pageup', 'pagedown',
  ...Array.from({ length: 12 }, (_, index) => `f${index + 1}`),
  ...'abcdefghijklmnopqrstuvwxyz0123456789',
];
export const COMPUTER_PUNCTUATION = {
  ',': 'comma',
  '.': 'period',
  ';': 'semicolon',
  '/': 'slash',
  '-': 'minus',
  '=': 'equal',
  '[': 'bracketleft',
  ']': 'bracketright',
  '\'': 'quote',
  '\\': 'backslash',
  '`': 'grave',
} as const;
export const COMPUTER_LINUX_PUNCTUATION = { ',': 'comma', '.': 'period', ';': 'semicolon' } as const;
const acceptedKeys = new Set([...COMPUTER_PRIMARY_KEYS, ...Object.values(COMPUTER_PUNCTUATION)]);

/** Normalize individual key names; combined chord strings are deliberately rejected. */
export function normalizeComputerKeys(input: string[], platform: NodeJS.Platform = 'darwin'): string[] {
  const aliases: Record<string, string> = {
    enter: 'return', esc: 'escape', backspace: 'delete', arrowup: 'up', arrowdown: 'down',
    arrowleft: 'left', arrowright: 'right', command: 'cmd', meta: 'cmd', super: 'cmd', '⌘': 'cmd',
    control: 'ctrl', option: 'alt', '⌥': 'alt', plus: 'equal',
  };
  const keys = input.map(key => aliases[key.toLowerCase()] ?? key.toLowerCase());
  if (platform === 'win32' || platform === 'linux') {
    if (keys.includes('cmd') || keys.some(key => ['win', 'windows', 'fn'].includes(key))) throw new Error('COMPUTER_KEY_NOT_SUPPORTED');
    // Windows and Linux distinguish forward delete from backspace.
    const main = input.at(-1)?.toLowerCase();
    if (main === 'backspace') keys[keys.length - 1] = 'backspace';
  }
  const last = keys.at(-1);
  if (last && Object.hasOwn(COMPUTER_PUNCTUATION, last)) {
    keys[keys.length - 1] = COMPUTER_PUNCTUATION[last as keyof typeof COMPUTER_PUNCTUATION];
  }
  if (!keys.length || keys.length > 4 || !keys.slice(0, -1).every(key => ['cmd', 'ctrl', 'alt', 'shift', 'fn'].includes(key))
    || !acceptedKeys.has(keys.at(-1)!)) {
    throw new Error('COMPUTER_KEY_NOT_SUPPORTED');
  }
  return keys;
}
