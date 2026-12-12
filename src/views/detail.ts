import type { RepeatRule, Task } from '../types';
import { $, esc, keepScroll, uid } from '../lib/util';
import { DOW, MON, addDays, fmtDue, fmtTime, nextMonday, parseYmd, todayD, ymd } from '../lib/dates';
import { allZones, deviceTz, tzCity, when } from '../lib/tz';
import { type MonthForm, asksScope, endsOf, savedRule, firstOccurrence, monthFormOf, monthForms, pickerRule, repeatLabel, upcoming } from '../recurrence';
import { trashDaysLeft, trashedAt } from '../lib/trash';
import {
  COLORS, S, avatarHtml, tc, canWrite, dueCls, dueText, inboxId, isShared, listColor, listName, peopleOf, touch, ui, userLists, userName, userOf,
} from '../store';
import { I } from '../ui/icons';
import { closePop, menu, popover, promptPop } from '../ui/popover';
import { canSkip, columnMenu, del, hasColumn, moveTo, skipOccurrence, toggleDone } from '../actions';
import { colOf, columnsOf } from '../kanban';
import { askNotify } from './reminders';
import { MAX_REMINDERS, remLabel } from '../reminders';
import { focusedOn } from './focus';
import { fmtMins } from '../focus';
import { fitStart } from '../timeline';
import { bindFeed, canComment, feedHtml } from './feed';

import { render } from '../app';

const autosize = (el: HTMLElement) => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; };
export const REM_OPTS: [number, string][] = [[0, 'On time'], [5, '5 minutes early'], [30, '30 minutes early'], [60, '1 hour early'], [1440, '1 day early']];
const small = (svg: string) => svg.replace('<svg', '<svg style="width:14px;height:14px"');

/** A re-render of the same task keeps the pane's scroll; another task starts at the top. */
export function renderDetail() { keepScroll($('#detail'), 'task:' + ui.sel, drawDetail); }

