import { common } from '@kit.AbilityKit';
import { fileIo as fs, picker, fileUri } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { XopcChatAttachment } from '../model/chat';
import { attachmentMime, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, validateAttachmentSize } from '../common/attachments';
import { IMAGE_OPTIMIZE_MAX_SOURCE_BYTES, isOptimizableRasterImage } from '../common/imageOptimization';
import { OptimizedHarmonyImage, optimizeImageForQuality } from './imageUploadOptimizer';

export async function pickChatAttachment(context: common.Context, current: XopcChatAttachment[]): Promise<XopcChatAttachment | undefined> {
  const options = new picker.DocumentSelectOptions(); options.maxSelectNumber = 1;
  const uris = await new picker.DocumentViewPicker(context).select(options);
  if (!uris.length) return undefined;
  return readChatAttachment(uris[0], current);
}

export async function readChatAttachment(uri: string, current: XopcChatAttachment[]): Promise<XopcChatAttachment> {
  const name = new fileUri.FileUri(uri).name;
  const rawMime = attachmentMime(name);
  const canOptimize = isOptimizableRasterImage(rawMime, name);
  const file = await fs.open(uri, fs.OpenMode.READ_ONLY);
  let data: ArrayBuffer;
  try {
    const size = (await fs.stat(file.fd)).size;
    if (canOptimize) {
      if (current.length >= MAX_ATTACHMENTS) throw new Error('ATTACHMENT_LIMIT_10');
      if (!Number.isSafeInteger(size) || size <= 0) throw new Error('EMPTY_ATTACHMENT');
      if (size > IMAGE_OPTIMIZE_MAX_SOURCE_BYTES) throw new Error('ATTACHMENT_LIMIT_20_MB');
    } else {
      validateAttachmentSize(size, current);
    }
    data = new ArrayBuffer(size);
    if (await fs.read(file.fd, data) !== size) throw new Error('INCOMPLETE_FILE_READ');
  } finally { await fs.close(file); }

  const prepared: OptimizedHarmonyImage = canOptimize
    ? await optimizeImageForQuality(data, name, rawMime, MAX_ATTACHMENT_BYTES)
    : { name, mimeType: rawMime, data, optimized: false };
  validateAttachmentSize(prepared.data.byteLength, current);
  return {
    type: prepared.mimeType.startsWith('image/') ? 'image' : 'document',
    name: prepared.name,
    mimeType: prepared.mimeType,
    size: prepared.data.byteLength,
    data: await new util.Base64Helper().encodeToString(new Uint8Array(prepared.data))
  };
}
