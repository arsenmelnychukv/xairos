import { describe, expect, it } from 'vitest';
import { isEmptyFilter, matchFilter, mergeFilter, parseFilterQuery, searchResults, takeTokens, type Filter } from '../src/lib/filter';
import { when } from '../src/lib/tz';
import type { Task } from '../src/types';

const task = (o: Partial<Task> = {}): Task => ({
  id: 'x', title: 'T', desc: '', listId: 'inbox', due: null, time: null, priority: 0, tags: [], items: [], done: false, doneAt: null,
  deleted: false, created: 1, order: 1, repeat: null, reminders: [], snooze: null, assignee: null, createdBy: 'u', ...o,
});
// Friday 2026-11-27.
const ctx = { today: '2026-11-27', dueOf: (t: Task) => t.due };
const m = (t: Partial<Task>, f: Filter, c = ctx) => matchFilter(task(t), f, c);

describe('matchFilter', () => {
  it('an empty filter keeps open tasks and drops done, trashed and removed ones', () => {
    expect(m({}, {})).toBe(true);
    expect(m({ done: true }, {})).toBe(false);
    expect(m({ deleted: true }, { done: 'any' })).toBe(false);
    expect(m({ removed: true }, { done: 'any' })).toBe(false);
    expect(m({ done: true }, { done: 'done' })).toBe(true);
    expect(m({}, { done: 'done' })).toBe(false);
    expect(m({ done: true }, { done: 'any' })).toBe(true);
  });

  it('due presets, around the day boundary', () => {
    expect(m({ due: '2026-11-26' }, { due: ['overdue'] })).toBe(true);
    expect(m({ due: '2026-11-27' }, { due: ['overdue'] })).toBe(false);
    expect(m({ due: '2026-11-27' }, { due: ['today'] })).toBe(true);
    expect(m({ due: '2026-11-28' }, { due: ['tomorrow'] })).toBe(true);
    expect(m({ due: '2026-11-27' }, { due: ['week'] })).toBe(true);
    expect(m({ due: '2026-12-03' }, { due: ['week'] })).toBe(true);
    expect(m({ due: '2026-12-04' }, { due: ['week'] })).toBe(false);
    expect(m({ due: '2026-11-26' }, { due: ['week'] })).toBe(false); // overdue is its own preset
    expect(m({}, { due: ['none'] })).toBe(true);
    expect(m({ due: '2026-11-27' }, { due: ['none'] })).toBe(false);
    expect(m({ due: '2030-01-01' }, { due: ['any'] })).toBe(true);
    expect(m({ due: '2026-12-31' }, { due: ['week'] }, { ...ctx, today: '2026-12-28' })).toBe(true); // across a year
  });

  it('due presets and a custom range OR together; range ends are inclusive and may be open', () => {
    const f: Filter = { due: ['overdue', 'today'] };
    expect(m({ due: '2026-11-20' }, f)).toBe(true);
    expect(m({ due: '2026-11-28' }, f)).toBe(false);
    expect(m({ due: '2026-12-01' }, { range: { from: '2026-12-01', to: '2026-12-05' } })).toBe(true);
    expect(m({ due: '2026-12-06' }, { range: { from: '2026-12-01', to: '2026-12-05' } })).toBe(false);
    expect(m({ due: '2027-06-01' }, { range: { from: '2026-12-01', to: null } })).toBe(true);
    expect(m({}, { range: { from: null, to: '2026-12-05' } })).toBe(false);
    expect(m({ due: '2026-11-27' }, { due: ['today'], range: { from: '2027-01-01', to: null } })).toBe(true);
  });

  it('a pinned task is judged by its due date on this device', () => {
    // 02:00 in Berlin on the 28th is 20:00 in New York on the 27th.
    const t: Partial<Task> = { due: '2026-11-28', time: '02:00', tz: 'Europe/Berlin' };
    const ny = { ...ctx, dueOf: (x: Task) => when(x, 'America/New_York').due };
    expect(m(t, { due: ['today'] }, ny)).toBe(true);
    expect(m(t, { due: ['tomorrow'] }, ny)).toBe(false);
  });

  it('a repeating task is judged by its current occurrence', () => {
    const t: Partial<Task> = { due: '2026-11-27', repeat: { freq: 'weekly' } };
    expect(m(t, { due: ['today'], repeat: true })).toBe(true);
    expect(m(t, { due: ['tomorrow'] })).toBe(false);
    expect(m({}, { repeat: true })).toBe(false);
  });

  it('priority, list and tag match exactly; values in one field OR', () => {
    expect(m({ priority: 3 }, { priority: [5, 3] })).toBe(true);
    expect(m({ priority: 1 }, { priority: [5, 3] })).toBe(false);
    expect(m({}, { priority: [0] })).toBe(true);
    expect(m({ listId: 'work' }, { lists: ['work', 'home'] })).toBe(true);
    expect(m({ listId: 'inbox' }, { lists: ['work'] })).toBe(false);
    expect(m({ tags: ['work'] }, { tags: ['work'] })).toBe(true);
    expect(m({ tags: ['workout'] }, { tags: ['work'] })).toBe(false);
    expect(m({ tags: ['Home'] }, { tags: ['home', 'x'] })).toBe(true);
  });

  it('fields AND together', () => {
    const f: Filter = { priority: [5], tags: ['work'], due: ['week'], reminder: true };
    const ok: Partial<Task> = { priority: 5, tags: ['work'], due: '2026-11-30', reminders: [10] };
    expect(m(ok, f)).toBe(true);
    expect(m({ ...ok, priority: 3 }, f)).toBe(false);
    expect(m({ ...ok, tags: [] }, f)).toBe(false);
    expect(m({ ...ok, due: '2026-12-30' }, f)).toBe(false);
    expect(m({ ...ok, reminders: [] }, f)).toBe(false);
  });
});

