/* Dragonyoddha — Personal Life Management System
 * Data model: collections of records keyed by id; every record carries _u (updated ms) and _d (deleted flag),
 * so two devices can be merged record-by-record (latest edit wins, nothing is silently lost).
 * Sync: a JSON file in YOUR PRIVATE GitHub repo, read/written with a fine-grained token (the "passkey").
 */
(() => {
'use strict';

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dstr(new Date());
const pdate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = pdate(s); d.setDate(d.getDate() + n); return dstr(d); };
const mondayOf = s => { const d = pdate(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return dstr(d); };
const fmtDate = s => pdate(s).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;
const round1 = n => Math.round(n * 10) / 10;
const pct = (a, b) => b ? Math.round(100 * a / b) : 0;

const ICONS = {
  goals: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  strategy: '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h6a4 4 0 0 0 0-8h-4a4 4 0 0 1 0-8h6"/>',
  constraints: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16h.01"/>',
  organizer: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
  tracker: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4h6v3H9zM9 14l2 2 4-4"/>',
  analytics: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
  time: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  fit: '<path d="M6 8v8M3 10v4M18 8v8M21 10v4M6 12h12"/>',
  ese: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5M9 8h6"/>',
  review: '<path d="M20 11a8 8 0 0 0-14-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>'
};
const ico = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;

/* ---------- state ---------- */
const COLS = ['goals', 'milestones', 'constraints', 'activities', 'routines', 'tasks', 'logs', 'reviews', 'sessions', 'subjects', 'chapters', 'exercises', 'fitlogs'];
const LS = { state: 'dy.state', cfg: 'dy.cfg', mode: 'dy.mode' };
const DATA_PATH = 'dragonyoddha-data.json';
const blank = () => Object.fromEntries([['v', 1], ...COLS.map(c => [c, {}])]);

let S = { ...blank(), ...(load(LS.state) || {}) };   // older saved data may lack newer collections
for (const c of COLS) S[c] = S[c] || {};
let cfg = load(LS.cfg);             // {repo, token}
let mode = localStorage.getItem(LS.mode) || '';   // 'cloud' | 'local' | ''
let sha = null, pushing = false, pushAgain = false, dirty = !!localStorage.getItem('dy.dirty');
let sync = { s: 'local', msg: '' };  // s: local|ok|busy|err|offline

function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function persist() { localStorage.setItem(LS.state, JSON.stringify(S)); }

const list = c => Object.values(S[c]).filter(r => !r._d);
function put(c, rec) { rec.id = rec.id || uid(); S[c][rec.id] = { ...(S[c][rec.id] || {}), ...rec, _u: Date.now(), _d: 0 }; commit(); return S[c][rec.id]; }
function del(c, id) { S[c][id] = { id, _d: 1, _u: Date.now() }; commit(); }
function commit() { persist(); if (mode === 'cloud') { dirty = true; localStorage.setItem('dy.dirty', '1'); schedulePush(); } }

function merge(a, b) {      // per-record latest-wins
  const out = blank();
  for (const c of COLS) {
    const ids = new Set([...Object.keys(a[c] || {}), ...Object.keys(b[c] || {})]);
    for (const id of ids) {
      const x = a[c]?.[id], y = b[c]?.[id];
      out[c][id] = !x ? y : !y ? x : (x._u > y._u ? x : y);
    }
  }
  return out;
}

/* ---------- GitHub sync ---------- */
const b64e = s => btoa(unescape(encodeURIComponent(s)));
const b64d = s => decodeURIComponent(escape(atob(s.replace(/\s/g, ''))));
const api = () => `https://api.github.com/repos/${cfg.repo}/contents/${DATA_PATH}`;
const hdr = () => ({ Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });

function setSync(s, msg = '') { sync = { s, msg }; const p = $('#syncpill'); if (p) paintPill(p); }
function paintPill(p) {
  const m = { local: ['Local only', ''], ok: ['Synced', 'ok'], busy: ['Syncing…', 'busy'], err: ['Sync error', 'err'], offline: ['Offline', 'err'] }[sync.s];
  p.textContent = m[0]; p.className = 'pill ' + m[1]; p.title = sync.msg;
}

async function gh(url, opt = {}) {
  let r;
  try { r = await fetch(url, { cache: 'no-store', ...opt, headers: { ...hdr(), ...(opt.headers || {}) } }); }
  catch { const e = new Error('Network unreachable'); e.net = true; throw e; }
  return r;
}
async function errText(r) { try { return (await r.json()).message; } catch { return r.statusText; } }

async function pull() {            // fetch remote, merge into local
  const r = await gh(api());
  if (r.status === 404) { sha = null; return false; }
  if (r.status === 401 || r.status === 403) throw new Error('Token rejected: ' + await errText(r));
  if (!r.ok) throw new Error('GitHub: ' + await errText(r));
  const j = await r.json();
  sha = j.sha;
  const remote = JSON.parse(b64d(j.content));
  const merged = merge(S, remote);
  const changed = JSON.stringify(merged) !== JSON.stringify(S);
  S = merged; persist();
  if (JSON.stringify(merged) !== JSON.stringify(remote)) { dirty = true; localStorage.setItem('dy.dirty', '1'); }
  return changed;
}

async function pushNow() {
  for (let i = 0; i < 4; i++) {
    const body = { message: 'Update ' + new Date().toISOString(), content: b64e(JSON.stringify(S)) };
    if (sha) body.sha = sha;
    const r = await gh(api(), { method: 'PUT', body: JSON.stringify(body) });
    if (r.ok) { sha = (await r.json()).content.sha; return; }
    if (r.status === 409 || r.status === 422) { await pull(); continue; }   // someone else wrote first → merge & retry
    throw new Error('GitHub: ' + await errText(r));
  }
  throw new Error('Could not resolve sync conflict');
}

let pushTimer;
function schedulePush() { clearTimeout(pushTimer); setSync('busy'); pushTimer = setTimeout(runPush, 1200); }
async function runPush() {
  if (mode !== 'cloud') return;
  if (pushing) { pushAgain = true; return; }
  pushing = true; setSync('busy');
  try {
    if (dirty) { await pushNow(); }
    dirty = false; localStorage.removeItem('dy.dirty'); setSync('ok', 'Saved ' + new Date().toLocaleTimeString());
  } catch (e) { setSync(e.net ? 'offline' : 'err', e.message); }
  pushing = false;
  if (pushAgain) { pushAgain = false; schedulePush(); }
}
async function syncNow(quiet) {
  if (mode !== 'cloud') return;
  setSync('busy');
  try {
    const changed = await pull();
    if (dirty) await pushNow();
    dirty = false; localStorage.removeItem('dy.dirty');
    setSync('ok', 'Synced ' + new Date().toLocaleTimeString());
    if (changed) render();
    if (!quiet) toast('Synced');
  } catch (e) { setSync(e.net ? 'offline' : 'err', e.message); if (!quiet) toast(e.message); }
}

/* ---------- domain logic ---------- */
const DAY_TYPES = [['standard', 'Standard'], ['minimum', 'Minimum'], ['stretch', 'Stretch'], ['recovery', 'Recovery']];
const TYPE_COLOR = { standard: 'blue', minimum: 'amber', stretch: 'green', recovery: 'violet' };
const acts = () => list('activities').sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a._u - b._u);
const getLog = d => S.logs[d] && !S.logs[d]._d ? S.logs[d] : { id: d, date: d, type: 'standard', vals: {}, rt: {}, note: '' };
const saveLog = l => put('logs', { ...l, id: l.date });
const level = (a, v) => v == null ? null : v >= a.stretch ? 3 : v >= a.std ? 2 : v >= a.min ? 1 : 0;
const LV = ['Below min', 'Minimum ✓', 'Standard ✓', 'Stretch ✓'];
const LVC = ['red', 'amber', 'blue', 'green'];

function dayStats(date) {
  const log = getLog(date), A = acts();
  const per = A.map(a => ({ a, v: num(log.vals[a.id]), l: level(a, num(log.vals[a.id])) }));
  const rec = log.type === 'recovery';
  const lv = per.map(p => p.l ?? 0);
  return {
    log, per, rec,
    allMin: !rec && A.length > 0 && lv.every(x => x >= 1),
    score: A.length ? lv.reduce((s, x) => s + x, 0) / (3 * A.length) : 0,
    logged: !!S.logs[date] && !S.logs[date]._d && (per.some(p => p.v != null) || rec)
  };
}

function rangeStats(from, to) {
  const A = acts(); let days = [], d = from;
  const firstLog = Object.values(S.logs).filter(l => !l._d).map(l => l.date).sort()[0];
  if (firstLog && firstLog > from) d = firstLog;
  for (; d <= to; d = addDays(d, 1)) days.push({ date: d, ...dayStats(d) });
  const live = days.filter(x => !x.rec);
  let cells = 0, mins = 0, stds = 0;
  const perAct = A.map(a => {
    let tot = 0, m = 0, s = 0, st = 0;
    live.forEach(x => { const v = num(x.log.vals[a.id]) ?? 0; tot += v; const l = level(a, v); if (l >= 1) m++; if (l >= 2) s++; if (l >= 3) st++; });
    cells += live.length; mins += m; stds += s;
    const all = days.reduce((t, x) => t + (num(x.log.vals[a.id]) ?? 0), 0);
    return { a, total: all, avg: days.length ? all / days.length : 0, m, s, st, n: live.length };
  });
  return {
    days, perAct, nDays: days.length,
    minPct: pct(mins, cells), stdPct: pct(stds, cells),
    consistent: live.filter(x => x.allMin).length, liveN: live.length,
    recovery: days.length - live.length
  };
}
function streak() {
  let n = 0, d = today();
  const s0 = dayStats(d); if (!s0.allMin && !s0.rec) d = addDays(d, -1);   // today not done yet shouldn't break streak
  for (let i = 0; i < 1000; i++, d = addDays(d, -1)) { const s = dayStats(d); if (s.rec) continue; if (s.allMin) n++; else break; }
  return n;
}

/* ---------- UI plumbing ---------- */
let view = 'home', vstate = { date: today(), range: 30, rkind: 'weekly' };
const root = $('#app');
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2400); }
const go = v => { location.hash = '#/' + v; };
window.addEventListener('hashchange', () => { view = location.hash.replace('#/', '') || 'home'; render(); window.scrollTo(0, 0); });

