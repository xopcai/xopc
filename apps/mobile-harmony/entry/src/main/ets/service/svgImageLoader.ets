import { util } from '@kit.ArkTS';
import { buildSvgImageDataUri, looksLikeSvgBytes, XopcSvgImageInfo } from '../common/svgImage';

export function decodeSvgImageSource(bytes: ArrayBuffer): XopcSvgImageInfo | undefined {
  const view = new Uint8Array(bytes);
  if (!looksLikeSvgBytes(view)) return undefined;
  try {
    const text = util.TextDecoder.create('utf-8').decodeToString(view);
    const base64 = new util.Base64Helper().encodeToStringSync(view);
    return buildSvgImageDataUri(text, base64);
  } catch (_) {
    return undefined;
  }
}
