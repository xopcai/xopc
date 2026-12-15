import { describe, expect, it } from 'vitest';

import { EXTERNAL_AGENT_KINDS } from '../../../agent-config/schema.js';
import {
  renderExternalRuntimeAvatarAtlasSvg,
  renderExternalRuntimeAvatarSvg,
} from '../avatar-artwork.js';

describe('external runtime avatar artwork', () => {
  it.each(EXTERNAL_AGENT_KINDS)('renders a 4x4 vector atlas for %s without duplicate gradient ids', (kind) => {
    const atlas = renderExternalRuntimeAvatarAtlasSvg(kind);
    expect(atlas).toContain('viewBox="0 0 512 512"');
    expect(atlas).toContain('width="1024" height="1024"');
    expect(atlas.match(/<circle cx="64" cy="64" r="64"/g)).toHaveLength(16);

    const ids = [...atlas.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(EXTERNAL_AGENT_KINDS)('renders single-frame SVG artwork for %s', (kind) => {
    const still = renderExternalRuntimeAvatarSvg(kind);
    expect(still).toContain('viewBox="0 0 128 128"');
    expect(still.match(/<circle cx="64" cy="64" r="64"/g)).toHaveLength(1);
  });
});