const SECTIONS = {
  goals: ['Vision & Goals', 'Long-term ambitions'],
  strategy: ['Action Strategy', 'Roadmaps and milestones'],
  constraints: ['Constraints', 'Current limitations'],
  organizer: ['Daily Organizer', 'Routines and priorities'],
  tracker: ['Activity Tracker', 'Daily actual performance'],
  time: ['Time Log', 'Sleep, study and sport sessions'],
  ese: ['ESE Corner', 'Civil engineering revision & PYQs'],
  fit: ['Fitness', 'Targets, workout log & analytics'],
  analytics: ['Analytics', 'Progress and trends'],
  review: ['Weekly & Monthly Review', 'Evaluate, learn and adjust your strategy.']
};

function shell(inner, title) {
  const back = title ? `<div class="topbar"><button class="back" data-a="home">← Home</button><h2>${esc(title)}</h2></div>` : '';
  return `<div class="wrap">
    <div class="banner"><h1>DRAGONYODDHA</h1><p>Personal Life Management System</p>
      <div class="tools"><button class="pill" id="syncpill" data-a="syncnow"></button><button class="iconbtn" data-a="settings" aria-label="Settings">${ico('gear')}</button></div></div>
    <div style="height:14px"></div>${back}${inner}</div>`;
}

function render() {
  if (!mode) return renderLock();
  const fn = { home: vHome, goals: vGoals, strategy: vStrategy, constraints: vConstraints, organizer: vOrganizer, tracker: vTracker, time: vTime, ese: vEse, fit: vFit, analytics: vAnalytics, review: vReview }[view] || vHome;
  const y = window.scrollY;
  root.innerHTML = shell(fn(), view === 'home' ? '' : (SECTIONS[view] || [''])[0]);
  paintPill($('#syncpill'));
  window.scrollTo(0, y);
}

/* ---------- views ---------- */
function vHome() {
  const t = today(), ds = dayStats(t), st = streak(), A = acts();
  const done = ds.per.filter(p => (p.l ?? 0) >= 1).length;
  const tile = k => `<button class="tile" data-a="go" data-v="${k}">${ico(k)}<b>${SECTIONS[k][0]}</b><span>${SECTIONS[k][1]}</span></button>`;
  return `<div class="card snap"><div><b>Today</b> <span class="mute">· ${fmtDate(t)}</span><br>
      <span class="tag ${TYPE_COLOR[ds.log.type]}">${ds.log.type} day</span>
      <span class="mute">${A.length ? `${done}/${A.length} minimums met` : 'No activities yet'}</span></div>
      <div class="mute">🔥 ${st}-day streak</div></div>
    <div class="grid">${['goals', 'strategy', 'constraints', 'organizer', 'tracker', 'time', 'ese', 'fit', 'analytics'].map(tile).join('').replace(/class="tile"(?![\s\S]*class="tile")/, 'class="tile span2"')}
      <button class="tile wide" data-a="go" data-v="review">${ico('review')}<b>${SECTIONS.review[0]}</b><span>${SECTIONS.review[1]}</span></button></div>`;
}

/* Goals */
const HORIZONS = [['1y', 'This year'], ['3y', '3 years'], ['5y', '5 years'], ['life', 'Lifetime']];
const GSTAT = [['active', 'Active'], ['paused', 'Paused'], ['done', 'Achieved']];
function vGoals() {
  const gs = list('goals');
  const body = HORIZONS.map(([h, hl]) => {
    const g = gs.filter(x => x.horizon === h).sort((a, b) => a._u - b._u);
    if (!g.length) return '';
    return `<div class="sec">${hl}</div>` + g.map(goalCard).join('');
  }).join('');
  return `<div class="row sp" style="margin-bottom:8px"><span class="mute">What do you ultimately want?</span><button class="btn" data-a="goal-new">+ Add goal</button></div>
    ${gs.length ? body : '<div class="empty">No goals yet. Start with one big ambition and why it matters.</div>'}`;
}
function goalCard(g) {
  const ms = list('milestones').filter(m => m.goalId === g.id);
  const d = ms.filter(m => m.done).length;
  return `<div class="card"><div class="row sp"><h3 class="grow">${esc(g.title)}</h3>
    <span class="tag ${g.status === 'done' ? 'green' : g.status === 'paused' ? 'amber' : 'blue'}">${GSTAT.find(s => s[0] === g.status)?.[1] || 'Active'}</span></div>
    ${g.area ? `<span class="tag">${esc(g.area)}</span>` : ''}
    ${g.why ? `<p class="mute" style="margin:6px 0">${esc(g.why)}</p>` : ''}
    ${ms.length ? `<div class="mute">${d}/${ms.length} milestones</div><div class="bar"><i style="width:${pct(d, ms.length)}%"></i></div>` : ''}
    <div class="row" style="margin-top:8px"><button class="btn ghost sm" data-a="goal-edit" data-id="${g.id}">Edit</button>
    <button class="btn ghost sm" data-a="del" data-c="goals" data-id="${g.id}">Delete</button></div></div>`;
}

/* Strategy */
function vStrategy() {
  const gs = list('goals').filter(g => g.status !== 'done');
  if (!list('goals').length) return '<div class="empty">Add a goal first (Vision & Goals), then break it into milestones here.</div>';
  const loose = list('milestones').filter(m => !list('goals').some(g => g.id === m.goalId));
  const block = (title, id, ms) => `<div class="card"><div class="row sp"><h3 class="grow">${esc(title)}</h3>
      ${id ? `<button class="btn ghost sm" data-a="ms-new" data-goal="${id}">+ Milestone</button>` : ''}</div>
      ${ms.length ? ms.sort((a, b) => (a.due || '9') < (b.due || '9') ? -1 : 1).map(m => `<div class="chk ${m.done ? 'done' : ''}">
        <input type="checkbox" data-c="ms-done" data-id="${m.id}" ${m.done ? 'checked' : ''}>
        <div class="t">${esc(m.title)}${m.due ? ` <span class="tag ${!m.done && m.due < today() ? 'red' : ''}">${m.due}</span>` : ''}${m.notes ? `<div class="mute">${esc(m.notes)}</div>` : ''}</div>
        <button class="x" data-a="ms-edit" data-id="${m.id}" title="Edit">✎</button><button class="x" data-a="del" data-c="milestones" data-id="${m.id}" title="Delete">✕</button></div>`).join('')
      : '<div class="mute">No milestones yet.</div>'}</div>`;
  return gs.map(g => block(g.title, g.id, list('milestones').filter(m => m.goalId === g.id))).join('')
    + (loose.length ? block('Unassigned', null, loose) : '');
}

/* Constraints */
const CTYPES = ['Time', 'Health', 'Money', 'Environment', 'Skills', 'Other'];
function vConstraints() {
  const cs = list('constraints');
  const body = CTYPES.map(t => {
    const c = cs.filter(x => x.type === t); if (!c.length) return '';
    return `<div class="sec">${t}</div>` + c.map(x => `<div class="card"><div class="row sp"><h3 class="grow">${esc(x.title)}</h3>
      <span class="tag ${x.temp === 'temporary' ? 'amber' : ''}">${x.temp === 'temporary' ? 'Temporary' : 'Ongoing'}</span></div>
      ${x.detail ? `<p class="mute" style="margin:6px 0">${esc(x.detail)}</p>` : ''}
      ${x.plan ? `<div><b style="font-size:.85rem">Working around it:</b> <span class="mute">${esc(x.plan)}</span></div>` : ''}
      <div class="row" style="margin-top:8px"><button class="btn ghost sm" data-a="con-edit" data-id="${x.id}">Edit</button>
      <button class="btn ghost sm" data-a="del" data-c="constraints" data-id="${x.id}">Delete</button></div></div>`).join('');
  }).join('');
  return `<div class="row sp" style="margin-bottom:8px"><span class="mute">Be honest about the limits you plan within.</span><button class="btn" data-a="con-new">+ Add</button></div>
    ${cs.length ? body : '<div class="empty">No constraints recorded.</div>'}`;
}

