import { createHash } from 'node:crypto';
import { SpaceRecordIdSchema } from '@xopcai/gateway-contract';
import type { LocalApp } from './types.js';
import { z } from 'zod';
import { CapabilityError } from '../capabilities/runtime/errors.js';
import { readCollectionsFromWorkspace } from './records-store.js';
import type { LocalAppService } from './service.js';

const destinations = {
  time_entries: { slug: 'timesheet', label: '项目工时', sources: ['client-followups'] },
  deliverables: { slug: 'delivery-review', label: '交付验收台', sources: ['client-followups', 'timesheet'] },
  payments: { slug: 'invoice-tracker', label: '收款追踪', sources: ['delivery-review'] },
};
const sourceCollections = new Map([['client-followups', 'followups'], ['timesheet', 'time_entries'], ['delivery-review', 'deliverables']]);
export const HandoffInput = z.strictObject({
  recordId: SpaceRecordIdSchema,
  version: z.number().int().positive(),
  target: z.enum(['time_entries', 'deliverables', 'payments']),
  work: z.strictObject({
    date: z.iso.date(), minutes: z.number().int().min(1).max(1440),
    rate: z.number().nonnegative().max(99999999), project: z.string().trim().min(1).max(200),
  }).optional(),
  confirmation: z.string().length(64).optional(),
});

function installed(app: LocalApp) {
  return app.sourceKind === 'store' && !app.customized && app.enabled && app.status === 'installed'
    && app.installationState === 'installed' && app.activeReleaseId;
}

export function businessHandoff(service: LocalAppService, extensionId: string, input: z.infer<typeof HandoffInput>) {
  const source = service.findByExtensionId(extensionId);
  const spec = destinations[input.target];
  const collection = source && sourceCollections.get(source.storePackageName ?? '');
  if (!source || !installed(source) || !collection || !spec.sources.includes(source.storePackageName!)) {
    throw new CapabilityError('FORBIDDEN', '只允许官方商务应用之间的指定交接');
  }
  const matches = service.list().filter(a => a.storePackageName === spec.slug && installed(a));
  if (matches.length !== 1) throw new CapabilityError('INVALID_INPUT', '请先安装并启用唯一的官方「' + spec.label + '」');
  const [target] = matches;
  const grant = service.getUiGrant(target.extensionId);
  service.assertUiPermission(target.extensionId, grant.manifestDigest, grant.grantRevision, 'storage');
  const schema = readCollectionsFromWorkspace(target.workspaceRoot).find(c => c.name === input.target);
  if (!schema?.fields.some(f => f.key === 'sourceRef')) throw new CapabilityError('INVALID_INPUT', '请先更新「' + spec.label + '」');
  const row = service.records.get(extensionId, collection, input.recordId);
  if (!row || row.deletedAtMs || row.reviewState !== 'accepted' || row.version !== input.version) {
    throw new CapabilityError('REVISION_CONFLICT', '来源记录已变化，请刷新后重试');
  }
  const data = row.data;
  if ((collection === 'deliverables' && data.status !== '已验收') ||
      (collection === 'time_entries' && data.billed !== '未结算')) {
    throw new CapabilityError('INVALID_INPUT', '请先完成验收或选择未结算工时');
  }
  const title = z.string().trim().min(1).max(200).parse(data.title);
  const project = typeof data.project === 'string' ? data.project : '';
  const client = typeof data.client === 'string' ? data.client : '';
  const sourceRef = collection + ':' + row.recordId;
  const common = { title, project, client, sourceRef };
  function buildRecord() {
    if (input.target === 'time_entries') {
      if (!input.work) throw new CapabilityError('INVALID_INPUT', '请填写工时');
      return { ...common, ...input.work, billed: '未结算' };
    }
    if (input.work) throw new CapabilityError('INVALID_INPUT', 'Unexpected time entry');
    if (input.target === 'payments') {
      const amount = z.number().positive().max(99999999).parse(data.amount);
      if (!Math.round(amount * 100)) throw new CapabilityError('INVALID_INPUT', '请核对验收金额');
      return { ...common, amount, paidAmount: 0, status: '待收款',
        note: [project, data.revision, '已验收'].filter(Boolean).join(' · ') };
    }
    const delivery = { ...common, status: '准备中' };
    if (collection === 'followups') return delivery;
    const minutes = z.number().int().positive().max(1440).parse(data.minutes);
    const rate = z.number().nonnegative().max(99999999).parse(data.rate);
    return { ...delivery, amount: Math.round(Math.round(rate * 100) * minutes / 60) / 100,
      note: [typeof data.date === 'string' ? data.date : '', minutes + ' 分钟', rate + ' 元/小时'].filter(Boolean).join(' · ') };
  }
  const record = buildRecord();
  const key = 'business:' + createHash('sha256').update(JSON.stringify([source.id, sourceRef, input.target])).digest('hex');
  // Respect the source identifiers already attached to records created in 2.1.
  let existing = service.records.findByFeedDedupeKey(target.extensionId, input.target, key);
  for (let offset = 0; !existing;) {
    const page = service.records.list(target.extensionId, input.target, {
      offset, limit: 500, includeDeleted: true, reviewState: 'all',
    });
    existing = page.records.find(r => r.data.sourceRef === sourceRef && !r.feedDedupeKey) ?? null;
    if (!page.hasMore || !page.nextOffset) break;
    offset = page.nextOffset;
  }
  if (existing && (existing.deletedAtMs || existing.reviewState !== 'accepted')) {
    throw new CapabilityError('REVISION_CONFLICT', '目标记录已删除或未确认，请先核对');
  }
  const confirmation = createHash('sha256').update(JSON.stringify([key, row.version, target.id,
    target.activeReleaseId, grant.grantRevision, record, existing?.recordId])).digest('hex');
  if (!input.confirmation) {
    const summary = [title, client, record.project, 'amount' in record ? '¥' + record.amount.toFixed(2) : '',
      input.work && input.work.date + ' · ' + input.work.minutes + ' 分钟 · ¥' + input.work.rate + '/小时',
      'note' in record && record.note].filter(Boolean).join(' · ');
    return { preview: { confirmation, label: spec.label, summary, existing: Boolean(existing) } };
  }
  if (input.confirmation !== confirmation) throw new CapabilityError('REVISION_CONFLICT', '交接内容已变化，请重新确认');
  const result = existing ? { record: existing, deduplicated: true } :
    service.records.upsert(target.extensionId, input.target, { data: record, feedDedupeKey: key }, 'user', schema);
  return { target, ...result };
}
