/** Artwork is shared by the web animation and native avatar rasterization. */
const accessories = {
  main: '',
  conductor: `<g stroke-linecap="round"><path d="M250 244 L305 150" stroke="#253848" stroke-width="17"/><path d="M265 218 L305 150" stroke="#efd7a4" stroke-width="11"/><path d="M250 244 L263 222" stroke="#ba7947" stroke-width="18"/></g>`,
  coder: `<rect x="126" y="157" width="148" height="61" rx="20" fill="#263945" stroke="#637d86" stroke-width="5"/><path d="M137 174 Q138 165 150 165 H211" fill="none" stroke="#9ab7bc" stroke-width="4" stroke-linecap="round"/>`,
  researcher: `<path d="M241 208 L263 232" fill="none" stroke="#986132" stroke-width="13" stroke-linecap="round"/><circle cx="222" cy="187" r="32" fill="#9bdcd6" fill-opacity=".44" stroke="#966435" stroke-width="9"/><path d="M201 178 Q205 166 217 165" fill="none" stroke="#fff8e7" stroke-width="5" stroke-linecap="round"/>`,
  writer: `<g stroke-linejoin="round"><path d="M247 251 L254 209 L292 162 L313 179 L277 226 Z" fill="#f0cd85" stroke="#775431" stroke-width="6"/><path d="M247 251 L265 221" stroke="#775431" stroke-width="5"/><circle cx="266" cy="219" r="5" fill="#775431"/><path d="M290 165 L302 149 Q308 141 318 149 L326 156 Q331 162 324 169 L314 181Z" fill="#7f5060"/></g>`,
  'data-analyst': `<g stroke="#235f66" stroke-width="3" stroke-linejoin="round"><rect x="236" y="224" width="18" height="25" rx="5" fill="#9cd7bf"/><rect x="258" y="208" width="18" height="41" rx="5" fill="#69bfae"/><rect x="280" y="184" width="18" height="65" rx="5" fill="#3a978f"/></g>`,
  creative: `<path d="M135 158 C110 158 113 139 133 127 C151 109 190 97 220 100 C242 101 258 110 264 126 Q278 145 257 145 Q190 138 149 160Z" fill="#bd645c" stroke="#75444c" stroke-width="5"/><path d="M151 154 Q199 131 254 140" stroke="#763d49" stroke-width="12" stroke-linecap="round" fill="none"/><path d="M201 104 Q203 92 215 88" fill="none" stroke="#75444c" stroke-width="8" stroke-linecap="round"/>`,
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
        ${role === 'conductor' ? '<path d="M171 221 L199 232 L228 221 L226 248 L199 239 L173 248Z" fill="#526e90" stroke="#364e68" stroke-width="3"/>' : ''}
        ${role !== 'coder' ? accessory : ''}
      </g></g></g>`;
}

export const LOOPI_AVATAR_VIEWBOX = '40 30 320 320';

export function renderStarterAvatarSvg(role: StarterAvatarRole, size = 128, pose?: StarterAvatarPose): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${LOOPI_AVATAR_VIEWBOX}">${renderLoopiArtwork('starter', role, pose)}</svg>`;
}