/* shared date picker + day type */
function dateBar() {
  const d = vstate.date;
  return `<div class="row" style="margin-bottom:12px"><button class="btn ghost sm" data-a="day" data-n="-1">‹</button>
    <input type="date" class="inline" value="${d}" data-c="date" style="width:auto">
    <button class="btn ghost sm" data-a="day" data-n="1">›</button>
    ${d !== today() ? '<button class="btn ghost sm" data-a="day" data-n="0">Today</button>' : ''}</div>`;
}
function typeBar(log) {
  return `<div class="card"><div class="mute" style="margin-bottom:6px">What kind of day is it?</div><div class="seg">${
    DAY_TYPES.map(([k, l]) => `<button class="${log.type === k ? 'on' : ''}" data-a="dtype" data-v="${k}">${l}</button>`).join('')}</div>
    <div class="mute" style="margin-top:8px">${{ minimum: 'Busy or travelling — hit the minimums and call it a win.', standard: 'A normal productive day.', stretch: 'Extra time and energy — aim higher.', recovery: 'Rest is the priority. Excluded from your stats.' }[log.type]}</div></div>`;
}
function targetFor(a, type) { return type === 'minimum' ? a.min : type === 'stretch' ? a.stretch : a.std; }

/* Organizer */
function vOrganizer() {
  const d = vstate.date, log = getLog(d), A = acts();
  const tasks = list('tasks').filter(t => t.date === d).sort((a, b) => a._u - b._u);
  const routines = list('routines').sort((a, b) => a._u - b._u);
  return dateBar() + typeBar(log) +
    `<div class="card"><h3>Top priorities</h3>
      ${tasks.map(t => `<div class="chk ${t.done ? 'done' : ''}"><input type="checkbox" data-c="task-done" data-id="${t.id}" ${t.done ? 'checked' : ''}>
        <div class="t">${esc(t.text)}</div><button class="x" data-a="del" data-c="tasks" data-id="${t.id}">✕</button></div>`).join('') || '<div class="mute">Nothing planned yet.</div>'}
      <form class="addrow" data-f="task"><input name="text" placeholder="Add a priority for this day" required autocomplete="off"><button class="btn">Add</button></form></div>
    <div class="card"><div class="row sp"><h3>Routines</h3><button class="link" data-a="routine-edit">Manage</button></div>
      ${routines.map(r => `<div class="chk ${log.rt[r.id] ? 'done' : ''}"><input type="checkbox" data-c="rt" data-id="${r.id}" ${log.rt[r.id] ? 'checked' : ''}><div class="t">${esc(r.text)}</div></div>`).join('')
      || '<div class="mute">Add daily routines (morning stretch, plan the day, shutdown ritual…) via Manage.</div>'}</div>
    <div class="card"><h3>Targets for a ${log.type} day</h3>
      ${log.type === 'recovery' ? '<div class="mute">No targets — rest.</div>' : A.length ? `<table>${A.map(a => `<tr><td>${esc(a.name)}</td><td>${targetFor(a, log.type)} ${esc(a.unit)}</td></tr>`).join('')}</table>
      <button class="btn ghost sm" style="margin-top:10px" data-a="go" data-v="tracker">Log activity →</button>` : '<div class="mute">Set up activities in the Activity Tracker.</div>'}</div>`;
}

/* Tracker */
function vTracker() {
  const d = vstate.date, log = getLog(d), A = acts(), ds = dayStats(d);
  return dateBar() + typeBar(log) +
    `<div class="card">${A.length ? A.map(a => {
      const v = log.vals[a.id] ?? '', l = level(a, num(v));
      return `<div class="act" style="padding:10px 0;border-bottom:1px solid var(--line)"><div><span class="nm">${esc(a.name)}</span>
        ${l != null ? `<span class="tag ${LVC[l]}" style="margin-left:6px">${LV[l]}</span>` : ''}</div>
        <div class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" inputmode="decimal" step="any" min="0" value="${esc(v)}" data-c="val" data-id="${a.id}" placeholder="0"><span class="mute">${esc(a.unit)}</span></div>
        <div class="tg">Min ${a.min} · Std ${a.std} · Stretch ${a.stretch} ${esc(a.unit)}</div></div>`;
    }).join('') : '<div class="empty">No activities yet.</div>'}
      <label class="f" style="margin:14px 0 0">Note<textarea data-c="note" placeholder="How did the day go?">${esc(log.note)}</textarea></label></div>
    ${A.length && !ds.rec ? `<div class="mute" style="margin-bottom:10px">${ds.allMin ? '✅ All minimums met today.' : 'Minimums still open: ' + ds.per.filter(p => (p.l ?? 0) < 1).map(p => esc(p.a.name)).join(', ')}</div>` : ''}
    <div class="row sp"><div class="sec" style="margin:0">Targets</div><button class="btn ghost sm" data-a="act-new">+ Activity</button></div>
    <div class="card scroll"><table><tr><th>Activity</th><th>Min</th><th>Std</th><th>Stretch</th><th></th></tr>
      ${A.map(a => `<tr><td>${esc(a.name)} <span class="mute">(${esc(a.unit)})</span></td><td>${a.min}</td><td>${a.std}</td><td>${a.stretch}</td>
        <td><button class="x" data-a="act-edit" data-id="${a.id}">✎</button><button class="x" data-a="del" data-c="activities" data-id="${a.id}">✕</button></td></tr>`).join('')}</table>
      ${A.length ? '' : '<button class="btn" data-a="seed">Load sample targets</button>'}</div>`;
}

/* Time log: sleep / study / sport sessions (several per day allowed; a session belongs to the day it ENDS,
   so last night's sleep counts for the morning you woke up) */
