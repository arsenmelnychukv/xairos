/**
 * Daily digest content: counts of today's tasks, overdue tasks and open habits.
 * Pure: the notifier (push) and the app (toast) both build it from their data.
 */
import type { Habit, List, Task, Ymd } from './types';
import { stillDue } from './habits';
import { wallAt, when } from './lib/tz';
import { zonedEpoch } from './lib/dates';

export interface DigestCounts { due: number; overdue: number; habits: number }

/** Who a task is for: its assignee if on the list, otherwise everyone on the list. */
export function recipients(t: Task, L: List | undefined): string[] {
  if (!L) return [];
  const people = [L.ownerId, ...Object.keys(L.members || {})];
  if (t.assignee) return people.includes(t.assignee) ? [t.assignee] : [];
  return people;
}

/** Counts for `user` on `today` (a date in `tz`). Null when all are zero. */
export function digestCounts(tasks: Iterable<Task>, listOf: (id: string) => List | undefined, habits: Iterable<Habit>,
  user: string, today: Ymd, tz: string, weekStart = 1): DigestCounts | null {
  const c: DigestCounts = { due: 0, overdue: 0, habits: 0 };
  for (const t of tasks) {
    if (t.done || t.deleted || t.removed || !recipients(t, listOf(t.listId)).includes(user)) continue;
    const due = when(t, tz).due;
    if (due === today) c.due++;
    else if (due && due < today) c.overdue++;
  }
  for (const h of habits) if (h.ownerId === user && !h.removed && stillDue(h, today, weekStart)) c.habits++;
  return c.due || c.overdue || c.habits ? c : null;
}

/** A digest time, "HH:MM" (24 h). */
export const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * The in-app toast at `now`: the local day it is for, and its text ('' when there is
 * nothing to report; the day still counts as shown). Null when the digest is off,
 * before the digest time, or once `shown` is that day. Throws on a zone the runtime does not know.
 */
export function digestToast(now: number, s: { on: boolean; time: string; tz: string }, shown: Ymd | null,
  counts: (today: Ymd) => DigestCounts | null): { day: Ymd; text: string } | null {
  if (!s.on || !s.tz || !HHMM.test(s.time)) return null;
  const today = wallAt(now, s.tz).due;
  const [hh, mm] = s.time.split(':').map(Number);
  if (!(now >= zonedEpoch(today, hh!, mm!, s.tz)) || shown === today) return null;
  const c = counts(today);
  return { day: today, text: c ? digestText(c) : '' };
}

/** "3 due today · 1 overdue · 2 habits open", zero parts left out. */
export function digestText(c: DigestCounts): string {
  return [
    c.due ? `${c.due} due today` : '',
    c.overdue ? `${c.overdue} overdue` : '',
    c.habits ? `${c.habits} habit${c.habits === 1 ? '' : 's'} open` : '',
  ].filter(Boolean).join(' · ');
}
