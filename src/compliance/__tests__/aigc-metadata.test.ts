import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import {
  applyAigcComplianceToMediaBuffer,
  embedAigcMetadata,
  explicitAigcLabelText,
  readAigcMetadata,
  resolveCompliancePolicy,
  type Gb45438AigcPayload,
} from '../index.js';

// Minimal valid 1x1 PNG
const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
    + '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Minimal valid JPEG (SOI + APP0 + SOS + EOI)
const SAMPLE_JPEG = Buffer.from(
  'ffd8ffe000104a46494600010100000100010000ffda0008010100003f00ffd9',
  'hex',
);

// Minimal valid lossless WebP (1x1 VP8L)
const SAMPLE_WEBP = (() => {
  const vp8lData = Buffer.from([0x2f, 0x00, 0x00, 0x00, 0x00, 0x00]); // 1x1 VP8L header
  const chunk = Buffer.alloc(8 + vp8lData.length);
  chunk.write('VP8L', 0, 4, 'ascii');
  chunk.writeUInt32LE(vp8lData.length, 4);
  vp8lData.copy(chunk, 8);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
})();

// Minimal valid MP3 frame (MPEG1 Layer3 128kbps 44.1kHz)
const SAMPLE_MP3 = Buffer.concat([
  Buffer.from([0xff, 0xfb, 0x90, 0x00]),
  Buffer.alloc(128, 0x00),
]);

// Minimal valid WAV (RIFF WAVE fmt + data)
const SAMPLE_WAV = (() => {
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 4, 'ascii');
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(16000, 12);
  fmt.writeUInt32LE(32000, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);
  const data = Buffer.alloc(12);
  data.write('data', 0, 4, 'ascii');
  data.writeUInt32LE(4, 4);
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmt, data]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
})();

// Minimal valid MP4 (ftyp + free mdat)
const SAMPLE_MP4 = (() => {
  const ftyp = Buffer.alloc(20);
  ftyp.writeUInt32BE(20, 0);
  ftyp.write('ftyp', 4, 4, 'ascii');
  ftyp.write('isom', 8, 4, 'ascii');
  ftyp.writeUInt32BE(512, 12);
  ftyp.write('isom', 16, 4, 'ascii');
  const mdat = Buffer.alloc(16);
  mdat.writeUInt32BE(16, 0);
  mdat.write('mdat', 4, 4, 'ascii');
  return Buffer.concat([ftyp, mdat]);
})();

const SAMPLE_HTML = Buffer.from(
  '<!doctype html><html><head><meta charset="utf-8"><title>Report</title></head><body>Hi</body></html>',
  'utf8',
);

const FULL_PAYLOAD: Gb45438AigcPayload = {
  Label: '1',
  ContentProducer: 'xopc-cn-001',
  ProduceID: 'prod-123456',
  ReservedCode1: 'rc1',
  ContentPropagator: 'share.xopc.ai',
  PropagateID: 'prop-999',
  ReservedCode2: 'rc2',
};