const KINDS = { sleep: ['😴', 'Sleep', 'violet'], study: ['📖', 'Study', 'blue'], sport: ['🏸', 'Sport', 'green'], other: ['⏱️', 'Other', 'amber'] };
const dtStr = d => `${dstr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const nowDt = () => dtStr(new Date());
const durMin = x => x.end ? Math.max(0, Math.round((new Date(x.end) - new Date(x.start)) / 60000)) : 0;
const dayOf = x => (x.end || x.start).slice(0, 10);
const hm = m => `${Math.floor(m / 60)}h ${pad(Math.round(m % 60))}m`;
const clock = m => { m = ((Math.round(m) % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
const tod = s => +s.slice(11, 13) * 60 + +s.slice(14, 16);
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const sdev = a => a.length > 1 ? Math.sqrt(mean(a.map(x => (x - mean(a)) ** 2))) : null;
const sessOn = d => list('sessions').filter(x => dayOf(x) === d).sort((a, b) => a.start < b.start ? -1 : 1);
function timeDay(d) {
  const L = sessOn(d).filter(x => x.end), sum = k => L.filter(x => x.kind === k).reduce((t, x) => t + durMin(x), 0);
  const main = L.filter(x => x.kind === 'sleep').sort((a, b) => durMin(b) - durMin(a))[0];   // longest sleep = main sleep, rest = naps
  return { date: d, main, sleep: sum('sleep'), study: sum('study'), sport: sum('sport'), nSport: L.filter(x => x.kind === 'sport').length };
}
function sessRow(x) {
  const [ic, nm, c] = KINDS[x.kind] || KINDS.other, t = s => s.slice(11, 16);
  const span = x.start.slice(0, 10) === dayOf(x) ? '' : ` <span class="mute">(from ${x.start.slice(5, 10)})</span>`;
  return `<div class="chk"><div class="t"><span class="tag ${c}">${ic} ${nm}</span>${x.label ? ' ' + esc(x.label) : ''}<br>
    <b>${t(x.start)}</b> → <b>${x.end ? t(x.end) : '…'}</b>${span} <span class="mute">${x.end ? hm(durMin(x)) : 'no end time — tap ✎ to fix'}</span></div>
    <div class="row" style="gap:6px;flex:none"><button class="btn ghost sm" data-a="sess-edit" data-id="${x.id}">Edit</button><button class="btn danger sm" data-a="del" data-c="sessions" data-id="${x.id}">Delete</button></div></div>`;
}
function vTime() {
  const d = vstate.date, n = vstate.trange || 7, t = today();
  const day = sessOn(d), td = timeDay(d);
  const days = Array.from({ length: n }, (_, i) => timeDay(addDays(t, -i)));
  const mains = days.filter(x => x.main);
  const bed = mains.map(x => { const m = tod(x.main.start); return m < 720 ? m + 1440 : m; }), wake = mains.map(x => tod(x.main.end));
  const sb = sdev(bed), reg = sb == null ? '–' : sb <= 30 ? 'Very regular' : sb <= 60 ? 'Fairly regular' : 'Irregular';
  const sleepDays = days.filter(x => x.sleep > 0);
  return `${dateBar()}
    <div class="card"><div class="mute" style="margin-bottom:8px">Add what you did on ${d === t ? 'today' : fmtDate(d)} (enter times after the fact):</div>
      <div class="row">${['sleep', 'study', 'sport', 'other'].map(k => `<button class="btn ghost" data-a="sess-add" data-k="${k}">+ ${KINDS[k][0]} ${KINDS[k][1]}</button>`).join('')}</div></div>
    <div class="stats"><div class="stat"><small>Sleep</small><b>${hm(td.sleep)}</b></div><div class="stat"><small>Study</small><b>${hm(td.study)}</b></div>
      <div class="stat"><small>Sport</small><b>${hm(td.sport)}</b></div><div class="stat"><small>Bed → wake</small><b style="font-size:1.2rem">${td.main ? td.main.start.slice(11, 16) + ' → ' + td.main.end.slice(11, 16) : '–'}</b></div></div>
    <div class="card"><h3>Sessions ending ${d === t ? 'today' : fmtDate(d)}</h3>${day.map(sessRow).join('') || '<div class="mute">Nothing logged for this day.</div>'}</div>
    <div class="seg" style="margin:16px 0 10px">${[7, 14, 30].map(r => `<button class="${n === r ? 'on' : ''}" data-a="trange" data-v="${r}">Last ${r} days</button>`).join('')}</div>
    <div class="stats"><div class="stat"><small>Avg bedtime</small><b>${bed.length ? clock(mean(bed)) : '–'}</b></div><div class="stat"><small>Avg wake-up</small><b>${wake.length ? clock(mean(wake)) : '–'}</b></div>
      <div class="stat"><small>Avg sleep / day</small><b>${sleepDays.length ? hm(mean(sleepDays.map(x => x.sleep))) : '–'}</b></div>
      <div class="stat"><small>Bedtime regularity</small><b style="font-size:1.2rem">${reg}</b>${sb != null ? `<small>± ${Math.round(sb)} min</small>` : ''}</div>
      <div class="stat"><small>Study / day</small><b>${hm(mean(days.map(x => x.study)))}</b></div><div class="stat"><small>Sport sessions</small><b>${days.reduce((s, x) => s + x.nSport, 0)}</b></div></div>
    <div class="card scroll"><table><tr><th>Day</th><th>Bed</th><th>Wake</th><th>Sleep</th><th>Study</th><th>Sport</th></tr>
      ${days.map(x => `<tr><td>${x.date.slice(5)}</td><td>${x.main ? x.main.start.slice(11, 16) : '–'}</td><td>${x.main ? x.main.end.slice(11, 16) : '–'}</td>
        <td>${x.sleep ? hm(x.sleep) : '–'}</td><td>${x.study ? hm(x.study) : '–'}</td><td>${x.sport ? hm(x.sport) : '–'}</td></tr>`).join('')}</table>
      <div class="mute" style="margin-top:8px">Longest sleep of the day counts as night sleep for bedtime/wake stats; shorter ones are naps (still included in total sleep).</div></div>`;
}

/* ESE Corner: subjects → chapters, each chapter has 3 revision dates and any number of PYQ practice dates */
const ESE_SEED = [
  ['Paper I', 'Building Materials'], ['Paper I', 'Strength of Materials'], ['Paper I', 'Structural Analysis'],
  ['Paper I', 'Design of Steel Structures'], ['Paper I', 'Design of Concrete Structures (RCC & PSC)'],
  ['Paper I', 'Construction Practice, Planning & Management'], ['Paper I', 'Engineering Mechanics'],
  ['Paper II', 'Fluid Mechanics & Open Channel Flow'], ['Paper II', 'Hydraulic Machines & Hydropower'], ['Paper II', 'Hydrology'],
  ['Paper II', 'Water Resources & Irrigation Engineering'], ['Paper II', 'Environmental Engineering'],
  ['Paper II', 'Soil Mechanics'], ['Paper II', 'Foundation Engineering'], ['Paper II', 'Surveying'], ['Paper II', 'Engineering Geology'],
  ['Paper II', 'Highway Engineering'], ['Paper II', 'Railways, Airports & Harbours']];
const eSubjects = () => list('subjects').sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a._u - b._u);
const eChapters = sid => list('chapters').filter(c => c.sid === sid).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a._u - b._u);
const shortDate = s => pdate(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });
vstate.eopen = new Set();

function vEse() {
  const tab = vstate.etab || 'rev', subs = eSubjects(), all = list('chapters'), T = all.length;
  const seg = `<div class="seg" style="margin-bottom:12px">${[['rev', 'Revision'], ['pyq', 'PYQ practice']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-a="ese-tab" data-v="${k}">${l}</button>`).join('')}</div>`;
  if (!subs.length) return `${seg}<div class="empty">No subjects yet.<br><br><button class="btn" data-a="ese-seed">Load ESE civil engineering subjects</button>
    <button class="btn ghost" data-a="sub-new">+ Add my own</button></div>`;
  const stats = tab === 'rev'
    ? [1, 2, 3].map(i => `<div class="stat"><small>Revision ${i} done</small><b class="${i === 1 ? 'g' : ''}">${all.filter(c => c['r' + i]).length}/${T}</b></div>`).join('') + `<div class="stat"><small>Chapters</small><b>${T}</b></div>`
    : `<div class="stat"><small>Chapters practised</small><b class="g">${all.filter(c => (c.pyq || []).length).length}/${T}</b></div>
       <div class="stat"><small>Practice sessions</small><b>${all.reduce((s, c) => s + (c.pyq || []).length, 0)}</b></div>
       <div class="stat"><small>Last practice</small><b style="font-size:1.2rem">${all.flatMap(c => c.pyq || []).sort().pop() ? shortDate(all.flatMap(c => c.pyq || []).sort().pop()) : '–'}</b></div><div class="stat"><small>Chapters</small><b>${T}</b></div>`;
  const block = s => {
    const chs = eChapters(s.id);
    const sum = tab === 'rev' ? [1, 2, 3].map(i => `R${i} ${chs.filter(c => c['r' + i]).length}/${chs.length}`).join(' · ')
      : `${chs.filter(c => (c.pyq || []).length).length}/${chs.length} practised`;
    const rows = chs.map(c => `<div class="chrow"><div class="row sp"><b class="grow">${esc(c.name)}</b>
        <button class="btn ghost sm" data-a="ch-edit" data-id="${c.id}">Rename</button><button class="btn danger sm" data-a="del" data-c="chapters" data-id="${c.id}">Delete</button></div>
      ${tab === 'rev'
        ? `<div class="dates">${[1, 2, 3].map(i => `<label>Revision ${i}<input type="date" value="${esc(c['r' + i] || '')}" data-c="ch-date" data-f="r${i}" data-id="${c.id}"></label>`).join('')}</div>`
        : `<div class="row" style="margin-top:6px">${(c.pyq || []).map((d, i) => `<span class="tag blue">${shortDate(d)} <button class="x" style="padding:0 2px" data-a="pyq-del" data-id="${c.id}" data-i="${i}" title="Remove">✕</button></span>`).join('') || '<span class="mute">Not practised yet</span>'}
            <label class="mute" style="margin-left:auto">Add practice date <input type="date" class="inline" value="" data-c="pyq-add" data-id="${c.id}"></label></div>`}</div>`).join('');
    return `<details class="card esub" data-sid="${s.id}" ${vstate.eopen.has(s.id) ? 'open' : ''}><summary><span class="grow"><b>${esc(s.name)}</b>
        ${s.group ? `<span class="tag">${esc(s.group)}</span>` : ''}</span><span class="mute">${sum}</span></summary>
      ${rows || '<div class="mute" style="padding:8px 0">No chapters yet.</div>'}
      <div class="row" style="margin-top:10px"><button class="btn sm" data-a="chs-new" data-sid="${s.id}">+ Add chapters</button>
        <button class="btn ghost sm" data-a="sub-edit" data-id="${s.id}">Edit subject</button><button class="btn danger sm" data-a="sub-del" data-id="${s.id}">Delete subject</button></div></details>`;
  };
  return `${seg}<div class="stats">${stats}</div>${subs.map(block).join('')}
    <button class="btn ghost" data-a="sub-new">+ Add subject</button>`;
}

/* Fitness: targets (min/std/max per day or per week) + daily log + analytics, all in one section */
const exList = () => list('exercises').sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a._u - b._u);
const fitLog = d => S.fitlogs[d] && !S.fitlogs[d]._d ? S.fitlogs[d] : { id: d, date: d, vals: {}, rest: false, note: '' };
const fv = (d, id) => num(fitLog(d).vals[id]) || 0;
const flevel = (x, v) => v >= x.max ? 3 : v >= x.std ? 2 : v >= x.min ? 1 : 0;
const FLV = ['Below min', 'Minimum ✓', 'Standard ✓', 'Maximum ✓'];
const weekSum = (id, d) => { const m = mondayOf(d); let s = 0; for (let i = 0; i < 7; i++) s += fv(addDays(m, i), id); return s; };
const fper = x => x.period === 'week' ? 'week' : 'day';
const FIT_SEED = [['Running', 'days', 'week', 1, 2, 3], ['Push-ups', 'reps', 'day', 5, 10, 20], ['Squats', 'reps', 'day', 10, 25, 40]];

