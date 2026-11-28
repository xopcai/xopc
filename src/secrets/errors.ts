import type { SecretRequestErrorCode } from '@xopcai/gateway-contract';
import { secretRequestReferenceFailureMessage } from '@xopcai/gateway-contract';

export class SecretRequestError extends Error {
  readonly code: SecretRequestErrorCode;
  readonly provider?: string;

  constructor(code: SecretRequestErrorCode, message?: string, provider?: string) {
    const resolvedMessage =
      message ??
      (code === 'reference_unreadable' && provider
        ? secretRequestReferenceFailureMessage(provider)
        : `Secret request failed (${code})`);
    super(resolvedMessage);
    this.name = 'SecretRequestError';
    this.code = code;
    this.provider = provider;
  }
}

/** Simple promise-chain FIFO mutex for serializing async secret operations. */
export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
