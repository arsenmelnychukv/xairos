/** Pure reminder scheduling: when each reminder of a task is due. */
import type { Task } from './types';
import { addDays, parseYmd, ymd, zonedEpoch } from './lib/dates';

export interface ReminderTime { key: string; at: number }

/** Most reminders the picker lets a task hold. Synced extras are kept, only adding is blocked. */
export const MAX_REMINDERS = 5;

/** Offset in minutes as text: 0 "On time", 10 "10 minutes early", 90 "1 hour 30 minutes early". */
export function remLabel(m: number): string {
  if (!m) return 'On time';
  const part = (n: number, u: string) => (n ? [`${n} ${u}${n === 1 ? '' : 's'}`] : []);
  return [...part(Math.floor(m / 1440), 'day'), ...part(Math.floor((m % 1440) / 60), 'hour'), ...part(m % 60, 'minute')].join(' ') + ' early';
}

/**
 * Untimed tasks remind at 9:00. Keys change when the date or time changes, so
 * a moved task reminds again. Floating times happen in `tz` (an IANA zone such
 * as "Europe/Berlin"), or in this device's zone when omitted. A task with a
 * pinned zone (`t.tz`) happens in that zone.
 */
export function reminderTimes(t: Task, tz?: string): ReminderTime[] {
  const out: ReminderTime[] = [];
  if (t.done || t.deleted || t.removed) return out;
  if (t.due && t.reminders?.length) {
    const [hh, mm] = t.time ? t.time.split(':').map(Number) : [9, 0];
    // A pinned task happens at its own zone's wall time, whatever the device's zone.
    const base = zonedEpoch(t.due, hh!, mm!, (t.time && t.tz) || tz);
    const pin = t.time && t.tz ? '@' + t.tz : ''; // re-pinning moves the time, so it reminds again
    const zone = (t.time && t.tz) || tz;
    for (const m of t.reminders) {
      // Whole days keep the due wall-clock time across a DST change; other offsets are fixed minutes.
      const at = m > 0 && m % 1440 === 0 ? zonedEpoch(ymd(addDays(parseYmd(t.due), -m / 1440)), hh!, mm!, zone) : base - m * 6e4;
      out.push({ key: `${t.id}|${t.due}|${t.time || ''}${pin}|${m}`, at });
    }
  }
  if (t.snooze) out.push({ key: `${t.id}|snooze|${t.snooze}`, at: t.snooze });
  return out;
}
