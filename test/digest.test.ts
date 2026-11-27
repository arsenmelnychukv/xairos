/** Daily digest: the content builder, the notifier's schedule, low-priority toasts and the account setting. */
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { digestCounts, digestText, digestToast } from '../src/digest';
import { PocketBaseServer } from '../src/server/pocketbase';
import { randHex } from '../src/lib/util';
import type { Habit, List, Task } from '../src/types';
import { Scheduler, type Changes, type PushSub } from '../server/notifier/scheduler';

const task = (o: Partial<Task> = {}): Task => ({
  id: 't' + randHex(3), title: 'x', desc: '', listId: 'L', due: null, time: null, priority: 0, tags: [], items: [], done: false, doneAt: null,
  deleted: false, created: 1, order: 1, repeat: null, reminders: [], snooze: null, assignee: null, createdBy: 'u1', ...o,
});
const list = (o: Partial<List> = {}): List => ({ id: 'L', name: 'Work', color: '0,0,0', ownerId: 'u1', members: {}, order: 0, ...o });
const habit = (o: Partial<Habit> = {}): Habit => ({ id: 'h' + randHex(3), name: 'Stretch', color: '0,0,0', checks: {}, order: 0, ownerId: 'u1', ...o } as Habit);
const sub = (o: Partial<PushSub> = {}): PushSub => ({ id: 's1', user: 'u1', endpoint: 'https://fcm.googleapis.com/x', p256dh: '', auth: '', tz: 'UTC', created: 0, ...o });

describe('digest counts', () => {
  const lists = new Map([['L', list()], ['S', list({ id: 'S', members: { u2: 'edit' } })]]);
  const count = (tasks: Task[], habits: Habit[] = [], tz = 'UTC', weekStart = 1) =>
    digestCounts(tasks, id => lists.get(id), habits, 'u1', '2026-11-05', tz, weekStart);

  it('counts due today, overdue and open habits', () => {
    expect(count([task({ due: '2026-11-05' }), task({ due: '2026-11-05', time: '10:00' }), task({ due: '2026-11-01' }), task({ due: '2026-11-06' }), task()], [habit()]))
      .toEqual({ due: 2, overdue: 1, habits: 1 });
  });

  it('resolves a pinned-zone task in the digest zone', () => {
    // 06:30 in Tokyo on the 6th is 21:30 UTC on the 5th.
    const t = task({ due: '2026-11-06', time: '06:30', tz: 'Asia/Tokyo' });
    expect(count([t])).toEqual({ due: 1, overdue: 0, habits: 0 });
    expect(count([t], [], 'Asia/Tokyo')).toBeNull();
  });

  it('skips tasks for someone else on a shared list, and done ones', () => {
    expect(count([task({ listId: 'S', due: '2026-11-05', assignee: 'u2' }), task({ due: '2026-11-05', done: true }), task({ due: '2026-11-04', deleted: true })])).toBeNull();
    expect(count([task({ listId: 'S', due: '2026-11-05', createdBy: 'u2' })])).toEqual({ due: 1, overdue: 0, habits: 0 });
  });

  it('skips a weekly habit that can still wait, and done or other people\'s habits', () => {
    // Thursday, Monday weeks: 2 a week with none done can still wait (4 days left).
    expect(count([], [habit({ perWeek: 2 }), habit({ checks: { '2026-11-05': true } }), habit({ ownerId: 'u2' })])).toBeNull();
    expect(count([], [habit({ perWeek: 4 })])).toEqual({ due: 0, overdue: 0, habits: 1 });
  });

  it('returns nothing when all counts are zero', () => {
    expect(count([])).toBeNull();
  });

  it('text leaves out zero parts', () => {
    expect(digestText({ due: 3, overdue: 1, habits: 2 })).toBe('3 due today · 1 overdue · 2 habits open');
    expect(digestText({ due: 0, overdue: 2, habits: 1 })).toBe('2 overdue · 1 habit open');
  });
});

