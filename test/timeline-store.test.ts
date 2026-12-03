/** Timeline rows and start-date rules at the store level (personal-wave-1#08 test gaps). */
import { beforeEach, describe, expect, it } from 'vitest';
import { S, inboxId, live, setDb, setSession, touch } from '../src/store';
import { emptyDb } from '../src/sync/merge';
import { spansInRange, rangeDays } from '../src/timeline';
import type { List, Task } from '../src/types';

const task = (o: Partial<Task> = {}): Task => ({
  id: 't', title: 'T', desc: '', listId: 'L', due: null, time: null, priority: 0, tags: [], items: [], done: false, doneAt: null,
  deleted: false, created: 1, order: 1, repeat: null, reminders: [], snooze: null, assignee: null, createdBy: 'u', ...o,
});

beforeEach(() => {
  setSession({ token: '', user: { id: 'u', name: 'U', email: 'u@example.com' } });
  setDb(emptyDb());
  S.lists.L = { id: 'L', name: 'Work' } as List;
});

describe('timeline rows come from live()', () => {
  it('drops trashed tasks and tasks whose list is gone', () => {
    for (const t of [
      task({ id: 'ok', due: '2026-11-25' }),
      task({ id: 'inbox', listId: inboxId(), due: '2026-11-25' }),
      task({ id: 'trashed', due: '2026-11-25', deleted: true }),
      task({ id: 'orphan', listId: 'gone', due: '2026-11-25' }),
      task({ id: 'removed', due: '2026-11-25', removed: true }),
    ]) S.tasks[t.id] = t;
    const days = rangeDays('week', new Date(2026, 10, 25), 1);
    expect(spansInRange(live(), days).map(b => b.t.id).sort()).toEqual(['inbox', 'ok']);
  });
});

describe('touch() keeps the start on or before the due date', () => {
  it('clears the start when the due date is removed', () => {
    const t = task({ start: '2026-11-20', due: '2026-11-25' });
    touch({ ...t, due: null });
    expect(S.tasks.t!.start).toBeNull();
  });
  it('clears the start when the due date moves before it, keeps it otherwise', () => {
    touch(task({ start: '2026-11-20', due: '2026-11-18' }));
    expect(S.tasks.t!.start).toBeNull();
    touch(task({ start: '2026-11-20', due: '2026-11-20' }));
    expect(S.tasks.t!.start).toBe('2026-11-20');
  });
});

describe('a task pinned to a time zone', () => {
  it('lands on the due day in the viewing zone', () => {
    // 23:30 on Nov 25 in New York is 05:30 on Nov 26 in Berlin.
    const t = task({ due: '2026-11-25', time: '23:30', tz: 'America/New_York' });
    const days = rangeDays('week', new Date(2026, 10, 25), 1);
    const [b] = spansInRange([t], days, 'Europe/Berlin');
    expect(b).toMatchObject({ x: 3, w: 1, time: '05:30' });
    const [d] = spansInRange([t], ['2026-11-26'], 'Europe/Berlin');
    expect(d).toMatchObject({ block: true, x: (5 * 60 + 30) / 1440 });
  });
});
