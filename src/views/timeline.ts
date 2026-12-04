/**
 * Timeline: task spans as bars on a horizontal day axis, one row per task
 * grouped by list, and focus sessions in a lane of their own. Drag a bar to
 * move its dates, or its end handles to move only the start or the due date;
 * on touch, press and hold first. Keyboard: arrows on a focused bar.
 * src/timeline.ts has the logic.
 */
import { $, controlKey, esc } from '../lib/util';
import { SNAP } from '../calendar';
import { DOW, MON, TODAY, fmtDue, fmtTime, todayD, ymd } from '../lib/dates';
import { DEFAULT_DUR, fromMin, toMin } from '../calendar';
import type { FocusRecord, Task } from '../types';
import { setLocalWhen, when as whenOf } from '../lib/tz';
import { TL_RANGES, dragBlock, dragSpan, focusMarks, groupByList, rangeDays, spansInRange, stepAnchor, type Bar, type Part, type TlRange } from '../timeline';
import { S, canWrite, inboxId, listColor, listName, live, prefs, savePrefs, touch, ui, userLists } from '../store';
import { I } from '../ui/icons';
import { menu, popover } from '../ui/popover';
import { guard, select } from '../actions';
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

/** A bar's dates (or, for a block, its hours) in words. */
function whenText(b: Bar): string {
  const t = b.t, due = whenOf(t).due!, start = t.start && t.start < due ? t.start : null;
  if (b.block) return `${fmtTime(b.time!)} to ${fmtTime(fromMin(Math.min(1439, toMin(b.time!) + Math.round(b.w * 1440))))}`;
  return `${fmtDue(start || due)}${start ? ` to ${fmtDue(due)}` : ''}${b.time ? ', ' + fmtTime(b.time) : ''}`;
}

/** Bars the user can drag: a writable list, and in the day range only timed blocks (whole-day bars move by days). */
const canDrag = (b: Bar, r: TlRange) => canWrite(b.t.listId) && (r !== 'day' || b.block);

function barHtml(b: Bar, span: number, drag: boolean): string {
  const t = b.t, name = esc(t.title || 'Untitled');
  // End handles sit just outside the bar, a 44px hit area each; the track's side gutters (--gut) leave room at the range edges.
  // None on a clipped end. The end handle starts at least 44px after the bar's left edge, past a short bar's min-width.
  // shortcut: after a sideways scroll, the sticky name column covers start handles near it; scroll back to reach them.
  const left = (part: Part) => part === 'start' ? `calc(${b.x} * 100% / ${span} + 2px)` : `max(calc(${b.x + b.w} * 100% / ${span} - 2px), calc(${b.x} * 100% / ${span} + 46px))`;
  const hd = (part: Part) => `<span class="tl-hd ${part === 'start' ? 's' : 'e'}" data-id="${t.id}" data-part="${part}" style="left:${left(part)}" aria-hidden="true"></span>`;
  return `<button class="tl-bar ${t.done ? 'done' : ''} ${b.clipStart ? 'cs' : ''} ${b.clipEnd ? 'ce' : ''}" data-id="${t.id}" ${drag ? 'data-drag aria-describedby="tl-kb"' : ''} style="${pos(b.x, b.w, span)};--ec:${color(t)}" aria-label="${name}, ${esc(whenText(b))}${t.done ? ', done' : ''}">${t.done ? `<span class="ck" aria-hidden="true">${I.check}</span>` : ''}${b.time ? `<span class="tm">${fmtTime(b.time).replace(' ', '')}</span>` : ''}<span class="tt">${name}</span></button>` +
    (drag && !b.clipStart ? hd('start') : '') + (drag && !b.clipEnd ? hd('end') : '');
}

/** `t` after dragging `part` of its bar by `n` steps: days, or `SNAP` minutes for a block. A copy; the caller saves it. */
function moved(t: Task, block: boolean, part: Part, n: number): Task {
  const w = whenOf(t), c = { ...t };
  if (block) {
    const r = dragBlock(toMin(w.time!), t.dur || DEFAULT_DUR, part, n);
    setLocalWhen(c, w.due, fromMin(r.min));
    if (part !== 'move') c.dur = r.dur;
  } else {
    const r = dragSpan(t.start, w.due!, part, n);
    if (part !== 'start') setLocalWhen(c, r.due, w.time); // a start-only drag leaves a pinned due time as stored
    c.start = r.start;
  }
  return c;
}

