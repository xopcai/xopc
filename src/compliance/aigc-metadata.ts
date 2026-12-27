import type { FileHandle } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';

import type { ResolvedCompliancePolicy } from './profiles.js';

export type AigcCreationKind = 'generate' | 'synthesize';

/**
 * GB 45438-2025 implicit file metadata payload wrapped under `{ "AIGC": ... }`.
 */
export interface Gb45438AigcPayload {
  /** '1': AI generated/synthesized, '2': suspected, '3': user-declared. */
  Label: '1' | '2' | '3';
  ContentProducer: string;
  ProduceID: string;
  ReservedCode1?: string;
  ContentPropagator?: string;
  PropagateID?: string;
  ReservedCode2?: string;
}

interface AigcEnvelope {
  AIGC: Gb45438AigcPayload;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const XMP_HEADER = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'ascii');
const EXIF_HEADER = Buffer.from('Exif\0\0', 'ascii');
/** Standard ISO/Adobe XMP UUID for MP4 top-level `uuid` box (BE7ACFCB-97A9-42E8-9C71-999491E3AFAC). */
const MP4_XMP_UUID = Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXmlAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function normalizeMime(mimeType: string): string {
  return mimeType.split(';')[0]!.trim().toLowerCase();
}

export function serializeAigcEnvelope(payload: Gb45438AigcPayload): string {
  const ordered: Gb45438AigcPayload = {
    Label: payload.Label,
    ContentProducer: payload.ContentProducer,
    ProduceID: payload.ProduceID,
    ...(payload.ReservedCode1 ? { ReservedCode1: payload.ReservedCode1 } : {}),
    ...(payload.ContentPropagator ? { ContentPropagator: payload.ContentPropagator } : {}),
    ...(payload.PropagateID ? { PropagateID: payload.PropagateID } : {}),
    ...(payload.ReservedCode2 ? { ReservedCode2: payload.ReservedCode2 } : {}),
  };
  return JSON.stringify({ AIGC: ordered } satisfies AigcEnvelope);
}

export function parseAigcJson(raw: string): Gb45438AigcPayload | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = (
      parsed.AIGC && typeof parsed.AIGC === 'object' && !Array.isArray(parsed.AIGC)
        ? parsed.AIGC
        : parsed
    ) as Record<string, unknown>;
    const label = candidate.Label;
    const producer = candidate.ContentProducer;
    const produceId = candidate.ProduceID;
    if (
      (label !== '1' && label !== '2' && label !== '3')
      || typeof producer !== 'string' || !producer.trim()
      || typeof produceId !== 'string' || !produceId.trim()
    ) {
      return null;
    }
    return {
      Label: label,
      ContentProducer: producer,
      ProduceID: produceId,
      ...(typeof candidate.ReservedCode1 === 'string' && candidate.ReservedCode1 ? { ReservedCode1: candidate.ReservedCode1 } : {}),
      ...(typeof candidate.ContentPropagator === 'string' && candidate.ContentPropagator ? { ContentPropagator: candidate.ContentPropagator } : {}),
      ...(typeof candidate.PropagateID === 'string' && candidate.PropagateID ? { PropagateID: candidate.PropagateID } : {}),
      ...(typeof candidate.ReservedCode2 === 'string' && candidate.ReservedCode2 ? { ReservedCode2: candidate.ReservedCode2 } : {}),
    };
  } catch {
    return null;
  }
}

function buildXmpPacket(payload: Gb45438AigcPayload): Buffer {
  const json = escapeXmlAttr(serializeAigcEnvelope(payload));
  const xml = [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    `<rdf:Description rdf:about="" xmlns:aigc="http://ns.tc260.org.cn/aigc/1.0/" aigc:AIGC="${json}"/>`,
    '</rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>',
  ].join('');
  return Buffer.from(xml, 'utf8');
}

function extractAigcFromXmp(xmpText: string): Gb45438AigcPayload | null {
  const attrMatch = /aigc:AIGC\s*=\s*"([^"]+)"/i.exec(xmpText)
    ?? /aigc:AIGC\s*=\s*'([^']+)'/i.exec(xmpText)
    ?? /<aigc:AIGC[^>]*>([^<]+)<\/aigc:AIGC>/i.exec(xmpText);
  if (attrMatch?.[1]) {
    return parseAigcJson(unescapeXmlAttr(attrMatch[1]));
  }
  const jsonMatch = /\{"AIGC"\s*:\s*\{[^}]+\}\}/.exec(xmpText);
  return jsonMatch ? parseAigcJson(jsonMatch[0]) : null;
}

