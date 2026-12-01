import { createBridge } from './bridge.js';

const bridge = createBridge();
const WATER_GOAL = 2000;
const today = new Date().toISOString().slice(0, 10);
let waterLogs = [];
let workoutLogs = [];

const waterTotalEl = document.getElementById('water-total');
const workoutTotalEl = document.getElementById('workout-total');
const waterPctEl = document.getElementById('water-pct');
const waterBarEl = document.getElementById('water-bar');
const weekBarsEl = document.getElementById('week-bars');
const logsEl = document.getElementById('logs');
const todayDateEl = document.getElementById('today-date');

function last7Days() {
  const days = [];
  const base = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(base.getTime() - i * 86400000);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function render() {
  todayDateEl.textContent = today;
  const activeWater = waterLogs.filter((r) => !r.deletedAtMs);
  const activeWorkout = workoutLogs.filter((r) => !r.deletedAtMs);

  const todayWater = activeWater
    .filter((r) => r.data?.date === today)
    .reduce((sum, r) => sum + Number(r.data?.ml || 0), 0);
  const todayWorkout = activeWorkout
    .filter((r) => r.data?.date === today)
    .reduce((sum, r) => sum + Number(r.data?.minutes || 0), 0);

  const pct = Math.min(100, Math.round((todayWater / WATER_GOAL) * 100));
  waterTotalEl.textContent = `${todayWater.toLocaleString()} / ${WATER_GOAL.toLocaleString()} ml`;
  workoutTotalEl.textContent = `今日运动 ${todayWorkout} 分钟`;
  waterPctEl.textContent = `${pct}%`;
  waterBarEl.style.width = `${pct}%`;

  const days = last7Days();
  weekBarsEl.innerHTML = '';
  for (const day of days) {
    const sum = activeWater.filter((r) => r.data?.date === day).reduce((s, r) => s + Number(r.data?.ml || 0), 0);
    const h = Math.max(8, Math.min(100, Math.round((sum / WATER_GOAL) * 100)));
    const col = document.createElement('div');
    col.className = 'week-col';
    col.innerHTML = `<div class="week-bar-wrap"><div class="week-bar" style="height:${h}%"></div></div><span class="week-lbl">${day.slice(5)}</span>`;
    weekBarsEl.appendChild(col);
  }

  const combined = [
    ...activeWater.filter((r) => r.data?.date === today).map((r) => ({ kind: 'water', rec: r, label: `饮水 +${r.data?.ml} ml` })),
    ...activeWorkout.filter((r) => r.data?.date === today).map((r) => ({ kind: 'workout', rec: r, label: `运动 +${r.data?.minutes} 分钟` })),
  ].sort((a, b) => (b.rec.updatedAtMs || 0) - (a.rec.updatedAtMs || 0));

  if (combined.length === 0) {
    logsEl.innerHTML = '<div class="empty">今天还没有打卡记录，点击上方按钮记一笔</div>';
    return;
  }
  logsEl.innerHTML = '';
  for (const entry of combined) {
    const row = document.createElement('div');
    row.className = 'item';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = entry.label;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del-btn';
    del.textContent = '×';
    del.addEventListener('click', () => removeLog(entry.kind, entry.rec.recordId));
    row.append(title, del);
    logsEl.appendChild(row);
  }
}

async function load() {
  const [w, ex] = await Promise.all([
    bridge.listRecords('hydration_logs'),
    bridge.listRecords('workout_logs'),
  ]);
  waterLogs = w.records || [];
  workoutLogs = ex.records || [];
  render();
}

async function addWater(ml) {
  const res = await bridge.upsertRecord('hydration_logs', { data: { ml, date: today } });
  if (res.record) waterLogs = [res.record, ...waterLogs];
  render();
}

async function addWorkout(minutes) {
  const res = await bridge.upsertRecord('workout_logs', { data: { minutes, kind: '运动', date: today } });
  if (res.record) workoutLogs = [res.record, ...workoutLogs];
  render();
}

async function removeLog(kind, recordId) {
  const col = kind === 'water' ? 'hydration_logs' : 'workout_logs';
  await bridge.deleteRecord(col, recordId);
  if (kind === 'water') waterLogs = waterLogs.filter((r) => r.recordId !== recordId);
  else workoutLogs = workoutLogs.filter((r) => r.recordId !== recordId);
  render();
}

document.getElementById('add-water-250').addEventListener('click', () => { void addWater(250); });
document.getElementById('add-water-500').addEventListener('click', () => { void addWater(500); });
document.getElementById('add-workout-15').addEventListener('click', () => { void addWorkout(15); });
document.getElementById('add-workout-30').addEventListener('click', () => { void addWorkout(30); });

bridge.onRecordsDelta('hydration_logs', () => { void load(); });
bridge.onRecordsDelta('workout_logs', () => { void load(); });
bridge.ready.then(() => load());
