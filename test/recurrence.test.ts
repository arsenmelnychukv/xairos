import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PickerRepeat, addMonthsClamp, advanceRepeat, asksScope, endsOf, savedRule, firstOccurrence, monthFormOf, monthForms, monthRule, nextDue, occurrences, pickerRule, repeatLabel, repeatStep, upcoming } from '../src/recurrence';
import type { RepeatRule } from '../src/types';

const daily: RepeatRule = { freq: 'daily', interval: 1 };
const weekdays: RepeatRule = { freq: 'weekly', interval: 1, byDay: [1, 2, 3, 4, 5] };

describe('nextDue', () => {
  it('daily, every n days', () => {
    expect(nextDue(daily, '2026-11-05')).toBe('2026-11-06');
    expect(nextDue({ freq: 'daily', interval: 3 }, '2026-11-30')).toBe('2026-12-03');
  });

  it('weekdays: Friday goes to Monday', () => {
    expect(nextDue(weekdays, '2026-11-06')).toBe('2026-11-09'); // Fri -> Mon
    expect(nextDue(weekdays, '2026-11-09')).toBe('2026-11-10'); // Mon -> Tue
  });

  it('weekly without byDay keeps the weekday', () => {
    expect(nextDue({ freq: 'weekly', interval: 1 }, '2026-11-05')).toBe('2026-11-12');
  });

  it('every 2 weeks on Mon and Thu', () => {
    const r: RepeatRule = { freq: 'weekly', interval: 2, byDay: [1, 4] };
    expect(nextDue(r, '2026-11-02')).toBe('2026-11-05'); // Mon -> Thu, same week
    expect(nextDue(r, '2026-11-05')).toBe('2026-11-16'); // Thu -> Mon two weeks on
  });

  it('every 2 weeks, single day', () => {
    expect(nextDue({ freq: 'weekly', interval: 2, byDay: [4] }, '2026-11-05')).toBe('2026-11-19');
  });

  it('monthly clamps to the month end and keeps dom', () => {
    const r: RepeatRule = { freq: 'monthly', interval: 1, dom: 31 };
    expect(nextDue(r, '2026-01-31')).toBe('2026-02-28');
    expect(nextDue(r, '2026-02-28')).toBe('2026-03-31');
    expect(nextDue(r, '2026-03-31')).toBe('2026-04-30');
  });

  it('monthly in a leap year', () => {
    expect(nextDue({ freq: 'monthly', interval: 1, dom: 31 }, '2028-01-31')).toBe('2028-02-29');
  });

  it('yearly from Feb 29 clamps, then returns to Feb 29', () => {
    const r: RepeatRule = { freq: 'yearly', interval: 1, dom: 29 };
    expect(nextDue(r, '2028-02-29')).toBe('2029-02-28');
    expect(nextDue({ ...r, interval: 4 }, '2028-02-29')).toBe('2032-02-29');
  });

  it('crosses a year boundary', () => {
    expect(nextDue({ freq: 'monthly', interval: 1, dom: 15 }, '2026-12-15')).toBe('2027-01-15');
  });

  it('is not shifted by a DST change', () => {
    // EU clocks change on 2026-10-25 and US on 2026-11-01; date math must stay on calendar days.
    expect(nextDue(daily, '2026-10-24')).toBe('2026-10-25');
    expect(nextDue(daily, '2026-10-25')).toBe('2026-10-26');
    expect(nextDue(daily, '2026-03-29')).toBe('2026-03-30');
  });
});