function fitStats(n) {
  const to = today(), exs = exList();
  const first = Object.values(S.fitlogs).filter(l => !l._d).map(l => l.date).sort()[0];
  let start = addDays(to, -(n - 1)); if (first && first > start) start = first;
  const days = []; for (let d = start; d <= to; d = addDays(d, 1)) days.push(d);
  const weeks = []; for (let w = mondayOf(start); w <= to; w = addDays(w, 7)) weeks.push(w);
  const done = weeks.filter(w => addDays(w, 6) < to), wk = done.length ? done : weeks;   // completed weeks (current one only if nothing else)
  const any = d => exs.some(e => fv(d, e.id) > 0);
  const per = exs.map(ex => {
    const isDay = fper(ex) === 'day';
    const vals = isDay ? days.filter(d => !fitLog(d).rest).map(d => fv(d, ex.id)) : wk.map(w => weekSum(ex.id, w));
    const lv = vals.map(v => flevel(ex, v)), c = k => lv.filter(l => l >= k).length;
    return { ex, isDay, n: vals.length, m: c(1), s: c(2), st: c(3), total: days.reduce((t, d) => t + fv(d, ex.id), 0), active: days.filter(d => fv(d, ex.id) > 0).length };
  });
  let streakN = 0, d = to; if (!any(d)) d = addDays(d, -1);
  for (let i = 0; i < 3650; i++, d = addDays(d, -1)) { if (fitLog(d).rest) continue; if (any(d)) streakN++; else break; }
  const sum = (arr, k) => arr.reduce((t, p) => t + p[k], 0), dp = per.filter(p => p.isDay), wp = per.filter(p => !p.isDay);
  return { days, weeks, per, any, streak: streakN, active: days.filter(any).length,
    dailyStd: pct(sum(dp, 's'), sum(dp, 'n')), weeklyStd: pct(sum(wp, 's'), sum(wp, 'n')), hasD: dp.length > 0, hasW: wp.length > 0 };
}

