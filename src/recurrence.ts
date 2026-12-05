import type { RepeatRule, Task, Ymd } from './types';
import { DOW, addDays, fmtDue, parseYmd, todayD, ymd } from './lib/dates';

/** Add n months, clamping to the month's last day (Jan 31 + 1 month = Feb 28/29). */
export function addMonthsClamp(d: Date, n: number, dom?: number): Date {
  const y = d.getFullYear(), m = d.getMonth() + n;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(dom || d.getDate(), last));
}

/**
 * Monthly forms beyond a day of month: nth or last weekday, last working day. "Last day" is plain `dom: 31`,
 * which clamps to the month end, so older app and server builds read every stored rule safely.
 */
const isMonthForm = (r: RepeatRule) => r.freq === 'monthly' && (!!r.lastWorkday || (!!r.nth && !!r.byDay?.length));

/** The day a monthly rule lands on in month `m` of year `y` (`m` may overflow, as in `Date`). */
function inMonth(r: RepeatRule, y: number, m: number): Date {
  const last = new Date(y, m + 1, 0);
  if (r.lastWorkday) return addDays(last, -(last.getDay() === 0 ? 2 : last.getDay() === 6 ? 1 : 0));
  if (!isMonthForm(r)) return new Date(y, m, Math.min(r.dom || 1, last.getDate()));
  const wd = r.byDay![0]!;
  if (r.nth === -1) return addDays(last, -((last.getDay() - wd + 7) % 7));
  const first = new Date(y, m, 1);
  return addDays(first, (wd - first.getDay() + 7) % 7 + 7 * (r.nth! - 1));
}

const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', [-1]: 'last' } as Record<number, string>;
export type MonthForm = 'dom' | 'nth' | 'lastwd' | 'lastday' | 'workday';

/** The monthly "On" choices for a date: day N (not 31, the same as last day), nth weekday (days 1–28), last weekday (last 7 days), last day, last working day. */
export function monthForms(due: Ymd): [MonthForm, string][] {
  const d = parseYmd(due), day = d.getDate(), len = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const out: [MonthForm, string][] = day < 31 ? [['dom', `Day ${day}`]] : [];
  if (day <= 28) out.push(['nth', `${ORD[Math.ceil(day / 7)]} ${DOW[d.getDay()]}`]);
  if (day > len - 7) out.push(['lastwd', `Last ${DOW[d.getDay()]}`]);
  out.push(['lastday', 'Last day of the month'], ['workday', 'Last working day']);
  return out;
}

/** Rule fields for a monthly form anchored on `due`. */
export function monthRule(form: MonthForm, due: Ymd): Pick<RepeatRule, 'nth' | 'byDay' | 'dom' | 'lastWorkday'> {
  const d = parseYmd(due);
  switch (form) {
    case 'nth': return { nth: Math.ceil(d.getDate() / 7) as 1 | 2 | 3 | 4, byDay: [d.getDay()], dom: d.getDate() };
    case 'lastwd': return { nth: -1, byDay: [d.getDay()], dom: d.getDate() };
    case 'lastday': return { dom: 31 };
    case 'workday': return { lastWorkday: true, dom: d.getDate() };
    default: return { dom: d.getDate() };
  }
}

/** What the date picker's repeat controls hold. */
export interface PickerRepeat {
  /** The Repeat select: none, daily, weekdays, weekly, monthly, yearly or custom. */
  repeat: string;
  /** Custom: every `every` of `unit`. */
  unit: RepeatRule['freq'];
  every: number;
  byDay: number[];
  fromCompletion: boolean;
  ends: 'never' | 'date' | 'count';
  until: Ymd;
  count: number;
  form: MonthForm;
  /** The date the monthly form is read from. */
  anchor: Ymd;
  done: number;
}

