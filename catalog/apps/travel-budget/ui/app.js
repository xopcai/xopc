import { createBridge } from './bridge.js';

const bridge = createBridge();
let tab = 'itinerary';
let itinerary = [];
let expenses = [];

const spendEl = document.getElementById('total-spend');
const summaryEl = document.getElementById('trip-summary');
const listEl = document.getElementById('list');
const itinForm = document.getElementById('itinerary-form');
const expForm = document.getElementById('expense-form');

function render() {
  const activePlans = itinerary.filter((r) => !r.deletedAtMs);
  const activeExps = expenses.filter((r) => !r.deletedAtMs);
  const total = activeExps.reduce((s, r) => s + Number(r.data?.amount || 0), 0);
  const booked = activePlans.filter((r) => Boolean(r.data?.booked)).length;
  spendEl.textContent = `总支出 ¥${total.toFixed(1)}`;
  summaryEl.textContent = `行程 ${activePlans.length} 项（已预订 ${booked}） · 支出 ${activeExps.length} 笔`;

  itinForm.hidden = tab !== 'itinerary';
  expForm.hidden = tab !== 'expenses';

  listEl.innerHTML = '';
  if (tab === 'itinerary') {
    if (activePlans.length === 0) {
      listEl.innerHTML = '<div class="empty">还没有行程安排，添加第一站计划吧</div>';
      return;
    }
    for (const rec of activePlans) {
      const done = Boolean(rec.data?.booked);
      const row = document.createElement('div');
      row.className = `item${done ? ' done' : ''}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'item-check';
      btn.innerHTML = `<span class="dot">${done ? '✓' : ''}</span><span class="title"></span>`;
      btn.querySelector('.title').textContent = `[${rec.data?.day || 'Day 1'}] ${rec.data?.title || ''}`;
      btn.addEventListener('click', () => toggleBooked(rec));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.textContent = '×';
      del.addEventListener('click', () => removePlan(rec.recordId));
      row.append(btn, del);
      listEl.appendChild(row);
    }
  } else {
    if (activeExps.length === 0) {
      listEl.innerHTML = '<div class="empty">还没有旅行支出记录</div>';
      return;
    }
    for (const rec of activeExps) {
      const row = document.createElement('div');
      row.className = 'item';
      const left = document.createElement('div');
      left.style.flex = '1';
      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = `${rec.data?.title || ''} · ¥${Number(rec.data?.amount || 0).toFixed(2)}`;
      const meta = document.createElement('div');
      meta.className = 'muted';
      meta.textContent = String(rec.data?.category || '餐饮');
      left.append(title, meta);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.textContent = '×';
      del.addEventListener('click', () => removeExp(rec.recordId));
      row.append(left, del);
      listEl.appendChild(row);
    }
  }
}

async function load() {
  const [p, e] = await Promise.all([
    bridge.listRecords('itinerary'),
    bridge.listRecords('expenses'),
  ]);
  itinerary = p.records || [];
  expenses = e.records || [];
  render();
}

async function addPlan() {
  const day = document.getElementById('day-input').value.trim() || 'Day 1';
  const titleEl = document.getElementById('plan-input');
  const title = titleEl.value.trim();
  if (!title) return;
  titleEl.value = '';
  const res = await bridge.upsertRecord('itinerary', { data: { day, title, booked: false } });
  if (res.record) itinerary = [res.record, ...itinerary];
  render();
}

async function toggleBooked(rec) {
  const res = await bridge.upsertRecord('itinerary', {
    recordId: rec.recordId,
    data: { ...rec.data, booked: !Boolean(rec.data?.booked) },
    expectedVersion: rec.version,
  });
  if (res.record) itinerary = itinerary.map((r) => (r.recordId === rec.recordId ? res.record : r));
  render();
}

async function removePlan(recordId) {
  await bridge.deleteRecord('itinerary', recordId);
  itinerary = itinerary.filter((r) => r.recordId !== recordId);
  render();
}

async function addExpense() {
  const titleEl = document.getElementById('exp-title');
  const amountEl = document.getElementById('exp-amount');
  const catEl = document.getElementById('exp-cat');
  const title = titleEl.value.trim();
  const amount = Number(amountEl.value);
  if (!title || !Number.isFinite(amount) || amount < 0) return;
  titleEl.value = '';
  amountEl.value = '';
  const res = await bridge.upsertRecord('expenses', {
    data: { title, amount, category: catEl.value || '餐饮' },
  });
  if (res.record) expenses = [res.record, ...expenses];
  render();
}

async function removeExp(recordId) {
  await bridge.deleteRecord('expenses', recordId);
  expenses = expenses.filter((r) => r.recordId !== recordId);
  render();
}

document.getElementById('add-trip-btn').addEventListener('click', () => { void addPlan(); });
document.getElementById('add-exp-btn').addEventListener('click', () => { void addExpense(); });
for (const btn of document.querySelectorAll('.seg-btn')) {
  btn.addEventListener('click', () => {
    tab = btn.dataset.tab || 'itinerary';
    for (const b of document.querySelectorAll('.seg-btn')) b.classList.toggle('active', b === btn);
    render();
  });
}

bridge.onRecordsDelta('itinerary', () => { void load(); });
bridge.onRecordsDelta('expenses', () => { void load(); });
bridge.ready.then(() => load());