/** Save a drag, re-render, and say the new dates. */
function commit(id: string, block: boolean, part: Part, n: number, days: string[], refocus: boolean) {
  const here = ui.route === 'timeline', t = S.tasks[id]; // re-read: sync may have replaced the task mid-drag
  // Nothing to save (no task, no step, read-only, or at a limit). A key press keeps the bar and its focus; a pointer drag repaints to drop the preview.
  const skip = () => (refocus ? undefined : here && renderTimeline());
  if (!t || !n || !guard(t)) return skip();
  const c = moved(t, block, part, n);
  if (c.due === t.due && c.time === t.time && c.start === t.start && c.dur === t.dur) return skip();
  Object.assign(t, c);
  touch(t);
  if (!here) return;
  renderTimeline();
  let b = spansInRange([t], days)[0];
  // The bar left the range: follow it, so it stays in view (and keeps focus from the keyboard).
  if (!b) { ui.tlDate = dayOf(whenOf(t).due!); renderTimeline(); b = spansInRange([t], rangeDays(range(), anchor(), prefs.weekStart))[0]; }
  say(`${t.title || 'Untitled'}: ${b ? whenText(b) : fmtDue(whenOf(t).due)}`);
  if (refocus) $('#main').querySelector<HTMLElement>(`.tl-bar[data-id="${CSS.escape(t.id)}"]`)?.focus();
}

/** A polite live region outside #main, so a re-render does not drop the message. Made on the first render, before any message,
 *  because screen readers skip text in a region inserted together with it. */
function liveRegion(): HTMLElement {
  let el = document.getElementById('tl-live');
  if (!el) { el = Object.assign(document.createElement('div'), { id: 'tl-live', className: 'sr-only' }); el.setAttribute('role', 'status'); document.body.append(el); }
  return el;
}
const say = (msg: string) => { liveRegion().textContent = msg; };

export function renderTimeline() {
  liveRegion();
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
      (open ? g.bars.map(b => `<div class="tl-row"><div class="tl-name ${b.t.done ? 'done' : ''} ${ui.sel === b.t.id ? 'on' : ''}" data-id="${b.t.id}" aria-hidden="true">${esc(b.t.title || 'Untitled')}</div>${track(barHtml(b, span, canDrag(b, r)))}</div>`).join('') : '');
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
  // A re-render (a sync after a drag or key move, say) keeps focus on the same control. Bars share data-id with their name cell.
  const was = document.activeElement as HTMLElement | null;
  const fk = was && main.contains(was) ? (was.classList.contains('tl-bar') ? `.tl-bar[data-id="${CSS.escape(was.dataset.id!)}"]` : controlKey(was)) : null;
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
      <p class="sr-only" id="tl-kb">Left and Right arrows move the ${r === 'day' ? 'time by 15 minutes' : 'dates by a day'}. With Shift they move only the start, with Alt only the ${r === 'day' ? 'end' : 'due date'}.</p>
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
  main.querySelectorAll<HTMLElement>('.tl-bar, .tl-name[data-id]').forEach(b => b.onclick = () => { if (!justDragged) select(b.dataset.id!); });
  const barOf = (id: string) => groups.flatMap(g => g.bars).find(b => b.t.id === id);
  main.querySelectorAll<HTMLElement>('.tl-bar[data-drag]').forEach(el => el.onkeydown = e => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const b = barOf(el.dataset.id!); if (!b) return;
    commit(b.t.id, b.block, e.shiftKey ? 'start' : e.altKey ? 'end' : 'move', e.key === 'ArrowLeft' ? -1 : 1, days, true);
  });
  main.querySelector<HTMLElement>('.tl')!.onpointerdown = e => {
    const h = (e.target as HTMLElement).closest<HTMLElement>('.tl-bar[data-drag], .tl-hd');
    const b = h && barOf(h.dataset.id!);
    if (!b || e.button !== 0 || drag) return;
    const tr = h.closest<HTMLElement>('.tl-track')!, unit = b.block ? tr.offsetWidth * SNAP / 1440 : tr.offsetWidth / span;
    startDrag({ b, part: (h.dataset.part as Part) || 'move', el: tr.querySelector<HTMLElement>('.tl-bar')!, tr, unit, days, span, x0: e.clientX, y0: e.clientY, p0: e.clientX - tr.getBoundingClientRect().left, n: 0, active: false, touch: e.pointerType !== 'mouse', pointerId: e.pointerId });
  };
  main.querySelectorAll<HTMLElement>('[data-m]').forEach(b => b.onclick = () => {
    const { name, when, mins } = markInfo(marks[+b.dataset.m!]!.f);
    popover(b, `<h4>${esc(name)}</h4><p class="hint tl-pop">${esc(when)} · <span class="mono">${esc(mins)}</span></p>`, 240);
  });

  if (fk) main.querySelector<HTMLElement>(fk)?.focus({ preventScroll: true });
  const sc = main.querySelector<HTMLElement>('.tl-scroll')!;
  if (keep) { sc.scrollLeft = keep[0]!; sc.scrollTop = keep[1]!; return; }
  // Open on today: its column (or the hour before now) one gutter (--gut) after the sticky name column, so the day before peeks in.
  const tr = sc.querySelector<HTMLElement>('.tl-axis .tl-track')!;
  const at = r === 'day' ? (ti < 0 ? 7 * 60 : Math.max(0, nowMin - 60)) / 1440 * tr.offsetWidth : Math.max(0, ti) * tr.offsetWidth / span;
  sc.scrollLeft = ti < 0 && r !== 'day' ? 0 : at;
}

