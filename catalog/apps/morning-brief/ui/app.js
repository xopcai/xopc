import { createBridge } from './bridge.js';

const bridge = createBridge();
const today = new Date().toISOString().slice(0, 10);
let records = [];
let filter = 'all';

const greetingEl = document.getElementById('greeting');
const summaryEl = document.getElementById('summary');
const progressEl = document.getElementById('progress-fill');
const dateBadgeEl = document.getElementById('date-badge');
const inputEl = document.getElementById('new-title');
const addBtn = document.getElementById('quick-add-btn');
const listEl = document.getElementById('list');

function greetingForHour() {
  const h = new Date().getHours();
  if (h < 12) return '早安 · 今日聚焦';
  if (h < 18) return '午安 · 今日聚焦';
  return '晚安 · 今日复盘';
}

function render() {
  greetingEl.textContent = greetingForHour();
  dateBadgeEl.textContent = today;
  const active = records.filter((r) => !r.deletedAtMs);
  const doneCount = active.filter((r) => Boolean(r.data?.done)).length;
  const total = active.length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  summaryEl.textContent = total > 0 ? `已完成 ${doneCount} / ${total} 项重点任务` : '今天还没有聚焦事项，先添加 1–3 件最重要的事';
  progressEl.style.width = `${pct}%`;

  const visible = active.filter((r) => {
    const done = Boolean(r.data?.done);
    if (filter === 'todo') return !done;
    if (filter === 'done') return done;
    return true;
  });

  if (visible.length === 0) {
    listEl.innerHTML = '<div class="empty">当前筛选下暂无条目</div>';
    return;
  }

  listEl.innerHTML = '';
  for (const rec of visible) {
    const done = Boolean(rec.data?.done);
    const row = document.createElement('div');
    row.className = `item${done ? ' done' : ''}`;

    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'item-check';
    checkBtn.innerHTML = `<span class="dot">${done ? '✓' : ''}</span><span class="title"></span>`;
    checkBtn.querySelector('.title').textContent = String(rec.data?.title ?? '');
    checkBtn.addEventListener('click', () => toggleRecord(rec));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.setAttribute('aria-label', '删除');
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => deleteRecord(rec.recordId));

    row.append(checkBtn, delBtn);
    listEl.appendChild(row);
  }
}

async function load() {
  const res = await bridge.listRecords('priorities');
  records = res.records || [];
  render();
}

async function addItem() {
  const title = inputEl.value.trim();
  if (!title) return;
  inputEl.value = '';
  const res = await bridge.upsertRecord('priorities', {
    data: { title, done: false, date: today },
  });
  if (res.record) {
    records = [res.record, ...records.filter((r) => r.recordId !== res.record.recordId)];
  }
  render();
}

async function toggleRecord(rec) {
  const nextDone = !Boolean(rec.data?.done);
  const res = await bridge.upsertRecord('priorities', {
    recordId: rec.recordId,
    data: { ...rec.data, done: nextDone },
    expectedVersion: rec.version,
  });
  if (res.record) {
    records = records.map((r) => (r.recordId === rec.recordId ? res.record : r));
  }
  render();
}

async function deleteRecord(recordId) {
  await bridge.deleteRecord('priorities', recordId);
  records = records.filter((r) => r.recordId !== recordId);
  render();
}

addBtn.addEventListener('click', () => { void addItem(); });
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void addItem();
  }
});
for (const btn of document.querySelectorAll('.seg-btn')) {
  btn.addEventListener('click', () => {
    filter = btn.dataset.filter || 'all';
    for (const b of document.querySelectorAll('.seg-btn')) b.classList.toggle('active', b === btn);
    render();
  });
}

bridge.onRecordsDelta('priorities', () => { void load(); });
bridge.ready.then(() => load());
