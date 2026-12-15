import type { ExternalAgentKind } from '../../agent-config/schema.js';

const arch =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z';

function externalRuntimeArtworkDefs(kind: ExternalAgentKind): string {
  if (kind === 'codex') {
    return `<defs><linearGradient id="shell" x2="0.27" y2="1">
      <stop stop-color="#B4AEFF"/><stop offset=".48" stop-color="#7CA2FF"/><stop offset="1" stop-color="#4543EF"/>
      </linearGradient></defs>`;
  }
  if (kind === 'agy') {
    return `<defs><linearGradient id="spectrum" x1="0" y1="1" x2=".86" y2=".12">
        <stop stop-color="#4285F4"/><stop offset=".31" stop-color="#34A853"/>
        <stop offset=".60" stop-color="#FBBC04"/><stop offset=".86" stop-color="#EA4335"/><stop offset="1" stop-color="#F16858"/>
      </linearGradient></defs>`;
  }
  return '';
}

function renderExternalRuntimeAvatarFrame(kind: ExternalAgentKind, frame: number): string {
  const working = frame >= 4 && frame < 12;
  const step = working ? frame - 4 : 0;
  const wave = Math.sin(step * Math.PI / 4);
  const accent = frame === 1 ? 0.5 : frame === 2 ? 1 : 0;
  const waiting = frame === 3;
  const hop = frame >= 12 ? [1, -6, -2, 0][frame - 12] : 0;
  let artwork: string;
  let background: string;

  if (kind === 'codex') {
    background = '#F5F6FF';
    const cursor = working ? [1, 1, .8, .5, .2, .2, .5, .8][step] : 1 - accent * .75;
    const advance = working ? 3 * wave : waiting ? 2 : 0;
    artwork = `<g transform="translate(0 ${hop})">
        <path fill="url(#shell)" d="M65 23 C78 16 94 24 97 38 C110 42 116 58 108 70 C111 85 101 100 86 102 C76 113 59 113 49 103 C34 106 21 96 20 82 C9 72 11 55 21 46 C22 31 36 21 50 25 C54 22 60 21 65 23Z"/>
        <g fill="none" stroke="white" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
          <path transform="translate(${advance} 0)" d="M42 53 L51 64 L42 75"/>
          <path opacity="${cursor}" d="M62 76 H${waiting ? 87 : 82}"/>
        </g>
      </g>`;
  } else if (kind === 'agy') {
    background = '#F8FAFC';
    const lift = working ? -3 - 4 * wave : waiting ? -3 : -2 * accent;
    artwork = `<g transform="translate(0 ${hop + lift})">
        <path transform="translate(24 24) scale(3.33)" d="${arch}" fill="url(#spectrum)"/>
      </g>`;
    if (working) {
      artwork += [0, 1, 2].map((i) => {
        const t = ((step + i * 3) % 8) / 8;
        return `<circle cx="${53 + 11 * i}" cy="${79 + 20 * t}" r="${2.7 - t}" fill="#4285F4" opacity="${.72 * (1 - t)}"/>`;
      }).join('');
    }
  } else {
    background = '#FFF6EC';
    const stride = working ? [0, -4, -6, -4, 0, 4, 6, 4][step] : 0;
    const lift = working ? -Math.abs(stride) / 2 : 0;
    const eyeHeight = waiting ? 13 : 11 - 9 * accent;
    artwork = `<g transform="translate(0 ${hop + lift})" fill="#D97757">
      <path d="M28 40 H100 V63 H112 V76 H100 V88 H28 V76 H16 V63 H28Z"/>
      <path d="M34 86 h7 v${14 + stride} h-7z M46 86 h7 v${14 - stride} h-7z M75 86 h7 v${14 + stride} h-7z M87 86 h7 v${14 - stride} h-7z"/>
      <g fill="#332823"><rect x="40" y="${52 + accent * 4}" width="7" height="${eyeHeight}"/>
      <rect x="81" y="${52 + accent * 4}" width="7" height="${eyeHeight}"/></g></g>`;
  }
  return `<circle cx="64" cy="64" r="64" fill="${background}"/>${artwork}`;
}

// 0 neutral, 1–2 idle accent, 3 waiting, 4–11 working, 12–15 delivered.
export function renderExternalRuntimeAvatarSvg(kind: ExternalAgentKind, size = 128, frame = 0): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">${externalRuntimeArtworkDefs(kind)}${renderExternalRuntimeAvatarFrame(kind, frame)}</svg>`;
}

/** 4 × 4 vector sprite sheet matching external-runtime-avatar.css frame coordinates. */
export function renderExternalRuntimeAvatarAtlasSvg(kind: ExternalAgentKind, tileSize = 256): string {
  const size = tileSize * 4;
  const tiles = Array.from({ length: 16 }, (_, frame) => {
    const x = (frame % 4) * 128;
    const y = Math.floor(frame / 4) * 128;
    const body = renderExternalRuntimeAvatarFrame(kind, frame);
    return x || y ? `<g transform="translate(${x} ${y})">${body}</g>` : `<g>${body}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">${externalRuntimeArtworkDefs(kind)}${tiles}</svg>`;
}