describe('with a fixed today', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 5, 10, 0)); }); // Thu 2026-11-05
  afterEach(() => { vi.useRealTimers(); });

  it('firstOccurrence picks the next matching weekday', () => {
    expect(firstOccurrence(weekdays)).toBe('2026-11-05');
    expect(firstOccurrence({ freq: 'weekly', byDay: [6] })).toBe('2026-11-07');
    expect(firstOccurrence(daily)).toBe('2026-11-05');
  });

  it('advanceRepeat skips missed occurrences', () => {
    expect(advanceRepeat(daily, '2026-11-01', '2026-11-05')).toEqual({ next: '2026-11-05', finished: false });
  });

  it('advanceRepeat from completion counts from today', () => {
    const r: RepeatRule = { freq: 'daily', interval: 3, from: 'completion' };
    expect(advanceRepeat(r, '2026-10-01', '2026-11-05').next).toBe('2026-11-08');
  });

  it('advanceRepeat ends at until and count', () => {
    expect(advanceRepeat({ ...daily, until: '2026-11-05' }, '2026-11-05', '2026-11-05').finished).toBe(true);
    expect(advanceRepeat({ ...daily, count: 3, done: 2 }, '2026-11-05', '2026-11-05').finished).toBe(true);
    expect(advanceRepeat({ ...daily, count: 3, done: 1 }, '2026-11-05', '2026-11-05').finished).toBe(false);
  });

  it('repeatLabel', () => {
    expect(repeatLabel(weekdays)).toBe('Weekdays');
    expect(repeatLabel({ freq: 'weekly', interval: 2, byDay: [1, 4] })).toBe('Every 2 weeks on Mon, Thu');
    expect(repeatLabel({ freq: 'monthly', interval: 1, dom: 1 })).toBe('Monthly on day 1');
    expect(repeatLabel({ freq: 'daily', interval: 3, from: 'completion' })).toBe('Every 3 days (after completion)');
    expect(repeatLabel({ ...daily, until: '2026-11-20' })).toBe('Daily, until Nov 20');
  });
});

describe('occurrences', () => {
  it('lists upcoming dates in range, after the due date', () => {
    const t = { repeat: { freq: 'weekly', interval: 1, byDay: [1] } as RepeatRule, due: '2026-11-02', done: false };
    expect(occurrences(t, '2026-11-01', '2026-11-30')).toEqual(['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
  });

  it('respects until and count, and skips completion-based rules', () => {
    const base = { due: '2026-11-01', done: false };
    expect(occurrences({ ...base, repeat: { ...daily, until: '2026-11-03' } }, '2026-11-01', '2026-11-30')).toEqual(['2026-11-02', '2026-11-03']);
    expect(occurrences({ ...base, repeat: { ...daily, count: 3 } }, '2026-11-01', '2026-11-30')).toEqual(['2026-11-02', '2026-11-03']); // due + 2 more
    expect(occurrences({ ...base, repeat: { ...daily, from: 'completion' } }, '2026-11-01', '2026-11-30')).toEqual([]);
  });
});

describe('addMonthsClamp', () => {
  it('clamps Jan 31 + 1', () => {
    const d = addMonthsClamp(new Date(2026, 0, 31), 1);
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 1, 28]);
  });
});

const nthR = (nth: 1 | 2 | 3 | 4 | -1, wd: number, interval = 1): RepeatRule => ({ freq: 'monthly', interval, nth, byDay: [wd] });
const lastDay: RepeatRule = { freq: 'monthly', interval: 1, dom: 31 };
const workday: RepeatRule = { freq: 'monthly', interval: 1, lastWorkday: true };

