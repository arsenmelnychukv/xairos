/**
 * Pure timeline logic: which days a range covers, where each task's span and
 * each focus session sits on that axis, and the start-date rules.
 * src/views/timeline.ts draws it.
 *
 * Positions are in day columns: x = 2.5 is the middle of the third day. In the
 * day range there is one column and fractions of it are hours.
 */
import type { FocusRecord, Task, Ymd } from './types';
import { addDays, parseYmd, ymd } from './lib/dates';
import { when } from './lib/tz';
import { DEFAULT_DUR, SNAP, clampMin, toMin, weekStartOf } from './calendar';

export type TlRange = 'day' | 'week' | '2week' | 'month';
export const TL_RANGES: TlRange[] = ['day', 'week', '2week', 'month'];

/** Whole days from `a` to `b` (negative when `b` is earlier). Rounded, so DST days count as one. */
export const daysBetween = (a: Ymd, b: Ymd): number => Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 864e5);

/** The local days a range shows around `anchor`. `weekStart`: 1 = Monday, 0 = Sunday. */
export function rangeDays(range: TlRange, anchor: Date, weekStart: number): Ymd[] {
  let first: Date, n: number;
  if (range === 'day') { first = new Date(anchor); first.setHours(0, 0, 0, 0); n = 1; }
  else if (range === 'month') { first = new Date(anchor.getFullYear(), anchor.getMonth(), 1); n = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate(); }
  else { first = weekStartOf(anchor, weekStart); n = range === 'week' ? 7 : 14; }
  return Array.from({ length: n }, (_, i) => ymd(addDays(first, i)));
}

/** Move the anchor one range back (-1) or forward (1). */
export function stepAnchor(range: TlRange, anchor: Date, dir: number): Date {
  if (range === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1);
  return addDays(anchor, dir * (range === 'day' ? 1 : range === 'week' ? 7 : 14));
}

export interface Bar {
  t: Task;
  /** Left edge and width in day columns. */
  x: number; w: number;
  /** The span goes on before or after the visible range. */
  clipStart: boolean; clipEnd: boolean;
  /** The due time shown on the bar, in this device's zone. */
  time: string | null;
  /** Day range only: placed at its hour on the due day, not a whole-day bar. */
  block: boolean;
}

/**
 * Task spans that overlap `days`. A task spans `start`..`due` inclusive, or
 * its due day alone. No due date: not shown. Only the stored task, never
 * future repeats. In the day range a timed task sits at its hour, `dur` long.
 */
export function spansInRange(tasks: Task[], days: Ymd[], viewTz?: string): Bar[] {
  const from = days[0]!, to = days[days.length - 1]!, hours = days.length === 1;
  const out: Bar[] = [];
  for (const t of tasks) {
    if (!t.due) continue;
    const w = when(t, viewTz), due = w.due!;
    const start = t.start && t.start < due ? t.start : due;
    if (due < from || start > to) continue;
    if (hours && w.time && due === from) {
      const m = toMin(w.time), len = Math.min(1440 - m, Math.max(1, t.dur || DEFAULT_DUR));
      out.push({ t, x: m / 1440, w: len / 1440, clipStart: false, clipEnd: false, time: w.time, block: true });
      continue;
    }
    const a = start < from ? 0 : daysBetween(from, start), b = due > to ? days.length - 1 : daysBetween(from, due);
    out.push({ t, x: a, w: b - a + 1, clipStart: start < from, clipEnd: due > to, time: w.time, block: false });
  }
  return out.sort((p, q) => p.x - q.x || q.w - p.w || (p.t.title || '').localeCompare(q.t.title || ''));
}

export interface Group { listId: string; bars: Bar[] }

/** Bars grouped by list in `listOrder` (the sidebar's order). Lists not in it follow, in first-seen order. */
export function groupByList(bars: Bar[], listOrder: string[]): Group[] {
  const m = new Map<string, Bar[]>();
  for (const id of listOrder) m.set(id, []);
  for (const b of bars) { if (!m.has(b.t.listId)) m.set(b.t.listId, []); m.get(b.t.listId)!.push(b); }
  return [...m].filter(([, bs]) => bs.length).map(([listId, bs]) => ({ listId, bars: bs }));
}

export interface Mark { f: FocusRecord; x: number; w: number }

/** Focus sessions that start on one of `days`, placed at their local start time; width is their share of a day. */
export function focusMarks(recs: FocusRecord[], days: Ymd[]): Mark[] {
  const out: Mark[] = [];
  for (const f of recs) {
    if (f.removed) continue;
    const d = new Date(f.start), col = days.indexOf(ymd(d));
    if (col < 0) continue;
    // Wall-clock minutes over 1440, like the 24-label hour axis and task blocks, so on a DST day a mark still sits on its hour label.
    const x = col + (d.getHours() * 60 + d.getMinutes()) / 1440;
    out.push({ f, x, w: Math.min(days.length - x, Math.max(0, f.mins) / 1440) });
  }
  return out.sort((a, b) => a.x - b.x);
}

// ---------- start-date rules (display only: nothing else reads `start`) ----------

/** A start date kept only while it is on or before the due date. */
export const fitStart = (start: Ymd | null | undefined, due: Ymd | null): Ymd | null => (start && due && start <= due ? start : null);

/** When a repeating task moves from `oldDue` to `newDue`, its start moves by as many days, so the span keeps its length. */
export function shiftStart(start: Ymd | null | undefined, oldDue: Ymd, newDue: Ymd): Ymd | null {
  if (!start) return null;
  return fitStart(ymd(addDays(parseYmd(start), daysBetween(oldDue, newDue))), newDue);
}

// ---------- dragging a bar (src/views/timeline.ts) ----------

/** What a drag moves: the whole bar, or only its start or end. */
export type Part = 'move' | 'start' | 'end';

const plus = (d: Ymd, n: number): Ymd => ymd(addDays(parseYmd(d), n));

/**
 * A span's dates after dragging `part` by `n` days. An end stops at the other
 * end, so the start is never after the due date; a span that closes to one day
 * drops its start. A repeating task moves only this occurrence, like an edit.
 */
export function dragSpan(start: Ymd | null | undefined, due: Ymd, part: Part, n: number): { start: Ymd | null; due: Ymd } {
  const s = start && start < due ? start : due;
  if (part === 'move') return { start: s < due ? plus(s, n) : null, due: plus(due, n) };
  if (part === 'start') { const a = plus(s, n) < due ? plus(s, n) : due; return { start: a < due ? a : null, due }; }
  const b = plus(due, n) > s ? plus(due, n) : s;
  return { start: s < b ? s : null, due: b };
}

/** A timed block (day range) after dragging `part` by `n` steps of `SNAP` minutes: it stays inside its day and at least one step long. */
export function dragBlock(min: number, dur: number, part: Part, n: number): { min: number; dur: number } {
  const d = n * SNAP, end = Math.min(1440, min + Math.max(SNAP, dur)); // a block under one step counts as one step
  // Clamp by the part inside the day, so a block that runs past midnight never jumps back on a move.
  if (part === 'move') return { min: clampMin(min + d, Math.min(dur, 1440 - min)), dur };
  if (part === 'end') return { min, dur: Math.max(SNAP, Math.min(1440 - min, end - min + d)) };
  const m = Math.max(0, Math.min(end - SNAP, min + d));
  return { min: m, dur: end - m };
}
