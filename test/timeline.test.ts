import { describe, expect, it } from 'vitest';
import { daysBetween, dragBlock, dragSpan, fitStart, focusMarks, groupByList, rangeDays, shiftStart, spansInRange, stepAnchor } from '../src/timeline';
import { advanceRepeat } from '../src/recurrence';
import { mergeEntity, stampChanges } from '../src/sync/fields';
import { itemsInRange } from '../src/calendar';
import { reminderTimes } from '../src/reminders';
import { DEFAULT_DUR } from '../src/calendar';
import type { FocusRecord, Task } from '../src/types';

const task = (o: Partial<Task> = {}): Task => ({
  id: 't', title: 'T', desc: '', listId: 'L', due: null, time: null, priority: 0, tags: [], items: [], done: false, doneAt: null,
  deleted: false, created: 1, order: 1, repeat: null, reminders: [], snooze: null, assignee: null, createdBy: 'u', ...o,
});
const focus = (o: Partial<FocusRecord> = {}): FocusRecord => ({ id: 'f', start: 0, mins: 25, task: '', ...o });

// Mon 2026-11-23 .. Sun 2026-11-29
const WEEK = rangeDays('week', new Date(2026, 10, 25), 1);

describe('rangeDays and stepAnchor', () => {
  it('week starts on the chosen weekday', () => {
    expect(WEEK).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
    expect(rangeDays('week', new Date(2026, 10, 25), 0)[0]).toBe('2026-11-22');
  });
  it('day is one day, two weeks fourteen, month the whole month', () => {
    expect(rangeDays('day', new Date(2026, 10, 25, 15), 1)).toEqual(['2026-11-25']);
    const two = rangeDays('2week', new Date(2026, 10, 25), 1);
    expect(two).toHaveLength(14);
    expect([two[0], two[13]]).toEqual(['2026-11-23', '2026-12-06']);
    const feb = rangeDays('month', new Date(2026, 1, 14), 1);
    expect([feb.length, feb[0], feb[27]]).toEqual([28, '2026-02-01', '2026-02-28']);
  });
  it('previous and next step by the range', () => {
    const a = new Date(2026, 10, 25);
    expect(stepAnchor('day', a, 1).getDate()).toBe(26);
    expect(stepAnchor('week', a, -1).getDate()).toBe(18);
    expect(stepAnchor('2week', a, 1).getMonth()).toBe(11);
    expect(stepAnchor('2week', a, 1).getDate()).toBe(9);
    expect(stepAnchor('month', new Date(2026, 0, 31), 1)).toEqual(new Date(2026, 1, 1));
  });
});

describe('spansInRange', () => {
  it('start Mon, due Wed: one bar over Mon to Wed', () => {
    const [b] = spansInRange([task({ start: '2026-11-23', due: '2026-11-25' })], WEEK);
    expect(b).toMatchObject({ x: 0, w: 3, clipStart: false, clipEnd: false });
  });
  it('due only: a one-day bar; no due: absent', () => {
    const bars = spansInRange([task({ id: 'a', due: '2026-11-26' }), task({ id: 'b' })], WEEK);
    expect(bars.map(b => [b.t.id, b.x, b.w])).toEqual([['a', 3, 1]]);
  });
  it('a start after the due date is ignored (one day)', () => {
    expect(spansInRange([task({ start: '2026-11-28', due: '2026-11-26' })], WEEK)[0]).toMatchObject({ x: 3, w: 1 });
  });
  it('clips at both range edges', () => {
    const [b] = spansInRange([task({ start: '2026-11-10', due: '2026-12-10' })], WEEK);
    expect(b).toMatchObject({ x: 0, w: 7, clipStart: true, clipEnd: true });
    const [l] = spansInRange([task({ start: '2026-11-20', due: '2026-11-24' })], WEEK);
    expect(l).toMatchObject({ x: 0, w: 2, clipStart: true, clipEnd: false });
    const [r] = spansInRange([task({ start: '2026-11-28', due: '2026-12-02' })], WEEK);
    expect(r).toMatchObject({ x: 5, w: 2, clipStart: false, clipEnd: true });
  });
  it('only tasks overlapping the range', () => {
    const bars = spansInRange([
      task({ id: 'before', start: '2026-11-01', due: '2026-11-22' }),
      task({ id: 'after', start: '2026-11-30', due: '2026-12-02' }),
      task({ id: 'edge', due: '2026-11-29' }),
    ], WEEK);
    expect(bars.map(b => b.t.id)).toEqual(['edge']);
  });
  it('timed task: a one-day bar with its time; in the day range a block as long as dur', () => {
    const t = task({ due: '2026-11-25', time: '09:00', dur: 90 });
    expect(spansInRange([t], WEEK)[0]).toMatchObject({ x: 2, w: 1, time: '09:00' });
    const [d] = spansInRange([t], ['2026-11-25']);
    expect(d!.x).toBeCloseTo(540 / 1440);
    expect(d!.w).toBeCloseTo(90 / 1440);
    expect(spansInRange([{ ...t, dur: null }], ['2026-11-25'])[0]!.w).toBeCloseTo(DEFAULT_DUR / 1440);
  });
  it('day range: a timed task spanning several days is a whole-day bar on days other than its due day', () => {
    const t = task({ start: '2026-11-23', due: '2026-11-25', time: '10:00' });
    expect(spansInRange([t], ['2026-11-24'])[0]).toMatchObject({ x: 0, w: 1, clipStart: true, clipEnd: true, block: false });
    expect(spansInRange([t], ['2026-11-25'])[0]).toMatchObject({ block: true, clipStart: false });
  });
  it('day range: untimed task fills the day; a block stops at midnight', () => {
    expect(spansInRange([task({ due: '2026-11-25' })], ['2026-11-25'])[0]).toMatchObject({ x: 0, w: 1 });
    expect(spansInRange([task({ due: '2026-11-25', time: '23:30', dur: 120 })], ['2026-11-25'])[0]!.w).toBeCloseTo(30 / 1440);
  });
  it('done tasks stay (drawn dimmed); repeats show no ghosts', () => {
    const bars = spansInRange([
      task({ id: 'd', due: '2026-11-24', done: true }),
      task({ id: 'r', due: '2026-11-23', repeat: { freq: 'daily', interval: 1 } }),
    ], WEEK);
    expect(bars.map(b => [b.t.id, b.t.done])).toEqual([['r', false], ['d', true]]);
  });
});