describe('monthly forms: nextDue', () => {
  it('nth weekday when it falls on the 1st and on the 7th', () => {
    expect(nextDue(nthR(1, 2), '2026-08-04')).toBe('2026-09-01'); // Sep starts on a Tuesday
    expect(nextDue(nthR(1, 2), '2026-09-01')).toBe('2026-10-06');
    expect(nextDue(nthR(1, 2), '2026-03-03')).toBe('2026-04-07'); // Apr starts on a Wednesday
  });

  it('nth weekday across a year boundary', () => {
    expect(nextDue(nthR(2, 2), '2026-12-08')).toBe('2027-01-12');
    expect(nextDue(nthR(4, 4), '2026-10-22')).toBe('2026-11-26');
  });

  it('last Friday in 5- and 4-Friday months', () => {
    expect(nextDue(nthR(-1, 5), '2026-06-26')).toBe('2026-07-31'); // July has 5 Fridays
    expect(nextDue(nthR(-1, 5), '2026-07-31')).toBe('2026-08-28'); // August has 4
  });

  it('last day of the month, incl. leap years and a year boundary', () => {
    expect(nextDue(lastDay, '2026-01-31')).toBe('2026-02-28');
    expect(nextDue(lastDay, '2026-02-28')).toBe('2026-03-31');
    expect(nextDue(lastDay, '2026-03-31')).toBe('2026-04-30');
    expect(nextDue(lastDay, '2028-01-31')).toBe('2028-02-29');
    expect(nextDue(lastDay, '2026-12-31')).toBe('2027-01-31');
  });

  it('last working day when the month ends on a weekend', () => {
    expect(nextDue(workday, '2025-12-31')).toBe('2026-01-30'); // Jan 31 is a Saturday
    expect(nextDue(workday, '2026-04-30')).toBe('2026-05-29'); // May 31 is a Sunday
    expect(nextDue(workday, '2026-05-29')).toBe('2026-06-30'); // Jun 30 is a Tuesday
  });

  it('every 2 months', () => {
    expect(nextDue({ ...lastDay, interval: 2 }, '2026-01-31')).toBe('2026-03-31');
    expect(nextDue(nthR(2, 2, 2), '2026-12-08')).toBe('2027-02-09');
  });

  it('stays on calendar days across DST months', () => {
    // Last Sunday is the EU change day in March and October.
    expect(nextDue(nthR(-1, 0), '2026-02-22')).toBe('2026-03-29');
    expect(nextDue(nthR(-1, 0), '2026-03-29')).toBe('2026-04-26');
    expect(nextDue(nthR(-1, 0), '2026-09-27')).toBe('2026-10-25');
    expect(nextDue(nthR(-1, 0), '2026-10-25')).toBe('2026-11-29');
  });

  it('plain monthly rules are unchanged', () => {
    expect(nextDue({ freq: 'monthly', interval: 1, dom: 31 }, '2026-01-31')).toBe('2026-02-28');
    expect(nextDue({ freq: 'monthly', interval: 1, dom: 31, byDay: [2] }, '2026-01-31')).toBe('2026-02-28'); // byDay without nth is ignored
  });
});

describe('monthly forms with a fixed today', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 5, 10, 0)); }); // Thu 2026-11-05
  afterEach(() => { vi.useRealTimers(); });

  it('firstOccurrence finds this month or next', () => {
    expect(firstOccurrence(lastDay)).toBe('2026-11-30');
    expect(firstOccurrence(workday)).toBe('2026-11-30');
    expect(firstOccurrence(nthR(2, 2))).toBe('2026-11-10');
    expect(firstOccurrence(nthR(1, 2))).toBe('2026-12-01'); // Nov 3 has passed
    expect(firstOccurrence(nthR(-1, 5), new Date(2026, 10, 12))).toBe('2026-11-27');
    expect(firstOccurrence(nthR(-1, 4), new Date(2026, 10, 26))).toBe('2026-11-26'); // on the day itself
  });

  it('advanceRepeat skips missed months', () => {
    expect(advanceRepeat(lastDay, '2026-08-31', '2026-11-05')).toEqual({ next: '2026-11-30', finished: false });
    expect(advanceRepeat({ ...nthR(2, 2), count: 2, done: 1 }, '2026-11-10', '2026-11-10')).toEqual({ next: '2026-12-08', finished: true });
  });

  it('repeatLabel', () => {
    expect(repeatLabel(nthR(2, 2))).toBe('Monthly on the 2nd Tue');
    expect(repeatLabel(nthR(-1, 5, 2))).toBe('Every 2 months on the last Fri');
    expect(repeatLabel(lastDay)).toBe('Monthly on the last day');
    expect(repeatLabel(workday)).toBe('Monthly on the last working day');
    expect(repeatLabel({ ...daily, count: 5 })).toBe('Daily, 5 times');
  });
});

describe('monthly forms: occurrences and upcoming', () => {
  it('occurrences respects count and until', () => {
    const base = { due: '2026-11-30', done: false };
    expect(occurrences({ ...base, repeat: { ...lastDay, count: 3 } }, '2026-11-01', '2027-12-31')).toEqual(['2026-12-31', '2027-01-31']);
    expect(occurrences({ ...base, repeat: { ...lastDay, until: '2027-02-01' } }, '2026-11-01', '2027-12-31')).toEqual(['2026-12-31', '2027-01-31']);
  });

  it('upcoming lists 5 dates from the due', () => {
    expect(upcoming(nthR(-1, 5), '2026-11-27')).toEqual(['2026-11-27', '2026-12-25', '2027-01-29', '2027-02-26', '2027-03-26']);
  });

  it('upcoming stops at count (done ones included) and until', () => {
    expect(upcoming({ ...daily, count: 3, done: 1 }, '2026-11-05')).toEqual(['2026-11-05', '2026-11-06']);
    expect(upcoming({ ...daily, until: '2026-11-06' }, '2026-11-05')).toEqual(['2026-11-05', '2026-11-06']);
    expect(upcoming({ ...daily, until: '2026-11-01' }, '2026-11-05')).toEqual([]);
  });
});