// ---------------------------------------------------------------------------
// PNG (iTXt / tEXt chunk with keyword "AIGC")
// ---------------------------------------------------------------------------

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function readPngAigc(buf: Buffer): Gb45438AigcPayload | null {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    if (type === 'iTXt' || type === 'tEXt' || type === 'zTXt') {
      const data = buf.subarray(dataStart, dataEnd);
      const nul = data.indexOf(0);
      if (nul > 0 && data.subarray(0, nul).toString('ascii') === 'AIGC') {
        if (type === 'tEXt') {
          return parseAigcJson(data.subarray(nul + 1).toString('utf8'));
        }
        if (type === 'zTXt' && nul + 2 < data.length && data[nul + 1] === 0) {
          try {
            return parseAigcJson(inflateSync(data.subarray(nul + 2)).toString('utf8'));
          } catch {
            // ignore corrupt compressed chunk
          }
        }
        // iTXt: keyword\0 compressionFlag(1) compressionMethod(1) langTag\0 translatedKeyword\0 text
        const compressionFlag = data[nul + 1];
        const langEnd = data.indexOf(0, nul + 3);
        const transEnd = langEnd >= 0 ? data.indexOf(0, langEnd + 1) : -1;
        if (transEnd >= 0) {
          const textBytes = data.subarray(transEnd + 1);
          if (compressionFlag === 0) {
            return parseAigcJson(textBytes.toString('utf8'));
          }
          if (compressionFlag === 1 && data[nul + 2] === 0) {
            try {
              return parseAigcJson(inflateSync(textBytes).toString('utf8'));
            } catch {
              // ignore corrupt compressed chunk
            }
          }
        }
      }
    }
    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }
  return null;
}

function writePngAigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return buf;
  const parts: Buffer[] = [PNG_SIGNATURE];
  let offset = 8;
  let inserted = false;
  const itxtData = Buffer.concat([
    Buffer.from('AIGC', 'ascii'),
    Buffer.from([0, 0, 0, 0, 0]),
    Buffer.from(serializeAigcEnvelope(payload), 'utf8'),
  ]);
  const aigcChunk = makePngChunk('iTXt', itxtData);

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buf.length) return buf;

    const isExistingAigc = (type === 'iTXt' || type === 'tEXt' || type === 'zTXt')
      && length >= 5
      && buf.subarray(offset + 8, offset + 13).equals(Buffer.from('AIGC\0', 'ascii'));

    if (type === 'IEND' && !inserted) {
      parts.push(aigcChunk);
      inserted = true;
    }
    if (!isExistingAigc) {
      parts.push(buf.subarray(offset, chunkEnd));
    }
    offset = chunkEnd;
    if (type === 'IEND') break;
  }

  if (!inserted) return buf;
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// JPEG (APP1 XMP segment / COM fallback read)
// ---------------------------------------------------------------------------

function readJpegAigc(buf: Buffer): Gb45438AigcPayload | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker >= 0xd0 && marker <= 0xd7) continue; // RSTn
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;
    const payload = buf.subarray(offset + 2, offset + segLen);

    if (marker === 0xe1 && payload.length > XMP_HEADER.length && payload.subarray(0, XMP_HEADER.length).equals(XMP_HEADER)) {
      const found = extractAigcFromXmp(payload.subarray(XMP_HEADER.length).toString('utf8'));
      if (found) return found;
    } else if (marker === 0xe1 && payload.length > EXIF_HEADER.length && payload.subarray(0, EXIF_HEADER.length).equals(EXIF_HEADER)) {
      const exifText = payload.subarray(EXIF_HEADER.length).toString('latin1');
      const jsonMatch = /\{"AIGC"\s*:\s*\{[^}]+\}\}/.exec(exifText);
      const found = jsonMatch ? parseAigcJson(jsonMatch[0]) : null;
      if (found) return found;
    } else if (marker === 0xfe) {
      const found = parseAigcJson(payload.toString('utf8'));
      if (found) return found;
    }
    offset += segLen;
  }
  return null;
}

function writeJpegAigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const xmpPayload = Buffer.concat([XMP_HEADER, buildXmpPacket(payload)]);
  const segLen = xmpPayload.length + 2;
  if (segLen > 0xffff) return buf;
  const app1 = Buffer.alloc(4 + xmpPayload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(segLen, 2);
  xmpPayload.copy(app1, 4);

  const parts: Buffer[] = [buf.subarray(0, 2)];
  let offset = 2;
  let inserted = false;

  while (offset + 2 <= buf.length) {
    if (buf[offset] !== 0xff) {
      if (!inserted) {
        parts.push(app1);
        inserted = true;
      }
      parts.push(buf.subarray(offset));
      return Buffer.concat(parts);
    }
    const segStart = offset;
    let markerPos = offset;
    while (markerPos < buf.length && buf[markerPos] === 0xff) markerPos += 1;
    if (markerPos >= buf.length) break;
    const marker = buf[markerPos]!;
    if (marker === 0xda || marker === 0xd9) {
      if (!inserted) {
        parts.push(app1);
        inserted = true;
      }
      parts.push(buf.subarray(segStart));
      return Buffer.concat(parts);
    }
    if (marker >= 0xd0 && marker <= 0xd7) {
      parts.push(buf.subarray(segStart, markerPos + 1));
      offset = markerPos + 1;
      continue;
    }
    if (markerPos + 3 > buf.length) break;
    const len = buf.readUInt16BE(markerPos + 1);
    const segEnd = markerPos + 1 + len;
    if (len < 2 || segEnd > buf.length) return buf;

    const segData = buf.subarray(markerPos + 3, segEnd);
    const isOldAigcXmp = marker === 0xe1
      && segData.length > XMP_HEADER.length
      && segData.subarray(0, XMP_HEADER.length).equals(XMP_HEADER)
      && extractAigcFromXmp(segData.subarray(XMP_HEADER.length).toString('utf8')) !== null;
    const isOldAigcCom = marker === 0xfe && parseAigcJson(segData.toString('utf8')) !== null;

    if (!isOldAigcXmp && !isOldAigcCom) {
      parts.push(buf.subarray(segStart, segEnd));
    }
    offset = segEnd;
  }

  if (!inserted) parts.push(app1);
  if (offset < buf.length) parts.push(buf.subarray(offset));
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// WebP (RIFF XMP chunk)
// ---------------------------------------------------------------------------

function readWebpAigc(buf: Buffer): Gb45438AigcPayload | null {
  if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) break;
    if (fourcc === 'XMP ') {
      const found = extractAigcFromXmp(buf.subarray(dataStart, dataEnd).toString('utf8'));
      if (found) return found;
    }
    offset = dataEnd + (size & 1);
  }
  return null;
}

function makeRiffChunk(fourcc: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 4, 'ascii');
  header.writeUInt32LE(data.length, 4);
  return data.length & 1 ? Buffer.concat([header, data, Buffer.from([0])]) : Buffer.concat([header, data]);
}

function parseSimpleWebpDimensions(fourcc: string, data: Buffer): { width: number; height: number } | null {
  if (fourcc === 'VP8 ' && data.length >= 10 && data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a) {
    return {
      width: data.readUInt16LE(6) & 0x3fff,
      height: data.readUInt16LE(8) & 0x3fff,
    };
  }
  if (fourcc === 'VP8L' && data.length >= 5 && data[0] === 0x2f) {
    const bits = data.readUInt32LE(1);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    };
  }
  return null;
}

function writeWebpAigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return buf;
  }
  const chunks: Array<{ fourcc: string; data: Buffer }> = [];
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const dataEnd = offset + 8 + size;
    if (dataEnd > buf.length) return buf;
    if (fourcc !== 'XMP ') {
      chunks.push({ fourcc, data: Buffer.from(buf.subarray(offset + 8, dataEnd)) });
    }
    offset = dataEnd + (size & 1);
  }
  if (chunks.length === 0) return buf;

  if (chunks[0]!.fourcc === 'VP8X' && chunks[0]!.data.length >= 10) {
    chunks[0]!.data[0] = chunks[0]!.data[0]! | 0x04; // XMP flag
  } else {
    const dims = parseSimpleWebpDimensions(chunks[0]!.fourcc, chunks[0]!.data);
    if (!dims || dims.width < 1 || dims.height < 1) return buf;
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x04; // XMP flag
    const w = dims.width - 1;
    const h = dims.height - 1;
    vp8x[4] = w & 0xff;
    vp8x[5] = (w >>> 8) & 0xff;
    vp8x[6] = (w >>> 16) & 0xff;
    vp8x[7] = h & 0xff;
    vp8x[8] = (h >>> 8) & 0xff;
    vp8x[9] = (h >>> 16) & 0xff;
    chunks.unshift({ fourcc: 'VP8X', data: vp8x });
  }

  chunks.push({ fourcc: 'XMP ', data: buildXmpPacket(payload) });

  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks.map(c => makeRiffChunk(c.fourcc, c.data))]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

