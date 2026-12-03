/**
 * Timeline: task spans as bars on a horizontal day axis, one row per task
 * grouped by list, and focus sessions in a lane of their own. Read-only.
 * src/timeline.ts has the logic.
 */
import { $, esc } from '../lib/util';
import { DOW, MON, TODAY, fmtDue, fmtTime, todayD, ymd } from '../lib/dates';
import { fromMin } from '../calendar';
import type { FocusRecord } from '../types';
import { TL_RANGES, focusMarks, groupByList, rangeDays, spansInRange, stepAnchor, type Bar, type TlRange } from '../timeline';
import { S, inboxId, listColor, listName, live, prefs, savePrefs, ui, userLists } from '../store';
import { I } from '../ui/icons';
import { menu, popover } from '../ui/popover';
import { select } from '../actions';
import { fmtMins } from '../focus';
import { color } from './calendar';

const LABEL: Record<TlRange, [string, string, string]> = { day: ['D', 'Day', 'day'], week: ['W', 'Week', 'week'], '2week': ['2W', '2 weeks', 'two weeks'], month: ['M', 'Month', 'month'] };
/** Minimum column width: an hour in the day range, else a day. Wider screens stretch the columns. */
// Month is 48: a one-day bar is 44px wide (column minus 4px) plus its 2px margin, so it stays inside its day.
const COLW: Record<TlRange, number> = { day: 56, week: 72, '2week': 56, month: 48 };
/** Lists folded shut on this page (until reload). */
const folded = new Set<string>();
/** Range and first day of the last render, to keep the scroll position across re-renders. */
let lastKey = '';

const range = (): TlRange => (TL_RANGES.includes(prefs.tlRange!) ? prefs.tlRange! : 'week');
const anchor = () => ui.tlDate || todayD();
const dayOf = (k: string) => new Date(k + 'T00:00');
const short = (k: string) => { const d = dayOf(k); return `${MON[d.getMonth()]} ${d.getDate()}`; };

function title(r: TlRange, days: string[]): string {
  const a = dayOf(days[0]!), b = dayOf(days[days.length - 1]!), yr = b.getFullYear() === todayD().getFullYear() ? '' : `, ${b.getFullYear()}`;
  if (r === 'day') return `${DOW[a.getDay()]}, ${short(days[0]!)}${yr}`;
  if (r === 'month') return `${MON[a.getMonth()]} ${a.getFullYear()}`;
  return (a.getMonth() === b.getMonth() ? `${short(days[0]!)}–${b.getDate()}` : `${short(days[0]!)}–${short(days[days.length - 1]!)}`) + yr;
}

const pos = (x: number, w: number, span: number) => `left:calc(${x} * 100% / ${span});width:calc(${w} * 100% / ${span} - 4px)`;

function barHtml(b: Bar, span: number): string {
  const t = b.t, name = esc(t.title || 'Untitled');
  const when = b.block ? fmtTime(b.time!) : `${fmtDue(t.start && t.start < t.due! ? t.start : t.due)}${t.start && t.start < t.due! ? ` to ${fmtDue(t.due)}` : ''}${b.time ? ', ' + fmtTime(b.time) : ''}`;
  return `<button class="tl-bar ${t.done ? 'done' : ''} ${b.clipStart ? 'cs' : ''} ${b.clipEnd ? 'ce' : ''}" data-id="${t.id}" style="${pos(b.x, b.w, span)};--ec:${color(t)}" aria-label="${name}, ${esc(when)}${t.done ? ', done' : ''}">${t.done ? `<span class="ck" aria-hidden="true">${I.check}</span>` : ''}${b.time ? `<span class="tm">${fmtTime(b.time).replace(' ', '')}</span>` : ''}<span class="tt">${name}</span></button>`;
}