describe('month forms for the picker', () => {
  it('offers nth only on days 1-28 and last weekday only in the last 7 days', () => {
    expect(monthForms('2026-11-10').map(f => f[1])).toEqual(['Day 10', '2nd Tue', 'Last day of the month', 'Last working day']);
    expect(monthForms('2026-11-26').map(f => f[1])).toEqual(['Day 26', '4th Thu', 'Last Thu', 'Last day of the month', 'Last working day']);
    expect(monthForms('2026-11-30').map(f => f[1])).toEqual(['Day 30', 'Last Mon', 'Last day of the month', 'Last working day']);
  });

  it('the 31st offers no separate "Day 31" (it is the last day)', () => {
    expect(monthForms('2026-12-31').map(f => f[0])).toEqual(['lastwd', 'lastday', 'workday']);
  });

  it('firstOccurrence on a day-of-month rule finds this month or next', () => {
    expect(firstOccurrence(lastDay, new Date(2026, 10, 12))).toBe('2026-11-30');
    expect(firstOccurrence({ freq: 'monthly', dom: 10 }, new Date(2026, 10, 12))).toBe('2026-12-10');
    expect(firstOccurrence({ freq: 'monthly', dom: 12 }, new Date(2026, 10, 12))).toBe('2026-11-12');
    expect(firstOccurrence({ freq: 'monthly' }, new Date(2026, 10, 12))).toBe('2026-11-12'); // no dom yet (quick add)
  });

  it('monthRule and monthFormOf round-trip', () => {
    expect(monthRule('nth', '2026-11-10')).toEqual({ nth: 2, byDay: [2], dom: 10 });
    expect(monthRule('lastday', '2026-11-10')).toEqual({ dom: 31 });
    for (const f of ['dom', 'nth', 'lastwd', 'lastday', 'workday'] as const) {
      expect(monthFormOf({ freq: 'monthly', ...monthRule(f, '2026-11-26') })).toBe(f);
    }
    expect(monthFormOf({ freq: 'weekly', byDay: [1], nth: 2 })).toBe('dom');
  });
});

describe('pickerRule', () => {
  const base: PickerRepeat = { repeat: 'monthly', unit: 'daily', every: 1, byDay: [4], fromCompletion: false, ends: 'never', until: '', count: 0, form: 'dom', anchor: '2026-11-26', done: 0 };

  it('keeps "end after N" when the picker reopens on such a task (regression)', () => {
    const stored: RepeatRule = { freq: 'daily', interval: 1, count: 5, done: 2 };
    expect(endsOf(stored)).toBe('count');
    const r = pickerRule({ ...base, repeat: 'daily', ends: endsOf(stored), count: stored.count!, done: stored.done! });
    expect(r).toMatchObject({ freq: 'daily', count: 5, done: 2, until: null });
  });

  it('stores only the chosen end', () => {
    expect(pickerRule({ ...base, ends: 'date', until: '2027-01-01', count: 4 })).toMatchObject({ until: '2027-01-01', count: null });
    expect(pickerRule({ ...base, ends: 'never', until: '2027-01-01', count: 4 })).toMatchObject({ until: null, count: null });
    expect(endsOf({ freq: 'daily', until: '2027-01-01' })).toBe('date');
    expect(endsOf(null)).toBe('never');
  });

  it('adds the monthly form, only for monthly rules', () => {
    expect(pickerRule({ ...base, form: 'lastwd' })).toMatchObject({ freq: 'monthly', nth: -1, byDay: [4] });
    expect(pickerRule({ ...base, repeat: 'custom', unit: 'monthly', every: 2, form: 'lastday' })).toMatchObject({ freq: 'monthly', interval: 2, dom: 31 });
    expect(pickerRule({ ...base, repeat: 'weekly', form: 'lastday' })).toMatchObject({ freq: 'weekly', byDay: [4] });
    expect(pickerRule({ ...base, repeat: 'weekly', form: 'lastday' })!.dom).toBeUndefined();
    expect(pickerRule({ ...base, repeat: 'none' })).toBeNull();
  });

  it('falls back to day of month when the anchor date cannot have the form', () => {
    // A quick button (e.g. Tomorrow) can anchor on a date with no "nth" or "last" weekday.
    expect(pickerRule({ ...base, form: 'nth', anchor: '2026-11-30' })).toMatchObject({ dom: 30 });
    expect(pickerRule({ ...base, form: 'nth', anchor: '2026-11-30' })!.nth).toBeUndefined();
    expect(pickerRule({ ...base, form: 'lastwd', anchor: '2026-11-03' })!.nth).toBeUndefined();
    expect(pickerRule({ ...base, form: 'lastday', anchor: '2026-11-03' })).toMatchObject({ dom: 31 });
  });
});

