import { createBridge } from './bridge.js';

const bridge = createBridge();
const STATUS_LABELS = { todo: '待读', reading: '在读', done: '已读' };
const NEXT_STATUS = { todo: 'reading', reading: 'done', done: 'todo' };
let items = [];
let filter = 'all';

const statsEl = document.getElementById('stats');
const listEl = document.getElementById('list');
const titleEl = document.getElementById('title-input');
const tagEl = document.getElementById('tag-input');
const noteEl = document.getElementById('note-input');

function render() {
  const active = items.filter((r) => !r.deletedAtMs);
  const done = active.filter((r) => r.data?.status === 'done').length;
  statsEl.textContent = `共 ${active.length} 篇 · 已读 ${done} 篇`;
  const visible = active.filter((r) => filter === 'all' || (r.data?.status || 'todo') === filter);
  if (visible.length === 0) {
    listEl.innerHTML = '<div class="empty">当前分类还没有阅读条目</div>';
    return;
  }
  listEl.innerHTML = '';
  for (const rec of visible) {
    const status = rec.data?.status || 'todo';
    const row = document.createElement('div');
    row.className = 'item item-col';
    const top = document.createElement('div');
    top.className = 'row';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = String(rec.data?.title || '');
    const actions = document.createElement('div');
    actions.className = 'seg';
    const cycleBtn = document.createElement('button');
    cycleBtn.type = 'button';
    cycleBtn.className = 'seg-btn active';
    cycleBtn.textContent = STATUS_LABELS[status] || '待读';
    cycleBtn.addEventListener('click', () => cycleStatus(rec));
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => removeItem(rec.recordId));
    actions.append(cycleBtn, delBtn);
    top.append(title, actions);
    row.appendChild(top);
    if (rec.data?.tag || rec.data?.note) {
      const sub = document.createElement('p');
      sub.className = 'muted';
      sub.textContent = [rec.data?.tag ? `#${rec.data.tag}` : '', rec.data?.note || ''].filter(Boolean).join(' · ');
      row.appendChild(sub);
    }
    listEl.appendChild(row);
  }
}

async function load() {
  const res = await bridge.listRecords('articles');
  items = res.records || [];
  render();
}

async function addArticle() {
  const title = titleEl.value.trim();
  if (!title) return;
  const tag = tagEl.value.trim();
  const note = noteEl.value.trim();
  titleEl.value = '';
  tagEl.value = '';
  noteEl.value = '';
  const res = await bridge.upsertRecord('articles', {
    data: { title, status: 'todo', ...(tag ? { tag } : {}), ...(note ? { note } : {}) },
  });
  if (res.record) items = [res.record, ...items];
  render();
}

async function cycleStatus(rec) {
  const cur = rec.data?.status || 'todo';
  const next = NEXT_STATUS[cur] || 'todo';
  const res = await bridge.upsertRecord('articles', {
    recordId: rec.recordId,
    data: { ...rec.data, status: next },
    expectedVersion: rec.version,
  });
  if (res.record) items = items.map((r) => (r.recordId === rec.recordId ? res.record : r));
  render();
}

async function removeItem(recordId) {
  await bridge.deleteRecord('articles', recordId);
  items = items.filter((r) => r.recordId !== recordId);
  render();
}

document.getElementById('add-article-btn').addEventListener('click', () => { void addArticle(); });
titleEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void addArticle(); } });
for (const btn of document.querySelectorAll('.seg-btn')) {
  btn.addEventListener('click', () => {
    filter = btn.dataset.filter || 'all';
    for (const b of document.querySelectorAll('.seg-btn')) b.classList.toggle('active', b === btn);
    render();
  });
}

bridge.onRecordsDelta('articles', () => { void load(); });
bridge.ready.then(() => load());