describe('groupByList', () => {
  it('groups in sidebar order, drops empty lists, puts unknown lists last', () => {
    const bars = spansInRange([
      task({ id: 'x', listId: 'other', due: '2026-11-23' }),
      task({ id: 'b', listId: 'B', due: '2026-11-24' }),
      task({ id: 'i', listId: 'inbox', due: '2026-11-25' }),
      task({ id: 'b2', listId: 'B', due: '2026-11-23' }),
    ], WEEK);
    const g = groupByList(bars, ['inbox', 'A', 'B']);
    expect(g.map(x => [x.listId, x.bars.map(b => b.t.id)])).toEqual([['inbox', ['i']], ['B', ['b2', 'b']], ['other', ['x']]]);
  });
});

describe('focusMarks', () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
  it('a mark sits in its day column, as wide as its share of the day', () => {
    const [m] = focusMarks([focus({ start: at(25, 12), mins: 60 })], WEEK);
    expect(m!.x).toBeCloseTo(2.5);
    expect(m!.w).toBeCloseTo(60 / 1440);
  });
  it('in the day range a mark sits at its real time', () => {
    const [m] = focusMarks([focus({ start: at(25, 9, 30), mins: 25 })], ['2026-11-25']);
    expect(m!.x).toBeCloseTo(570 / 1440);
  });
  it('removed and out-of-range sessions are left out; marks come in time order', () => {
    const ms = focusMarks([
      focus({ id: 'late', start: at(27, 18) }), focus({ id: 'gone', start: at(24, 8), removed: true }),
      focus({ id: 'out', start: at(30, 8) }), focus({ id: 'early', start: at(23, 7) }),
    ], WEEK);
    expect(ms.map(m => m.f.id)).toEqual(['early', 'late']);
  });
  it('a session running past the range end is cut at the edge', () => {
    const [m] = focusMarks([focus({ start: at(29, 23), mins: 120 })], WEEK);
    expect(m!.x + m!.w).toBeCloseTo(7);
  });
});

describe('start-date rules', () => {
  it('advancing a repeating task with a 3-day span keeps a 3-day span', () => {
    const rule = { freq: 'weekly' as const, interval: 1, byDay: [3] };
    const { next } = advanceRepeat(rule, '2026-11-25', '2026-11-25');
    expect(next).toBe('2026-12-02');
    const start = shiftStart('2026-11-23', '2026-11-25', next);
    expect(start).toBe('2026-11-30');
    expect(daysBetween(start!, next) + 1).toBe(3);
  });
  it('shifts across a month end and a DST change', () => {
    expect(shiftStart('2026-03-27', '2026-03-29', '2026-04-05')).toBe('2026-04-03');
    expect(shiftStart('2026-10-24', '2026-10-25', '2026-11-01')).toBe('2026-10-31');
  });
  it('no start stays none', () => {
    expect(shiftStart(null, '2026-11-25', '2026-12-02')).toBeNull();
    expect(shiftStart(undefined, '2026-11-25', '2026-12-02')).toBeNull();
  });
  it('moving due before start clears start; removing due clears start', () => {
    expect(fitStart('2026-11-23', '2026-11-22')).toBeNull();
    expect(fitStart('2026-11-23', null)).toBeNull();
    expect(fitStart('2026-11-23', '2026-11-23')).toBe('2026-11-23');
    expect(fitStart('2026-11-23', '2026-11-30')).toBe('2026-11-23');
  });
});