/** The rule the picker's controls describe, or null for Never. Keeps `done`, and only the chosen end. */
export function pickerRule(i: PickerRepeat): RepeatRule | null {
  if (i.repeat === 'none') return null;
  const freq = (i.repeat === 'weekdays' ? 'weekly' : i.repeat === 'custom' ? i.unit : i.repeat) as RepeatRule['freq'];
  const rule: RepeatRule = {
    freq, interval: i.repeat === 'custom' ? Math.max(1, Math.floor(i.every) || 1) : 1,
    byDay: i.repeat === 'weekdays' ? [1, 2, 3, 4, 5] : (freq === 'weekly' ? [...i.byDay].sort() : undefined),
    from: i.fromCompletion ? 'completion' : 'due',
    until: i.ends === 'date' ? i.until || null : null,
    count: i.ends === 'count' ? Math.floor(i.count) || null : null,
    done: i.done,
  };
  // A form the anchor date cannot have (a "5th Tue", a "last" weekday early in the month) falls back to its day (31 is the last day).
  if (freq === 'monthly') Object.assign(rule, monthRule(monthForms(i.anchor).some(f => f[0] === i.form) ? i.form : 'dom', i.anchor));
  return rule;
}

/** Which end a stored rule has, for the picker's Ends select. */
export const endsOf = (r: RepeatRule | null | undefined): PickerRepeat['ends'] => r?.until ? 'date' : r?.count ? 'count' : 'never';

export const monthFormOf = (r: RepeatRule | null | undefined): MonthForm =>
  !r || r.freq !== 'monthly' ? 'dom' : r.lastWorkday ? 'workday' : r.nth === -1 ? 'lastwd' : r.nth ? 'nth' : r.dom === 31 ? 'lastday' : 'dom';

/** The occurrence after `fromYmd` for this rule. */
export function nextDue(rule: RepeatRule, fromYmd: Ymd): Ymd {
  const d = parseYmd(fromYmd), iv = Math.max(1, rule.interval || 1);
  switch (rule.freq) {
    case 'daily': return ymd(addDays(d, iv));
    case 'weekly': {
      const days = rule.byDay?.length ? rule.byDay : [d.getDay()];
      const weekStart = (x: Date) => addDays(x, -x.getDay()).getTime();
      for (let i = 1; i <= 7; i++) {
        const c = addDays(d, i);
        if (days.includes(c.getDay())) return ymd(weekStart(c) !== weekStart(d) ? addDays(c, (iv - 1) * 7) : c);
      }
      return ymd(addDays(d, 7 * iv));
    }
    case 'monthly': return ymd(isMonthForm(rule) ? inMonth(rule, d.getFullYear(), d.getMonth() + iv) : addMonthsClamp(d, iv, rule.dom));
    case 'yearly': return ymd(addMonthsClamp(d, 12 * iv, rule.dom));
  }
  return ymd(addDays(d, 1));
}

export function repeatLabel(r: RepeatRule | null | undefined): string {
  if (!r) return '';
  const iv = r.interval || 1, days = (r.byDay || []).slice().sort();
  let s: string;
  if (r.freq === 'daily') s = iv === 1 ? 'Daily' : `Every ${iv} days`;
  else if (r.freq === 'weekly') {
    if (iv === 1 && days.join() === '1,2,3,4,5') s = 'Weekdays';
    else s = (iv === 1 ? 'Weekly' : `Every ${iv} weeks`) + (days.length ? ' on ' + days.map(x => DOW[x]).join(', ') : '');
  } else if (r.freq === 'monthly') {
    const on = r.lastWorkday ? ' on the last working day' : isMonthForm(r) ? ` on the ${ORD[r.nth!]} ${DOW[r.byDay![0]!]}`
      : r.dom === 31 ? ' on the last day' : r.dom ? ` on day ${r.dom}` : '';
    s = (iv === 1 ? 'Monthly' : `Every ${iv} months`) + on;
  } else s = iv === 1 ? 'Yearly' : `Every ${iv} years`;
  if (r.from === 'completion') s += ' (after completion)';
  if (r.until) s += `, until ${fmtDue(r.until)}`;
  else if (r.count) s += `, ${r.count} times`;
  return s;
}

