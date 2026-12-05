import { common } from '@kit.AbilityKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { camera, cameraPicker } from '@kit.CameraKit';
import { XopcChatAttachment } from '../model/chat';
import { readChatAttachment } from './chatAttachmentPicker';

export async function pickChatPhotoUris(limit: number): Promise<string[]> {
  if (limit < 1) return [];
  const result = await new photoAccessHelper.PhotoViewPicker().select({
    MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE,
    maxSelectNumber: limit,
  });
  return result.photoUris.slice(0, limit);
}

export async function pickChatPhoto(context: common.Context, current: XopcChatAttachment[], takePhoto: boolean): Promise<XopcChatAttachment | undefined> {
  let uri: string = '';
  if (takePhoto) {
    const result = await cameraPicker.pick(context, [cameraPicker.PickerMediaType.PHOTO], { cameraPosition: camera.CameraPosition.CAMERA_POSITION_BACK });
    if (result.resultCode !== 0) return undefined;
    uri = result.resultUri;
  } else {
    const uris = await pickChatPhotoUris(1);
    uri = uris[0] || '';
  }
  return uri ? await readChatAttachment(uri, current) : undefined;
}