describe('repeatStep (complete and skip)', () => {
  const items = [{ id: 'a', title: 'x', done: true }];

  it('moves to the next date, resets the checklist and counts the occurrence', () => {
    const { next, patch } = repeatStep({ repeat: { ...daily, done: 1 }, due: '2026-11-05', items }, '2026-11-05');
    expect(next).toBe('2026-11-06');
    expect(patch).toMatchObject({ due: '2026-11-06', snooze: null, items: [{ id: 'a', done: false }], repeat: { freq: 'daily', done: 2 } });
  });

  it('ends the series on the last occurrence', () => {
    const { next, patch } = repeatStep({ repeat: { ...daily, count: 2, done: 1 }, due: '2026-11-05', items }, '2026-11-05');
    expect(next).toBeNull();
    expect(patch).toMatchObject({ done: true, snooze: null });
    expect(patch.due).toBeUndefined();
  });
});

describe('only this one / this and future', () => {
  it('asks only when the date of an untouched, due-based repeat changed', () => {
    expect(asksScope(daily, false, '2026-11-05', '2026-11-07')).toBe(true);
    expect(asksScope(daily, true, '2026-11-05', '2026-11-07')).toBe(false); // the rule itself was edited
    expect(asksScope(daily, false, '2026-11-05', '2026-11-05')).toBe(false);
    expect(asksScope({ ...daily, from: 'completion' }, false, '2026-11-05', '2026-11-07')).toBe(false);
    expect(asksScope(null, false, '2026-11-05', '2026-11-07')).toBe(false);
    expect(asksScope(daily, false, null, '2026-11-07')).toBe(false);
  });

  it('savedRule keeps the stored rule exactly unless its controls were touched or "This and future" was picked', () => {
    const stored: RepeatRule = { freq: 'monthly', interval: 1, dom: 31, from: 'due', done: 3 };
    const rebuilt: RepeatRule = { freq: 'monthly', interval: 1, dom: 20, from: 'due', until: null, count: null, done: 3 };
    expect(savedRule(stored, rebuilt, false)).toEqual({ rule: stored, kept: true });
    expect(savedRule(stored, rebuilt, false, 'this').rule).toEqual(stored);
    expect(savedRule(stored, rebuilt, false, 'all')).toEqual({ rule: rebuilt, kept: false });
    expect(savedRule(stored, rebuilt, true, 'this')).toEqual({ rule: rebuilt, kept: false });
    expect(savedRule(null, rebuilt, false)).toEqual({ rule: rebuilt, kept: false });
    // The kept day-31 rule, with this occurrence on the 20th, completes to Jan 31.
    expect(advanceRepeat(savedRule(stored, rebuilt, false, 'this').rule, '2026-12-20', '2026-12-20').next).toBe('2027-01-31');
  });

  it('after "only this one", completion goes back to the rule\'s dates', () => {
    // Monthly on day 31, this occurrence moved to the 20th: next is Jan 31.
    expect(advanceRepeat({ freq: 'monthly', interval: 1, dom: 31 }, '2026-12-20', '2026-12-20').next).toBe('2027-01-31');
    // Weekly on Monday, this occurrence moved to Wednesday: next is the following Monday.
    expect(advanceRepeat({ freq: 'weekly', interval: 1, byDay: [1] }, '2026-12-09', '2026-12-09').next).toBe('2026-12-14');
    // Monthly last Friday, November's moved to the 15th: next is December's.
    expect(advanceRepeat(nthR(-1, 5), '2026-11-15', '2026-11-15').next).toBe('2026-12-25');
  });
});