describe('digest pushes', () => {
  const ch = (o: Partial<Changes> = {}): Changes => ({
    checkpoint: 1, lists: [list()], tasks: [task({ due: '2026-10-24' })], habits: [habit()], subs: [sub(), sub({ id: 's2' })],
    digests: [{ user: 'u1', time: '08:00', tz: 'Europe/Berlin' }], ...o,
  });
  const make = (o?: Partial<Changes>) => { const s = new Scheduler({ floor: 1 }); s.apply(ch(o)); return s; };
  const digests = (s: Scheduler, now: number) => s.due(now).filter(d => d.payload.tag === 'digest');

  it('fires at 08:00 local on both sides of a DST change', () => {
    // Berlin leaves summer time on 2026-10-25: 08:00 is 06:00 UTC before, 07:00 UTC after.
    const before = Date.parse('2026-10-24T06:00:00Z'), after = Date.parse('2026-10-26T07:00:00Z');
    const s = make();
    expect(digests(s, before - 1000)).toHaveLength(0);
    expect(digests(s, before).map(d => d.sub.id)).toEqual(['s1', 's2']);
    expect(digests(s, before)[0]!.payload).toMatchObject({ body: '1 due today · 1 habit open', tag: 'digest', taskId: '', listId: '' });
    expect(digests(s, after - 1000)).toHaveLength(0);
    expect(digests(s, after)).toHaveLength(2);
    expect(digests(s, after)[0]!.payload.body).toBe('1 overdue · 1 habit open');
  });

  it('sends once per device per day, also after a restart', () => {
    const at = Date.parse('2026-10-24T06:00:30Z');
    const s = make();
    s.due(at).forEach(d => s.mark(d.key, at));
    expect(digests(s, at + 6e4)).toHaveLength(0);
    const again = new Scheduler(JSON.parse(JSON.stringify(s.state)), at + 12e4);
    again.apply(ch());
    expect(digests(again, at + 12e4)).toHaveLength(0);
    // The next day (winter time from then: 08:00 is 07:00 UTC) is a new digest.
    expect(digests(again, at + 864e5 + 36e5)).toHaveLength(2);
  });

  it('obeys the late window, the floor and when the device subscribed', () => {
    const at = Date.parse('2026-10-24T06:00:00Z');
    expect(digests(make(), at + 7 * 36e5)).toHaveLength(0);
    expect(digests(make({ subs: [sub({ created: at + 1 })] }), at + 1000)).toHaveLength(0);
    const first = new Scheduler({}, at + 1);
    first.apply(ch());
    expect(digests(first, at + 1000)).toHaveLength(0);
  });

  it('sends nothing when counts are zero, the digest is off or the user has no subscriptions', () => {
    const at = Date.parse('2026-10-24T06:00:00Z');
    expect(digests(make({ tasks: [], habits: [] }), at)).toHaveLength(0);
    expect(digests(make({ digests: [] }), at)).toHaveLength(0);
    expect(digests(make({ subs: [sub({ user: 'u2' })] }), at)).toHaveLength(0);
  });

  it('skips a row with an empty time or zone', () => {
    const at = Date.parse('2026-10-24T06:00:00Z');
    for (let now = at - 864e5; now < at + 864e5; now += 30 * 6e4) {
      expect(digests(make({ digests: [{ user: 'u1', time: '', tz: 'Europe/Berlin' }] }), now)).toHaveLength(0);
      expect(digests(make({ digests: [{ user: 'u1', time: '08:00', tz: '' }] }), now)).toHaveLength(0);
    }
  });

  it('with nothing to report at the digest time, nothing goes out later that day', () => {
    const at = Date.parse('2026-10-24T06:00:00Z');
    const s = make({ tasks: [], habits: [] });
    expect(digests(s, at)).toHaveLength(0);
    expect(s.marked).toBe(true);
    s.apply(ch({ tasks: [task({ due: '2026-10-24' })] })); // added at 13:00
    expect(digests(s, at + 5 * 36e5)).toHaveLength(0);
    expect(digests(s, at + 864e5 + 36e5)).toHaveLength(2); // the next day is new
  });

  it('keeps reminders as they were: no push for a habit without remind', () => {
    const at = Date.parse('2026-10-24T09:00:00Z');
    const s = make({ tasks: [], habits: [habit({ id: 'quiet' }), habit({ id: 'loud', remind: '09:00' })], subs: [sub()], digests: [] });
    expect(s.due(at).map(d => d.id)).toEqual(['loud']);
  });
});

