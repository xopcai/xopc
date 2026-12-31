import type { MarkedExtension } from 'marked';

/**
 * Require standard double-tilde `~~...~~` for GFM strikethrough so single `~`
 * ranges, approximations, and home paths (e.g. `35~45`, `~2~3`, `~/a`) remain literal.
 */
export const doubleTildeStrikethroughExtension: MarkedExtension = {
  tokenizer: {
    del(src) {
      if (!src.startsWith('~~')) return undefined;
      return false;
    },
  },
};