// ---------------------------------------------------------------------------
// MP3 (ID3v2.3 / ID3v2.4 TXXX frame with description "AIGC")
// ---------------------------------------------------------------------------

function readSynchsafe(buf: Buffer, offset: number): number {
  return ((buf[offset]! & 0x7f) << 21)
    | ((buf[offset + 1]! & 0x7f) << 14)
    | ((buf[offset + 2]! & 0x7f) << 7)
    | (buf[offset + 3]! & 0x7f);
}

function writeSynchsafe(value: number): Buffer {
  return Buffer.from([
    (value >>> 21) & 0x7f,
    (value >>> 14) & 0x7f,
    (value >>> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function decodeUtf16String(buf: Buffer, bigEndian: boolean): string {
  const evenLen = buf.length - (buf.length % 2);
  if (evenLen <= 0) return '';
  if (!bigEndian) return buf.subarray(0, evenLen).toString('utf16le');
  const swapped = Buffer.alloc(evenLen);
  for (let i = 0; i < evenLen; i += 2) {
    swapped[i] = buf[i + 1]!;
    swapped[i + 1] = buf[i]!;
  }
  return swapped.toString('utf16le');
}

function findUtf16NullTerminator(buf: Buffer, start: number): number {
  for (let i = start; i + 1 < buf.length; i += 2) {
    if (buf[i] === 0 && buf[i + 1] === 0) return i;
  }
  return -1;
}

function decodeTxxxFrame(data: Buffer): { description: string; value: string } | null {
  if (data.length < 2) return null;
  const encoding = data[0]!;
  if (encoding === 0 || encoding === 3) {
    const nul = data.indexOf(0, 1);
    if (nul < 0) return null;
    const enc = encoding === 3 ? 'utf8' : 'latin1';
    return {
      description: data.subarray(1, nul).toString(enc),
      value: data.subarray(nul + 1).toString(enc).replace(/\0+$/, ''),
    };
  }
  if (encoding === 1 || encoding === 2) {
    const descEnd = findUtf16NullTerminator(data, 1);
    if (descEnd < 0) return null;
    const rawDesc = data.subarray(1, descEnd);
    const rawVal = data.subarray(descEnd + 2);
    const decodePart = (part: Buffer) => {
      if (encoding === 1 && part.length >= 2) {
        if (part[0] === 0xfe && part[1] === 0xff) return decodeUtf16String(part.subarray(2), true);
        if (part[0] === 0xff && part[1] === 0xfe) return decodeUtf16String(part.subarray(2), false);
      }
      return decodeUtf16String(part, encoding === 2);
    };
    return {
      description: decodePart(rawDesc),
      value: decodePart(rawVal).replace(/\0+$/, ''),
    };
  }
  return null;
}

function id3FramesStartOffset(buf: Buffer, version: number, tagEnd: number): number {
  let offset = 10;
  // Extended header flag (bit 6 of flags byte)
  if ((buf[5]! & 0x40) !== 0 && offset + 4 <= tagEnd) {
    const extSize = version === 4 ? readSynchsafe(buf, offset) : buf.readUInt32BE(offset);
    // In v2.3 extSize excludes the 4-byte size field; in v2.4 extSize includes it.
    const skip = version === 4 ? extSize : extSize + 4;
    if (skip > 0 && offset + skip <= tagEnd) {
      offset += skip;
    }
  }
  return offset;
}

function readMp3Aigc(buf: Buffer): Gb45438AigcPayload | null {
  if (buf.length < 10 || buf.subarray(0, 3).toString('ascii') !== 'ID3') return null;
  const version = buf[3]!;
  if (version !== 3 && version !== 4) return null;
  const tagSize = readSynchsafe(buf, 6);
  const tagEnd = Math.min(buf.length, 10 + tagSize);
  let offset = id3FramesStartOffset(buf, version, tagEnd);
  while (offset + 10 <= tagEnd) {
    const frameId = buf.subarray(offset, offset + 4).toString('ascii');
    if (frameId === '\0\0\0\0' || !/^[A-Z0-9]{4}$/.test(frameId)) break;
    const frameSize = version === 4 ? readSynchsafe(buf, offset + 4) : buf.readUInt32BE(offset + 4);
    if (frameSize <= 0 || offset + 10 + frameSize > tagEnd) break;
    if (frameId === 'TXXX') {
      const decoded = decodeTxxxFrame(buf.subarray(offset + 10, offset + 10 + frameSize));
      if (decoded?.description === 'AIGC') {
        return parseAigcJson(decoded.value);
      }
    }
    offset += 10 + frameSize;
  }
  return null;
}

function buildId3v24TxxxFrame(description: string, value: string): Buffer {
  const payload = Buffer.concat([
    Buffer.from([0x03]), // UTF-8
    Buffer.from(description, 'utf8'),
    Buffer.from([0x00]),
    Buffer.from(value, 'utf8'),
  ]);
  const header = Buffer.alloc(10);
  header.write('TXXX', 0, 4, 'ascii');
  writeSynchsafe(payload.length).copy(header, 4);
  return Buffer.concat([header, payload]);
}

function writeMp3Aigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  const aigcFrame = buildId3v24TxxxFrame('AIGC', serializeAigcEnvelope(payload));
  const preservedFrames: Buffer[] = [];
  let audioStart = 0;

  if (buf.length >= 10 && buf.subarray(0, 3).toString('ascii') === 'ID3') {
    const version = buf[3]!;
    const tagSize = readSynchsafe(buf, 6);
    const footerSize = version === 4 && (buf[5]! & 0x10) !== 0 ? 10 : 0;
    const tagEnd = Math.min(buf.length, 10 + tagSize);
    audioStart = Math.min(buf.length, tagEnd + footerSize);

    if (version === 3 || version === 4) {
      let offset = id3FramesStartOffset(buf, version, tagEnd);
      while (offset + 10 <= tagEnd) {
        const frameId = buf.subarray(offset, offset + 4).toString('ascii');
        if (frameId === '\0\0\0\0' || !/^[A-Z0-9]{4}$/.test(frameId)) break;
        const frameSize = version === 4 ? readSynchsafe(buf, offset + 4) : buf.readUInt32BE(offset + 4);
        if (frameSize <= 0 || offset + 10 + frameSize > tagEnd) break;
        const frameData = buf.subarray(offset + 10, offset + 10 + frameSize);
        const isOldAigc = frameId === 'TXXX' && decodeTxxxFrame(frameData)?.description === 'AIGC';
        if (!isOldAigc) {
          // Re-encode header with ID3v2.4 synchsafe frame size; only preserve flags when already v2.4.
          const rebuilt = Buffer.alloc(10 + frameSize);
          rebuilt.write(frameId, 0, 4, 'ascii');
          writeSynchsafe(frameSize).copy(rebuilt, 4);
          if (version === 4) {
            buf.copy(rebuilt, 8, offset + 8, offset + 10);
          }
          frameData.copy(rebuilt, 10);
          preservedFrames.push(rebuilt);
        }
        offset += 10 + frameSize;
      }
    }
  }

  const tagBody = Buffer.concat([...preservedFrames, aigcFrame]);
  const header = Buffer.alloc(10);
  header.write('ID3', 0, 3, 'ascii');
  header[3] = 4; // ID3v2.4 (native UTF-8 TXXX support)
  header[4] = 0;
  header[5] = 0;
  writeSynchsafe(tagBody.length).copy(header, 6);
  return Buffer.concat([header, tagBody, buf.subarray(audioStart)]);
}

// ---------------------------------------------------------------------------
// WAV (RIFF iXML chunk)
// ---------------------------------------------------------------------------

function readWavAigc(buf: Buffer): Gb45438AigcPayload | null {
  if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const dataEnd = offset + 8 + size;
    if (dataEnd > buf.length) break;
    if (fourcc === 'iXML' || fourcc === 'AIGC') {
      const text = buf.subarray(offset + 8, dataEnd).toString('utf8');
      const found = extractAigcFromXmp(text) ?? parseAigcJson(text);
      if (found) return found;
    }
    offset = dataEnd + (size & 1);
  }
  return null;
}

function writeWavAigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    return buf;
  }
  const chunks: Buffer[] = [];
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const dataEnd = offset + 8 + size;
    if (dataEnd > buf.length) return buf;
    const paddedEnd = dataEnd + (size & 1);
    if (fourcc !== 'AIGC') {
      const slice = buf.subarray(offset, Math.min(buf.length, paddedEnd));
      chunks.push((size & 1) && dataEnd === buf.length ? Buffer.concat([slice, Buffer.from([0])]) : slice);
    }
    offset = paddedEnd;
  }
  chunks.push(makeRiffChunk('AIGC', Buffer.from(serializeAigcEnvelope(payload), 'utf8')));
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), ...chunks]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