/** First date (today or later) the rule lands on. */
export function firstOccurrence(rule: RepeatRule, today: Date = todayD()): Ymd {
  const t0 = today;
  if (rule.freq === 'weekly' && rule.byDay?.length) {
    for (let i = 0; i < 7; i++) { const c = addDays(t0, i); if (rule.byDay.includes(c.getDay())) return ymd(c); }
  }
  if (rule.freq === 'monthly' && (isMonthForm(rule) || rule.dom)) {
    const c = inMonth(rule, t0.getFullYear(), t0.getMonth());
    return ymd(c < t0 ? inMonth(rule, t0.getFullYear(), t0.getMonth() + 1) : c);
  }
  return ymd(t0);
}

/** The next `n` dates of a series, starting at `due`, stopping at until or count (for the picker preview). */
export function upcoming(rule: RepeatRule, due: Ymd, n = 5): Ymd[] {
  const out: Ymd[] = [];
  for (let d = due, k = rule.done || 0; out.length < n; d = nextDue(rule, d), k++) {
    if ((rule.until && d > rule.until) || (rule.count && k >= rule.count)) break;
    out.push(d);
  }
  return out;
}

/** Future occurrences of a repeating task between two dates (for calendar ghosts). */
export function occurrences(t: Pick<Task, 'repeat' | 'due' | 'done'>, fromY: Ymd, toY: Ymd): Ymd[] {
  const out: Ymd[] = [];
  if (!t.repeat || !t.due || t.done || t.repeat.from === 'completion') return out;
  let d = t.due, n = t.repeat.done || 0;
  for (let i = 0; i < 120; i++) {
    d = nextDue(t.repeat, d); n++;
    if (d > toY) break;
    if (t.repeat.until && d > t.repeat.until) break;
    if (t.repeat.count && n >= t.repeat.count) break;
    if (d >= fromY) out.push(d);
  }
  return out;
}

/** Where a repeating task moves when completed on `today`. `finished` means the series ends. */
export function advanceRepeat(rule: RepeatRule, due: Ymd, today: Ymd): { next: Ymd; finished: boolean } {
  let next = nextDue(rule, rule.from === 'completion' ? today : due);
  if (rule.from !== 'completion') while (next < today && next < (rule.until || '9999')) next = nextDue(rule, next); // skip missed
  const finished = !!(rule.until && next > rule.until) || !!(rule.count && (rule.done || 0) + 1 >= rule.count);
  return { next, finished };
}

/** What completing or skipping a repeating task on `today` changes. `next` is null when the series ended (the task becomes done). */
export function repeatStep(t: Pick<Task, 'repeat' | 'due' | 'items'>, today: Ymd): { next: Ymd | null; patch: Partial<Task> } {
  const r = t.repeat!, { next, finished } = advanceRepeat(r, t.due!, today);
  if (finished) return { next: null, patch: { done: true, doneAt: Date.now(), snooze: null } };
  return { next, patch: { due: next, snooze: null, items: (t.items || []).map(i => ({ ...i, done: false })), repeat: { ...r, done: (r.done || 0) + 1 } } };
}

/** Whether saving the picker asks "Only this one / This and future": only the date of a due-based repeat changed. */
export const asksScope = (r: RepeatRule | null | undefined, ruleTouched: boolean, oldDue: Ymd | null, newDue: Ymd | null): boolean =>
  !!r && !ruleTouched && r.from !== 'completion' && !!oldDue && !!newDue && oldDue !== newDue;

/**
 * The rule the picker saves. Untouched rule controls keep the stored rule exactly, so only this date moves
 * (shortcuts, "Only this one", or nothing changed). Touched controls or "This and future" take the rebuilt rule.
 */
export const savedRule = (stored: RepeatRule | null | undefined, built: RepeatRule, ruleTouched: boolean, scope?: 'this' | 'all'): { rule: RepeatRule; kept: boolean } =>
  stored && !ruleTouched && scope !== 'all' ? { rule: { ...stored }, kept: true } : { rule: built, kept: false };