describe('low-priority toasts', () => {
  /** Just enough DOM for src/ui/toast.ts. */
  const el = () => {
    const cls = new Set<string>();
    return { textContent: '', style: { display: '' }, onclick: null as null | (() => void), classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c), contains: (c: string) => cls.has(c) } };
  };
  const dom: Record<string, ReturnType<typeof el>> = { '#toast': el(), '#toast-msg': el(), '#toast-undo': el() };
  let t: typeof import('../src/ui/toast');
  beforeAll(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', { querySelector: (s: string) => dom[s] });
    t = await import('../src/ui/toast');
    t.initToast();
  });
  afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const msg = () => (dom['#toast']!.classList.contains('on') ? dom['#toast-msg']!.textContent : null);

  it('waits behind an Undo toast and shows when it closes', () => {
    t.toast('Task deleted', () => {});
    t.toast('2 due today', undefined, { low: true });
    expect(msg()).toBe('Task deleted');
    vi.advanceTimersByTime(4000);
    expect(msg()).toBe('2 due today');
    vi.advanceTimersByTime(4000);
    expect(msg()).toBeNull();
  });

  it('waits behind a sticky toast until its button is used', () => {
    t.toast('A new version is ready', () => {}, { label: 'Reload', sticky: true });
    t.toast('2 due today', undefined, { low: true });
    vi.advanceTimersByTime(60000);
    expect(msg()).toBe('A new version is ready');
    dom['#toast-undo']!.onclick!();
    expect(msg()).toBe('2 due today');
    vi.advanceTimersByTime(4000);
  });

  it('runs onShow only when a waiting low toast appears, and clearLowToast drops it', () => {
    const shown = vi.fn();
    t.toast('A new version is ready', () => {}, { label: 'Reload', sticky: true });
    t.toast('2 due today', undefined, { low: true, onShow: shown });
    expect(shown).not.toHaveBeenCalled();
    dom['#toast-undo']!.onclick!();
    expect(shown).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4000);
    t.toast('Task deleted', () => {});
    t.toast('1 overdue', undefined, { low: true, onShow: shown });
    t.clearLowToast();
    vi.advanceTimersByTime(4000);
    expect(msg()).toBe(null);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('a second low toast never replaces a showing or waiting one', () => {
    t.toast('first', undefined, { low: true });
    t.toast('second', undefined, { low: true });
    expect(msg()).toBe('first');
    t.toast('third', undefined, { low: true });
    vi.advanceTimersByTime(4000);
    expect(msg()).toBe('second');
    vi.advanceTimersByTime(4000);
    expect(msg()).toBeNull();
  });

  it('a normal toast replaces a low one; normal toasts replace each other as before', () => {
    t.toast('2 due today', undefined, { low: true });
    t.toast('Saved');
    expect(msg()).toBe('Saved');
    t.toast('Moved');
    expect(msg()).toBe('Moved');
    vi.advanceTimersByTime(4000);
    expect(msg()).toBeNull();
  });
});