// ---------------------------------------------------------------------------
// MP4 (Top-level ISO/Adobe XMP `uuid` box — zero mdat/stco offset rewrite)
// ---------------------------------------------------------------------------

function readMp4Aigc(buf: Buffer): Gb45438AigcPayload | null {
  if (buf.length < 12 || buf.subarray(4, 8).toString('ascii') !== 'ftyp') return null;
  let offset = 0;
  let foundPayload: Gb45438AigcPayload | null = null;
  while (offset + 8 <= buf.length) {
    let size = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > buf.length) break;
      const bigSize = Number(buf.readBigUInt64BE(offset + 8));
      if (!Number.isSafeInteger(bigSize) || bigSize < 16) break;
      size = bigSize;
      headerLen = 16;
    } else if (size === 0) {
      size = buf.length - offset;
    }
    if (size < headerLen || offset + size > buf.length) break;

    if (type === 'uuid' && size >= headerLen + 16) {
      const uuid = buf.subarray(offset + headerLen, offset + headerLen + 16);
      if (uuid.equals(MP4_XMP_UUID)) {
        const found = extractAigcFromXmp(buf.subarray(offset + headerLen + 16, offset + size).toString('utf8'));
        if (found) foundPayload = found;
      }
    }
    offset += size;
  }
  return foundPayload;
}

