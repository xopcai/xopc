export type VerificationCommandKind = 'check' | 'diff-review';

const NON_EXEC_FLAGS = /^(--help|-h|--version|-v|-V|--list|--listTests|--collect-only|--dry-run|--watch|-w|--no-run)(=|$)/;

/** Recognize direct check invocations, never keywords inside arbitrary shell code. */
export function classifyVerificationCommand(command: string): VerificationCommandKind | undefined {
  if (/[\n\r;&|<>`$]/.test(command)) return undefined;
  const tokens = command.match(/"[^"\\]*"|'[^'\\]*'|[^\s"']+/g) ?? [];
  if (tokens.join(' ').replace(/\s/g, '') !== command.replace(/\s/g, '')) return undefined;
  const args = tokens.map((token) => token.replace(/^(['"])(.*)\1$/, '$2'));
  const executable = args.shift();
  if (!executable) return undefined;
  if (['pnpm', 'npm', 'yarn', 'bun'].includes(executable)) {
    while (args[0] === '-C' || args[0] === '--dir' || args[0] === '--prefix') args.splice(0, 2);
    if (args[0] === 'exec') return classifyVerificationCommand(args.slice(1).join(' '));
    if (args[0] === 'run') args.shift();
    const script = args.shift() ?? '';
    return /^(test|typecheck|type-check|lint|check|build)(:[\w-]+)*$/.test(script)
      && !args.some((arg) => NON_EXEC_FLAGS.test(arg))
      ? 'check' : undefined;
  }
  if (executable === 'uv' && args[0] === 'run') {
    return classifyVerificationCommand(args.slice(1).join(' '));
  }
  if (executable === 'node' && args[0] === '--test') {
    return args.some((arg) => /^(--help|--version|--test-only|--watch)(=|$)/.test(arg)) ? undefined : 'check';
  }
  if (['vitest', 'jest', 'pytest', 'tsc', 'mocha', 'mypy', 'pyright', 'basedpyright', 'eslint', 'oxlint', 'flake8', 'ctest'].includes(executable)) {
    if (args.some((arg) => NON_EXEC_FLAGS.test(arg))) return undefined;
    if (executable === 'vitest' && args[0] !== 'run') return undefined;
    return 'check';
  }
  if ((executable === 'ruff' && args[0] === 'check')
    || (executable === 'biome' && ['check', 'lint', 'ci'].includes(args[0] ?? ''))
    || (executable === 'golangci-lint' && args[0] === 'run')
    || (executable === 'go' && ['test', 'vet', 'build'].includes(args[0] ?? ''))
    || (executable === 'cargo' && ['test', 'check', 'clippy'].includes(args[0] ?? ''))
    || (executable === 'swift' && ['test', 'build'].includes(args[0] ?? ''))
    || (['mvn', 'gradle', './gradlew', './mvnw'].includes(executable) && args.some(a => /^(test|check|verify)$/.test(a)))
    || (executable === 'make' && ['test', 'check', 'lint'].includes(args[0] ?? ''))
    || (['python', 'python3'].includes(executable) && args[0] === '-m' && ['pytest', 'unittest', 'mypy', 'pyright'].includes(args[1] ?? ''))) {
    return args.some((arg) => NON_EXEC_FLAGS.test(arg)) ? undefined : 'check';
  }
  return undefined;
}
