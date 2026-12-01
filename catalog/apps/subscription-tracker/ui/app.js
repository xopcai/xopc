import { createBridge } from './bridge.js';

const bridge = createBridge();
let subs = [];

const monthlyEl = document.getElementById('monthly-total');
const yearlyEl = document.getElementById('yearly-total');
const soonEl = document.getElementById('soon-badge');
const listEl = document.getElementById('list');
const nameEl = document.getElementById('sub-name');
const amountEl = document.getElementById('sub-amount');
const cycleEl = document.getElementById('sub-cycle');
const renewEl = document.getElementById('sub-renew');

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(`${dateStr}T00:00:00`).getTime();
  if (!Number.isFinite(target)) return null;
  const todayMs = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00`).getTime();
  return Math.round((target - todayMs) / 86400000);
}

function render() {
  const valid = subs.filter((r) => !r.deletedAtMs);
  const active = valid.filter((r) => r.data?.active !== false);
  let monthlySum = 0;
  let soonCount = 0;
  for (const r of active) {
    const amt = Number(r.data?.amount || 0);
    monthlySum += r.data?.cycle === 'yearly' ? amt / 12 : amt;
    const d = daysUntil(r.data?.renewDate);
    if (d !== null && d >= 0 && d <= 7) soonCount++;
  }
  monthlyEl.textContent = `¥${monthlySum.toFixed(1)} / 月`;
  yearlyEl.textContent = `年化预计 ¥${(monthlySum * 12).toFixed(0)} · ${active.length} 项生效中`;
  soonEl.textContent = soonCount > 0 ? `${soonCount} 项 7 天内续费` : '无近期续费';

  if (valid.length === 0) {
    listEl.innerHTML = '<div class="empty">还没有订阅记录，在上方添加你的固定账单</div>';
    return;
  }
  listEl.innerHTML = '';
  for (const rec of valid) {
    const isActive = rec.data?.active !== false;
    const d = daysUntil(rec.data?.renewDate);
    const soon = isActive && d !== null && d >= 0 && d <= 7;
    const row = document.createElement('div');
    row.className = `item${isActive ? '' : ' done'}`;

    const info = document.createElement('div');
    info.style.minWidth = '0';
    info.style.flex = '1';
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = `${rec.data?.name || ''} · ¥${Number(rec.data?.amount || 0).toFixed(2)}/${rec.data?.cycle === 'yearly' ? '年' : '月'}`;
    const meta = document.createElement('div');
    meta.className = 'muted';
    meta.textContent = [
      rec.data?.renewDate ? `续费日 ${rec.data.renewDate}` : '未设续费日',
      soon ? `（${d === 0 ? '今天' : `${d} 天后`}续费）` : '',
      !isActive ? '已停用' : '',
    ].filter(Boolean).join(' ');
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'seg';
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'seg-btn';
    toggleBtn.textContent = isActive ? '停用' : '恢复';
    toggleBtn.addEventListener('click', () => toggleActive(rec));
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => removeSub(rec.recordId));
    actions.append(toggleBtn, delBtn);

    row.append(info, actions);
    listEl.appendChild(row);
  }
}

async function load() {
  const res = await bridge.listRecords('subscriptions');
  subs = res.records || [];
  render();
}

async function addSub() {
  const name = nameEl.value.trim();
  const amount = Number(amountEl.value);
  if (!name || !Number.isFinite(amount) || amount < 0) return;
  const cycle = cycleEl.value === 'yearly' ? 'yearly' : 'monthly';
  const renewDate = renewEl.value || undefined;
  nameEl.value = '';
  amountEl.value = '';
  const res = await bridge.upsertRecord('subscriptions', {
    data: { name, amount, cycle, ...(renewDate ? { renewDate } : {}), active: true },
  });
  if (res.record) subs = [res.record, ...subs];
  render();
}

async function toggleActive(rec) {
  const res = await bridge.upsertRecord('subscriptions', {
    recordId: rec.recordId,
    data: { ...rec.data, active: rec.data?.active === false },
    expectedVersion: rec.version,
  });
  if (res.record) subs = subs.map((r) => (r.recordId === rec.recordId ? res.record : r));
  render();
}

async function removeSub(recordId) {
  await bridge.deleteRecord('subscriptions', recordId);
  subs = subs.filter((r) => r.recordId !== recordId);
  render();
}

document.getElementById('add-sub-btn').addEventListener('click', () => { void addSub(); });
bridge.onRecordsDelta('subscriptions', () => { void load(); });
bridge.ready.then(() => load());