function writeMp4Aigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  if (buf.length < 12 || buf.subarray(4, 8).toString('ascii') !== 'ftyp') return buf;

  // Preserve all non-XMP boxes intact; only replace a trailing XMP uuid box
  // so no mdat/stco/co64 byte offsets before mdat ever shift.
  let trimEnd = buf.length;
  let offset = 0;
  let lastBox: { start: number; end: number; isAigcUuid: boolean } | null = null;
  while (offset + 8 <= buf.length) {
    let size = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    let headerLen = 8;
    if (size === 1) {
      if (offset + 16 > buf.length) return buf;
      const bigSize = Number(buf.readBigUInt64BE(offset + 8));
      if (!Number.isSafeInteger(bigSize) || bigSize < 16) return buf;
      size = bigSize;
      headerLen = 16;
    } else if (size === 0) {
      size = buf.length - offset;
    }
    if (size < headerLen || offset + size > buf.length) return buf;
    const isAigcUuid = type === 'uuid'
      && size >= headerLen + 16
      && buf.subarray(offset + headerLen, offset + headerLen + 16).equals(MP4_XMP_UUID);
    lastBox = { start: offset, end: offset + size, isAigcUuid };
    offset += size;
  }
  if (lastBox?.isAigcUuid && lastBox.end === buf.length) {
    trimEnd = lastBox.start;
  }

  const xmp = buildXmpPacket(payload);
  const boxSize = 8 + 16 + xmp.length;
  const boxHeader = Buffer.alloc(8);
  boxHeader.writeUInt32BE(boxSize, 0);
  boxHeader.write('uuid', 4, 4, 'ascii');
  return Buffer.concat([buf.subarray(0, trimEnd), boxHeader, MP4_XMP_UUID, xmp]);
}

// ---------------------------------------------------------------------------
// HTML (<meta name="AIGC" content="...">)
// ---------------------------------------------------------------------------

