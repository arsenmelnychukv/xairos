/** Custom reminder offsets: whole-day offsets keep the wall-clock time across DST, labels, and the notifier. */
import { describe, expect, it } from 'vitest';
import { zonedEpoch } from '../src/lib/dates';
import { MAX_REMINDERS, remLabel, reminderTimes } from '../src/reminders';
import { Scheduler, type PushSub } from '../server/notifier/scheduler';
import type { List, Task } from '../src/types';

const task = (o: Partial<Task> = {}): Task => ({
  id: 't1', title: 'Call Ann', desc: '', listId: 'L', due: null, time: null, priority: 0, tags: [], items: [], done: false, doneAt: null,
  deleted: false, created: 1, order: 1, repeat: null, reminders: [], snooze: null, assignee: null, createdBy: 'u1', ...o,
});
const list = (): List => ({ id: 'L', name: 'Work', color: '0,0,0', ownerId: 'u1', members: {}, order: 0 });
const sub = (o: Partial<PushSub> = {}): PushSub => ({ id: 's1', user: 'u1', endpoint: 'https://fcm.googleapis.com/x', p256dh: '', auth: '', tz: 'UTC', created: 0, ...o });
/** Wall-clock "YYYY-MM-DD HH:mm" of an instant in a zone. */
const wall = (at: number, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
const at = (t: Task, tz: string, i = 0) => reminderTimes(t, tz)[i]!.at;

describe('reminderTimes offsets', () => {
  it('a custom minute offset fires that many minutes before due', () => {
    const t = task({ due: '2026-07-01', time: '09:00', reminders: [10] });
    expect(zonedEpoch('2026-07-01', 9, 0, 'Europe/Berlin') - at(t, 'Europe/Berlin')).toBe(10 * 6e4);
  });

  it.each([
    ['Europe/Berlin', '2026-03-29', '2026-03-30', '2026-03-29', '2026-03-28'],
    ['Europe/Berlin', '2026-10-25', '2026-10-26', '2026-10-25', '2026-10-24'],
    ['America/New_York', '2026-03-08', '2026-03-09', '2026-03-08', '2026-03-07'],
    ['America/New_York', '2026-11-01', '2026-11-02', '2026-11-01', '2026-10-31'],
  ])('whole-day offsets keep 09:00 local across the %s change on %s', (tz, _change, due, day1, day2) => {
    const t = task({ due, time: '09:00', reminders: [1440, 2880] });
    expect(wall(at(t, tz, 0), tz)).toBe(`${day1} 09:00`);
    expect(wall(at(t, tz, 1), tz)).toBe(`${day2} 09:00`);
    // the 2-day offset spans the change, so it is not a fixed 48 h
    expect(zonedEpoch(due, 9, 0, tz) - at(t, tz, 1)).not.toBe(2880 * 6e4);
  });

  it.each([['Europe/Berlin', '2026-03-30'], ['America/New_York', '2026-11-02']])('a non-whole-day offset stays a fixed span across DST in %s', (tz, due) => {
    const t = task({ due, time: '09:00', reminders: [1500] });
    expect(zonedEpoch(due, 9, 0, tz) - at(t, tz)).toBe(1500 * 6e4);
  });

  it('a pinned-zone task follows its own zone, not the device zone', () => {
    const t = task({ due: '2026-03-29', time: '09:00', tz: 'Europe/Berlin', reminders: [1440] });
    for (const device of ['America/New_York', 'Asia/Tokyo', 'UTC']) {
      expect(wall(at(t, device), 'Europe/Berlin')).toBe('2026-03-28 09:00');
    }
    expect(at(t, 'Asia/Tokyo')).toBe(at(t, 'America/New_York'));
  });

  it('an untimed task with a 1-day offset fires at 09:00 the day before', () => {
    const t = task({ due: '2026-03-29', reminders: [1440] });
    expect(wall(at(t, 'Europe/Berlin'), 'Europe/Berlin')).toBe('2026-03-28 09:00');
  });

  it('keys keep their shape for whole-day offsets', () => {
    expect(reminderTimes(task({ due: '2026-03-30', time: '09:00', reminders: [1440, 2880, 10] }), 'UTC').map(r => r.key))
      .toEqual(['t1|2026-03-30|09:00|1440', 't1|2026-03-30|09:00|2880', 't1|2026-03-30|09:00|10']);
    expect(reminderTimes(task({ due: '2026-03-30', reminders: [1440] }), 'UTC')[0]!.key).toBe('t1|2026-03-30||1440');
  });

  it('on-time stays at the due instant', () => {
    expect(at(task({ due: '2026-03-30', time: '09:00', reminders: [0] }), 'Europe/Berlin')).toBe(zonedEpoch('2026-03-30', 9, 0, 'Europe/Berlin'));
  });
});

describe('remLabel', () => {
  it.each([
    [0, 'On time'], [5, '5 minutes early'], [1, '1 minute early'], [10, '10 minutes early'], [60, '1 hour early'], [120, '2 hours early'],
    [90, '1 hour 30 minutes early'], [1440, '1 day early'], [2880, '2 days early'], [1500, '1 day 1 hour early'],
  ])('%i -> %s', (m, s) => expect(remLabel(m)).toBe(s));

  it('caps at 5', () => expect(MAX_REMINDERS).toBe(5));
});

describe('notifier Scheduler with a custom offset', () => {
  it('sends a 10-minute reminder once per device, and not again after mark', () => {
    const due = Date.parse('2026-11-05T09:00:00Z');
    const s = new Scheduler({ floor: 1 });
    s.apply({ checkpoint: 1, lists: [list()], tasks: [task({ due: '2026-11-05', time: '09:00', reminders: [10] })], subs: [sub(), sub({ id: 's2' })] });
    expect(s.due(due - 11 * 6e4)).toHaveLength(0);
    const d = s.due(due - 10 * 6e4 + 1000);
    expect(d.map(x => x.sub.id)).toEqual(['s1', 's2']);
    d.forEach(x => s.mark(x.key));
    expect(s.due(due - 5 * 6e4)).toHaveLength(0);
  });
});