describe('start is display only and syncs like any field', () => {
  it('reminders and the calendar ignore start', () => {
    const t = task({ due: '2026-11-25', time: '09:00', reminders: [0, 60] });
    const withStart = { ...t, start: '2026-11-20' };
    expect(reminderTimes(withStart, 'UTC')).toEqual(reminderTimes(t, 'UTC'));
    expect(itemsInRange([withStart], '2026-11-16', '2026-11-29').map(i => i.due)).toEqual(['2026-11-25']);
  });
  it('a start edit is stamped and merged per field', () => {
    const base = task({ due: '2026-11-25', mtime: 1 });
    const a = { ...base, start: '2026-11-23' }, b = { ...base, title: 'B' };
    stampChanges('tasks', base, a, 10); stampChanges('tasks', base, b, 20);
    expect(a.fm!.start).toBe(10);
    expect(mergeEntity('tasks', a, b)).toMatchObject({ start: '2026-11-23', title: 'B' });
  });
});

describe('dragSpan', () => {
  it('move shifts start and due together', () => {
    expect(dragSpan('2026-11-23', '2026-11-25', 'move', 2)).toEqual({ start: '2026-11-25', due: '2026-11-27' });
    expect(dragSpan(null, '2026-11-25', 'move', -30)).toEqual({ start: null, due: '2026-10-26' });
  });
  it('start end changes only the start and stops at the due date', () => {
    expect(dragSpan('2026-11-23', '2026-11-25', 'start', -1)).toEqual({ start: '2026-11-22', due: '2026-11-25' });
    expect(dragSpan(null, '2026-11-25', 'start', -2)).toEqual({ start: '2026-11-23', due: '2026-11-25' });
    expect(dragSpan('2026-11-23', '2026-11-25', 'start', 5)).toEqual({ start: null, due: '2026-11-25' });
  });
  it('due end changes only the due date and stops at the start', () => {
    expect(dragSpan(null, '2026-11-25', 'end', 3)).toEqual({ start: '2026-11-25', due: '2026-11-28' });
    expect(dragSpan('2026-11-23', '2026-11-25', 'end', -1)).toEqual({ start: '2026-11-23', due: '2026-11-24' });
    expect(dragSpan('2026-11-23', '2026-11-25', 'end', -9)).toEqual({ start: null, due: '2026-11-23' });
  });
  it('a start after the due date counts as no start', () => {
    expect(dragSpan('2026-11-28', '2026-11-25', 'move', 1)).toEqual({ start: null, due: '2026-11-26' });
  });
  it('crosses month ends', () => {
    expect(dragSpan('2026-11-29', '2026-11-30', 'move', 2)).toEqual({ start: '2026-12-01', due: '2026-12-02' });
  });
});

describe('dragBlock', () => {
  it('move keeps the length and stays inside the day', () => {
    expect(dragBlock(600, 60, 'move', 2)).toEqual({ min: 630, dur: 60 });
    expect(dragBlock(600, 60, 'move', -100)).toEqual({ min: 0, dur: 60 });
    expect(dragBlock(1380, 60, 'move', 4)).toEqual({ min: 1380, dur: 60 });
    // 23:30 for an hour runs past midnight: Right keeps it, Left moves it back one step.
    expect(dragBlock(1410, 60, 'move', 1)).toEqual({ min: 1410, dur: 60 });
    expect(dragBlock(1410, 60, 'move', -1)).toEqual({ min: 1395, dur: 60 });
  });
  it('end changes the length, at least one step', () => {
    expect(dragBlock(600, 60, 'end', 2)).toEqual({ min: 600, dur: 90 });
    expect(dragBlock(600, 60, 'end', -9)).toEqual({ min: 600, dur: 15 });
    expect(dragBlock(1380, 30, 'end', 9)).toEqual({ min: 1380, dur: 60 });
  });
  it('start moves the start and keeps the end', () => {
    expect(dragBlock(600, 60, 'start', -2)).toEqual({ min: 570, dur: 90 });
    expect(dragBlock(600, 60, 'start', 9)).toEqual({ min: 645, dur: 15 });
    expect(dragBlock(30, 60, 'start', -9)).toEqual({ min: 0, dur: 90 });
    expect(dragBlock(600, 5, 'start', 1)).toEqual({ min: 600, dur: 15 });
  });
});
