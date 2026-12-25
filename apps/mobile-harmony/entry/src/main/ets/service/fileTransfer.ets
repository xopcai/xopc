import { util } from '@kit.ArkTS';
import { XopcDeviceCrypto } from './deviceCrypto';
import { fileIo as fs, picker, fileUri } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { gatewaySession } from './gatewaySession';
import { XopcHttpError } from './transport';
import { XopcFile } from '../model/files';

interface UploadProgress { offset: number; resource?: XopcFile; }
interface UploadChunk {
  name: string; directory: string; uploadId: string; size: number; sha256: string; offset: number; data: string;
}
interface TransferError { code?: number; }

function interrupted(error: Error): boolean {
  if (error instanceof XopcHttpError) return error.status === 408 || error.status === 429 || error.status >= 500;
  return ['NETWORK_TIMEOUT', 'NETWORK_UNREACHABLE', 'NO_VERIFIED_ROUTE'].includes(error.message) ||
    [2300006, 2300007, 2300028, 2300052, 2300055, 2300056].includes((error as TransferError).code ?? 0);
}

export class XopcFileTransfer {
  async upload(context: common.Context, spaceId: string, directory: string): Promise<XopcFile | undefined> {
    const revision = gatewaySession.connectionRevision();
    const options = new picker.DocumentSelectOptions(); options.maxSelectNumber = 1;
    const uris = await new picker.DocumentViewPicker(context).select(options);
    if (!uris.length) return undefined;
    gatewaySession.assertConnection(revision);
    const uri = uris[0]; const name = new fileUri.FileUri(uri).name;
    const file = await fs.open(uri, fs.OpenMode.READ_ONLY);
    let data: ArrayBuffer;
    try {
      const stat = await fs.stat(file.fd);
      if (stat.size > 32 * 1024 * 1024) throw new Error('UPLOAD_LIMIT_32_MB');
      data = new ArrayBuffer(stat.size);
      const read = await fs.read(file.fd, data);
      if (read !== stat.size) throw new Error('INCOMPLETE_FILE_READ');
    } finally { await fs.close(file); }
    gatewaySession.assertConnection(revision);
    const crypto = new XopcDeviceCrypto();
    const uploadId = crypto.uuid();
    const sha256 = await crypto.digest(new Uint8Array(data));
    const chunkSize = 256 * 1024;
    const path = '/api/files/spaces/' + encodeURIComponent(spaceId) + '/upload';
    const encoder = new util.Base64Helper();
    let offset = 0;
    let failures = 0;
    let restarts = 0;
    while (true) {
      gatewaySession.assertConnection(revision);
      const chunk = new Uint8Array(data, offset, Math.min(data.byteLength - offset, chunkSize));
      const body: UploadChunk = { name, directory, uploadId, size: data.byteLength, sha256, offset,
        data: chunk.length ? encoder.encodeToStringSync(chunk) : '' };
      let reply: UploadProgress;
      try {
        reply = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as UploadProgress;
      } catch (error) {
        gatewaySession.assertConnection(revision);
        if (failures >= 10 || !interrupted(error as Error)) throw error as Error;
        await new Promise<void>((resolve): void => { setTimeout(resolve, Math.min(8000, 500 * Math.pow(2, failures))); });
        failures++;
        continue;
      }
      gatewaySession.assertConnection(revision);
      if (reply.resource) {
        const file = reply.resource;
        if (reply.offset !== data.byteLength || file.size !== data.byteLength || file.spaceId !== spaceId ||
          file.kind !== 'file' || file.relativePath !== (directory ? directory + '/' : '') + name) throw new Error('INVALID_UPLOAD');
        return file;
      }
      if (reply.offset < offset) restarts++;
      if (!Number.isInteger(reply.offset) || reply.offset < 0 || reply.offset >= data.byteLength ||
        reply.offset === offset || reply.offset % chunkSize !== 0 || restarts > 2) throw new Error('INVALID_UPLOAD_OFFSET');
      failures = 0;
      offset = reply.offset;
    }
  }
}