describe('GB 45438 AIGC metadata codecs', () => {
  it.each([
    ['PNG', SAMPLE_PNG, 'image/png'],
    ['JPEG', SAMPLE_JPEG, 'image/jpeg'],
    ['WebP', SAMPLE_WEBP, 'image/webp'],
    ['MP3', SAMPLE_MP3, 'audio/mpeg'],
    ['WAV', SAMPLE_WAV, 'audio/wav'],
    ['MP4', SAMPLE_MP4, 'video/mp4'],
    ['HTML', SAMPLE_HTML, 'text/html'],
  ])('round-trips all 5+ GB 45438 metadata fields in %s', (_label, sample, mime) => {
    expect(readAigcMetadata(sample, mime)).toBeNull();
    const embedded = embedAigcMetadata(sample, mime, FULL_PAYLOAD);
    expect(embedded.length).toBeGreaterThan(sample.length);
    expect(readAigcMetadata(embedded, mime)).toEqual(FULL_PAYLOAD);

    // Updating metadata replaces prior tag cleanly rather than duplicating.
    const updated = embedAigcMetadata(embedded, mime, {
      ...FULL_PAYLOAD,
      PropagateID: 'prop-updated',
    });
    expect(readAigcMetadata(updated, mime)).toEqual({
      ...FULL_PAYLOAD,
      PropagateID: 'prop-updated',
    });
  });

  it('preserves valid MP3 ID3v2 synchsafe header and audio frame boundary', () => {
    const embedded = embedAigcMetadata(SAMPLE_MP3, 'audio/mpeg', FULL_PAYLOAD);
    expect(embedded.subarray(0, 3).toString('ascii')).toBe('ID3');
    const tagSize = ((embedded[6]! & 0x7f) << 21)
      | ((embedded[7]! & 0x7f) << 14)
      | ((embedded[8]! & 0x7f) << 7)
      | (embedded[9]! & 0x7f);
    const frameOffset = 10 + tagSize;
    expect(embedded[frameOffset]).toBe(0xff);
    expect(embedded[frameOffset + 1]).toBe(0xfb);
  });

  it('preserves upstream ContentProducer/ProduceID and appends propagator metadata on shared download', () => {
    const cnPolicy = resolveCompliancePolicy(
      ConfigSchema.parse({
        compliance: {
          profile: 'cn-gb45438',
          identity: {
            contentProducer: 'xopc-local',
            contentPropagator: 'share.xopc.ai',
          },
        },
      }),
      { env: {} },
    );

    const vendorPng = embedAigcMetadata(SAMPLE_PNG, 'image/png', {
      Label: '1',
      ContentProducer: 'vendor-upstream',
      ProduceID: 'vendor-job-42',
    });

    // Save step preserves upstream metadata untouched.
    const saved = applyAigcComplianceToMediaBuffer(vendorPng, 'image/png', {
      policy: cnPolicy,
      produceId: 'local-job-1',
    });
    expect(saved.modified).toBe(false);
    expect(readAigcMetadata(saved.buffer, 'image/png')).toEqual({
      Label: '1',
      ContentProducer: 'vendor-upstream',
      ProduceID: 'vendor-job-42',
    });

    // Public share download appends ContentPropagator + PropagateID while keeping upstream producer.
    const propagated = applyAigcComplianceToMediaBuffer(saved.buffer, 'image/png', {
      policy: cnPolicy,
      produceId: 'local-job-1',
      propagateId: 'share-77:1',
    });
    expect(propagated.modified).toBe(true);
    expect(readAigcMetadata(propagated.buffer, 'image/png')).toEqual({
      Label: '1',
      ContentProducer: 'vendor-upstream',
      ProduceID: 'vendor-job-42',
      ContentPropagator: 'share.xopc.ai',
      PropagateID: 'share-77:1',
    });
  });

  it('respects cloud-only vs all implicit metadata embedding modes', () => {
    const minimalPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'minimal' } }), { env: {} });
    const localResult = applyAigcComplianceToMediaBuffer(SAMPLE_PNG, 'image/png', {
      policy: minimalPolicy,
      produceId: 'img-local',
      isCloudOrigin: false,
    });
    expect(localResult.modified).toBe(false);

    const cloudResult = applyAigcComplianceToMediaBuffer(SAMPLE_PNG, 'image/png', {
      policy: minimalPolicy,
      produceId: 'img-cloud',
      isCloudOrigin: true,
    });
    expect(cloudResult.modified).toBe(true);
    expect(readAigcMetadata(cloudResult.buffer, 'image/png')).toMatchObject({
      Label: '1',
      ContentProducer: 'xopc',
      ProduceID: 'img-cloud',
    });
  });

  it('returns distinct labels for generation vs synthesis when policy enables distinction', () => {
    const cnPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }), { env: {} });
    const offPolicy = resolveCompliancePolicy(ConfigSchema.parse({ compliance: { profile: 'off' } }), { env: {} });

    expect(explicitAigcLabelText('generate', { policy: cnPolicy, locale: 'zh' })).toBe('AI生成');
    expect(explicitAigcLabelText('synthesize', { policy: cnPolicy, locale: 'zh' })).toBe('AI合成');
    expect(explicitAigcLabelText('synthesize', { policy: cnPolicy, locale: 'en' })).toBe('AI-synthesized');
    expect(explicitAigcLabelText('synthesize', { policy: offPolicy, locale: 'zh' })).toBe('AI生成');
  });

  it('reads compressed PNG zTXt, JPEG EXIF AIGC, and MP3 ID3v2.3 UTF-16 with extended header', () => {
    // 1. Compressed PNG zTXt chunk
    const jsonBytes = Buffer.from(JSON.stringify({ AIGC: { Label: '1', ContentProducer: 'ztxt-vendor', ProduceID: 'z-1' } }), 'utf8');
    const ztxtData = Buffer.concat([Buffer.from('AIGC\0', 'ascii'), Buffer.from([0]), deflateSync(jsonBytes)]);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(ztxtData.length, 0);
    const ztxtChunk = Buffer.concat([lenBuf, Buffer.from('zTXt', 'ascii'), ztxtData, Buffer.alloc(4)]);
    const pngWithZtxt = Buffer.concat([SAMPLE_PNG.subarray(0, SAMPLE_PNG.length - 12), ztxtChunk, SAMPLE_PNG.subarray(SAMPLE_PNG.length - 12)]);
    expect(readAigcMetadata(pngWithZtxt, 'image/png')).toEqual({
      Label: '1',
      ContentProducer: 'ztxt-vendor',
      ProduceID: 'z-1',
    });

    // 2. JPEG EXIF APP1 containing AIGC JSON + COM replacement
    const exifPayload = Buffer.concat([
      Buffer.from('Exif\0\0II*\0', 'latin1'),
      Buffer.from(JSON.stringify({ AIGC: { Label: '1', ContentProducer: 'exif-cam', ProduceID: 'e-9' } }), 'latin1'),
    ]);
    const exifApp1 = Buffer.alloc(4 + exifPayload.length);
    exifApp1[0] = 0xff;
    exifApp1[1] = 0xe1;
    exifApp1.writeUInt16BE(exifPayload.length + 2, 2);
    exifPayload.copy(exifApp1, 4);
    const jpegWithExif = Buffer.concat([SAMPLE_JPEG.subarray(0, 2), exifApp1, SAMPLE_JPEG.subarray(2)]);
    expect(readAigcMetadata(jpegWithExif, 'image/jpeg')).toEqual({
      Label: '1',
      ContentProducer: 'exif-cam',
      ProduceID: 'e-9',
    });

    // 3. MP3 ID3v2.3 with extended header (bit 0x40) + UTF-16LE BOM TXXX frame
    const utf16Desc = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('AIGC', 'utf16le'), Buffer.from([0x00, 0x00])]);
    const utf16Val = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(JSON.stringify({ AIGC: { Label: '1', ContentProducer: 'id3v23-utf16', ProduceID: 'm-7' } }), 'utf16le'),
    ]);
    const txxxBody = Buffer.concat([Buffer.from([0x01]), utf16Desc, utf16Val]);
    const txxxHeader = Buffer.alloc(10);
    txxxHeader.write('TXXX', 0, 4, 'ascii');
    txxxHeader.writeUInt32BE(txxxBody.length, 4);
    // ID3v2.3 extended header: 4-byte size (6) + 6 bytes body
    const extHeader = Buffer.alloc(10);
    extHeader.writeUInt32BE(6, 0);
    const tagContent = Buffer.concat([extHeader, txxxHeader, txxxBody]);
    const id3Header = Buffer.alloc(10);
    id3Header.write('ID3', 0, 3, 'ascii');
    id3Header[3] = 3; // v2.3
    id3Header[5] = 0x40; // extended header flag
    id3Header[6] = (tagContent.length >>> 21) & 0x7f;
    id3Header[7] = (tagContent.length >>> 14) & 0x7f;
    id3Header[8] = (tagContent.length >>> 7) & 0x7f;
    id3Header[9] = tagContent.length & 0x7f;
    const mp3WithExtUtf16 = Buffer.concat([id3Header, tagContent, SAMPLE_MP3]);
    expect(readAigcMetadata(mp3WithExtUtf16, 'audio/mpeg')).toEqual({
      Label: '1',
      ContentProducer: 'id3v23-utf16',
      ProduceID: 'm-7',
    });

    // 4. WAV with unpadded odd-length trailing chunk maintains RIFF alignment after embed
    const oddChunk = Buffer.alloc(8 + 3);
    oddChunk.write('JUNK', 0, 4, 'ascii');
    oddChunk.writeUInt32LE(3, 4);
    const wavWithOdd = Buffer.concat([SAMPLE_WAV, oddChunk]);
    wavWithOdd.writeUInt32LE(wavWithOdd.length - 8, 4);
    const embeddedWav = embedAigcMetadata(wavWithOdd, 'audio/wav', FULL_PAYLOAD);
    expect(readAigcMetadata(embeddedWav, 'audio/wav')).toEqual(FULL_PAYLOAD);
  });
});