function readHtmlAigc(buf: Buffer): Gb45438AigcPayload | null {
  const text = buf.toString('utf8');
  const match = /<meta\s+[^>]*name=["']AIGC["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(text)
    ?? /<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["']AIGC["'][^>]*>/i.exec(text);
  return match?.[1] ? parseAigcJson(unescapeXmlAttr(match[1])) : null;
}

function writeHtmlAigc(buf: Buffer, payload: Gb45438AigcPayload): Buffer {
  const text = buf.toString('utf8');
  const metaTag = `<meta name="AIGC" content="${escapeXmlAttr(serializeAigcEnvelope(payload))}">`;
  const existingRe = /<meta\s+[^>]*name=["']AIGC["'][^>]*>/i;
  if (existingRe.test(text)) {
    return Buffer.from(text.replace(existingRe, metaTag), 'utf8');
  }
  if (/<\/head>/i.test(text)) {
    return Buffer.from(text.replace(/<\/head>/i, `${metaTag}\n</head>`), 'utf8');
  }
  return Buffer.from(`${metaTag}\n${text}`, 'utf8');
}

// ---------------------------------------------------------------------------
// Public Unified API
// ---------------------------------------------------------------------------

export function readAigcMetadata(buffer: Buffer, mimeType: string): Gb45438AigcPayload | null {
  switch (normalizeMime(mimeType)) {
    case 'image/png':
      return readPngAigc(buffer);
    case 'image/jpeg':
    case 'image/jpg':
      return readJpegAigc(buffer);
    case 'image/webp':
      return readWebpAigc(buffer);
    case 'audio/mpeg':
    case 'audio/mp3':
      return readMp3Aigc(buffer);
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return readWavAigc(buffer);
    case 'video/mp4':
      return readMp4Aigc(buffer);
    case 'text/html':
      return readHtmlAigc(buffer);
    default:
      return null;
  }
}

export function embedAigcMetadata(buffer: Buffer, mimeType: string, payload: Gb45438AigcPayload): Buffer {
  switch (normalizeMime(mimeType)) {
    case 'image/png':
      return writePngAigc(buffer, payload);
    case 'image/jpeg':
    case 'image/jpg':
      return writeJpegAigc(buffer, payload);
    case 'image/webp':
      return writeWebpAigc(buffer, payload);
    case 'audio/mpeg':
    case 'audio/mp3':
      return writeMp3Aigc(buffer, payload);
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return writeWavAigc(buffer, payload);
    case 'video/mp4':
      return writeMp4Aigc(buffer, payload);
    case 'text/html':
      return writeHtmlAigc(buffer, payload);
    default:
      return buffer;
  }
}

export function shouldEmbedImplicitMetadata(
  policy: ResolvedCompliancePolicy,
  options: { isCloudOrigin?: boolean } = {},
): boolean {
  if (policy.media.embedImplicitMetadata === 'all') return true;
  if (policy.media.embedImplicitMetadata === 'cloud-only') return options.isCloudOrigin === true;
  return false;
}

export function explicitAigcLabelText(
  kind: AigcCreationKind,
  options: { policy: ResolvedCompliancePolicy; locale?: 'zh' | 'en' },
): string {
  const distinguish = options.policy.media.distinguishSynthesisFromGeneration;
  const effectiveKind: AigcCreationKind = distinguish ? kind : 'generate';
  if (options.locale === 'en') {
    return effectiveKind === 'synthesize' ? 'AI-synthesized' : 'AI-generated';
  }
  return effectiveKind === 'synthesize' ? 'AI合成' : 'AI生成';
}

export function buildAigcMetadataPayload(
  policy: ResolvedCompliancePolicy,
  options: {
    produceId: string;
    contentProducerOverride?: string;
    propagateId?: string;
    existing?: Gb45438AigcPayload | null;
  },
): Gb45438AigcPayload {
  const existing = options.existing;
  const preserveExisting = Boolean(existing && policy.media.preserveUpstreamMetadata);
  const base: Gb45438AigcPayload = preserveExisting && existing
    ? {
        Label: existing.Label,
        ContentProducer: existing.ContentProducer,
        ProduceID: existing.ProduceID,
        ...(existing.ReservedCode1 ? { ReservedCode1: existing.ReservedCode1 } : {}),
        ...(existing.ContentPropagator ? { ContentPropagator: existing.ContentPropagator } : {}),
        ...(existing.PropagateID ? { PropagateID: existing.PropagateID } : {}),
        ...(existing.ReservedCode2 ? { ReservedCode2: existing.ReservedCode2 } : {}),
      }
    : {
        Label: '1',
        ContentProducer: options.contentProducerOverride?.trim() || policy.identity.contentProducer,
        ProduceID: options.produceId,
        ...(policy.identity.reservedCode1 ? { ReservedCode1: policy.identity.reservedCode1 } : {}),
      };

  if (options.propagateId) {
    return {
      ...base,
      ContentPropagator: policy.identity.contentPropagator,
      PropagateID: options.propagateId,
      ...(policy.identity.reservedCode2 ? { ReservedCode2: policy.identity.reservedCode2 } : {}),
    };
  }
  return base;
}

/**
 * Inspect and conditionally embed GB 45438 implicit metadata into a generated
 * or propagated media/HTML buffer according to the active compliance policy.
 */
export function applyAigcComplianceToMediaBuffer(
  buffer: Buffer,
  mimeType: string,
  options: {
    policy: ResolvedCompliancePolicy;
    produceId: string;
    isCloudOrigin?: boolean;
    contentProducerOverride?: string;
    propagateId?: string;
  },
): { buffer: Buffer; modified: boolean; metadata: Gb45438AigcPayload | null } {
  const existing = readAigcMetadata(buffer, mimeType);

  if (options.propagateId) {
    if (!options.policy.share.propagatorMetadataOnDownload) {
      return { buffer, modified: false, metadata: existing };
    }
    // Only stamp propagator metadata if the file already carries AIGC metadata
    // or caller explicitly asked to propagate an AI-generated artifact.
    if (!existing) {
      return { buffer, modified: false, metadata: null };
    }
    const nextPayload = buildAigcMetadataPayload(options.policy, {
      produceId: options.produceId,
      existing,
      propagateId: options.propagateId,
    });
    const embedded = embedAigcMetadata(buffer, mimeType, nextPayload);
    return { buffer: embedded, modified: embedded !== buffer, metadata: nextPayload };
  }

  if (existing && options.policy.media.preserveUpstreamMetadata) {
    return { buffer, modified: false, metadata: existing };
  }

  if (!shouldEmbedImplicitMetadata(options.policy, { isCloudOrigin: options.isCloudOrigin })) {
    return { buffer, modified: false, metadata: existing };
  }

  const payload = buildAigcMetadataPayload(options.policy, {
    produceId: options.produceId,
    contentProducerOverride: options.contentProducerOverride,
    existing: null,
  });
  const embedded = embedAigcMetadata(buffer, mimeType, payload);
  return { buffer: embedded, modified: embedded !== buffer, metadata: payload };
}

/**
 * Inspect top-level MP4 boxes directly via a FileHandle (O(1) memory) and
 * append a trailing XMP `uuid` box if policy requires implicit metadata and
 * no upstream AIGC box is already present.
 */
export async function appendMp4AigcMetadataToFile(
  file: FileHandle,
  fileSize: number,
  options: {
    policy: ResolvedCompliancePolicy;
    produceId: string;
    isCloudOrigin?: boolean;
    contentProducerOverride?: string;
  },
): Promise<{ modified: boolean; metadata: Gb45438AigcPayload | null }> {
  if (fileSize < 12) return { modified: false, metadata: null };

  // Scan top-level MP4 box headers without buffering mdat into RAM.
  const headerBuf = Buffer.alloc(32);
  let offset = 0;
  let existing: Gb45438AigcPayload | null = null;
  let lastBox: { start: number; end: number; isAigcUuid: boolean } | null = null;
  while (offset + 8 <= fileSize) {
    const readLen = Math.min(32, fileSize - offset);
    const { bytesRead } = await file.read(headerBuf, 0, readLen, offset);
    if (bytesRead < 8) break;
    let size = headerBuf.readUInt32BE(0);
    const type = headerBuf.subarray(4, 8).toString('ascii');
    let headerLen = 8;
    if (size === 1) {
      if (bytesRead < 16) break;
      const bigSize = Number(headerBuf.readBigUInt64BE(8));
      if (!Number.isSafeInteger(bigSize) || bigSize < 16) break;
      size = bigSize;
      headerLen = 16;
    } else if (size === 0) {
      size = fileSize - offset;
    }
    if (size < headerLen || offset + size > fileSize) break;

    let isAigcUuid = false;
    if (type === 'uuid' && size >= headerLen + 16 && size <= 256 * 1024 && bytesRead >= headerLen + 16) {
      const uuid = headerBuf.subarray(headerLen, headerLen + 16);
      if (uuid.equals(MP4_XMP_UUID)) {
        isAigcUuid = true;
        const xmpLen = size - headerLen - 16;
        const xmpBuf = Buffer.alloc(xmpLen);
        const xmpRead = await file.read(xmpBuf, 0, xmpLen, offset + headerLen + 16);
        const parsed = extractAigcFromXmp(xmpBuf.subarray(0, xmpRead.bytesRead).toString('utf8'));
        if (parsed) {
          existing = parsed;
        }
      }
    }
    lastBox = { start: offset, end: offset + size, isAigcUuid };
    offset += size;
  }

  if (existing && options.policy.media.preserveUpstreamMetadata) {
    return { modified: false, metadata: existing };
  }
  if (!shouldEmbedImplicitMetadata(options.policy, { isCloudOrigin: options.isCloudOrigin })) {
    return { modified: false, metadata: existing };
  }

  const payload = buildAigcMetadataPayload(options.policy, {
    produceId: options.produceId,
    contentProducerOverride: options.contentProducerOverride,
    existing: null,
  });
  const xmp = buildXmpPacket(payload);
  const box = Buffer.alloc(8 + 16 + xmp.length);
  box.writeUInt32BE(box.length, 0);
  box.write('uuid', 4, 4, 'ascii');
  MP4_XMP_UUID.copy(box, 8);
  xmp.copy(box, 24);
  const writeOffset = lastBox?.isAigcUuid && lastBox.end === fileSize ? lastBox.start : fileSize;
  await file.write(box, 0, box.length, writeOffset);
  if (writeOffset < fileSize) {
    await file.truncate(writeOffset + box.length);
  }
  return { modified: true, metadata: payload };
}
