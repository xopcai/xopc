import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { createAppleApi, readTestFlightBuild, resolveAppId } from './app-store-release-status.mjs';

async function sendFile(ipa, instructions, fetchImpl) {
  const parts = [...instructions].sort((left, right) => left.offset - right.offset);
  let offset = 0;
  for (const part of parts) {
    if (part.offset !== offset || !Number.isSafeInteger(part.length) || part.length <= 0 ||
        part.length > ipa.length - offset || part.method !== 'PUT' || new URL(part.url).protocol !== 'https:') {
      throw new Error('App Store Connect returned invalid IPA upload instructions');
    }
    offset += part.length;
  }
  if (offset !== ipa.length) throw new Error('App Store Connect upload instructions do not cover the whole IPA');
  for (const part of parts) {
    const headers = Object.fromEntries(part.requestHeaders.map(({ name, value }) => [name, value]));
    let status;
    try {
      const response = await fetchImpl(part.url, {
        method: part.method,
        headers,
        body: ipa.subarray(part.offset, part.offset + part.length),
        signal: AbortSignal.timeout(120_000),
        redirect: 'error',
      });
      await response.body?.cancel();
      if (response.ok) continue;
      status = response.status;
    } catch {
      throw new Error(`App Store Connect IPA transfer failed at byte ${part.offset}`);
    }
    throw new Error(`App Store Connect IPA transfer returned HTTP ${status} at byte ${part.offset}`);
  }
}

export async function uploadTestFlight(ipa, identity, { env = process.env, fetchImpl = fetch, wait = sleep } = {}) {
  const { version, buildNumber } = identity;
  const build = await readTestFlightBuild(identity, { env, fetchImpl, checkAvailability: false });
  if (build) {
    if (!['PROCESSING', 'VALID'].includes(build.processingState)) {
      throw new Error('Apple rejected or invalidated this build. Inspect it in App Store Connect before retrying.');
    }
    return build;
  }

  const request = createAppleApi(env, fetchImpl);
  const appId = await resolveAppId(request);
  const { data: uploads } = await request(`apps/${appId}/buildUploads`, {
    query: {
      'filter[cfBundleShortVersionString]': version,
      'filter[cfBundleVersion]': buildNumber,
      'filter[platform]': 'IOS',
      sort: '-uploadedDate',
      limit: 2,
    },
  });
  if (uploads.length > 1) throw new Error('App Store Connect returned multiple upload records for this build');
  let [upload] = uploads;
  if (!upload) {
    ({ data: upload } = await request('buildUploads', {
      method: 'POST',
      data: {
        type: 'buildUploads',
        attributes: { cfBundleShortVersionString: version, cfBundleVersion: buildNumber, platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    }));
  }
  const buildUploadId = upload.id;
  const uploadPath = `buildUploads/${buildUploadId}`;
  if (upload.attributes.state?.state === 'AWAITING_UPLOAD') {
    const sha256 = createHash('sha256').update(ipa).digest('hex');
    const attributes = { assetType: 'ASSET', fileName: `xopc-ios-${sha256}.ipa`, fileSize: ipa.length, uti: 'com.apple.ipa' };
    const { data: files } = await request(`${uploadPath}/buildUploadFiles`);
    let file = files.find((item) => item.attributes.assetType === 'ASSET');
    if (file && (file.attributes.fileSize !== ipa.length || file.attributes.fileName !== attributes.fileName)) {
      throw new Error('The existing App Store Connect reservation belongs to another IPA');
    }
    if (!file) {
      ({ data: file } = await request('buildUploadFiles', {
        method: 'POST',
        data: {
          type: 'buildUploadFiles',
          attributes,
          relationships: { buildUpload: { data: { type: 'buildUploads', id: buildUploadId } } },
        },
      }));
    } else {
      ({ data: file } = await request(`buildUploadFiles/${file.id}`));
    }
    const state = file.attributes.assetDeliveryState?.state;
    if (state === 'AWAITING_UPLOAD') {
      await sendFile(ipa, file.attributes.uploadOperations, fetchImpl);
      await request(`buildUploadFiles/${file.id}`, {
        method: 'PATCH',
        data: { type: 'buildUploadFiles', id: file.id, attributes: { uploaded: true } },
      });
    } else if (!['UPLOAD_COMPLETE', 'COMPLETE'].includes(state)) {
      throw new Error(`App Store Connect IPA reservation ${file.id} is in state ${state}`);
    }
  }

  for (let check = 0; check <= 12; check += 1) {
    const { state: detail, uploadedDate } = upload.attributes;
    const state = detail?.state;
    if (state === 'PROCESSING' || state === 'COMPLETE') {
      return { buildUploadId, uploadState: state, uploadedAt: uploadedDate ?? null };
    }
    if (state !== 'AWAITING_UPLOAD') throw new Error(`App Store Connect upload ${buildUploadId} is in state ${state}`);
    if (check === 12) break;
    await wait(5_000);
    ({ data: upload } = await request(uploadPath));
  }
  throw new Error(`App Store Connect has not confirmed receipt of upload ${buildUploadId} yet. Rerun to check the same reservation.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [identityPath, ipaPath] = process.argv.slice(2);
  const identity = JSON.parse(await readFile(identityPath, 'utf8'));
  console.log(JSON.stringify(await uploadTestFlight(await readFile(ipaPath), identity)));
}
