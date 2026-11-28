// Must be imported first by CLI entrypoint (run.ts) before any module that loads src/utils/logger.
process.env.XOPC_LOG_CONSOLE ??= 'false';
process.env.XOPC_LOG_LEVEL ??= 'fatal';
