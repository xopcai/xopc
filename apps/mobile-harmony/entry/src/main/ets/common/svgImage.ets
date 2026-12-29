const MAX_SVG_IMAGE_BYTES: number = 2 * 1024 * 1024;
const SVG_NOMINAL_EXTENT: number = 320;
const SVG_ROOT_TAG: RegExp = /<svg(?:\s[^>]*)?>/i;
const SVG_UNSAFE_DECLARATION: RegExp = /<!\s*(?:DOCTYPE|ENTITY)\b/i;
const SVG_VIEWBOX_ATTR: RegExp = /\bviewBox\s*=\s*["']\s*([^"']+)\s*["']/i;
const SVG_WIDTH_ATTR: RegExp = /\bwidth\s*=\s*["']\s*([^"']+)\s*["']/i;
const SVG_HEIGHT_ATTR: RegExp = /\bheight\s*=\s*["']\s*([^"']+)\s*["']/i;

export interface XopcSvgDimensions {
  width: number;
  height: number;
  ratio: number;
}

export interface XopcSvgImageInfo {
  dataUri: string;
  width: number;
  height: number;
  ratio: number;
}

export function looksLikeSvgBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SVG_IMAGE_BYTES) return false;
  const first = bytes[0];
  return first === 0x3C || first === 0xEF || first === 0x20 || first === 0x09 || first === 0x0A || first === 0x0D;
}

function parseSvgLength(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return 0;
  const match = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i);
  if (!match) return 0;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function extractSafeSvgDimensions(text: string): XopcSvgDimensions | undefined {
  if (!text || SVG_UNSAFE_DECLARATION.test(text)) return undefined;
  const rootMatch = SVG_ROOT_TAG.exec(text);
  if (!rootMatch) return undefined;
  const rootTag = rootMatch[0];

  let rawWidth = 0;
  let rawHeight = 0;
  const viewBoxMatch = SVG_VIEWBOX_ATTR.exec(rootTag);
  if (viewBoxMatch) {
    const parts = viewBoxMatch[1].trim().split(/[\s,]+/);
    if (parts.length === 4) {
      const vbWidth = Number(parts[2]);
      const vbHeight = Number(parts[3]);
      if (Number.isFinite(vbWidth) && Number.isFinite(vbHeight) && vbWidth > 0 && vbHeight > 0) {
        rawWidth = vbWidth;
        rawHeight = vbHeight;
      }
    }
  }
  if (rawWidth <= 0 || rawHeight <= 0) {
    const attrWidth = SVG_WIDTH_ATTR.exec(rootTag);
    const attrHeight = SVG_HEIGHT_ATTR.exec(rootTag);
    const parsedW = attrWidth ? parseSvgLength(attrWidth[1]) : 0;
    const parsedH = attrHeight ? parseSvgLength(attrHeight[1]) : 0;
    if (parsedW > 0 && parsedH > 0) {
      rawWidth = parsedW;
      rawHeight = parsedH;
    }
  }
  if (rawWidth <= 0 || rawHeight <= 0) {
    rawWidth = SVG_NOMINAL_EXTENT;
    rawHeight = SVG_NOMINAL_EXTENT;
  }

  const ratio = rawWidth / rawHeight;
  const maxSide = Math.max(rawWidth, rawHeight);
  const scale = maxSide < SVG_NOMINAL_EXTENT ? SVG_NOMINAL_EXTENT / maxSide : 1;
  return {
    width: Math.max(1, Math.round(rawWidth * scale)),
    height: Math.max(1, Math.round(rawHeight * scale)),
    ratio,
  };
}

export function buildSvgImageDataUri(text: string, base64: string): XopcSvgImageInfo | undefined {
  if (!base64) return undefined;
  const dims = extractSafeSvgDimensions(text);
  if (!dims) return undefined;
  return {
    dataUri: 'data:image/svg+xml;base64,' + base64,
    width: dims.width,
    height: dims.height,
    ratio: dims.ratio,
  };
}
