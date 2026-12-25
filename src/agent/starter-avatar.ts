/** Artwork is shared by the web animation and native avatar rasterization. */
const accessories = {
  main: '',
  coder: `<rect x="126" y="157" width="148" height="61" rx="20" fill="#263945" stroke="#637d86" stroke-width="5"/><path d="M137 174 Q138 165 150 165 H211" fill="none" stroke="#9ab7bc" stroke-width="4" stroke-linecap="round"/>`,
};

export type StarterAvatarRole = keyof typeof accessories;

export const STARTER_AVATAR_ROLES = Object.keys(accessories) as StarterAvatarRole[];

export function starterAvatarRole(agentId: string): StarterAvatarRole | undefined {
  return Object.hasOwn(accessories, agentId) ? agentId as StarterAvatarRole : undefined;
}

const longArc = 'M317.464 214.54 A120 120 0 1 1 175.46 72.536';
const shortArc = 'M229.437 73.667 A120 120 0 0 1 316.333 160.563';
const oval = 'M130 190 C130 153 156 131 200 131 C244 131 270 153 270 190 C270 229 244 250 200 250 C156 250 130 229 130 190Z';
const square = 'M126 163 Q126 130 160 130 H240 Q274 130 274 163 V215 Q274 249 240 249 H160 Q126 249 126 215Z';

export interface StarterAvatarPose {
  gaze: number;
  eyeOpen: number;
  lift: number;
  detailTransform?: string;
  smile?: number;
}

export function renderLoopiArtwork(key: string, role?: StarterAvatarRole, pose?: StarterAvatarPose): string {
  const core = role === 'coder' ? square : oval;
  const ink = role === 'coder' ? '#b5ede4' : '#293236';
  const accessory = role ? `<g data-role-detail="${role}"${pose?.detailTransform ? ` transform="${pose.detailTransform}"` : ''}>${accessories[role]}</g>` : '';
  const eyes = [179, 221].map((cx, i) => `<g data-part="${i ? 'right' : 'left'}"${pose ? ` transform="translate(${pose.gaze} 0)"` : ''}>
    <ellipse cx="${cx}" cy="188" rx="${role === 'coder' ? 12 : role ? 8 : 4.4}" ry="${(role ? 9 : 6.2) * (pose?.eyeOpen ?? 1)}" fill="${ink}"/>
    <circle cx="${cx + 1}" cy="186" r="${pose && pose.eyeOpen < .6 ? 0 : .9}" fill="#fffefa"/>
    <path d="M${cx - 5} 188 Q${cx} 181 ${cx + 5} 188" fill="none" stroke="${ink}" stroke-width="2.8" stroke-linecap="round" opacity="0"/>
  </g>`).join('');
  return `<defs>
        <linearGradient id="${key}-ceramic" x1="100" y1="65" x2="280" y2="330" gradientUnits="userSpaceOnUse"><stop class="loopi-ceramic-top" stop-color="#586066" /><stop offset=".34" class="loopi-ceramic-mid" stop-color="#394247" /><stop offset="1" class="loopi-ceramic-bottom" stop-color="#30383C" /></linearGradient>
        <linearGradient id="${key}-enamel" x1="230" y1="63" x2="326" y2="170" gradientUnits="userSpaceOnUse"><stop stop-color="#6C9FF6" /><stop offset="1" stop-color="#387DE5" /></linearGradient>
        <radialGradient id="${key}-porcelain" cx="0" cy="0" r="1" gradientTransform="translate(173 153) rotate(52) scale(136 118)" gradientUnits="userSpaceOnUse"><stop stop-color="#FFFEF9" /><stop offset=".62" stop-color="#F9F6EF" /><stop offset="1" stop-color="#DDDAD2" /></radialGradient>
        <linearGradient id="${key}-edge" x1="160" y1="43" x2="240" y2="320" gradientUnits="userSpaceOnUse"><stop stop-color="#fff" stop-opacity=".46" /><stop offset=".42" stop-color="#fff" stop-opacity=".15" /><stop offset="1" stop-color="#fff" stop-opacity="0" /></linearGradient>
        <filter id="${key}-shadow" x="-40%" y="-40%" width="180%" height="200%"><feDropShadow dx="0" dy="5" stdDeviation="5" flood-color="#28333A" flood-opacity=".16" /></filter>
      </defs>
      <g data-part="ring">
        <g fill="none" stroke-width="40" stroke-linecap="round" transform="translate(0 5)"><path stroke="#20292E" d="${longArc}" /><path stroke="#2866C4" d="${shortArc}" /></g>
        <g fill="none" stroke-width="40" stroke-linecap="round" filter="url(#${key}-shadow)"><path stroke="url(#${key}-ceramic)" d="${longArc}" /><path stroke="url(#${key}-enamel)" d="${shortArc}" /></g>
        <g fill="none" stroke-width="1.25" stroke-linecap="round" opacity=".8"><path stroke="url(#${key}-edge)" d="M337.05 219.025 A140 140 0 1 1 171.37 53.37" /><path stroke="#D9E8FF" opacity=".65" d="M234.343 54.277 A140 140 0 0 1 335.722 155.657" /></g>
        <path data-part="cue" fill="none" stroke="#9ABFFF" stroke-width="2" stroke-linecap="round" opacity="0" d="M258.163 59.363 A143 143 0 0 1 323.842 118.5" />
      </g>
      <g transform="${role ? 'translate(200 190) scale(1.16) translate(-200 -190)' : ''}"><g data-part="core"${pose ? ` transform="translate(0 ${pose.lift})"` : ''}><g data-part="shape">
        <path d="${core}" fill="#7A827F" opacity=".22" transform="translate(0 6)" />
        <path d="${core}" fill="url(#${key}-porcelain)" stroke="#fff" stroke-opacity=".7" stroke-width="1.2" filter="url(#${key}-shadow)" />
        <path d="M143 171 C155 143 176 135 201 135 C223 135 244 145 256 165" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2" stroke-linecap="round" />
      </g><g data-part="face">
        ${role === 'coder' ? accessory : ''}
        <g data-part="cheeks" opacity="0"><ellipse cx="168" cy="207" rx="8" ry="3.5" fill="#E8B8A5" /><ellipse cx="232" cy="207" rx="8" ry="3.5" fill="#E8B8A5" /></g>
        ${eyes}
        <path data-part="mouth" d="M193 207 Q200 ${pose?.smile ?? 213} 207 207" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>
        ${role !== 'coder' ? accessory : ''}
      </g></g></g>`;
}

export const LOOPI_AVATAR_VIEWBOX = '40 30 320 320';

export function renderStarterAvatarSvg(role: StarterAvatarRole, size = 128, pose?: StarterAvatarPose): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${LOOPI_AVATAR_VIEWBOX}">${renderLoopiArtwork('starter', role, pose)}</svg>`;
}
