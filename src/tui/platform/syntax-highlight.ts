import chalk from 'chalk';

export interface SyntaxHighlightPalette {
  code: string;
  keyword: string;
  string: string;
  comment: string;
  number: string;
  accent: string;
  success: string;
  error: string;
  dim: string;
}

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'defer', 'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'extern', 'false',
  'finally', 'fn', 'for', 'from', 'func', 'function', 'go', 'if', 'impl', 'import', 'in',
  'interface', 'is', 'let', 'loop', 'match', 'mod', 'mut', 'new', 'nil', 'None', 'null',
  'of', 'package', 'pass', 'private', 'protected', 'pub', 'public', 'raise', 'readonly',
  'return', 'self', 'static', 'struct', 'super', 'switch', 'throw', 'trait', 'true', 'True',
  'False', 'try', 'type', 'typeof', 'undefined', 'unsafe', 'use', 'val', 'var', 'void',
  'where', 'while', 'with', 'yield', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE',
  'DELETE', 'CREATE', 'TABLE', 'ALTER', 'DROP', 'JOIN', 'LEFT', 'RIGHT', 'ORDER', 'GROUP',
  'BY', 'LIMIT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'VALUES', 'SET',
]);

const TOKEN_RE =
  /(\/\/.*$|#.*$|--\s.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/gm;

function isDiffLanguage(lang?: string): boolean {
  const l = (lang ?? '').trim().toLowerCase();
  return l === 'diff' || l === 'patch';
}

function isHashCommentLanguage(lang?: string): boolean {
  const l = (lang ?? '').trim().toLowerCase();
  return (
    l === 'py' ||
    l === 'python' ||
    l === 'sh' ||
    l === 'bash' ||
    l === 'zsh' ||
    l === 'shell' ||
    l === 'yaml' ||
    l === 'yml' ||
    l === 'toml' ||
    l === 'ruby' ||
    l === 'rb' ||
    l === 'dockerfile'
  );
}

function isSqlLanguage(lang?: string): boolean {
  const l = (lang ?? '').trim().toLowerCase();
  return l === 'sql' || l === 'sqlite' || l === 'postgres' || l === 'postgresql';
}

/**
 * Colorizes a single unified diff line using theme colors.
 */
export function highlightDiffLine(line: string, palette: SyntaxHighlightPalette): string {
  if (line.startsWith('diff --git ') || line.startsWith('index ')) {
    return chalk.bold(chalk.hex(palette.accent)(line));
  }
  if (line.startsWith('+++ ') || line.startsWith('--- ')) {
    return chalk.hex(palette.dim)(line);
  }
  if (line.startsWith('@@')) {
    return chalk.hex(palette.keyword)(line);
  }
  if (line.startsWith('+')) {
    return chalk.hex(palette.success)(line);
  }
  if (line.startsWith('-')) {
    return chalk.hex(palette.error)(line);
  }
  return chalk.hex(palette.code)(line);
}

function highlightLineTokens(
  line: string,
  lang: string | undefined,
  palette: SyntaxHighlightPalette,
): string {
  const base = chalk.hex(palette.code);
  const kw = chalk.hex(palette.keyword);
  const str = chalk.hex(palette.string);
  const cmt = chalk.hex(palette.comment);
  const num = chalk.hex(palette.number);
  const hashComment = isHashCommentLanguage(lang);
  const sqlComment = isSqlLanguage(lang);
  const isJson = (lang ?? '').trim().toLowerCase() === 'json';

  let out = '';
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    const token = match[0];
    const start = match.index;
    if (start > last) {
      out += base(line.slice(last, start));
    }

    if (token.startsWith('//') || (hashComment && token.startsWith('#')) || (sqlComment && token.startsWith('--'))) {
      out += cmt(token);
      last = start + token.length;
      continue;
    }

    if (token.startsWith('#') && !hashComment) {
      // Non-hash comment language (e.g. C/CSS hex/preprocessor): only color `#` char and keep scanning.
      out += base('#');
      last = start + 1;
      TOKEN_RE.lastIndex = start + 1;
      continue;
    }

    if (token.startsWith('--') && !sqlComment) {
      out += base('--');
      last = start + 2;
      TOKEN_RE.lastIndex = start + 2;
      continue;
    }

    if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      const rest = line.slice(start + token.length);
      if (isJson && /^\s*:/.test(rest)) {
        out += kw(token);
      } else {
        out += str(token);
      }
    } else if (/^\d/.test(token)) {
      out += num(token);
    } else if (KEYWORDS.has(token)) {
      out += kw(token);
    } else {
      out += base(token);
    }
    last = start + token.length;
  }

  if (last < line.length) {
    out += base(line.slice(last));
  }
  return out;
}

/**
 * Lightweight, zero-dependency terminal syntax highlighter for fenced code blocks
 * and unified diffs. Safe for arbitrary UTF-8 input with O(N) single-pass scanning.
 */
export function highlightTerminalCode(
  code: string,
  lang: string | undefined,
  palette: SyntaxHighlightPalette,
): string[] {
  const lines = code.split('\n');
  if (isDiffLanguage(lang)) {
    return lines.map((line) => highlightDiffLine(line, palette));
  }
  return lines.map((line) => highlightLineTokens(line, lang, palette));
}
