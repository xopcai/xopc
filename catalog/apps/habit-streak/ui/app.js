import { createBridge } from './bridge.js';

const bridge = createBridge();
const today = new Date().toISOString().slice(0, 10);
let habits = [];
let checkins = [];

const summaryEl = document.getElementById('summary');
const todayBadgeEl = document.getElementById('today-badge');
const listEl = document.getElementById('list');
const nameEl = document.getElementById('habit-name');

function recent7Days() {
  const days = [];
  const base = new Date();
  for (let i = 6; i >= 0; i--) {
    days.push(new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10));
  }
  return days;
}

function computeStreak(habitId, dateSet) {
  let streak = 0;
  const base = new Date();
  for (let i = 0; i < 365; i++) {
    const day = new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10);
    if (dateSet.has(`${habitId}:${day}`)) streak++;
    else if (i > 0) break;
    else break;
  }
  return streak;
}

function render() {
  todayBadgeEl.textContent = today;
  const activeHabits = habits.filter((r) => !r.deletedAtMs);
  const activeCheckins = checkins.filter((r) => !r.deletedAtMs);
  const checkinMap = new Map();
  const dateSet = new Set();
  for (const c of activeCheckins) {
    const key = `${c.data?.habitId}:${c.data?.date}`;
    checkinMap.set(key, c);
    dateSet.add(key);
  }

  const todayDone = activeHabits.filter((h) => dateSet.has(`${h.recordId}:${today}`)).length;
  summaryEl.textContent = activeHabits.length > 0
    ? `今日已完成 ${todayDone} / ${activeHabits.length} 项习惯`
    : '添加 1–3 个每天都能轻松完成的小习惯';

  if (activeHabits.length === 0) {
    listEl.innerHTML = '<div class="empty">还没有微习惯，从上方添加一个开始连续打卡</div>';
    return;
  }

  const days = recent7Days();
  listEl.innerHTML = '';
  for (const h of activeHabits) {
    const checkedToday = dateSet.has(`${h.recordId}:${today}`);
    const streak = computeStreak(h.recordId, dateSet);
    const row = document.createElement('div');
    row.className = `item item-col${checkedToday ? ' checked-card' : ''}`;

    const top = document.createElement('div');
    top.className = 'row';
    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'item-check';
    checkBtn.innerHTML = `<span class="dot">${checkedToday ? '✓' : ''}</span><span class="title"></span>`;
    checkBtn.querySelector('.title').textContent = String(h.data?.name || '');
    checkBtn.addEventListener('click', () => toggleToday(h.recordId, checkinMap.get(`${h.recordId}:${today}`)));

    const right = document.createElement('div');
    right.className = 'seg';
    const streakBadge = document.createElement('span');
    streakBadge.className = 'badge';
    streakBadge.textContent = `连续 ${streak} 天`;
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => removeHabit(h.recordId));
    right.append(streakBadge, delBtn);
    top.append(checkBtn, right);

    const dots = document.createElement('div');
    dots.className = 'dots-row';
    for (const day of days) {
      const dot = document.createElement('span');
      dot.className = `heat-dot${dateSet.has(`${h.recordId}:${day}`) ? ' on' : ''}`;
      dot.title = day;
      dots.appendChild(dot);
    }

    row.append(top, dots);
    listEl.appendChild(row);
  }
}

async function load() {
  const [h, c] = await Promise.all([
    bridge.listRecords('habits'),
    bridge.listRecords('checkins'),
  ]);
  habits = h.records || [];
  checkins = c.records || [];
  render();
}

async function addHabit() {
  const name = nameEl.value.trim();
  if (!name) return;
  nameEl.value = '';
  const res = await bridge.upsertRecord('habits', { data: { name } });
  if (res.record) habits = [res.record, ...habits];
  render();
}

async function toggleToday(habitId, existingCheckin) {
  if (existingCheckin) {
    await bridge.deleteRecord('checkins', existingCheckin.recordId);
    checkins = checkins.filter((c) => c.recordId !== existingCheckin.recordId);
  } else {
    const res = await bridge.upsertRecord('checkins', {
      recordId: `${habitId}_${today}`,
      data: { habitId, date: today },
    });
    if (res.record) checkins = [res.record, ...checkins.filter((c) => c.recordId !== res.record.recordId)];
  }
  render();
}

async function removeHabit(habitId) {
  await bridge.deleteRecord('habits', habitId);
  habits = habits.filter((h) => h.recordId !== habitId);
  render();
}

document.getElementById('add-habit-btn').addEventListener('click', () => { void addHabit(); });
nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void addHabit(); } });
bridge.onRecordsDelta('habits', () => { void load(); });
bridge.onRecordsDelta('checkins', () => { void load(); });
bridge.ready.then(() => load());