function drawDetail() {
  const pane = $('#detail');
  const t = ui.sel ? S.tasks[ui.sel] : undefined;
  const showPane = ['tasks', 'calendar', 'timeline', 'matrix', 'search'].includes(ui.route);
  if (!showPane || (!t && innerWidth <= 1100)) { pane.classList.add('hidden'); return; }
  pane.classList.remove('hidden');
  if (!t) { pane.innerHTML = `<div class="d-empty">${I.tasks}<span>Click a task title to view details</span></div>`; return; }
  const p = t.priority, ro = !canWrite(t.listId) || t.deleted;
  const l = S.lists[t.listId], shared = isShared(l);
  const people = peopleOf(l);
  const dueTxt = t.due ? dueText(t, true) : 'Due date';
  const PRIO = { 5: 'High', 3: 'Medium', 1: 'Low' } as Record<number, string>;
  const made = new Date(t.created || Date.now());
  const doneN = (t.items || []).filter(i => i.done).length;
  const remTxt = t.reminders?.length && t.due ? t.reminders.map(m => remLabel(m)).join(', ') + (t.time ? '' : ' (9:00 AM)') : '';
  pane.innerHTML = `
    <div class="d-top">
      <span class="sp"></span>
      ${shared ? `<button class="icon-btn" id="d-assign" aria-label="Assign" ${ro ? 'disabled' : ''}>${t.assignee ? avatarHtml(S.users[t.assignee] || { id: t.assignee, name: '?' }, 22) : I.person}</button>` : ''}
      <button class="icon-btn" id="d-close" aria-label="Close">${I.close}</button>
    </div>
    ${ro ? `<div class="d-ro">${t.deleted ? `In Trash — restore it to edit.${trashedAt(t) > 0 ? ` Deleted for good in ${trashDaysLeft(t) === 1 ? '1 day' : trashDaysLeft(t) + ' days'}.` : ''}` : (canComment(t.listId) ? 'Can comment — shared by ' : 'View only — shared by ') + esc(userName(l?.ownerId))}</div>` : ''}
    <div class="d-body">
      <div class="d-tt"><button class="cb ${t.done ? 'on' : ''}" id="d-cb" aria-label="Complete" ${ro ? 'disabled' : ''}>${I.check}</button>
        <textarea class="d-title" id="d-title" rows="1" placeholder="What would you like to do?" ${ro ? 'disabled' : ''}>${esc(t.title)}</textarea></div>
      <div class="props">
        ${t.due ? `<button class="prop" id="d-start" ${ro ? 'disabled' : ''}>${I.bars}<span class="k">Start</span><span class="v ${fitStart(t.start, t.due) ? 'set' : 'none'}">${fitStart(t.start, t.due) ? fmtDue(t.start!) : 'Start date'}</span></button>` : ''}
        <button class="prop" id="d-date" ${ro ? 'disabled' : ''}>${I.cal}<span class="k">Due</span><span class="v ${t.due ? (dueCls(t) === 'late' ? 'late' : 'set') : 'none'}">${dueTxt}${t.repeat ? small(I.repeat) : ''}</span></button>
        <button class="prop" id="d-flag" ${ro ? 'disabled' : ''}><span class="flag ${p ? 'p' + p : ''}">${p ? I.flagf : I.flag}</span><span class="k">Priority</span><span class="v">${p ? `<span class="pm p${p}" aria-hidden="true"></span>` : ''}${PRIO[p || 0] || 'None'}</span></button>
        <button class="prop" id="d-list" ${ro ? 'disabled' : ''}>${I.tag}<span class="k">List</span><span class="v"><span class="dot" style="background:rgb(${listColor(t.listId)})"></span>${esc(listName(t.listId))}</span></button>
        ${hasColumn(t) ? `<button class="prop" id="d-col">${I.board}<span class="k">Column</span><span class="v">${esc(colOf(columnsOf(S.lists[t.listId]), t).name)}</span></button>` : ''}
        ${remTxt ? `<button class="prop" id="d-rem" ${ro ? 'disabled' : ''}>${I.bell}<span class="k">Reminder</span><span class="v">${esc(remTxt)}</span></button>` : ''}
      </div>
      ${(t.items || []).length || !ro ? `<span class="lbl">Subtasks${(t.items || []).length ? ` <span class="mono">${doneN}/${t.items.length}</span>` : ''}</span>` : ''}
      <div id="d-items">${(t.items || []).map(i => `<div class="ck ${i.done ? 'done' : ''}" data-i="${i.id}"><button class="cb ${i.done ? 'on' : ''}" data-icb ${ro ? 'disabled' : ''}>${I.check}</button><input value="${esc(i.title)}" ${ro ? 'disabled' : ''}>${ro ? '' : `<button class="icon-btn x" data-ix aria-label="Remove subtask">${I.close}</button>`}</div>`).join('')}</div>
      ${ro ? '' : `<label class="add-ck">${I.plus}<input id="d-add" placeholder="Add subtask"></label>`}
      <span class="lbl">Notes</span>
      <textarea class="d-desc" id="d-desc" placeholder="Add notes" ${ro ? 'disabled' : ''}>${esc(t.desc)}</textarea>
      <div class="d-tags">${(t.tags || []).map(g => `<span class="tag">#${esc(g)}</span>`).join('')}</div>
      <div class="d-info">
        ${t.snooze ? `<div>${I.bell}Snoozed until ${new Date(t.snooze).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</div>` : ''}
        ${focusedOn(t.id) ? `<div>${I.focus}Focused ${fmtMins(focusedOn(t.id))}</div>` : ''}
        ${shared ? `<div>${I.person}Created by ${esc(userName(t.createdBy))}${t.assignee ? ` · Assigned to ${esc(userName(t.assignee))}` : ''}</div>` : ''}
      </div>
      ${feedHtml(t)}
    </div>
    <div class="d-foot">
      <span class="mono d-created">created ${made.getDate()} ${MON[made.getMonth()]}</span>
      ${ro ? '' : `<div style="display:flex;gap:2px">${canSkip(t) ? `<button class="icon-btn" id="d-skip" aria-label="Skip this occurrence" title="Skip this occurrence">${I.nextweek}</button>` : ''}<button class="icon-btn" id="d-tag" aria-label="Tags">${I.tag}</button><button class="icon-btn" id="d-del" aria-label="Delete">${I.trash}</button></div>`}
    </div>`;
  const title = $<HTMLTextAreaElement>('#d-title'), desc = $<HTMLTextAreaElement>('#d-desc');
  autosize(title); autosize(desc);
  $('#d-close').onclick = () => { ui.sel = null; render(); };
  bindFeed(t, pane);
  if (ro) return;
  title.oninput = () => { t.title = title.value.replace(/\n/g, ' '); autosize(title); touch(t); refreshRow(t); };
  title.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); desc.focus(); } };
  desc.oninput = () => { t.desc = desc.value; autosize(desc); touch(t); };
  $('#d-cb').onclick = () => toggleDone(t.id);
  $('#d-del').onclick = () => del(t.id);
  const sk = $('#d-skip'); if (sk) sk.onclick = () => skipOccurrence(t.id);
  const setP = (v: number) => { touch(Object.assign(t, { priority: v })); render(); };
  $('#d-flag').onclick = e => menu(e.currentTarget as Element, [
    [`<span class="flag p5">${I.flagf}</span>High`, () => setP(5)], [`<span class="flag p3">${I.flagf}</span>Medium`, () => setP(3)],
    [`<span class="flag p1">${I.flagf}</span>Low`, () => setP(1)], [`<span class="flag">${I.flag}</span>None`, () => setP(0)],
  ], true);
  $('#d-date').onclick = e => datePicker(e.currentTarget as Element, t);
  $('#d-start')?.addEventListener('click', e => startPicker(e.currentTarget as Element, t));
  $('#d-rem')?.addEventListener('click', e => datePicker(e.currentTarget as Element, t));
  const as = $('#d-assign');
  if (as) as.onclick = e => menu(e.currentTarget as Element, [
    ['Unassigned', () => { touch(Object.assign(t, { assignee: null })); render(); }, !t.assignee],
    ...people.map(u => [`${avatarHtml(userOf(u))}${esc(userName(u))}`, () => { touch(Object.assign(t, { assignee: u })); render(); }, t.assignee === u] as [string, () => void, boolean]),
  ], true);
  const dc = $('#d-col'); if (dc) dc.onclick = e => columnMenu(e.currentTarget as Element, t);
  $('#d-list').onclick = e => menu(e.currentTarget as Element, [
    [`<span class="dot" style="background:rgb(${tc(COLORS[7]!)})"></span>Inbox`, () => moveTo(t, inboxId())],
    ...userLists().filter(x => canWrite(x.id)).map(x => [`<span class="dot" style="background:rgb(${tc(x.color)})"></span>${esc(x.name)}`, () => moveTo(t, x.id)] as [string, () => void]),
  ], true);
  $('#d-tag').onclick = e => promptPop(e.currentTarget as Element, 'Tags', { placeholder: 'tag1, tag2', value: (t.tags || []).join(', ') }, v => {
    t.tags = [...new Set(v.split(',').map(s => s.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))];
    touch(t); closePop(); render();
  });
  pane.querySelectorAll<HTMLElement>('[data-i]').forEach(r => {
    const it = t.items.find(i => i.id === r.dataset.i)!;
    $('[data-icb]', r).onclick = () => { it.done = !it.done; touch(t); render(); };
    $('[data-ix]', r).onclick = () => { t.items = t.items.filter(i => i !== it); touch(t); render(); };
    const inp = $<HTMLInputElement>('input', r);
    inp.oninput = () => { it.title = inp.value; touch(t); };
    inp.onkeydown = e => {
      if (e.key === 'Enter') $('#d-add').focus();
      if (e.key === 'Backspace' && !inp.value) { t.items = t.items.filter(i => i !== it); touch(t); render(); setTimeout(() => $('#d-add')?.focus()); }
    };
  });
  const add = $<HTMLInputElement>('#d-add');
  add.onkeydown = e => {
    if (e.key === 'Enter' && add.value.trim()) {
      t.items = [...(t.items || []), { id: uid(), title: add.value.trim(), done: false }];
      touch(t); render(); setTimeout(() => $('#d-add')?.focus());
    }
  };
}

function refreshRow(t: Task) { document.querySelectorAll(`.row[data-id="${t.id}"] .title`).forEach(el => el.textContent = t.title || 'Untitled'); }

/** Time-block lengths (minutes) for the calendar's hour grid. */
const LENGTHS: [number, string][] = [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 hour'], [90, '1.5 hours'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours'], [480, '8 hours']];
/** The preset lengths plus a resized one that is not a preset (e.g. 75 min). */
function lengthsFor(cur: number): [number, string][] {
  if (LENGTHS.some(([m]) => m === cur)) return LENGTHS;
  const lab = cur >= 60 ? `${Math.floor(cur / 60)} h ${cur % 60 ? (cur % 60) + ' min' : ''}`.trim() : `${cur} min`;
  return [...LENGTHS, [cur, lab] as [number, string]].sort((a, b) => a[0] - b[0]);
}

/** Start date picker: on or before the due date, or none. */
function startPicker(anchor: Element, t: Task) {
  const p = popover(anchor, `
    <div class="fld"><span class="lab">Start</span><input type="date" id="sp-d" value="${esc(fitStart(t.start, t.due) || '')}" max="${esc(t.due)}" aria-describedby="sp-err"></div>
    <div class="fld"><span class="lab"></span><span class="err" id="sp-err" role="alert"></span></div>
    <div class="btns"><button class="btn sec" data-clear>Clear</button><button class="btn sec" data-x>Cancel</button><button class="btn pri" data-ok>OK</button></div>`, 280);
  const inp = $<HTMLInputElement>('#sp-d', p), err = $('#sp-err', p);
  // Focus goes back to the Start field (re-rendered by save) so keyboard users keep their place.
  const back = () => $<HTMLElement>('#d-start')?.focus();
  const save = (start: string | null) => { touch(Object.assign(t, { start })); closePop(); render(); back(); };
  const ok = () => {
    const v = inp.value || null;
    if (v && v > t.due!) { err.textContent = 'Start must be on or before the due date'; inp.focus(); return; }
    save(v);
  };
  inp.oninput = () => { err.textContent = ''; };
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  $('[data-ok]', p).onclick = ok;
  $('[data-clear]', p).onclick = () => save(null);
  $('[data-x]', p).onclick = () => { closePop(); back(); };
  p.addEventListener('keydown', e => { if (e.key === 'Escape') { closePop(); back(); } });
  inp.focus();
}

/** Date, time, reminder and repeat picker. */
function datePicker(anchor: Element, t: Task) {
  const r = t.repeat, rems = new Set(t.reminders || []);
  const repSel = !r ? 'none'
    : (r.freq === 'weekly' && (r.interval || 1) === 1 && (r.byDay || []).slice().sort().join() === '1,2,3,4,5') ? 'weekdays'
    : ((r.interval || 1) > 1 ? 'custom' : r.freq);
  const byDay = new Set(r?.byDay || (t.due ? [parseYmd(t.due).getDay()] : [todayD().getDay()]));
  const p = popover(anchor, `
    <div class="row-q">
      <button data-q="0">${I.sun}Today</button><button data-q="1">${I.tomorrow}Tomorrow</button><button data-q="w">${I.nextweek}Next week</button><button data-q="x">${I.nodate}Clear</button>
    </div>
    <div class="fld"><span class="lab">Date</span><input type="date" id="dp-d" value="${t.due || ''}"></div>
    <div class="fld"><span class="lab">Time</span><input type="time" id="dp-t" value="${t.time || ''}"></div>
    <div class="fld" id="dp-timeopts"><span class="lab">Zone</span><select id="dp-tz" title="Floating: the same clock time wherever you are. Pinned: that zone's time, shown in your local time elsewhere.">
      <option value="">Floating</option>
      ${[...new Set([deviceTz(), ...(t.tz ? [t.tz] : []), ...allZones()])].map(z => `<option value="${esc(z)}" ${t.tz === z && t.time ? 'selected' : ''}>${esc(tzCity(z))}${z === deviceTz() ? ' (this device)' : ` · ${esc(z)}`}</option>`).join('')}
    </select></div>
    <div class="fld" id="dp-here" hidden><span class="lab"></span><span class="hint" id="dp-here-t"></span></div>
    <div class="fld" id="dp-lenrow"><span class="lab">Length</span><select id="dp-len">${lengthsFor(t.dur || 30).map(([m, lab]) => `<option value="${m}" ${(t.dur || 30) === m ? 'selected' : ''}>${lab}</option>`).join('')}</select></div>
    <div class="fld" style="align-items:flex-start"><span class="lab" style="padding-top:3px">Remind</span><div class="opts" id="dp-rems">${[...REM_OPTS.map(o => o[0]), ...[...rems].filter(m => !REM_OPTS.some(o => o[0] === m)).sort((a, b) => a - b)].map(m => `<label class="opt"><input type="checkbox" value="${m}" data-rem ${rems.has(m) ? 'checked' : ''}>${remLabel(m)}</label>`).join('')}</div></div>
    <div class="fld"><span class="lab"></span><input type="number" min="1" step="1" id="dp-cn" aria-label="Custom reminder amount" placeholder="Custom" style="max-width:84px"><select id="dp-cu" aria-label="Custom reminder unit"><option value="1">min</option><option value="60">hr</option><option value="1440">days</option></select><button type="button" class="btn sec" id="dp-cadd">Add</button></div>
    <div class="fld"><span class="lab"></span><span class="err" id="dp-cerr" role="alert"></span></div>
    <div class="fld" id="dp-cmax" hidden><span class="lab"></span><span class="hint" role="status">Up to ${MAX_REMINDERS} reminders. Untick one to add another.</span></div>
    <div class="fld"><span class="lab">Repeat</span><select id="dp-r">
      ${[['none', 'Never'], ['daily', 'Daily'], ['weekdays', 'Weekdays (Mon–Fri)'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly'], ['custom', 'Custom…']].map(([v, lab]) => `<option value="${v}" ${repSel === v ? 'selected' : ''}>${lab}</option>`).join('')}
    </select></div>
    <div class="fld" id="dp-custom"><span class="lab">Every</span><input type="number" min="1" max="365" id="dp-n" value="${r?.interval || 1}" style="max-width:70px"><select id="dp-u">${['daily', 'weekly', 'monthly', 'yearly'].map((f, i) => `<option value="${f}" ${r?.freq === f ? 'selected' : ''}>${['day(s)', 'week(s)', 'month(s)', 'year(s)'][i]}</option>`).join('')}</select></div>
    <div class="fld" id="dp-days"><span class="lab">On</span><div class="days">${DOW.map((d, i) => `<button type="button" data-wd="${i}" class="${byDay.has(i) ? 'on' : ''}">${d[0]}</button>`).join('')}</div></div>
    <div class="fld" id="dp-from"><span class="lab"></span><label class="opt"><input type="checkbox" id="dp-fc" ${r?.from === 'completion' ? 'checked' : ''}>Repeat from completion date</label></div>
    <div class="fld" id="dp-on"><span class="lab">On</span><select id="dp-os" aria-label="Repeat on"></select></div>
    <div class="fld" id="dp-end"><span class="lab">Ends</span><select id="dp-es" aria-label="Ends">
      <option value="never">Never</option><option value="date" ${endsOf(r) === 'date' ? 'selected' : ''}>On date</option><option value="count" ${endsOf(r) === 'count' ? 'selected' : ''}>After a number of times</option>
    </select></div>
    <div class="fld" id="dp-endd"><span class="lab"></span><input type="date" id="dp-until" aria-label="End date" value="${r?.until || ''}"></div>
    <div class="fld" id="dp-endn"><span class="lab"></span><input type="number" min="${(r?.done || 0) + 1}" max="999" step="1" id="dp-cnt" aria-label="Number of times" value="${r?.count || ''}" style="max-width:84px"><span>times</span></div>
    <div class="fld" id="dp-rerr-row" hidden><span class="lab"></span><span class="err" id="dp-rerr" role="alert"></span></div>
    <div class="fld" id="dp-prev" style="align-items:flex-start"><span class="lab">Next</span><span class="hint" id="dp-prev-t"></span></div>
    <div class="btns" id="dp-btns"><button class="btn sec" data-x>Cancel</button><button class="btn pri" data-ok>OK</button></div>
    <div id="dp-scope" hidden>
      <p class="hint" id="dp-scope-q">This task repeats. Change only this date, or the series from here on?</p>
      <div class="btns" role="group" aria-labelledby="dp-scope-q"><button class="btn sec" data-sc="back">Back</button><button class="btn sec" data-sc="this">Only this one</button><button class="btn pri" data-sc="all">This and future</button></div>
    </div>`, 320);
  const sel = $<HTMLSelectElement>('#dp-r', p), unit = $<HTMLSelectElement>('#dp-u', p);
  const os = $<HTMLSelectElement>('#dp-os', p), es = $<HTMLSelectElement>('#dp-es', p);
  const val = (id: string) => $<HTMLInputElement>(id, p).value;
  const done = r?.done || 0;
  // Monthly "On" choices come from the chosen date (today when none).
  let form: MonthForm = monthFormOf(r);
  const anchorDay = () => val('#dp-d') || ymd(todayD());
  const fillOn = () => {
    const forms = monthForms(anchorDay());
    if (!forms.some(f => f[0] === form)) form = forms[0]![0];
    os.innerHTML = forms.map(([v, lab]) => `<option value="${v}" ${v === form ? 'selected' : ''}>${esc(lab)}</option>`).join('');
  };
  os.onchange = () => { form = os.value as MonthForm; };
  // An untouched rule keeps its anchor (day of month, weekdays, monthly form) when only the date moves.
  let touched = false;
  const touch_ = () => { touched = true; };
  [sel, unit, os, es, $('#dp-n', p), $('#dp-fc', p), $('#dp-until', p), $('#dp-cnt', p)].forEach(el => { el.addEventListener('change', touch_); el.addEventListener('input', touch_); });
  fillOn();
  const sync = () => {
    const v = sel.value;
    $('#dp-custom', p).hidden = v !== 'custom';
    $('#dp-days', p).hidden = !(v === 'weekly' || (v === 'custom' && unit.value === 'weekly'));
    $('#dp-on', p).hidden = !(v === 'monthly' || (v === 'custom' && unit.value === 'monthly'));
    $('#dp-from', p).hidden = $('#dp-end', p).hidden = $('#dp-prev', p).hidden = v === 'none';
    $('#dp-endd', p).hidden = v === 'none' || es.value !== 'date';
    $('#dp-endn', p).hidden = v === 'none' || es.value !== 'count';
  };
  /** The rule the inputs describe, or null for Never. */
  const buildRule = (anchor = anchorDay()) => pickerRule({
    repeat: sel.value, unit: unit.value as RepeatRule['freq'], every: +val('#dp-n'), byDay: [...byDay],
    fromCompletion: $<HTMLInputElement>('#dp-fc', p).checked, ends: es.value as 'never' | 'date' | 'count',
    until: val('#dp-until'), count: +val('#dp-cnt'), form, anchor, done,
  });
  // A monthly form that misses the date moves the due forward to its first match.
  const dueFor = (rule: RepeatRule, due: string | null) => !due ? firstOccurrence(rule) : rule.freq === 'monthly' ? firstOccurrence(rule, parseYmd(due)) : due;
  const countOk = (rule: RepeatRule) => es.value !== 'count' || (!!rule.count && rule.count > done && rule.count <= 999);
  const showErr = (msg: string) => {
    $('#dp-rerr', p).textContent = msg; $('#dp-rerr-row', p).hidden = !msg;
    $<HTMLInputElement>('#dp-cnt', p).setAttribute('aria-invalid', String(!!msg));
  };
  const short = (y: string) => { const d = parseYmd(y); return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`; };
  const preview = () => {
    const built = buildRule();
    if (!built) return;
    const { rule, kept } = savedRule(r, built, touched);
    if (!countOk(rule)) { $('#dp-prev-t', p).textContent = `Enter a number of times from ${done + 1}.`; return; }
    const d = val('#dp-d') || null;
    const dates = upcoming(rule, kept && d ? d : dueFor(rule, d));
    $('#dp-prev-t', p).textContent = dates.map(short).join(', ') + (rule.from === 'completion' ? '. Assumes each one is done on its date.' : '');
  };
  $('#dp-d', p).addEventListener('input', fillOn);
  const refresh = () => { sync(); preview(); showErr(''); scopeBack(false); };
  p.addEventListener('input', refresh); p.addEventListener('change', refresh); refresh();
  // Zone and length only mean something with a time; show the local time of a pinned one.
  const tzSel = $<HTMLSelectElement>('#dp-tz', p);
  const syncTime = () => {
    const d = val('#dp-d'), tm = val('#dp-t'), z = tzSel.value;
    $('#dp-timeopts', p).hidden = $('#dp-lenrow', p).hidden = !tm;
    const here = d && tm && z && z !== deviceTz() ? when({ due: d, time: tm, tz: z }) : null;
    $('#dp-here', p).hidden = !here;
    if (here) $('#dp-here-t', p).textContent = `${fmtTime(here.time)}${here.due !== d ? (here.due! > d ? ' next day' : ' previous day') : ''} here`;
  };
  ['#dp-d', '#dp-t'].forEach(s => $(s, p).addEventListener('input', syncTime));
  tzSel.onchange = syncTime; syncTime();
  p.querySelectorAll<HTMLElement>('[data-wd]').forEach(b => b.onclick = () => {
    const d = +b.dataset.wd!;
    if (byDay.has(d)) { if (byDay.size > 1) byDay.delete(d); } else byDay.add(d);
    b.classList.toggle('on', byDay.has(d));
    touched = true; preview();
  });
  // Custom reminder: stored as minutes like the presets. Over the cap, only adding is blocked.
  const remBox = $('#dp-rems', p), cn = $<HTMLInputElement>('#dp-cn', p), cadd = $<HTMLButtonElement>('#dp-cadd', p);
  const remBoxes = () => [...remBox.querySelectorAll<HTMLInputElement>('[data-rem]')];
  const syncRems = () => {
    const full = remBoxes().filter(b => b.checked).length >= MAX_REMINDERS;
    remBoxes().forEach(b => b.disabled = full && !b.checked);
    cadd.disabled = cn.disabled = $<HTMLSelectElement>('#dp-cu', p).disabled = full;
    $('#dp-cmax', p).hidden = !full;
  };
  remBox.addEventListener('change', syncRems);
  const addCustom = () => {
    const m = Math.round(+cn.value * +$<HTMLSelectElement>('#dp-cu', p).value);
    const err = $('#dp-cerr', p);
    if (!(m > 0 && m <= 525600)) { err.textContent = 'Enter an amount from 1 minute to 365 days'; cn.focus(); return; }
    err.textContent = '';
    let box = remBoxes().find(b => +b.value === m);
    if (!box) {
      const lab = document.createElement('label'); lab.className = 'opt';
      box = document.createElement('input'); box.type = 'checkbox'; box.value = String(m); box.dataset.rem = '';
      lab.append(box, remLabel(m)); remBox.append(lab);
    }
    box.checked = true; cn.value = ''; syncRems(); box.focus();
  };
  cadd.onclick = addCustom;
  cn.oninput = () => { $('#dp-cerr', p).textContent = ''; };
  cn.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } };
  syncRems();
  // "Only this one / This and future" replaces the OK row until the user picks.
  // A declaration, so refresh() above can call it before this line runs.
  function scopeBack(focus = true) {
    if ($('#dp-scope', p).hidden) return;
    $('#dp-scope', p).hidden = true; $('#dp-btns', p).hidden = false;
    if (focus) $<HTMLButtonElement>('[data-ok]', p).focus();
  }
  const askScope = () => { $('#dp-btns', p).hidden = true; $('#dp-scope', p).hidden = false; $<HTMLButtonElement>('[data-sc="this"]', p).focus(); };
  $('#dp-scope', p).addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); scopeBack(); } });
  p.querySelectorAll<HTMLElement>('[data-sc]').forEach(b => b.onclick = () => {
    const sc = b.dataset.sc!;
    if (sc === 'back') scopeBack(); else apply(undefined, sc as 'this' | 'all');
  });
  // dueOverride: undefined = use the inputs, null = clear the date. scope: the answer to askScope.
  const apply = (dueOverride?: string | null, scope?: 'this' | 'all') => {
    let due = dueOverride !== undefined ? dueOverride : (val('#dp-d') || null);
    const time = due ? (val('#dp-t') || null) : null;
    const reminders = due ? [...p.querySelectorAll<HTMLInputElement>('[data-rem]:checked')].map(x => +x.value) : [];
    const built = dueOverride !== null ? buildRule(dueOverride ?? anchorDay()) : null;
    let repeat: RepeatRule | null = null;
    if (built) {
      if (!countOk(built)) { showErr(`Enter a number of times from ${done + 1} to 999`); $<HTMLInputElement>('#dp-cnt', p).focus(); return; }
      if (dueOverride === undefined && !scope && asksScope(r, touched, t.due, due)) { askScope(); return; }
      const { rule, kept } = savedRule(r, built, touched, scope);
      repeat = rule;
      if (!kept) {
        due = dueFor(rule, due);
        if (rule.freq !== 'monthly') rule.dom = parseYmd(due).getDate(); // monthly forms set their own
      }
      if (!due) due = firstOccurrence(rule);
    }
    const tz = time ? tzSel.value || null : null, dur = time ? +$<HTMLSelectElement>('#dp-len', p).value : t.dur ?? null;
    touch(Object.assign(t, { due, time, tz, dur, reminders, repeat, snooze: null }));
    if (reminders.length) askNotify(false);
    closePop(); render();
  };
  p.querySelectorAll<HTMLElement>('[data-q]').forEach(b => b.onclick = () => {
    const q = b.dataset.q!;
    apply(q === 'x' ? null : q === 'w' ? nextMonday() : ymd(addDays(todayD(), +q)));
  });
  $('[data-ok]', p).onclick = () => apply();
  $('[data-x]', p).onclick = closePop;
}