export function renderTimeline() {
  const r = range(), days = rangeDays(r, anchor(), prefs.weekStart), span = days.length, today = TODAY();
  const cols = r === 'day' ? 24 : span, ti = days.indexOf(today);
  const order = [inboxId(), ...userLists().map(l => l.id)];
  const groups = groupByList(spansInRange(live(), days), order);
  const marks = focusMarks(Object.values(S.focus), days);

  const axis = r === 'day'
    ? Array.from({ length: 24 }, (_, h) => `<div class="tl-h">${h ? fmtTime(fromMin(h * 60)).replace(':00', '').replace(' ', '') : ''}</div>`).join('')
    : days.map(k => { const d = dayOf(k); return `<div class="tl-h ${k === today ? 'today' : ''}"><span>${r === 'month' ? DOW[d.getDay()]![0] : DOW[d.getDay()]}</span><b>${d.getDate()}</b></div>`; }).join('');
  // Today's column (or, in the day range, the current time) marked on every track.
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
  const mark = ti < 0 ? '' : r === 'day' ? `<i class="tl-now" style="left:calc(${nowMin / 1440} * 100%)"></i>` : `<i class="tl-today" style="${pos(ti, 1, span)};width:calc(100% / ${span})"></i>`;
  const track = (inner: string) => `<div class="tl-track">${mark}${inner}</div>`;

  const rows = groups.map(g => {
    const open = !folded.has(g.listId), ln = esc(listName(g.listId));
    return `<div class="tl-row tl-ghead"><button class="tl-name tl-grp ${open ? '' : 'closed'}" data-grp="${esc(g.listId)}" aria-expanded="${open}">${I.caret}<span class="dot" style="background:rgb(${listColor(g.listId)})"></span><span class="tt">${ln}</span><span class="cnt">${g.bars.length}</span></button>${track('')}</div>` +
      (open ? g.bars.map(b => `<div class="tl-row"><div class="tl-name ${b.t.done ? 'done' : ''} ${ui.sel === b.t.id ? 'on' : ''}" data-id="${b.t.id}" aria-hidden="true">${esc(b.t.title || 'Untitled')}</div>${track(barHtml(b, span))}</div>`).join('') : '');
  }).join('');

  // What a focus mark says, in its aria-label and in its popover.
  const markInfo = (f: FocusRecord) => {
    const d = new Date(f.start);
    return { name: f.taskId ? S.tasks[f.taskId]?.title || f.task || 'Untitled' : f.task || 'Unlinked', when: `${fmtDue(ymd(d))}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, mins: fmtMins(f.mins) };
  };
  const focusLane = `<div class="tl-row tl-focus"><div class="tl-name">${I.focus}<span class="tt">Focus</span></div>${track(marks.map((m, i) => {
    const { name, when, mins } = markInfo(m.f);
    return `<button class="tl-mark" data-m="${i}" style="left:calc(${m.x} * 100% / ${span});width:max(4px, calc(${m.w} * 100% / ${span}))" aria-label="Focus session: ${esc(name)}, ${esc(when)}, ${esc(mins)}"></button>`;
  }).join(''))}</div>`;

  const main = $('#main');
  const key = r + days[0], old = main.querySelector<HTMLElement>('.tl-scroll');
  const keep = key === lastKey && old ? [old.scrollLeft, old.scrollTop] : null;
  lastKey = key;
  const word = LABEL[r][2];
  main.innerHTML = `
    <div class="topbar">
      <h1>${title(r, days)}</h1>
      <button class="btn sec" style="flex:none;height:30px" id="tl-today">Today</button>
      <button class="icon-btn" id="tl-prev" aria-label="Previous ${word}">${I.left}</button>
      <button class="icon-btn" id="tl-next" aria-label="Next ${word}">${I.right}</button>
      <div class="seg tl-seg" role="group" aria-label="Timeline range">${TL_RANGES.map(v =>
        `<button data-range="${v}" class="${r === v ? 'on' : ''}" aria-pressed="${r === v}">${LABEL[v][1]}</button>`).join('')}</div>
      <button class="btn sec" style="flex:none;height:30px;gap:4px;align-items:center" id="tl-range" aria-haspopup="menu" aria-label="Range: ${LABEL[r][1]}"><span class="tl-rl">${LABEL[r][1]}</span><span class="tl-rs" aria-hidden="true">${LABEL[r][0]}</span>${I.caret.replace('<svg', '<svg aria-hidden="true" style="width:14px;height:14px"')}</button>
    </div>
    <div class="content tl-scroll">
      <div class="tl" style="--cols:${cols};--colw:${COLW[r]}px">
        <div class="tl-row tl-axis"><div class="tl-name"></div><div class="tl-track">${axis}</div></div>
        ${rows || `<div class="tl-row tl-empty"><div class="tl-name">No tasks with a due date in this range</div></div>`}
        ${focusLane}
      </div>
    </div>`;

  $('#tl-prev').onclick = () => { ui.tlDate = stepAnchor(r, anchor(), -1); renderTimeline(); };
  $('#tl-next').onclick = () => { ui.tlDate = stepAnchor(r, anchor(), 1); renderTimeline(); };
  $('#tl-today').onclick = () => { ui.tlDate = null; lastKey = ''; renderTimeline(); };
  const setRange = (v: TlRange) => { if (r === v) return; prefs.tlRange = v; savePrefs(); renderTimeline(); };
  main.querySelectorAll<HTMLElement>('[data-range]').forEach(b => b.onclick = () => setRange(b.dataset.range as TlRange));
  $('#tl-range').onclick = e => menu(e.currentTarget as Element, TL_RANGES.map(v => [LABEL[v][1], () => setRange(v), r === v]));
  main.querySelectorAll<HTMLElement>('[data-grp]').forEach(b => b.onclick = () => {
    const id = b.dataset.grp!;
    if (!folded.delete(id)) folded.add(id);
    renderTimeline();
    main.querySelector<HTMLElement>(`[data-grp="${CSS.escape(id)}"]`)?.focus();
  });
  main.querySelectorAll<HTMLElement>('.tl-bar, .tl-name[data-id]').forEach(b => b.onclick = () => select(b.dataset.id!));
  main.querySelectorAll<HTMLElement>('[data-m]').forEach(b => b.onclick = () => {
    const { name, when, mins } = markInfo(marks[+b.dataset.m!]!.f);
    popover(b, `<h4>${esc(name)}</h4><p class="hint tl-pop">${esc(when)} · <span class="mono">${esc(mins)}</span></p>`, 240);
  });

  const sc = main.querySelector<HTMLElement>('.tl-scroll')!;
  if (keep) { sc.scrollLeft = keep[0]!; sc.scrollTop = keep[1]!; return; }
  // Open on today: its column (or the hour before now) right after the sticky name column.
  const tr = sc.querySelector<HTMLElement>('.tl-axis .tl-track')!;
  const at = r === 'day' ? (ti < 0 ? 7 * 60 : Math.max(0, nowMin - 60)) / 1440 * tr.offsetWidth : Math.max(0, ti) * tr.offsetWidth / span;
  sc.scrollLeft = ti < 0 && r !== 'day' ? 0 : at;
}
