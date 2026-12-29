import { describe, expect, it } from 'vitest';
import {
  buildSvgImageDataUri,
  extractSafeSvgDimensions,
  looksLikeSvgBytes,
} from '../entry/src/main/ets/common/svgImage.ets';

describe('HarmonyOS SVG chat image decoding', () => {
  const archiveSvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">',
    '  <path fill="#000000" d="M2 2 H22 V22 H2 Z"/>',
    '</svg>',
  ].join('\n');

  it('detects SVG byte prefixes and rejects binary raster signatures', () => {
    expect(looksLikeSvgBytes(new TextEncoder().encode(archiveSvg))).toBe(true);
    expect(looksLikeSvgBytes(new Uint8Array([0xEF, 0xBB, 0xBF, 0x3C, 0x73, 0x76, 0x67, 0x3E]))).toBe(true);
    expect(looksLikeSvgBytes(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))).toBe(false);
    expect(looksLikeSvgBytes(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0]))).toBe(false);
    expect(looksLikeSvgBytes(new Uint8Array(0))).toBe(false);
  });

  it('scales small square icon SVGs up to nominal display dimensions while preserving ratio', () => {
    const dims = extractSafeSvgDimensions(archiveSvg);
    expect(dims).toEqual({ width: 320, height: 320, ratio: 1 });
  });

  it('preserves non-square viewBox and attribute aspect ratios', () => {
    const wide = extractSafeSvgDimensions('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60"/></svg>');
    expect(wide).toEqual({ width: 320, height: 160, ratio: 2 });

    const attrOnly = extractSafeSvgDimensions('<svg width="40px" height="80px"><rect/></svg>');
    expect(attrOnly).toEqual({ width: 160, height: 320, ratio: 0.5 });

    const percentageFallback = extractSafeSvgDimensions('<svg width="100%" height="100%"><rect/></svg>');
    expect(percentageFallback).toEqual({ width: 320, height: 320, ratio: 1 });
  });

  it('builds a data URI and rejects DOCTYPE/ENTITY declarations', () => {
    const base64 = Buffer.from(archiveSvg, 'utf8').toString('base64');
    const info = buildSvgImageDataUri(archiveSvg, base64);
    expect(info).toEqual({
      dataUri: `data:image/svg+xml;base64,${base64}`,
      width: 320,
      height: 320,
      ratio: 1,
    });

    const unsafeSvg = '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 24 24"></svg>';
    expect(extractSafeSvgDimensions(unsafeSvg)).toBeUndefined();
    expect(buildSvgImageDataUri(unsafeSvg, base64)).toBeUndefined();
  });
});