function barChart(items, lines = []) {
  const W = 600, H = 140, n = items.length || 1, bw = W / n, gap = Math.min(3, bw * .25);
  const mx = Math.max(1, ...items.map(i => i.v), ...lines.map(l => l.y)) * 1.1;
  const bars = items.map((it, i) => { const h = Math.max(it.v > 0 ? 3 : 1, it.v / mx * (H - 4));
    return `<rect x="${(i * bw + gap / 2).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(1, bw - gap).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${it.c || '#243550'}"><title>${it.label}: ${round1(it.v)}</title></rect>`; }).join('');
  const ls = lines.map(l => `<line x1="0" x2="${W}" y1="${(H - l.y / mx * (H - 4)).toFixed(1)}" y2="${(H - l.y / mx * (H - 4)).toFixed(1)}" stroke="${l.c}" stroke-dasharray="5 4" stroke-width="1.5"/>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H + 2}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="#e5e7eb"/>${bars}${ls}</svg>
    <div class="legend" style="justify-content:space-between"><span>${items[0]?.label || ''}</span><span>${items.length > 1 ? items[items.length - 1].label : ''}</span></div>`;
}

function vFit() {
  const exs = exList(), d = vstate.date, log = fitLog(d), n = vstate.frange || 90;
  if (!exs.length) return `<div class="empty">Set up the exercises you want to track and your targets.<br><br>
    <button class="btn" data-a="ex-seed">Load examples (Running, Push-ups, Squats)</button> <button class="btn ghost" data-a="ex-new">+ Add my own</button>
    <div class="mute" style="margin-top:10px">Examples can be edited — targets are just starting points.</div></div>`;
  const targets = `<div class="row sp"><div class="sec" style="margin:0">My targets</div><button class="btn ghost sm" data-a="ex-new">+ Exercise</button></div>
    <div class="card scroll"><table><tr><th>Exercise</th><th>Min</th><th>Std</th><th>Max</th><th>Per</th><th></th></tr>
      ${exs.map(x => `<tr><td>${esc(x.name)} <span class="mute">(${esc(x.unit)})</span></td><td>${x.min}</td><td>${x.std}</td><td>${x.max}</td><td>${fper(x)}</td>
        <td style="white-space:nowrap"><button class="btn ghost sm" data-a="ex-edit" data-id="${x.id}">Edit</button> <button class="btn danger sm" data-a="del" data-c="exercises" data-id="${x.id}">Delete</button></td></tr>`).join('')}</table></div>`;
  const logCard = `<div class="sec">Log</div>${dateBar()}<div class="card">
    ${exs.map(x => { const v = log.vals[x.id] ?? '', isD = fper(x) === 'day', ws = isD ? 0 : weekSum(x.id, d);
      const tot = isD ? num(v) : (ws > 0 ? ws : null), l = tot == null ? null : flevel(x, tot);
      return `<div class="act" style="padding:10px 0;border-bottom:1px solid var(--line)"><div><span class="nm">${esc(x.name)}</span>
        ${l != null ? `<span class="tag ${LVC[l]}" style="margin-left:6px">${FLV[l]}</span>` : ''}</div>
        <div class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" inputmode="decimal" step="any" min="0" value="${esc(v)}" data-c="fval" data-id="${x.id}" placeholder="0"><span class="mute">${esc(x.unit)}</span></div>
        <div class="tg">Min ${x.min} · Std ${x.std} · Max ${x.max} ${esc(x.unit)} per ${fper(x)}${isD ? '' : ` · This week so far: <b>${ws}</b> / ${x.std}`}</div></div>`; }).join('')}
    <label class="row" style="margin-top:12px"><input type="checkbox" data-c="frest" ${log.rest ? 'checked' : ''}> <span>Rest day <span class="mute">(daily targets don't count today)</span></span></label>
    <label class="f" style="margin:12px 0 0">Note<textarea data-c="fnote" placeholder="Route, weights, how it felt…">${esc(log.note)}</textarea></label></div>`;

  const st = fitStats(n), cur = exs.find(e => e.id === vstate.fex) || exs[0];
  const seg = `<div class="seg" style="margin:6px 0 12px">${[30, 90, 180, 365].map(r => `<button class="${n === r ? 'on' : ''}" data-a="frange" data-v="${r}">${r} days</button>`).join('')}</div>`;
  const wkItems = st.weeks.map(w => ({ label: w.slice(5), v: st.days.filter(x => x >= w && x <= addDays(w, 6) && st.any(x)).length }));
  const isD = fper(cur) === 'day', byDay = isD && n <= 30, mult = isD && !byDay ? 7 : 1;
  const col = v => v >= cur.std * mult ? '#10b981' : v >= cur.min * mult ? '#f59e0b' : '#e5a3a3';
  const exItems = byDay ? st.days.map(x => { const v = fv(x, cur.id); return { label: x.slice(5), v, c: col(v) }; })
    : st.weeks.map(w => { const v = weekSum(cur.id, w); return { label: w.slice(5), v, c: col(v) }; });
  const ana = `<div class="sec">Analytics</div>${seg}
    <div class="stats"><div class="stat"><small>Active days</small><b class="g">${st.active}/${st.days.length}</b></div>
      <div class="stat"><small>Current streak</small><b>${st.streak} d</b></div>
      <div class="stat"><small>Daily targets met (std)</small><b>${st.hasD ? st.dailyStd + '%' : '–'}</b></div>
      <div class="stat"><small>Weekly targets met (std)</small><b>${st.hasW ? st.weeklyStd + '%' : '–'}</b></div></div>
    <div class="card"><h3>Active days per week</h3><div class="mute">Days with any exercise logged.</div>${barChart(wkItems, [])}</div>
    <div class="card"><div class="seg" style="margin-bottom:10px">${exs.map(x => `<button class="${x.id === cur.id ? 'on' : ''}" data-a="fex" data-id="${x.id}">${esc(x.name)}</button>`).join('')}</div>
      <h3>${esc(cur.name)} — ${byDay ? 'per day' : 'per week'} (${esc(cur.unit)})</h3>
      ${barChart(exItems, [{ y: cur.std * mult, c: '#10b981' }, { y: cur.min * mult, c: '#f59e0b' }])}
      <div class="legend"><span><i style="background:#10b981"></i>Standard ${round1(cur.std * mult)}</span><span><i style="background:#f59e0b"></i>Minimum ${round1(cur.min * mult)}</span></div></div>
    <div class="card scroll"><h3>By exercise</h3><table><tr><th>Exercise</th><th>Total</th><th>Active days</th><th>Min</th><th>Std</th><th>Max</th></tr>
      ${st.per.map(p => `<tr><td>${esc(p.ex.name)}<div class="mute" style="font-size:.72rem">${p.n} ${p.isD ? (p.n === 1 ? 'day' : 'days') : (p.n === 1 ? 'week' : 'weeks')} counted</div></td><td>${round1(p.total)} ${esc(p.ex.unit)}</td><td>${p.active}</td>
        <td>${pct(p.m, p.n)}%</td><td>${pct(p.s, p.n)}%</td><td>${pct(p.st, p.n)}%</td></tr>`).join('')}</table>
      <div class="mute" style="margin-top:8px">Min / Std / Max = share of days (daily targets) or completed weeks (weekly targets) that reached each level. Rest days are skipped.</div></div>`;
  return targets + logCard + ana;
}

/* Analytics */
function vAnalytics() {
  const n = vstate.range, to = today(), from = addDays(to, -(n - 1));
  const st = rangeStats(from, to), wk = rangeStats(mondayOf(to), to), A = acts();
  const first = A[0], fw = first && wk.perAct.find(p => p.a.id === first.id);
  const seg = `<div class="seg" style="margin-bottom:12px">${[7, 30, 90].map(r => `<button class="${n === r ? 'on' : ''}" data-a="range" data-v="${r}">${r} days</button>`).join('')}</div>`;
  if (!A.length) return '<div class="empty">Set up activities in the Activity Tracker to see analytics.</div>';
  return seg + `<div class="stats">
      <div class="stat"><small>Minimum targets achieved</small><b class="g">${st.minPct}%</b></div>
      <div class="stat"><small>Standard target achievement</small><b>${st.stdPct}%</b></div>
      <div class="stat"><small>${first ? esc(first.name) : ''} this week</small><b>${fw ? round1(fw.total) : 0} ${first ? esc(first.unit) : ''}</b></div>
      <div class="stat"><small>Consistent days</small><b>${st.consistent}/${st.liveN}</b></div></div>
    <div class="card"><h3>Daily score</h3><div class="mute">Bar height = average level reached across activities.</div>${chart(st.days)}</div>
    <div class="card scroll"><h3>By activity</h3><table><tr><th>Activity</th><th>Total</th><th>Avg/day</th><th>Min</th><th>Std</th><th>Stretch</th></tr>
      ${st.perAct.map(p => `<tr><td>${esc(p.a.name)}</td><td>${round1(p.total)} ${esc(p.a.unit)}</td><td>${round1(p.avg)}</td>
        <td>${pct(p.m, p.n)}%</td><td>${pct(p.s, p.n)}%</td><td>${pct(p.st, p.n)}%</td></tr>`).join('')}</table></div>
    <div class="mute">🔥 Current streak: ${streak()} days · Recovery days excluded: ${st.recovery}</div>`;
}
function chart(days) {
  const W = 600, H = 150, n = days.length, bw = W / n, gap = Math.min(3, bw * .25);
  const col = x => x.rec ? '#8b5cf6' : x.allMin ? '#10b981' : x.logged ? '#f59e0b' : '#d1d5db';
  const bars = days.map((x, i) => {
    const h = x.rec ? 12 : Math.max(x.logged ? 4 : 2, x.score * (H - 10));
    return `<rect x="${(i * bw + gap / 2).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(1, bw - gap).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${col(x)}"><title>${x.date}: ${x.rec ? 'recovery' : Math.round(x.score * 100) + '%'}</title></rect>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H + 2}" preserveAspectRatio="none" role="img" aria-label="Daily score chart">
      <line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="#e5e7eb"/>${bars}</svg>
    <div class="legend"><span><i style="background:#10b981"></i>All minimums met</span><span><i style="background:#f59e0b"></i>Some missed</span><span><i style="background:#8b5cf6"></i>Recovery</span><span><i style="background:#d1d5db"></i>Not logged</span></div>`;
}

/* Review */
function vReview() {
  const k = vstate.rkind, t = today();
  const start = k === 'weekly' ? mondayOf(vstate.rdate || t) : (vstate.rdate || t).slice(0, 8) + '01';
  const end = k === 'weekly' ? addDays(start, 6) : dstr(new Date(pdate(start).getFullYear(), pdate(start).getMonth() + 1, 0));
  const id = k[0] + ':' + start, ex = S.reviews[id] && !S.reviews[id]._d ? S.reviews[id] : {};
  const st = rangeStats(start, end < t ? end : t);
  const label = k === 'weekly' ? `Week of ${fmtDate(start)}` : pdate(start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const past = list('reviews').sort((a, b) => b.start < a.start ? -1 : 1).filter(r => r.id !== id).slice(0, 8);
  return `<div class="seg" style="margin-bottom:12px">${['weekly', 'monthly'].map(x => `<button class="${k === x ? 'on' : ''}" data-a="rkind" data-v="${x}">${x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div>
    <div class="row" style="margin-bottom:12px"><button class="btn ghost sm" data-a="rnav" data-n="-1">‹</button><b class="grow" style="text-align:center">${label}</b><button class="btn ghost sm" data-a="rnav" data-n="1">›</button></div>
    <div class="stats"><div class="stat"><small>Minimums achieved</small><b class="g">${st.minPct}%</b></div><div class="stat"><small>Standard achieved</small><b>${st.stdPct}%</b></div>
      <div class="stat"><small>Consistent days</small><b>${st.consistent}/${st.liveN}</b></div><div class="stat"><small>Recovery days</small><b>${st.recovery}</b></div></div>
    <form class="card" data-f="review" data-id="${id}" data-kind="${k}" data-start="${start}">
      <label class="f">What went well?<textarea name="wins">${esc(ex.wins)}</textarea></label>
      <label class="f">What got in the way / what did I learn?<textarea name="lessons">${esc(ex.lessons)}</textarea></label>
      <label class="f">What will I change next ${k === 'weekly' ? 'week' : 'month'}?<textarea name="adjust">${esc(ex.adjust)}</textarea></label>
      <label class="f">Overall rating (1–5)<select name="rating"><option value="">–</option>${[1, 2, 3, 4, 5].map(i => `<option ${+ex.rating === i ? 'selected' : ''}>${i}</option>`).join('')}</select></label>
      <button class="btn">Save review</button></form>
    ${past.length ? `<div class="sec">Past reviews</div>${past.map(r => `<div class="card"><div class="row sp"><b>${r.kind === 'weekly' ? 'Week of ' + fmtDate(r.start) : pdate(r.start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b>
      ${r.rating ? `<span class="tag">${r.rating}/5</span>` : ''}</div>${r.adjust ? `<div class="mute">Change: ${esc(r.adjust)}</div>` : ''}</div>`).join('')}` : ''}`;
}

/* ---------- modal forms ---------- */
function openForm(title, fields, init, onSave, extra = '') {
  const m = $('#modal');
  m.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3>${fields.map(f => {
    const v = init[f.k] ?? f.def ?? '';
    const input = f.t === 'textarea' ? `<textarea name="${f.k}" placeholder="${esc(f.ph || '')}">${esc(v)}</textarea>`
      : f.t === 'select' ? `<select name="${f.k}">${f.o.map(([a, b]) => `<option value="${a}" ${a == v ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>`
      : `<input name="${f.k}" type="${f.t || 'text'}" ${f.t === 'number' ? 'step="any" min="0" inputmode="decimal"' : ''} value="${esc(v)}" placeholder="${esc(f.ph || '')}" ${f.req ? 'required' : ''} autocomplete="off">`;
    return `<label class="f">${esc(f.l)}${input}</label>`;
  }).join('')}${extra}<div class="actions"><button type="button" class="btn ghost" data-a="close">Cancel</button><button class="btn">Save</button></div></form>`;
  m.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const o = {}; new FormData(e.target).forEach((v, k) => { o[k] = fields.find(f => f.k === k)?.t === 'number' ? (num(v) ?? 0) : v.trim(); });
    const bad = onSave(o); if (typeof bad === 'string' && bad) return toast(bad);   // string = validation message, keep form open
    m.close(); render();
  };
  if (!m.open) m.showModal();
  m.querySelector('input,textarea')?.focus();
}

const F = {
  goal: [{ k: 'title', l: 'Goal', req: 1, ph: 'e.g. Complete my PhD thesis' }, { k: 'horizon', l: 'Horizon', t: 'select', o: HORIZONS, def: '1y' },
    { k: 'area', l: 'Area of life', ph: 'Research, Health, Finance…' }, { k: 'why', l: 'Why does this matter?', t: 'textarea' }, { k: 'status', l: 'Status', t: 'select', o: GSTAT, def: 'active' }],
  ms: [{ k: 'title', l: 'Milestone', req: 1 }, { k: 'due', l: 'Due date', t: 'date' }, { k: 'notes', l: 'Notes', t: 'textarea' }],
  con: [{ k: 'title', l: 'Constraint', req: 1 }, { k: 'type', l: 'Type', t: 'select', o: CTYPES.map(x => [x, x]), def: 'Time' },
    { k: 'temp', l: 'Duration', t: 'select', o: [['ongoing', 'Ongoing'], ['temporary', 'Temporary']] },
    { k: 'detail', l: 'Details', t: 'textarea' }, { k: 'plan', l: 'How I plan around it', t: 'textarea' }],
  act: [{ k: 'name', l: 'Activity', req: 1, ph: 'Reading' }, { k: 'unit', l: 'Unit', req: 1, ph: 'pages, min, hrs' },
    { k: 'min', l: 'Minimum', t: 'number', req: 1 }, { k: 'std', l: 'Standard', t: 'number', req: 1 }, { k: 'stretch', l: 'Stretch', t: 'number', req: 1 }]
};

// Sessions are entered after the fact: pick the day it ENDED + start/end clock times.
// If the start time is later than the end time, it began the previous day (e.g. sleep 22:30 → 02:30).
F.sess = [{ k: 'kind', l: 'Type', t: 'select', o: Object.entries(KINDS).map(([k, v]) => [k, v[1]]), def: 'study' },
  { k: 'label', l: 'Details (sport name, subject…)', ph: 'Badminton, Thesis writing…' },
  { k: 'date', l: 'Day it ended', t: 'date', req: 1 },
  { k: 'st', l: 'From (time)', t: 'time', req: 1 }, { k: 'et', l: 'To (time)', t: 'time', req: 1 }];
const sessForm = (title, init, id) => openForm(title, F.sess, init, o => {
  if (o.st === o.et) return 'Start and end time are the same';
  const rec = { kind: o.kind, label: o.label, end: o.date + 'T' + o.et, start: (o.st > o.et ? addDays(o.date, -1) : o.date) + 'T' + o.st };
  if (id) rec.id = id; put('sessions', rec);
}, '<div class="mute" style="margin:-4px 0 10px">If “From” is later than “To”, it started the previous day (e.g. sleep 22:30 → 02:30).</div>'
  + (id ? `<button type="button" class="btn danger sm" data-a="sess-del" data-id="${id}" style="margin-bottom:10px">Delete this entry</button>` : ''));
const sessInit = (kind, d) => ({ kind, date: d, st: kind === 'sleep' ? '23:00' : '', et: kind === 'sleep' ? '07:00' : '' });

F.ex = [{ k: 'name', l: 'Exercise', req: 1, ph: 'Push-ups' }, { k: 'unit', l: 'Unit', req: 1, ph: 'reps, min, km, days…' },
  { k: 'period', l: 'Target is counted', t: 'select', o: [['day', 'Per day'], ['week', 'Per week']] },
  { k: 'min', l: 'Minimum', t: 'number', req: 1 }, { k: 'std', l: 'Standard', t: 'number', req: 1 }, { k: 'max', l: 'Maximum', t: 'number', req: 1 }];
F.sub = [{ k: 'name', l: 'Subject', req: 1, ph: 'Strength of Materials' }, { k: 'group', l: 'Paper', t: 'select', o: [['Paper I', 'Paper I'], ['Paper II', 'Paper II'], ['', 'Other']] }];
document.addEventListener('toggle', ev => {      // remember which subjects are expanded across re-renders
  const d = ev.target, id = d.dataset && d.dataset.sid; if (!id) return;
  d.open ? vstate.eopen.add(id) : vstate.eopen.delete(id);
}, true);

const SEED = [['PhD / Research', 'hrs', 1, 4, 6], ['Skill development', 'min', 15, 45, 90], ['Reading', 'pages', 5, 15, 30],
  ['Exercise', 'min', 10, 30, 45], ['Personal projects', 'min', 15, 60, 120], ['Meditation', 'min', 5, 10, 20]];

/* ---------- actions ---------- */
const A = {
  home: () => go('home'),
  go: e => go(e.v),
  close: () => $('#modal').close(),
  del: e => { if (confirm('Delete this?')) { del(e.c, e.id); render(); } },
  'goal-new': () => openForm('New goal', F.goal, {}, o => put('goals', o)),
  'goal-edit': e => openForm('Edit goal', F.goal, S.goals[e.id], o => put('goals', { id: e.id, ...o })),
  'ms-new': e => openForm('New milestone', F.ms, {}, o => put('milestones', { ...o, goalId: e.goal, done: 0 })),
  'ms-edit': e => openForm('Edit milestone', F.ms, S.milestones[e.id], o => put('milestones', { id: e.id, ...o })),
  'con-new': () => openForm('New constraint', F.con, {}, o => put('constraints', o)),
  'con-edit': e => openForm('Edit constraint', F.con, S.constraints[e.id], o => put('constraints', { id: e.id, ...o })),
  'act-new': () => openForm('New activity', F.act, {}, o => put('activities', { ...o, order: acts().length })),
  'act-edit': e => openForm('Edit activity', F.act, S.activities[e.id], o => put('activities', { id: e.id, ...o })),
  trange: e => { vstate.trange = +e.v; render(); },
  'ex-new': () => openForm('New exercise', F.ex, { period: 'day' }, o => put('exercises', { ...o, order: exList().length })),
  'ex-edit': e => openForm('Edit exercise', F.ex, S.exercises[e.id], o => put('exercises', { id: e.id, ...o })),
  'ex-seed': () => { FIT_SEED.forEach(([name, unit, period, min, std, max], i) => put('exercises', { id: 'fit-' + i, name, unit, period, min, std, max, order: i })); render(); toast('Examples loaded — edit them to your targets'); },
  frange: e => { vstate.frange = +e.v; render(); },
  fex: e => { vstate.fex = e.id; render(); },
  'ese-tab': e => { vstate.etab = e.v; render(); },
  'ese-seed': () => { ESE_SEED.forEach(([group, name], i) => put('subjects', { id: 'ese-' + i, name, group, order: i })); vstate.eopen = new Set(); render(); toast('Subjects loaded — add chapters inside each'); },
  'sub-new': () => openForm('New subject', F.sub, { group: 'Paper I' }, o => put('subjects', { ...o, order: eSubjects().length })),
  'sub-edit': e => openForm('Edit subject', F.sub, S.subjects[e.id], o => put('subjects', { id: e.id, ...o })),
  'sub-del': e => { const n = eChapters(e.id).length;
    if (confirm(`Delete this subject${n ? ' and its ' + n + ' chapters' : ''}?`)) { eChapters(e.id).forEach(c => del('chapters', c.id)); del('subjects', e.id); render(); } },
  'chs-new': e => { const base = eChapters(e.sid).length; vstate.eopen.add(e.sid);
    openForm('Add chapters', [{ k: 'names', l: 'Chapter names (one per line)', t: 'textarea', ph: 'Stress & strain\nTorsion\nColumns & struts' }], {}, o => {
      const lines = o.names.split('\n').map(s => s.trim()).filter(Boolean);
      if (!lines.length) return 'Enter at least one chapter name';
      lines.forEach((name, i) => put('chapters', { sid: e.sid, name, order: base + i, pyq: [] })); }); },
  'ch-edit': e => openForm('Rename chapter', [{ k: 'name', l: 'Chapter', req: 1 }], S.chapters[e.id], o => put('chapters', { id: e.id, name: o.name })),
  'pyq-del': e => { const c = S.chapters[e.id]; put('chapters', { id: e.id, pyq: (c.pyq || []).filter((_, i) => i !== +e.i) }); render(); },
  'sess-del': e => { if (confirm('Delete this session?')) { del('sessions', e.id); $('#modal').close(); render(); } },
  'sess-add': e => sessForm('Add ' + KINDS[e.k][1].toLowerCase(), sessInit(e.k, vstate.date)),
  'sess-edit': e => { const x = S.sessions[e.id];
    sessForm('Edit session', { kind: x.kind, label: x.label, date: dayOf(x), st: x.start.slice(11, 16), et: x.end ? x.end.slice(11, 16) : '' }, e.id); },
  seed: () => { SEED.forEach(([name, unit, min, std, stretch], i) => put('activities', { name, unit, min, std, stretch, order: i })); render(); toast('Sample targets loaded — edit them to fit you'); },
  day: e => { vstate.date = +e.n === 0 ? today() : addDays(vstate.date, +e.n); render(); },
  dtype: e => { saveLog({ ...getLog(vstate.date), type: e.v }); render(); },
  range: e => { vstate.range = +e.v; render(); },
  rkind: e => { vstate.rkind = e.v; vstate.rdate = today(); render(); },
  rnav: e => { const k = vstate.rkind, d = vstate.rdate || today();
    vstate.rdate = k === 'weekly' ? addDays(d, 7 * +e.n) : dstr(new Date(pdate(d).getFullYear(), pdate(d).getMonth() + +e.n, 1)); render(); },
  'routine-edit': () => {
    const m = $('#modal'), draw = () => {
      m.innerHTML = `<h3>Daily routines</h3>${list('routines').sort((a, b) => a._u - b._u).map(r => `<div class="chk"><div class="t">${esc(r.text)}</div><button class="x" data-a="rt-del" data-id="${r.id}">✕</button></div>`).join('') || '<div class="mute">None yet.</div>'}
        <form class="addrow" data-f="routine"><input name="text" placeholder="New routine" required autocomplete="off"><button class="btn">Add</button></form>
        <div class="actions"><button class="btn ghost" data-a="close">Done</button></div>`;
    };
    A._drawRt = draw; draw(); m.showModal(); m.onclose = render;
  },
  'rt-del': e => { del('routines', e.id); A._drawRt(); },
  syncnow: () => mode === 'cloud' ? syncNow() : toast('Local-only mode — open Settings to connect'),
  settings: openSettings
};

document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-a]'); if (!t) return;
  const fn = A[t.dataset.a]; if (fn) { ev.preventDefault(); fn({ ...t.dataset }); }
});
document.addEventListener('change', ev => {
  const t = ev.target, c = t.dataset.c; if (!c) return;
  const d = vstate.date, id = t.dataset.id;
  if (c === 'date') { if (t.value) vstate.date = t.value; }
  else if (c === 'ms-done') put('milestones', { id, done: t.checked ? 1 : 0 });
  else if (c === 'task-done') put('tasks', { id, done: t.checked ? 1 : 0 });
  else if (c === 'rt') { const l = getLog(d); saveLog({ ...l, rt: { ...l.rt, [id]: t.checked } }); }
  else if (c === 'val') { const l = getLog(d); saveLog({ ...l, vals: { ...l.vals, [id]: t.value } }); }
  else if (c === 'fval') { const l = fitLog(d); put('fitlogs', { ...l, id: d, vals: { ...l.vals, [id]: t.value } }); }
  else if (c === 'frest') put('fitlogs', { ...fitLog(d), id: d, rest: t.checked });
  else if (c === 'fnote') { put('fitlogs', { ...fitLog(d), id: d, note: t.value }); return; }
  else if (c === 'ch-date')put('chapters', { id, [t.dataset.f]: t.value });
  else if (c === 'pyq-add') { if (!t.value) return; put('chapters', { id, pyq: [...new Set([...(S.chapters[id].pyq || []), t.value])].sort() }); }
  else if (c === 'note') { saveLog({ ...getLog(d), note: t.value }); return; }
  render();
});
document.addEventListener('submit', ev => {
  const f = ev.target, k = f.dataset.f; if (!k) return;
  ev.preventDefault(); const fd = Object.fromEntries(new FormData(f));
  if (k === 'task') { put('tasks', { text: fd.text.trim(), date: vstate.date, done: 0 }); render(); }
  else if (k === 'routine') { put('routines', { text: fd.text.trim() }); A._drawRt(); }
  else if (k === 'review') { put('reviews', { id: f.dataset.id, kind: f.dataset.kind, start: f.dataset.start, wins: fd.wins, lessons: fd.lessons, adjust: fd.adjust, rating: fd.rating }); toast('Review saved'); render(); }
  else if (k === 'connect') connect(fd);
});

/* ---------- lock / connect / settings ---------- */
function renderLock(err = '') {
  root.innerHTML = `<div class="wrap lock"><div class="banner"><h1>DRAGONYODDHA</h1><p>Personal Life Management System</p></div><div style="height:14px"></div>
    <form class="card" data-f="connect"><h3>🔒 Unlock</h3>
      <p class="mute">Your data lives in a private repository. Without your token, nothing can be read or changed.</p>
      <label class="f">Data repository<input name="repo" placeholder="your-username/dragonyoddha-data" value="${esc(cfg?.repo || '')}" required autocomplete="off" autocapitalize="off"></label>
      <label class="f">Access token (passkey)<input name="token" type="password" placeholder="github_pat_…" required autocomplete="current-password"></label>
      ${err ? `<div class="err">${esc(err)}</div>` : ''}
      <button class="btn" style="width:100%">Connect</button>
      <details><summary>First-time setup (2 minutes)</summary><ol>
        <li>On GitHub create a <b>private</b> repository, e.g. <code>dragonyoddha-data</code> (tick “Add a README”).</li>
        <li>Settings → Developer settings → <b>Fine-grained tokens</b> → Generate. Repository access: <i>only</i> that repo. Permissions: <b>Contents → Read and write</b>. Set a long expiry.</li>
        <li>Paste the repo name and token above. Repeat on each device — the data syncs automatically.</li></ol></details>
      <button type="button" class="link" data-a="uselocal">Use on this device only (no sync)</button></form></div>`;
}
A.uselocal = () => { mode = 'local'; localStorage.setItem(LS.mode, 'local'); setSync('local'); go('home'); render(); };

async function connect(fd) {
  const repo = fd.repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, ''), token = fd.token.trim();
  cfg = { repo, token };
  const btn = document.querySelector('form[data-f=connect] .btn'); btn.disabled = true; btn.textContent = 'Connecting…';
  try {
    const rr = await gh(`https://api.github.com/repos/${repo}`);
    if (rr.status === 404) throw new Error('Repo not found, or the token has no access to it.');
    if (rr.status === 401) throw new Error('Token rejected — check it was copied fully and has not expired.');
    if (!rr.ok) throw new Error('GitHub: ' + await errText(rr));
    const info = await rr.json();
    if (!info.private) throw new Error('This repository is PUBLIC — anyone could read your data. Make it private first.');
    if (info.permissions && !info.permissions.push) throw new Error('Token is read-only. Give it Contents → Read and write.');
    mode = 'cloud'; localStorage.setItem(LS.mode, 'cloud'); localStorage.setItem(LS.cfg, JSON.stringify(cfg));
    dirty = true;                        // push any local data created before connecting
    await pull(); await pushNow(); dirty = false; localStorage.removeItem('dy.dirty');
    setSync('ok'); location.hash = '#/home'; view = 'home'; render(); toast('Connected');
  } catch (e) { cfg = load(LS.cfg); mode = localStorage.getItem(LS.mode) || ''; renderLock(e.net ? 'No internet connection.' : e.message); }
}

function openSettings() {
  const m = $('#modal');
  m.innerHTML = `<h3>Settings</h3>
    <p class="mute">${mode === 'cloud' ? `Connected to <b>${esc(cfg.repo)}</b>.<br>${esc(sync.msg)}` : 'Local-only mode: data stays in this browser.'}</p>
    <div class="row" style="margin-bottom:12px">
      ${mode === 'cloud' ? '<button class="btn ghost sm" data-a="s-sync">Sync now</button>' : '<button class="btn ghost sm" data-a="s-connect">Connect cloud sync</button>'}
      <button class="btn ghost sm" data-a="s-export">Export backup</button>
      <label class="btn ghost sm" style="margin:0;cursor:pointer">Import backup<input type="file" accept="application/json" data-c="import" hidden></label></div>
    <button class="btn danger sm" data-a="s-lock">${mode === 'cloud' ? 'Disconnect this device' : 'Reset local data'}</button>
    <div class="actions"><button class="btn ghost" data-a="close">Close</button></div>`;
  m.showModal();
}
Object.assign(A, {
  's-sync': () => { $('#modal').close(); syncNow(); },
  's-connect': () => { $('#modal').close(); mode = ''; render(); },
  's-export': () => { const b = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }), a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = `dragonyoddha-backup-${today()}.json`; a.click(); },
  's-lock': () => {
    if (!confirm(mode === 'cloud' ? 'Remove the token and local copy from this device? Your cloud data is untouched.' : 'Erase all data stored in this browser?')) return;
    ['state', 'cfg', 'mode'].forEach(k => localStorage.removeItem(LS[k])); localStorage.removeItem('dy.dirty');
    S = blank(); cfg = null; mode = ''; sha = null; $('#modal').close(); render();
  }
});
document.addEventListener('change', ev => {
  if (ev.target.dataset.c !== 'import') return;
  const f = ev.target.files[0]; if (!f) return;
  f.text().then(t => { S = merge(S, JSON.parse(t)); commit(); $('#modal').close(); render(); toast('Backup merged'); }).catch(() => toast('Not a valid backup file'));
});

/* ---------- boot ---------- */
if (mode === 'cloud' && !cfg) mode = '';
view = location.hash.replace('#/', '') || 'home';
setSync(mode === 'cloud' ? (dirty ? 'busy' : 'ok') : 'local');
render();
if (mode === 'cloud') {
  syncNow(true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(true); });
  window.addEventListener('online', () => syncNow(true));
}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