// ---------- pointer drag ----------

interface Drag {
  b: Bar; part: Part;
  el: HTMLElement; tr: HTMLElement;     // the bar and its track
  unit: number;                          // pixels per step
  days: string[]; span: number;
  x0: number; y0: number; p0: number;   // pointer at the start; p0 is relative to the track, so scrolling while dragging counts
  n: number;                             // steps moved so far
  active: boolean;                       // past the click threshold (mouse) or the long-press (touch)
  touch: boolean;
  timer?: ReturnType<typeof setTimeout>;
  pointerId: number;
}
let drag: Drag | null = null;
let justDragged = false;

function startDrag(d: Drag) {
  drag = d;
  // Touch: a press and hold starts the drag; moving first means the user is scrolling.
  if (d.touch) d.timer = setTimeout(() => { if (drag === d) activate(d); }, 400);
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', cancel);
}

function activate(d: Drag) {
  d.active = true;
  navigator.vibrate?.(10);
  d.el.classList.add('dragging');
  document.body.classList.add('tl-dragging');
}

function onMove(e: PointerEvent) {
  const d = drag; if (!d || e.pointerId !== d.pointerId) return;
  if (!d.tr.isConnected) return cancel(); // a sync re-render replaced the track: its position is gone
  if (!d.touch && e.buttons === 0) return cancel(); // the mouse button came up where we never saw pointerup (outside the window)
  if (!d.active) {
    const moved = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
    if (d.touch) { if (moved > 8) cancel(); return; }
    if (moved < 4) return;
    activate(d);
  }
  e.preventDefault();
  // Scroll sideways near the edges of the scroller.
  const sc = d.tr.closest<HTMLElement>('.tl-scroll')!, r = sc.getBoundingClientRect(), nameW = d.tr.previousElementSibling!.getBoundingClientRect().width;
  if (e.clientX < r.left + nameW + 30) sc.scrollLeft -= 12; else if (e.clientX > r.right - 30) sc.scrollLeft += 12;
  const n = Math.round((e.clientX - d.tr.getBoundingClientRect().left - d.p0) / d.unit);
  if (n === d.n) return;
  d.n = n;
  const b = spansInRange([moved(d.b.t, d.b.block, d.part, n)], d.days)[0];
  d.el.style.opacity = b ? '' : '.4';
  if (b) { d.el.style.left = `calc(${b.x} * 100% / ${d.span})`; d.el.style.width = `calc(${b.w} * 100% / ${d.span} - 4px)`; }
}

function onUp(e: PointerEvent) {
  const d = drag; if (!d || e.pointerId !== d.pointerId) return;
  cleanup();
  if (!d.active || !d.tr.isConnected) return;
  // Long enough for the click a touch release sends after a hold.
  justDragged = true; setTimeout(() => { justDragged = false; }, 400);
  commit(d.b.t.id, d.b.block, d.part, d.n, d.days, false);
}

function cancel(e?: PointerEvent) {
  if (e && e.pointerId !== drag?.pointerId) return; // another finger
  const d = drag; cleanup();
  if (d?.active && ui.route === 'timeline') renderTimeline();
}

function cleanup() {
  const d = drag; drag = null;
  if (d?.timer) clearTimeout(d.timer);
  document.body.classList.remove('tl-dragging');
  removeEventListener('pointermove', onMove);
  removeEventListener('pointerup', onUp);
  removeEventListener('pointercancel', cancel);
}

// While a touch drag is active, stop the page from scrolling under it.
document.addEventListener('touchmove', e => { if (drag?.active) e.preventDefault(); }, { passive: false });
// A hold must not open the system menu (Android, Windows touch); iOS is covered by -webkit-touch-callout.
document.addEventListener('contextmenu', e => { if (drag) { e.preventDefault(); e.stopPropagation(); } }, true);
