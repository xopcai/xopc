import { homedir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { checkFileSafety } from '../safety.js';

describe('checkFileSafety', () => {
  it('blocks system and shell rc paths even with tilde or parent traversal', () => {
    expect(checkFileSafety('read', '/tmp/../etc/passwd').allowed).toBe(false);
    expect(checkFileSafety('write', '~/.bashrc').allowed).toBe(false);
    expect(checkFileSafety('write', '~/docs/../.zshrc').allowed).toBe(false);
    expect(checkFileSafety('read', join(homedir(), '.ssh', 'id_rsa')).allowed).toBe(false);
  });

  it('blocks credential and keychain files regardless of case while allowing safe templates and public keys', () => {
    expect(checkFileSafety('read', '/Users/alice/library/keychains/login.keychain-db').allowed).toBe(false);
    expect(checkFileSafety('read', '/workspace/project/.env.local').allowed).toBe(false);
    expect(checkFileSafety('read', '/workspace/project/id_ed25519').allowed).toBe(false);
    expect(checkFileSafety('read', '/workspace/project/.env.example').allowed).toBe(true);
    expect(checkFileSafety('read', '/workspace/project/id_ed25519.pub').allowed).toBe(true);
  });
});