describe('isEmptyFilter and mergeFilter', () => {
  it('empty means no condition, and a set done state counts', () => {
    expect(isEmptyFilter({})).toBe(true);
    expect(isEmptyFilter({ tags: [], due: [] })).toBe(true);
    expect(isEmptyFilter({ done: 'any' })).toBe(false);
    expect(isEmptyFilter({ range: { from: '2026-01-01', to: null } })).toBe(false);
  });

  it('merges without duplicates and drops unset fields', () => {
    expect(mergeFilter({ tags: ['a'], priority: [5] }, { tags: ['a', 'b'], done: 'done' })).toEqual({ tags: ['a', 'b'], priority: [5], done: 'done' });
    expect(mergeFilter({}, {})).toEqual({});
  });
});

describe('parseFilterQuery', () => {
  const lists = [{ id: 'l1', name: 'Bills' }, { id: 'inbox', name: 'Inbox' }];

  it('pulls each token into the filter', () => {
    expect(parseFilterQuery('!high', lists).filter).toEqual({ priority: [5] });
    expect(parseFilterQuery('!med !1 !none', lists).filter).toEqual({ priority: [3, 1, 0] });
    expect(parseFilterQuery('#Work', lists).filter).toEqual({ tags: ['work'] });
    expect(parseFilterQuery('^bills ^Inbox', lists).filter).toEqual({ lists: ['l1', 'inbox'] });
    expect(parseFilterQuery('due:overdue due:tmr', lists).filter).toEqual({ due: ['overdue', 'tomorrow'] });
    expect(parseFilterQuery('is:done', lists).filter).toEqual({ done: 'done' });
    expect(parseFilterQuery('has:repeat has:reminder', lists).filter).toEqual({ repeat: true, reminder: true });
  });

  it('keeps unknown tokens and plain words as text', () => {
    expect(parseFilterQuery('due:someday ^Nope !urgent is:maybe', lists)).toEqual({ filter: {}, text: 'due:someday ^Nope !urgent is:maybe' });
  });

  it('repeated tokens OR, and text mixes with tokens', () => {
    expect(parseFilterQuery('#a #b #a', lists).filter).toEqual({ tags: ['a', 'b'] });
    expect(parseFilterQuery('!med #work due:week report draft', lists)).toEqual({ filter: { priority: [3], tags: ['work'], due: ['week'] }, text: 'report draft' });
  });
});

describe('takeTokens (search box)', () => {
  const lists = [{ id: 'l1', name: 'Bills' }];
  it('while typing, moves only finished words', () => {
    expect(takeTokens('#wo', false, lists)).toBeNull();
    expect(takeTokens('#work ', false, lists)).toEqual({ filter: { tags: ['work'] }, value: '' });
    expect(takeTokens('report #work !hi', false, lists)).toEqual({ filter: { tags: ['work'] }, value: 'report !hi' });
    expect(takeTokens('report draft', false, lists)).toBeNull();
  });
  it('on Enter, moves every token and keeps the rest as text', () => {
    expect(takeTokens('!med #work due:week report', true, lists)).toEqual({ filter: { priority: [3], tags: ['work'], due: ['week'] }, value: 'report' });
    expect(takeTokens('^Nope due:someday', true, lists)).toBeNull();
  });
});

describe('searchResults (Search, saved-search badges and the palette)', () => {
  // Callers pass live tasks (Trash already left out).
  const tasks = [
    task({ id: 'a', title: 'Call Ann', listId: 'L1', priority: 5 }),
    task({ id: 'b', title: 'Call Bob', listId: 'L2', done: true }),
    task({ id: 'c', title: 'Buy milk', listId: 'L1', priority: 5, tags: ['shop'] }),
  ];
  const c = { ...ctx, hasList: (id: string) => id === 'L1' || id === 'L2' };
  const ids = (f: Filter, text: string) => searchResults(tasks, f, text, c).map(t => t.id);

  it('nothing set finds nothing', () => expect(ids({}, '  ')).toEqual([]));
  it('text only matches title, description or tag, done tasks included', () => {
    expect(ids({}, 'call')).toEqual(['a', 'b']);
    expect(ids({}, '#shop')).toEqual(['c']);
  });
  it('filter only', () => expect(ids({ priority: [5] }, '')).toEqual(['a', 'c']));
  it('text AND filter (a filter brings back the open-only default)', () => {
    expect(ids({ lists: ['L1'] }, 'call')).toEqual(['a']);
    expect(ids({ priority: [0] }, 'call')).toEqual([]);
  });
  it('a list id that no longer exists is ignored', () => {
    expect(ids({ lists: ['gone', 'L2'] }, 'call')).toEqual([]);
    expect(ids({ lists: ['gone', 'L2'], done: 'any' }, 'call')).toEqual(['b']);
    // Only missing lists: no list condition left, the rest of the filter still applies.
    expect(ids({ lists: ['gone'], priority: [5] }, '')).toEqual(['a', 'c']);
  });
});
