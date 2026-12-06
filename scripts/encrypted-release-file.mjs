import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, open, rm, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const keyHex = process.env.XOPC_RELEASE_FILE_KEY;
if (!/^[0-9a-f]{64}$/i.test(keyHex ?? '')) {
  throw new Error('The release file key must be 32 random bytes encoded as hex.');
}
const key = Buffer.from(keyHex, 'hex');
const [mode, source, destination] = process.argv.slice(2);
if (!source || !destination || source === destination) throw new Error('Use distinct input and output files.');
const ivSize = 12;
const tagSize = 16;

try {
  if (mode === 'encrypt') {
    const iv = randomBytes(ivSize);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    await writeFile(destination, iv, { mode: 0o600 });
    await pipeline(createReadStream(source), cipher, createWriteStream(destination, { flags: 'a', mode: 0o600 }));
    await appendFile(destination, cipher.getAuthTag());
  } else if (mode === 'decrypt') {
    const encrypted = await open(source, 'r');
    const iv = Buffer.alloc(ivSize);
    const tag = Buffer.alloc(tagSize);
    let tagOffset;
    try {
      const { size } = await encrypted.stat();
      if (size <= ivSize + tagSize) throw new Error('Truncated encrypted release file');
      tagOffset = size - tagSize;
      await encrypted.read(iv, 0, ivSize, 0);
      await encrypted.read(tag, 0, tagSize, tagOffset);
    } finally {
      await encrypted.close();
    }
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(source, { start: ivSize, end: tagOffset - 1 }),
      decipher, createWriteStream(destination, { mode: 0o600 }));
  } else {
    throw new Error('Expected encrypted-release-file.mjs encrypt|decrypt SOURCE DESTINATION');
  }
} catch (error) {
  if ((mode === 'encrypt' || mode === 'decrypt') && destination) await rm(destination, { force: true });
  throw error;
}