describe('digest toast gate', () => {
  const s = { on: true, time: '08:00', tz: 'Europe/Berlin' };
  const at = Date.parse('2026-10-24T06:00:00Z'); // 08:00 in Berlin
  const some = () => ({ due: 1, overdue: 0, habits: 0 });

  it('shows at or after the digest time, once per day', () => {
    expect(digestToast(at - 1000, s, null, some)).toBeNull();
    expect(digestToast(at, s, null, some)).toEqual({ day: '2026-10-24', text: '1 due today' });
    expect(digestToast(at + 36e5, s, '2026-10-24', some)).toBeNull();
    expect(digestToast(at + 864e5 + 36e5, s, '2026-10-24', some)).toEqual({ day: '2026-10-25', text: '1 due today' });
  });

  it('an empty day counts as shown; off or a bad setting shows nothing', () => {
    expect(digestToast(at, s, null, () => null)).toEqual({ day: '2026-10-24', text: '' });
    expect(digestToast(at, { ...s, on: false }, null, some)).toBeNull();
    expect(digestToast(at, { ...s, time: '' }, null, some)).toBeNull();
    expect(digestToast(at, { ...s, tz: '' }, null, some)).toBeNull();
  });
});

const pbUrl = inject('pbUrl');
const pushEnv = inject('pushEnv');

describe.skipIf(!pbUrl)('digest setting with PocketBase', () => {
  const srv = new PocketBaseServer(pbUrl!);
  const changes = async () => (await fetch(pbUrl + '/api/xairos/internal/changes?since=0', { headers: { 'X-xairos-Secret': pushEnv.secret } })).json() as Promise<Changes>;

  it('saves to the account, reads back on another device, and reaches the notifier', async () => {
    const pw = randHex(12), email = `ann-${randHex(4)}@xairos.test`;
    const a = await srv.signup({ name: 'Ann', email, password: pw });
    expect(await srv.webPush!.digest(a.token)).toEqual({ on: false, time: '08:00', tz: '' });
    expect(await srv.webPush!.setDigest(a.token, { on: true, time: '07:30', tz: 'Europe/Berlin' })).toEqual({ on: true, time: '07:30', tz: 'Europe/Berlin' });
    const other = await new PocketBaseServer(pbUrl!).login({ email, password: pw });
    expect(await srv.webPush!.digest(other.token)).toEqual({ on: true, time: '07:30', tz: 'Europe/Berlin' });
    expect((await changes()).digests).toContainEqual({ user: a.user.id, time: '07:30', tz: 'Europe/Berlin' });
    await srv.webPush!.setDigest(a.token, { on: false, time: '07:30', tz: 'Europe/Berlin' });
    expect((await changes()).digests!.filter(d => d.user === a.user.id)).toHaveLength(0);
  });

  it('the notifier feed leaves out rows saved without a time or zone', async () => {
    const a = await srv.signup({ name: 'Ann', email: `ann-${randHex(4)}@xairos.test`, password: randHex(12) });
    const patch = (body: object) => fetch(`${pbUrl}/api/collections/users/records/${a.user.id}`, {
      method: 'PATCH', headers: { Authorization: a.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    for (const body of [{ digestOn: true, digestTime: '', digestTz: 'UTC' }, { digestOn: true, digestTime: '08:00', digestTz: '' }]) {
      expect((await patch(body)).status).toBe(200);
      expect((await changes()).digests!.filter(d => d.user === a.user.id)).toHaveLength(0);
    }
  });

  it('checks the time and the zone', async () => {
    const a = await srv.signup({ name: 'Ann', email: `ann-${randHex(4)}@xairos.test`, password: randHex(12) });
    for (const bad of [{ time: '25:00', tz: 'UTC' }, { time: '8:00', tz: 'UTC' }, { time: '08:00', tz: '' }, { time: '08:00', tz: '../etc' + ' x' }]) {
      await expect(srv.webPush!.setDigest(a.token, { on: true, ...bad })).rejects.toMatchObject({ status: 400 });
    }
    await expect(srv.webPush!.digest('bad')).rejects.toMatchObject({ status: 401 });
  });
});
