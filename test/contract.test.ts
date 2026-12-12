/**
 * The backend contract (ROADMAP.md §3), run against every ServerAdapter:
 * the in-browser LocalServer and the real PocketBase hooks.
 */
import { beforeEach, describe, expect, inject, it } from 'vitest';
import { LocalServer, SRV_KEY } from '../src/server/local';
import { PocketBaseServer } from '../src/server/pocketbase';
import type { ServerAdapter } from '../src/server/adapter';
import type { Activity, Changes, Layout, List, Session, Task, TaskComment } from '../src/types';
import { randHex, sleep } from '../src/lib/util';
import { applyPull, clearSent, collectChanges, emptyDb, markDirty } from '../src/sync/merge';
import { readFileSync } from 'node:fs';
import { canComment, canRead, canWrite } from '../src/server/local';
import { searchResults } from '../src/lib/filter';

// Minimal in-memory localStorage for LocalServer in Node.
const mem = new Map<string, string>();
globalThis.localStorage = {
  getItem: k => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, String(v)), removeItem: k => void mem.delete(k),
  clear: () => mem.clear(), key: i => [...mem.keys()][i] ?? null, get length() { return mem.size; },
} as Storage;

const pbUrl = inject('pbUrl');
const pushEnv = inject('pushEnv');
/** Each backend, and how to run its Trash cleanup as if it were `now`. */
type Purge = (srv: ServerAdapter, now: number) => Promise<number>;
/**
 * Habit check-in for Shortcuts (N5), as `{status, body}`. PocketBase: the HTTP
 * routes with an API token made for the session. LocalServer has no API
 * tokens, so it runs the same logic with the session token.
 */
type HabitCall = (srv: ServerAdapter, s: Session, id?: string, body?: unknown) => Promise<{ status: number; body: any }>;
const localHabits: HabitCall = async (srv, s, id, body) => {
  const l = srv as LocalServer;
  try { return { status: 200, body: id === undefined ? await l.habitList(s.token) : await l.habitCheck(s.token, id, body) }; }
  catch (e) { return { status: (e as { status: number }).status, body: null }; }
};
const apiTokens = new Map<string, string>();
const pbHabits: HabitCall = async (srv, s, id, body) => {
  let t = apiTokens.get(s.token);
  if (!t) { t = (await srv.tokens!.create(s.token, 'test')).token; apiTokens.set(s.token, t); }
  const r = await fetch(pbUrl + '/api/xairos/habits' + (id === undefined ? '' : `/${encodeURIComponent(id)}/check`), {
    method: id === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' },
    body: id === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: r.ok ? await r.json() : null };
};
/**
 * A browser client (p0-auth-hardening#01): it keeps no token and calls with an empty one, so
 * the server's session cookie signs it in. LocalServer keeps that cookie itself; for
 * PocketBase a one-cookie jar stands in for the browser.
 */
type Browser = (srv: ServerAdapter) => ServerAdapter;
const pbBrowser: Browser = () => {
  const c = new PocketBaseServer(pbUrl!), before = c.pb.beforeSend!;
  let jar = '';
  c.pb.beforeSend = async (url, options) => {
    const r = await before(url, options);
    r.options!.fetch = async (u: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(u, { ...init, headers: { ...(init?.headers as Record<string, string>), cookie: jar } });
      const set = res.headers.getSetCookie().find(x => x.startsWith('xairos_session='));
      if (set) jar = set.split(';')[0]!;
      return res;
    };
    return r;
  };
  return c;
};
/** Make an invite expired now: LocalServer's test hook, or PocketBase's internal route. */
type Expire = (srv: ServerAdapter, id: string) => Promise<void>;
const backends: [string, () => ServerAdapter, Purge, HabitCall, Browser, Expire][] = [['LocalServer', () => new LocalServer(0), async (srv, now) => (srv as LocalServer).purgeTrash(now), localHabits, srv => srv, async (srv, id) => (srv as LocalServer).expireInvite(id)]];
/**
 * Every test request comes from 127.0.0.1, so the invite routes' per-IP limits (migration
 * 1794700800) would trip on this suite. Each request gets its own client IP (PocketBase reads
 * X-Forwarded-For); test/invites-rate.test.ts checks the limits from one IP.
 */
const pbClient = () => {
  const c = new PocketBaseServer(pbUrl!), before = c.pb.beforeSend!;
  const ip = () => '198.18.' + [...crypto.getRandomValues(new Uint8Array(2))].join('.'); // benchmarking range
  c.pb.beforeSend = async (url, options) => {
    const r = await before(url, options);
    r.options = { ...r.options, headers: { ...(r.options?.headers as Record<string, string>), 'X-Forwarded-For': ip() } };
    return r;
  };
  return c;
};
if (pbUrl) backends.push(['PocketBase', pbClient, async (_srv, now) => {
  const r = await fetch(pbUrl + '/api/xairos/internal/purge-trash', { method: 'POST', headers: { 'X-xairos-Secret': pushEnv.secret, 'Content-Type': 'application/json' }, body: JSON.stringify({ now }) });
  return (await r.json()).purged;
}, pbHabits, pbBrowser, async (_srv, id) => {
  const r = await fetch(pbUrl + `/api/xairos/internal/invites/${encodeURIComponent(id)}/expire`, { method: 'POST', headers: { 'X-xairos-Secret': pushEnv.secret } });
  if (r.status !== 204) throw new Error('expire failed: ' + r.status);
}]);

const pw = randHex(12);
const task = (id: string, listId: string, mtime: number, o: Partial<Task> = {}): Task => ({
  id, title: id, desc: '', listId, due: null, time: null, priority: 0, tags: [], items: [], done: false, doneAt: null,
  deleted: false, created: 1, order: 1, repeat: null, reminders: [], snooze: null, assignee: null, createdBy: '', mtime, ...o,
});

const cmt = (id: string, taskId: string, text: string, mtime: number, o: Partial<TaskComment> = {}): TaskComment => ({
  id, taskId, listId: '', authorId: '', text, created: mtime, mtime, ...o,
});
/** Activity as comparable rows: [taskId, kind, actor, to]. */
const acts = (xs: Activity[], taskIds: string[]) => xs.filter(x => taskIds.includes(x.taskId) && !x.removed).sort((x, y) => (x.seq || 0) - (y.seq || 0)).map(x => [x.taskId, x.kind, x.actorId, x.to ?? null]);
/**
 * Realtime "needSync" for one user: resolves to whether they were woken since the call.
 * LocalServer: its BroadcastChannel. PocketBase: the user's `signals` row (realtime pushes it).
 */
const watchWake = async (srv: ServerAdapter, s: Session): Promise<() => Promise<boolean>> => {
  if (srv instanceof LocalServer) {
    const ch = new BroadcastChannel('xairos-push'), got = new Set<string>();
    ch.onmessage = e => { for (const u of e.data?.users || []) got.add(u); };
    return async () => { await sleep(30); ch.close(); return got.has(s.user.id); };
  }
  const seq = async () => {
    const r = await fetch(`${pbUrl}/api/collections/signals/records/${s.user.id}`, { headers: { Authorization: s.token } });
    return r.ok ? ((await r.json()) as { seq: number }).seq : -1;
  };
  const before = await seq();
  return async () => (await seq()) > before;
};

describe.each(backends)('%s contract', (_name, make, purge, habitApi, browser, expire) => {
  const srv = make();
  // Entity ids are global on a real server, so every test gets its own.
  let a: Session, b: Session, ids: (s: string) => string, emailA: string;
  beforeEach(async () => {
    mem.clear();
    const run = randHex(4);
    ids = s => `${s}-${run}`;
    emailA = `ann-${run}@xairos.test`;
    a = await srv.signup({ name: 'Ann', email: emailA, password: pw });
    b = await srv.signup({ name: 'Bob', email: `bob-${run}@xairos.test`, password: pw });
  });

  it('signup creates an inbox; login checks the password', async () => {
    const p = await srv.pull(a.token, 0);
    expect(p.lists.map(l => l.id)).toEqual(['inbox-' + a.user.id]);
    expect(p.users.map(u => u.id)).toEqual([a.user.id]);
    await expect(srv.login({ email: emailA, password: 'wrong-password' })).rejects.toMatchObject({ status: 401 });
    await expect(srv.signup({ name: 'X', email: emailA, password: pw })).rejects.toMatchObject({ status: 409 });
    await expect(srv.signup({ name: 'X', email: 'bad', password: pw })).rejects.toMatchObject({ status: 400 });
    expect((await srv.login({ email: emailA.toUpperCase(), password: pw })).user.id).toBe(a.user.id);
  });

  it('rejects requests without a valid token', async () => {
    await expect(srv.pull('not-a-token', 0)).rejects.toMatchObject({ status: 401 });
  });

  it('a browser session needs no token: login, sync and logout run on the cookie', async () => {
    const c = browser(srv);
    const s = await c.login({ email: emailA, password: pw });
    if (c instanceof PocketBaseServer) c.cookieUser = s.user.id; // what setSession does in the app
    const t1 = ids('t1');
    expect((await c.push('', { tasks: [task(t1, 'inbox-' + a.user.id, 10)] })).id2error).toEqual({});
    expect((await c.pull('', 0)).tasks.map(t => t.id)).toEqual([t1]);
    await c.logout('');
    await expect(c.pull('', 0)).rejects.toMatchObject({ status: 401 });
    // Header tokens (other devices, API clients) are not affected.
    expect((await srv.pull(a.token, 0)).tasks.map(t => t.id)).toEqual([t1]);
  });

  it('pull is incremental from the checkpoint', async () => {
    const cp = (await srv.pull(a.token, 0)).checkpoint;
    const t1 = ids('t1');
    const r = await srv.push(a.token, { tasks: [task(t1, 'inbox-' + a.user.id, 10)] });
    expect(r.id2error).toEqual({});
    expect(r.checkpoint).toBeGreaterThan(cp);
    const p = await srv.pull(a.token, cp);
    expect(p.tasks.map(t => t.id)).toEqual([t1]);
    expect(p.tasks[0]!.seq).toBeGreaterThan(cp);
    expect(p.lists).toEqual([]);
    expect((await srv.pull(a.token, p.checkpoint)).tasks).toEqual([]);
  });

  it('merges an older push per field instead of rejecting it', async () => {
    const inbox = 'inbox-' + a.user.id, t1 = ids('t1');
    await srv.push(a.token, { tasks: [task(t1, inbox, 20, { fm: { title: 20, desc: 5 } })] });
    const r = await srv.push(a.token, { tasks: [task(t1, inbox, 15, { title: 'older', desc: 'newer desc', fm: { title: 10, desc: 15 } })] });
    expect(r.id2error).toEqual({});
    const t = (await srv.pull(a.token, 0)).tasks.find(x => x.id === t1)!;
    expect(t.title).toBe(t1);
    expect(t.desc).toBe('newer desc');
    expect(t.fm).toMatchObject({ title: 20, desc: 15 });
  });

  it('rejects writes to lists you cannot see', async () => {
    const inbox = 'inbox-' + a.user.id;
    expect((await srv.push(b.token, { tasks: [task(ids('t2'), inbox, 10)] })).id2error).toEqual({ [ids('t2')]: 'NO_PERMISSION' });
    expect((await srv.pull(b.token, 0)).tasks).toEqual([]);
  });

  it('two offline devices editing different fields both win', async () => {
    const inbox = 'inbox-' + a.user.id, t1 = ids('t1');
    // Both devices synced this task, then went offline.
    const laptop = emptyDb(), phone = emptyDb();
    markDirty(laptop, 'tasks', task(t1, inbox, 0), 1000);
    await srv.push(a.token, collectChanges(laptop).changes);
    const p0 = await srv.pull(a.token, 0);
    for (const db of [laptop, phone]) { db.dirty.tasks = {}; applyPull(db, structuredClone(p0)); }

    const onLaptop = laptop.tasks[t1]!; onLaptop.title = 'Renamed on laptop'; markDirty(laptop, 'tasks', onLaptop, 2000);
    const onPhone = phone.tasks[t1]!; onPhone.items = [{ id: 'i1', title: 'Milk', done: true }]; markDirty(phone, 'tasks', onPhone, 2100);

    for (const db of [phone, laptop]) {
      const { changes, sent } = collectChanges(db);
      expect((await srv.push(a.token, changes)).id2error).toEqual({});
      clearSent(db, sent);
    }
    for (const db of [laptop, phone]) {
      applyPull(db, await srv.pull(a.token, db.checkpoint));
      expect(db.tasks[t1]).toMatchObject({ title: 'Renamed on laptop', items: [{ id: 'i1', title: 'Milk', done: true }] });
    }
  });

  it('habit check-ins from two devices both survive', async () => {
    const h1 = ids('h1');
    const h = { id: h1, name: 'Run', color: '0,0,0', checks: {}, order: 0, created: 1, mtime: 1, fm: { name: 1 } };
    await srv.push(a.token, { habits: [{ ...h, checks: { '2026-11-04': true }, fm: { ...h.fm, 'checks.2026-11-04': 10 }, mtime: 10 }] });
    await srv.push(a.token, { habits: [{ ...h, checks: { '2026-11-05': true }, fm: { ...h.fm, 'checks.2026-11-05': 11 }, mtime: 11 }] });
    const got = (await srv.pull(a.token, 0)).habits.find(x => x.id === h1)!;
    expect(got.checks).toEqual({ '2026-11-04': true, '2026-11-05': true });
  });

  it('fields an older client does not know survive its edits', async () => {
    // A newer client adds fields this build has no code for (a plain one and a
    // per-day map). An older client then renames the habit, once from a copy
    // that holds the new fields and once from a copy pulled before they existed.
    const h1 = ids('h1');
    const h = { id: h1, name: 'Run', color: '0,0,0', checks: {}, order: 0, created: 1, mtime: 1, fm: { name: 1, color: 1, checks: 1, order: 1, created: 1 } };
    const stale = emptyDb();
    markDirty(stale, 'habits', structuredClone(h), 1000);
    await srv.push(a.token, collectChanges(stale).changes);
    stale.dirty.habits = {};
    applyPull(stale, await srv.pull(a.token, 0));

    const newer = emptyDb();
    applyPull(newer, await srv.pull(a.token, 0));
    const n = newer.habits[h1]! as typeof newer.habits[string] & Record<string, unknown>;
    n.archived = true; n.notes = { '2026-11-05': 'Rainy' };
    markDirty(newer, 'habits', n, 2000);
    await srv.push(a.token, collectChanges(newer).changes);

    const synced = emptyDb();
    applyPull(synced, await srv.pull(a.token, 0));
    const s = synced.habits[h1]!; s.name = 'Run 5k'; markDirty(synced, 'habits', s, 3000);
    await srv.push(a.token, collectChanges(synced).changes);

    const o = stale.habits[h1]!; o.color = '9,9,9'; markDirty(stale, 'habits', o, 4000);
    await srv.push(a.token, collectChanges(stale).changes);

    const got = (await srv.pull(a.token, 0)).habits.find(x => x.id === h1)! as unknown as Record<string, unknown>;
    expect(got).toMatchObject({ name: 'Run 5k', color: '9,9,9', archived: true, notes: { '2026-11-05': 'Rainy' } });
  });

  it('enforces roles on shared lists, and revokes on removal', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    const L: List = { id: L1, name: 'Shared', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'view' }, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    const pb = await srv.pull(b.token, 0);
    expect(pb.tasks.map(t => t.id)).toEqual([t1]);
    expect(pb.users.map(u => u.id).sort()).toEqual([a.user.id, b.user.id].sort());
    expect((await srv.push(b.token, { tasks: [task(t1, L1, 5)] })).id2error).toEqual({ [t1]: 'NO_PERMISSION' });
    expect((await srv.push(b.token, { lists: [{ ...L, removed: true, mtime: 5 }] })).id2error).toEqual({ [L1]: 'NO_PERMISSION' });

    await srv.push(a.token, { lists: [{ ...L, members: { [b.user.id]: 'edit' }, mtime: 2 }] });
    expect((await srv.push(b.token, { tasks: [task(t1, L1, 6)] })).id2error).toEqual({});

    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await srv.push(a.token, { lists: [{ ...L, members: {}, mtime: 3 }] });
    expect((await srv.pull(b.token, cp)).revoked).toEqual([L1]);
  });

  it('comment role: reads the list, cannot change tasks or the list', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    const L: List = { id: L1, name: 'Notes', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'comment' }, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    const pb = await srv.pull(b.token, 0);
    expect(pb.lists.find(l => l.id === L1)!.members).toEqual({ [b.user.id]: 'comment' });
    expect(pb.tasks.map(t => t.id)).toEqual([t1]);
    expect((await srv.push(b.token, { tasks: [task(t1, L1, 5, { title: 'nope' })] })).id2error).toEqual({ [t1]: 'NO_PERMISSION' });
    expect((await srv.push(b.token, { tasks: [task(ids('t2'), L1, 5)] })).id2error).toEqual({ [ids('t2')]: 'NO_PERMISSION' });
    expect((await srv.push(b.token, { lists: [{ ...L, name: 'Mine', mtime: 5 }] })).id2error).toEqual({ [L1]: 'NO_PERMISSION' });
    expect((await srv.push(b.token, { lists: [{ ...L, removed: true, mtime: 6 }] })).id2error).toEqual({ [L1]: 'NO_PERMISSION' });
    // An unknown role is dropped by the server, like before.
    await srv.push(a.token, { lists: [{ ...L, members: { [b.user.id]: 'owner' as never }, mtime: 7 }] });
    expect((await srv.pull(a.token, 0)).lists.find(l => l.id === L1)!.members).toEqual({});
  });

  it('a new member receives existing tasks', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    const L: List = { id: L1, name: 'Later', color: '0,0,0', ownerId: a.user.id, members: {}, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await srv.push(a.token, { lists: [{ ...L, members: { [b.user.id]: 'view' }, mtime: 2 }] });
    const p = await srv.pull(b.token, cp);
    expect(p.lists.map(l => l.id)).toEqual([L1]);
    expect(p.tasks.map(t => t.id)).toEqual([t1]);
  });

  it('deleting a list tombstones it for members', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    const L: List = { id: L1, name: 'Gone', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await srv.push(a.token, { lists: [{ ...L, removed: true, mtime: 2 }] });
    const p = await srv.pull(b.token, cp);
    expect(p.lists.map(l => [l.id, l.removed])).toEqual([[L1, true]]);
    // Its tasks are tombstoned with a stamp, so an older offline edit cannot bring them back.
    expect((await srv.push(b.token, { tasks: [task(t1, L1, 1, { title: 'late edit', fm: { title: 1 } })] })).id2error).toEqual({ [t1]: 'NO_PERMISSION' });
  });

  it('moving a task out of a shared list tombstones it there', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    const L: List = { id: L1, name: 'S', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await srv.push(a.token, { tasks: [task(t1, 'inbox-' + a.user.id, 2)] });
    const p = await srv.pull(b.token, cp);
    expect(p.tasks).toEqual([{ id: t1, removed: true }]);
  });

  it('members can leave a list', async () => {
    const L1 = ids('L1');
    await srv.push(a.token, { lists: [{ id: L1, name: 'S', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'view' }, order: 1, mtime: 1 }] });
    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await srv.leaveList(b.token, L1);
    expect((await srv.pull(b.token, cp)).revoked).toEqual([L1]);
    await expect(srv.leaveList(b.token, L1)).rejects.toMatchObject({ status: 404 });
    // The owner renames from a copy that still lists Bob: Bob must stay out.
    await srv.push(a.token, { lists: [{ id: L1, name: 'Renamed', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'view' }, order: 1, mtime: 2, fm: { name: 2, members: 1 } }] });
    const l = (await srv.pull(a.token, 0)).lists.find(x => x.id === L1)!;
    expect(l.name).toBe('Renamed');
    expect(l.members).toEqual({});
  });

  it('finds users by email', async () => {
    expect(await srv.findUser(b.token, emailA)).toEqual({ id: a.user.id, name: 'Ann', email: emailA });
    expect(await srv.findUser(b.token, 'nobody@xairos.test')).toBeNull();
  });

  it('habits and focus are private to their owner', async () => {
    const h1 = ids('h1');
    await srv.push(a.token, { habits: [{ id: h1, name: 'Run', color: '0,0,0', checks: {}, order: 0, created: 1, mtime: 1 }], focus: [{ id: ids('f1'), start: 1, mins: 25, task: '', mtime: 1 }] });
    const pa = await srv.pull(a.token, 0);
    expect(pa.habits.map(h => h.id)).toEqual([h1]);
    expect(pa.focus).toHaveLength(1);
    const pbb = await srv.pull(b.token, 0);
    expect(pbb.habits).toEqual([]);
    expect(pbb.focus).toEqual([]);
    expect((await srv.push(b.token, { habits: [{ id: h1, name: 'Mine', color: '0,0,0', checks: {}, order: 0, created: 1, mtime: 9 }] })).id2error).toEqual({ [h1]: 'NO_PERMISSION' });
  });

  it('saved searches: create, pull, per-field merge across devices, delete, owner only', async () => {
    const s1 = ids('s1');
    const ss = { id: s1, name: 'Urgent', filter: { priority: [5], lists: ['gone'] }, text: 'call', order: 0 };
    // Device 1 creates it; device 2 pulls it.
    const d1 = emptyDb(), d2 = emptyDb();
    markDirty(d1, 'searches', structuredClone(ss), 1000);
    expect((await srv.push(a.token, collectChanges(d1).changes)).id2error).toEqual({});
    d1.dirty.searches = {};
    const first = await srv.pull(a.token, 0);
    applyPull(d1, structuredClone(first));
    applyPull(d2, first);
    expect(d2.searches[s1]).toMatchObject({ name: 'Urgent', filter: { priority: [5], lists: ['gone'] }, text: 'call', order: 0, ownerId: a.user.id });

    // Offline edits to different fields on each device both survive; the filter merges whole.
    const x1 = d1.searches[s1]!; x1.name = 'Urgent calls'; markDirty(d1, 'searches', x1, 2000);
    const x2 = d2.searches[s1]!; x2.filter = { due: ['today'] }; x2.order = 3; markDirty(d2, 'searches', x2, 3000);
    await srv.push(a.token, collectChanges(d1).changes);
    await srv.push(a.token, collectChanges(d2).changes);
    expect((await srv.pull(a.token, 0)).searches.find(x => x.id === s1)).toMatchObject({ name: 'Urgent calls', filter: { due: ['today'] }, text: 'call', order: 3 });

    // Another user can neither read nor write it.
    expect((await srv.pull(b.token, 0)).searches).toEqual([]);
    expect((await srv.push(b.token, { searches: [{ ...ss, name: 'Mine', mtime: 9e12 }] })).id2error).toEqual({ [s1]: 'NO_PERMISSION' });

    // Delete: the other device pulls a tombstone and drops it.
    const d = d1.searches[s1]!; markDirty(d1, 'searches', { ...d, removed: true }, 4000);
    await srv.push(a.token, collectChanges(d1).changes);
    const p = await srv.pull(a.token, 0);
    expect(p.searches.map(x => [x.id, x.name, x.removed])).toEqual([[s1, 'Urgent calls', true]]);
    d2.dirty.searches = {};
    applyPull(d2, p);
    expect(d2.searches[s1]).toBeUndefined();
  });

  it('layouts: private, one record per user, newest whole array wins', async () => {
    const la = 'layout-' + a.user.id, lb = 'layout-' + b.user.id, L1 = ids('L1'), L2 = ids('L2');
    // Bob sees nothing yet; before Ann has a layout he cannot claim her id, but his own is fine.
    expect((await srv.pull(b.token, 0)).layouts).toEqual([]);
    expect((await srv.push(b.token, { layouts: [{ id: la, items: [{ id: L2 }], mtime: 9e12 }] })).id2error).toEqual({ [la]: 'NO_PERMISSION' });
    expect((await srv.push(b.token, { layouts: [{ id: lb, items: [{ id: L1 }], mtime: 1 }] })).id2error).toEqual({});
    // Device 1 creates Ann's layout; device 2 pulls it with its owner set.
    const d1 = emptyDb(), d2 = emptyDb();
    markDirty(d1, 'layouts', { id: la, items: [{ id: L1 }, { id: L2 }] } as Layout, 1000);
    expect((await srv.push(a.token, collectChanges(d1).changes)).id2error).toEqual({});
    d1.dirty.layouts = {};
    const first = await srv.pull(a.token, 0);
    applyPull(d1, structuredClone(first));
    applyPull(d2, first);
    expect(d2.layouts[la]).toMatchObject({ ownerId: a.user.id, items: [{ id: L1 }, { id: L2 }] });

    // Offline edits on both devices: the later stamp wins the whole array.
    const x1 = d1.layouts[la]!; x1.items = [{ id: L2 }, { id: L1 }]; markDirty(d1, 'layouts', x1, 2000);
    const x2 = d2.layouts[la]!; x2.items = [{ id: L1 }]; markDirty(d2, 'layouts', x2, 3000);
    await srv.push(a.token, collectChanges(d1).changes);
    await srv.push(a.token, collectChanges(d2).changes);
    expect((await srv.pull(a.token, 0)).layouts.find(l => l.id === la)).toMatchObject({ items: [{ id: L1 }] });

    // Bob's pull holds only his own layout, and he cannot touch Ann's now.
    expect((await srv.pull(b.token, 0)).layouts.map(l => l.id)).toEqual([lb]);
    expect((await srv.push(b.token, { layouts: [{ id: la, items: [], mtime: 9e12 }] })).id2error).toEqual({ [la]: 'NO_PERMISSION' });

    // Account deletion erases Ann's layout. PocketBase: test/pb-setup.ts keeps its superuser
    // credentials private, so only LocalServer is checked here (the PocketBase delete filter is not asserted here).
    await srv.deleteAccount(a.token, pw);
    if (srv instanceof LocalServer) expect(Object.keys(JSON.parse(localStorage.getItem(SRV_KEY)!).layouts)).not.toContain(la);
  });

  it('Trash keeps a task 30 days, then deletes it for good', async () => {
    const inbox = 'inbox-' + a.user.id, old = ids('old'), fresh = ids('fresh'), noStamp = ids('nostamp');
    const t0 = Date.now();
    await srv.push(a.token, { tasks: [
      task(old, inbox, t0, { deleted: true, fm: { deleted: t0 - 31 * 864e5, title: t0 } }),
      task(fresh, inbox, t0, { deleted: true, fm: { deleted: t0 - 2 * 864e5 } }),
      task(noStamp, inbox, 0, { deleted: true }),
    ] });
    await purge(srv, t0);
    const p = await srv.pull(a.token, 0);
    expect(p.tasks.filter(t => [old, fresh, noStamp].includes(t.id)).map(t => [t.id, !!t.removed]).sort()).toEqual([[fresh, false], [noStamp, false], [old, true]]);
    // 29 days later the fresh one goes too.
    await purge(srv, t0 + 29 * 864e5);
    expect((await srv.pull(a.token, 0)).tasks.find(t => t.id === fresh)!.removed).toBe(true);
  });

  it('habit check-in for Shortcuts: list, done, +1 and undo merge per day', async () => {
    const h1 = ids('h1'), h2 = ids('h2'), gone = ids('gone');
    const hab = (id: string, o: Record<string, unknown> = {}) => ({ id, name: id, color: '0,0,0', checks: {}, order: 0, created: 1, mtime: 1, ...o });
    await srv.push(a.token, { habits: [
      hab(h2, { name: 'Water', goal: 3, order: 2 }), hab(h1, { name: 'Run', order: 1, checks: { '2026-11-04': true } }), hab(gone, { removed: true }),
    ] });
    expect((await habitApi(srv, a, undefined)).body).toEqual([{ id: h1, name: 'Run' }, { id: h2, name: 'Water' }]);
    expect((await habitApi(srv, b, undefined)).body).toEqual([]);

    const check = (id: string, action: string, today = '2026-11-05') => habitApi(srv, a, id, { action, today });
    // Goal 1: done, again is a no-op, undo clears.
    expect((await check(h1, 'done')).body).toMatchObject({ id: h1, name: 'Run', day: '2026-11-05', count: 1, goal: 1, done: true, message: 'Done.' });
    expect((await check(h1, 'done')).body).toMatchObject({ count: 1, message: 'Already done today.' });
    expect((await check(h1, 'undo')).body).toMatchObject({ count: 0, done: false, message: 'Undone.' });
    expect((await check(h1, 'undo')).body).toMatchObject({ count: 0, message: 'Nothing to undo.' });
    // Goal 3: +1 counts, done fills the goal, undo takes one back.
    expect((await check(h2, '+1')).body).toMatchObject({ count: 1, goal: 3, done: false, message: '1/3 today.' });
    expect((await check(h2, 'done')).body).toMatchObject({ count: 3, done: true, message: 'Done.' });
    expect((await check(h2, '+1')).body).toMatchObject({ count: 4, message: '4/3 today.' });
    expect((await check(h2, 'undo')).body).toMatchObject({ count: 3, message: '3/3 today.' });

    // The change is a normal per-day merge: other days and a device's own edit survive.
    await srv.push(a.token, { habits: [hab(h1, { name: 'Run', order: 1, checks: { '2026-11-03': true }, fm: { 'checks.2026-11-03': 5 }, mtime: 5 })] });
    await check(h1, 'done', '2026-11-06');
    const got = (await srv.pull(a.token, 0)).habits.find(x => x.id === h1)!;
    expect(got.checks).toEqual({ '2026-11-03': true, '2026-11-04': true, '2026-11-06': true });
    expect((await srv.pull(a.token, 0)).habits.find(x => x.id === h2)!.checks).toEqual({ '2026-11-05': 3 });

    // Not yours, removed or unknown: 404. Bad action or day: 400.
    expect((await habitApi(srv, b, h1, { action: 'done' })).status).toBe(404);
    expect((await check(gone, 'done')).status).toBe(404);
    expect((await check(ids('nope'), 'done')).status).toBe(404);
    expect((await check(h1, 'explode')).status).toBe(400);
    expect((await habitApi(srv, a, h1, { action: 'done', today: '5 Nov' })).status).toBe(400);
  });

  // ---- Invite links (personal-wave-2#03) ----
  const shared = (id: string, members: List['members'] = {}): List => ({ id, name: 'Trip ' + id, color: '0,0,0', ownerId: a.user.id, members, order: 1, mtime: 1 });
  const gone = { status: 404, message: 'This invite link is not valid. Ask for a new one.' };
  const carol = async () => srv.signup({ name: 'Cat', email: `cat-${randHex(4)}@xairos.test`, password: pw });

  it('invites: only the owner can create or list them; roles are checked', async () => {
    const L1 = ids('L1');
    await srv.push(a.token, { lists: [shared(L1, { [b.user.id]: 'edit' })] });
    await expect(srv.invites.create(b.token, { kind: 'list', targetId: L1, role: 'view' })).rejects.toMatchObject({ status: 403 });
    await expect(srv.invites.create(b.token, { kind: 'list', targetId: ids('nope'), role: 'view' })).rejects.toMatchObject({ status: 403 });
    await expect(srv.invites.create(a.token, { kind: 'list', targetId: 'inbox-' + a.user.id, role: 'view' })).rejects.toMatchObject({ status: 403 });
    await expect(srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'owner' as never })).rejects.toMatchObject({ status: 400 });
    await expect(srv.invites.create(a.token, { kind: 'folder' as never, targetId: L1, role: 'view' })).rejects.toMatchObject({ status: 400 });
    await expect(srv.invites.pending(b.token, L1)).rejects.toMatchObject({ status: 403 });
    const inv = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'comment' });
    expect(inv.url).toMatch(new RegExp('/#/invite/' + inv.token + '$'));
    expect(inv.token).toMatch(/^[A-Za-z0-9]{32,}$/); // at least 128 bits
    expect(inv.expiresAt - Date.now()).toBeGreaterThan(6.9 * 864e5);
    await expect(srv.invites.revoke(b.token, inv.id)).rejects.toMatchObject({ status: 404 });
  });

  it('invites: the public look-up shows only list name, role and inviter; the pending list never has tokens', async () => {
    const L1 = ids('L1');
    await srv.push(a.token, { lists: [shared(L1)] });
    const inv = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'edit', email: 'Friend@Example.test' });
    expect(await srv.invites.peek(inv.token)).toEqual({ kind: 'list', targetName: 'Trip ' + L1, role: 'edit', inviterName: 'Ann' });
    const pend = await srv.invites.pending(a.token, L1);
    expect(pend).toEqual([{ id: inv.id, role: 'edit', email: 'friend@example.test', expiresAt: inv.expiresAt }]);
    expect(JSON.stringify(pend)).not.toContain(inv.token);
  });

  it('invites: accepting adds the caller with the role, marks it used, and works once; both sides pull the change', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    await srv.push(a.token, { lists: [shared(L1)], tasks: [task(t1, L1, 1)] });
    const cpA = (await srv.pull(a.token, 0)).checkpoint, cpB = (await srv.pull(b.token, 0)).checkpoint;
    const inv = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'comment' });
    expect(await srv.invites.accept(b.token, inv.token)).toEqual({ kind: 'list', targetId: L1, role: 'comment' });
    // Bob's devices: the list and its existing tasks. Ann's other devices: the new member.
    const pb = await srv.pull(b.token, cpB);
    expect(pb.lists.map(l => [l.id, l.members])).toEqual([[L1, { [b.user.id]: 'comment' }]]);
    expect(pb.tasks.map(t => t.id)).toEqual([t1]);
    expect((await srv.pull(a.token, cpA)).lists.find(l => l.id === L1)!.members).toEqual({ [b.user.id]: 'comment' });
    // A comment member is read-only.
    expect((await srv.push(b.token, { tasks: [task(t1, L1, 9)] })).id2error).toEqual({ [t1]: 'NO_PERMISSION' });
    // Used: gone from the pending list, and a second accept (anyone) fails.
    expect(await srv.invites.pending(a.token, L1)).toEqual([]);
    await expect(srv.invites.accept(b.token, inv.token)).rejects.toMatchObject(gone);
    await expect(srv.invites.accept((await carol()).token, inv.token)).rejects.toMatchObject(gone);
    await expect(srv.invites.accept('not-a-session', inv.token)).rejects.toMatchObject({ status: 401 });
  });

  it('invites: someone with no account signs up with the link and lands in the list', async () => {
    const L1 = ids('L1'), t1 = ids('t1');
    await srv.push(a.token, { lists: [shared(L1)], tasks: [task(t1, L1, 1)] });
    const inv = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'edit' });
    const s = await srv.signup({ name: 'New', email: `new-${randHex(4)}@xairos.test`, password: pw, invite: inv.token });
    expect(s.invite).toEqual({ kind: 'list', targetId: L1, role: 'edit' });
    const p = await srv.pull(s.token, 0);
    expect(p.lists.find(l => l.id === L1)!.members).toEqual({ [s.user.id]: 'edit' });
    expect(p.tasks.map(t => t.id)).toEqual([t1]);
    // The link is used now: the next sign-up with it is a plain one (the server here has open sign-up).
    const s2 = await srv.signup({ name: 'Late', email: `late-${randHex(4)}@xairos.test`, password: pw, invite: inv.token });
    expect(s2.invite).toBeUndefined();
    expect((await srv.pull(s2.token, 0)).lists.map(l => l.id)).not.toContain(L1);
  });

  it('invites: used, revoked, expired and unknown tokens all fail the same way', async () => {
    const L1 = ids('L1'), c = await carol();
    await srv.push(a.token, { lists: [shared(L1)] });
    const mk = () => srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'view' });
    const used = await mk(), revoked = await mk(), expired = await mk();
    await srv.invites.accept(b.token, used.token);
    await srv.invites.revoke(a.token, revoked.id);
    await expire(srv, expired.id);
    for (const tok of [used.token, revoked.token, expired.token, 'x'.repeat(32), 'bad token']) {
      await expect(srv.invites.peek(tok)).rejects.toMatchObject(gone);
      await expect(srv.invites.accept(c.token, tok)).rejects.toMatchObject(gone);
    }
    expect((await srv.pull(c.token, 0)).lists.map(l => l.id)).not.toContain(L1);
  });

  it('invites: a member is upgraded, never downgraded; the owner changes nothing', async () => {
    const L1 = ids('L1');
    await srv.push(a.token, { lists: [shared(L1, { [b.user.id]: 'comment' })] });
    const down = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'view' });
    expect((await srv.invites.accept(b.token, down.token)).role).toBe('comment');
    const up = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'edit' });
    expect((await srv.invites.accept(b.token, up.token)).role).toBe('edit');
    const own = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'view' });
    await srv.invites.accept(a.token, own.token);
    const l = (await srv.pull(a.token, 0)).lists.find(x => x.id === L1)!;
    expect([l.ownerId, l.members]).toEqual([a.user.id, { [b.user.id]: 'edit' }]);
  });

  it('invites: deleting the list, removing a member and deleting the account void pending invites', async () => {
    const L1 = ids('L1'), L2 = ids('L2'), L3 = ids('L3'), s1 = ids('s1'), c = await carol();
    await srv.push(a.token, {
      lists: [shared(L1), shared(L2, { [b.user.id]: 'edit' }), shared(L3)],
      searches: [{ id: s1, name: 'Mine', filter: {}, text: 'x', order: 0, mtime: 1 }],
    });
    const i1 = await srv.invites.create(a.token, { kind: 'list', targetId: L1, role: 'view' });
    const i2 = await srv.invites.create(a.token, { kind: 'list', targetId: L2, role: 'view' });
    const i3 = await srv.invites.create(a.token, { kind: 'list', targetId: L3, role: 'view' });
    const i4 = await srv.invites.create(a.token, { kind: 'search', targetId: s1 });
    // List deleted.
    await srv.push(a.token, { lists: [{ ...shared(L1), removed: true, mtime: 2 }] });
    await expect(srv.invites.accept(c.token, i1.token)).rejects.toMatchObject(gone);
    // Member removed: the list's pending links go too.
    await srv.push(a.token, { lists: [{ ...shared(L2), members: {}, mtime: 2 }] });
    await expect(srv.invites.pending(a.token, L2)).resolves.toEqual([]);
    await expect(srv.invites.accept(c.token, i2.token)).rejects.toMatchObject(gone);
    // Saved search deleted: its share link goes too.
    const s2 = ids('s2');
    await srv.push(a.token, { searches: [{ id: s2, name: 'Gone', filter: {}, text: 'z', order: 1, mtime: 1 }] });
    const i5 = await srv.invites.create(a.token, { kind: 'search', targetId: s2 });
    await srv.push(a.token, { searches: [{ id: s2, name: 'Gone', filter: {}, text: 'z', order: 1, mtime: 2, removed: true }] });
    await expect(srv.invites.accept(c.token, i5.token)).rejects.toMatchObject(gone);
    // Account deleted: every invite it made is gone.
    await srv.deleteAccount(a.token, pw);
    for (const i of [i3, i4]) await expect(srv.invites.accept(c.token, i.token)).rejects.toMatchObject(gone);
    if (srv instanceof LocalServer) expect(JSON.stringify(JSON.parse(localStorage.getItem(SRV_KEY)!).invites)).not.toContain(a.user.id);
  });

  it('a shared saved search arrives as an independent copy and shows no tasks the recipient cannot see', async () => {
    const L1 = ids('L1'), t1 = ids('t1'), s1 = ids('s1');
    const filter = { lists: [L1], priority: [5] };
    await srv.push(a.token, {
      lists: [shared(L1)], tasks: [task(t1, L1, 1, { title: 'secret plan', priority: 5 })],
      searches: [{ id: s1, name: 'Urgent trip', filter, text: '', order: 0, mtime: 1 }],
    });
    await srv.push(b.token, { searches: [{ id: ids('bs'), name: 'Bob own', filter: {}, text: 'y', order: 4, mtime: 1 }] });
    await expect(srv.invites.create(b.token, { kind: 'search', targetId: s1 })).rejects.toMatchObject({ status: 403 });
    const inv = await srv.invites.create(a.token, { kind: 'search', targetId: s1 });
    expect(await srv.invites.peek(inv.token)).toEqual({ kind: 'search', targetName: 'Urgent trip', role: '', inviterName: 'Ann' });
    const cpB = (await srv.pull(b.token, 0)).checkpoint;
    const res = await srv.invites.accept(b.token, inv.token);
    expect(res.kind).toBe('search');
    expect(res.targetId).not.toBe(s1);
    const pb = await srv.pull(b.token, cpB);
    expect(pb.searches.map(x => ({ id: x.id, name: x.name, filter: x.filter, text: x.text, order: x.order, ownerId: x.ownerId })))
      .toEqual([{ id: res.targetId, name: 'Urgent trip', filter, text: '', order: 5, ownerId: b.user.id }]);
    await expect(srv.invites.accept(b.token, inv.token)).rejects.toMatchObject(gone);
    // Independent: Ann's copy is untouched and private, and Bob's edits stay his.
    await srv.push(b.token, { searches: [{ ...pb.searches[0]!, name: 'Bob renamed', mtime: 9e12 }] });
    expect((await srv.pull(a.token, 0)).searches.map(x => [x.id, x.name])).toEqual([[s1, 'Urgent trip']]);
    // It runs on Bob's tasks only: Ann's list is not his, so nothing matches (it does for Ann).
    const ctx = { today: '2026-12-12', dueOf: (t: Task) => t.due, hasList: () => true };
    const bob = await srv.pull(b.token, 0), ann = await srv.pull(a.token, 0);
    expect(searchResults(bob.tasks, bob.searches.find(x => x.id === res.targetId)!.filter, '', ctx)).toEqual([]);
    expect(searchResults(ann.tasks, filter, '', ctx).map(t => t.id)).toEqual([t1]);
    expect(JSON.stringify(bob)).not.toContain('secret plan');
  });

  const join = (n: string) => srv.signup({ name: n, email: `${n.toLowerCase()}-${randHex(4)}@xairos.test`, password: pw });

  it('comments: owner, edit and comment members add them; members receive them by pull and realtime; view is rejected', async () => {
    const c = await join('Cat'), v = await join('Vic');
    const L1 = ids('L1'), t1 = ids('t1');
    const L: List = { id: L1, name: 'Team', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit', [c.user.id]: 'comment', [v.user.id]: 'view' }, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    const woken = await watchWake(srv, v);
    expect((await srv.push(a.token, { comments: [cmt(ids('ca'), t1, 'from owner', 10)] })).id2error).toEqual({});
    expect(await woken()).toBe(true);
    expect((await srv.push(b.token, { comments: [cmt(ids('cb'), t1, 'from editor', 11)] })).id2error).toEqual({});
    expect((await srv.push(c.token, { comments: [cmt(ids('cc'), t1, 'from commenter', 12)] })).id2error).toEqual({});
    expect((await srv.push(v.token, { comments: [cmt(ids('cv'), t1, 'from viewer', 13)] })).id2error).toEqual({ [ids('cv')]: 'NO_PERMISSION' });
    // A comment member still cannot edit the task.
    expect((await srv.push(c.token, { tasks: [task(t1, L1, 20, { title: 'nope' })] })).id2error).toEqual({ [t1]: 'NO_PERMISSION' });
    const got = (await srv.pull(v.token, 0)).comments.map(x => [x.id, x.authorId, x.listId, x.text]).sort();
    expect(got).toEqual([[ids('ca'), a.user.id, L1, 'from owner'], [ids('cb'), b.user.id, L1, 'from editor'], [ids('cc'), c.user.id, L1, 'from commenter']].sort());
    // A created time from the future is not kept; ownerId and edited from the client are dropped.
    await srv.push(b.token, { comments: [cmt(ids('cf'), t1, 'future', 1e20, { ownerId: b.user.id, edited: 5 } as Partial<TaskComment>)] });
    const cf = (await srv.pull(a.token, 0)).comments.find(x => x.id === ids('cf'))!;
    expect(cf.created).toBeLessThanOrEqual(Date.now());
    expect(['ownerId' in cf, 'edited' in cf]).toEqual([false, false]);
    // Not on a task in Trash.
    const t9 = ids('t9');
    await srv.push(a.token, { tasks: [task(t9, L1, 1, { deleted: true })] });
    expect((await srv.push(b.token, { comments: [cmt(ids('cd'), t9, 'hi', 14)] })).id2error).toEqual({ [ids('cd')]: 'NO_PERMISSION' });
    // Not on a task nobody can see, and not on an unknown task.
    const stranger = await join('Sam');
    expect((await srv.push(stranger.token, { comments: [cmt(ids('cs'), t1, 'hi', 14)] })).id2error).toEqual({ [ids('cs')]: 'NO_PERMISSION' });
    expect((await srv.push(a.token, { comments: [cmt(ids('cx'), ids('nope'), 'hi', 14)] })).id2error).toEqual({ [ids('cx')]: 'NO_PERMISSION' });
    expect((await srv.pull(stranger.token, 0)).comments).toEqual([]);
  });

  it('comments: only the author edits the text; the author or the list owner deletes; author, task and list never change', async () => {
    const c = await join('Cat');
    const L1 = ids('L1'), L2 = ids('L2'), t1 = ids('t1'), t2 = ids('t2'), cb = ids('cb'), cc = ids('cc');
    await srv.push(a.token, {
      lists: [{ id: L1, name: 'Team', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit', [c.user.id]: 'comment' }, order: 1, mtime: 1 },
        { id: L2, name: 'Other', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 2, mtime: 1 }],
      tasks: [task(t1, L1, 1), task(t2, L2, 1)],
    });
    await srv.push(b.token, { comments: [cmt(cb, t1, 'first', 10)] });
    await srv.push(c.token, { comments: [cmt(cc, t1, 'mine', 10)] });
    const stored = (await srv.pull(b.token, 0)).comments.find(x => x.id === cb)!;
    // The owner cannot edit someone else's text; another member cannot delete it.
    expect((await srv.push(a.token, { comments: [{ ...stored, text: 'owner edit', mtime: 20, fm: { ...stored.fm, text: 20 } }] })).id2error).toEqual({ [cb]: 'NO_PERMISSION' });
    expect((await srv.push(c.token, { comments: [{ ...stored, removed: true, mtime: 20, fm: { ...stored.fm, removed: 20 } }] })).id2error).toEqual({ [cb]: 'NO_PERMISSION' });
    // The author edits; an attempt to change author, task, list or created is ignored.
    const at = Date.now();
    expect((await srv.push(b.token, { comments: [{ ...stored, text: 'second', authorId: a.user.id, taskId: t2, listId: L2, created: 99, mtime: at, fm: { ...stored.fm, text: at, authorId: at, taskId: at, listId: at, created: at } }] })).id2error).toEqual({});
    let x = (await srv.pull(a.token, 0)).comments.find(y => y.id === cb)!;
    expect([x.text, x.authorId, x.taskId, x.listId, x.created]).toEqual(['second', b.user.id, t1, L1, 10]);
    expect(x.edited).toBeGreaterThanOrEqual(at);
    expect(x.edited).toBeLessThanOrEqual(Date.now());
    expect('ownerId' in x).toBe(false);
    // The list owner deletes any comment; a comment member deletes their own.
    expect((await srv.push(a.token, { comments: [{ ...x, removed: true, mtime: at + 1, fm: { ...x.fm, removed: at + 1 } }] })).id2error).toEqual({});
    const own = (await srv.pull(c.token, 0)).comments.find(y => y.id === cc)!;
    expect((await srv.push(c.token, { comments: [{ ...own, removed: true, mtime: at + 2, fm: { ...own.fm, removed: at + 2 } }] })).id2error).toEqual({});
    const after = (await srv.pull(b.token, 0)).comments;
    expect(after.filter(y => [cb, cc].includes(y.id)).map(y => [y.id, !!y.removed]).sort()).toEqual([[cb, true], [cc, true]].sort());
    // An author restores a comment they deleted themselves (undo).
    x = after.find(y => y.id === cc)!;
    expect((await srv.push(c.token, { comments: [{ ...x, removed: false, mtime: at + 3, fm: { ...x.fm, removed: at + 3 } }] })).id2error).toEqual({});
    expect((await srv.pull(b.token, 0)).comments.find(y => y.id === cc)!.removed).toBe(false);
  });

  it('comments: owner moderation is final; the author cannot restore what the owner deleted, the owner can', async () => {
    const L1 = ids('L1'), t1 = ids('t1'), cb = ids('cb');
    await srv.push(a.token, { lists: [{ id: L1, name: 'Team', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 }], tasks: [task(t1, L1, 1)] });
    await srv.push(b.token, { comments: [cmt(cb, t1, 'off topic', 10)] });
    const at = Date.now();
    const x = (await srv.pull(a.token, 0)).comments.find(y => y.id === cb)!;
    expect((await srv.push(a.token, { comments: [{ ...x, removed: true, mtime: at, fm: { ...x.fm, removed: at } }] })).id2error).toEqual({});
    const gone = (await srv.pull(b.token, 0)).comments.find(y => y.id === cb)!;
    expect([gone.removed, gone.removedBy]).toEqual([true, a.user.id]);
    // The author's restore (also with a forged removedBy) is refused and changes nothing.
    expect((await srv.push(b.token, { comments: [{ ...gone, removed: false, removedBy: b.user.id, mtime: at + 1, fm: { ...gone.fm, removed: at + 1, removedBy: at + 1 } }] })).id2error).toEqual({ [cb]: 'NO_PERMISSION' });
    expect((await srv.pull(a.token, 0)).comments.find(y => y.id === cb)).toMatchObject({ removed: true, removedBy: a.user.id });
    // An edit by the author while deleted does not restore it either.
    expect((await srv.push(b.token, { comments: [{ ...gone, text: 'sorry', mtime: at + 2, fm: { ...gone.fm, text: at + 2 } }] })).id2error).toEqual({});
    expect((await srv.pull(a.token, 0)).comments.find(y => y.id === cb)).toMatchObject({ removed: true, removedBy: a.user.id });
    // The owner restores it.
    const cur = (await srv.pull(a.token, 0)).comments.find(y => y.id === cb)!;
    expect((await srv.push(a.token, { comments: [{ ...cur, removed: false, mtime: at + 3, fm: { ...cur.fm, removed: at + 3 } }] })).id2error).toEqual({});
    const back = (await srv.pull(b.token, 0)).comments.find(y => y.id === cb)!;
    expect([back.removed, 'removedBy' in back]).toEqual([false, false]);
  });

  it('comments: two devices merge per field; a comment pushed offline keeps its created time', async () => {
    const L1 = ids('L1'), t1 = ids('t1'), c1 = ids('c1'), c2 = ids('c2');
    await srv.push(a.token, { lists: [{ id: L1, name: 'Team', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 }], tasks: [task(t1, L1, 1)] });
    // Written offline long ago, synced now.
    await srv.push(b.token, { comments: [cmt(c1, t1, 'draft', 1000, { fm: { text: 1000, taskId: 1000, created: 1000 } }), cmt(c2, t1, 'keep', 1000)] });
    const base = (await srv.pull(b.token, 0)).comments.find(x => x.id === c1)!;
    expect(base.created).toBe(1000);
    const now = Date.now();
    // Phone edits the text; laptop, offline with an older copy, deletes it later. Both survive.
    await srv.push(b.token, { comments: [{ ...base, text: 'from phone', mtime: now, fm: { ...base.fm, text: now } }] });
    await srv.push(b.token, { comments: [{ ...base, removed: true, mtime: now + 5, fm: { ...base.fm, removed: now + 5 } }] });
    let x = (await srv.pull(a.token, 0)).comments.find(y => y.id === c1)!;
    expect([x.text, x.removed, x.created]).toEqual(['from phone', true, 1000]);
    // An older text edit loses to the newer one.
    await srv.push(b.token, { comments: [{ ...base, removed: false, text: 'stale', mtime: now - 50, fm: { ...base.fm, text: now - 50, removed: now + 6 } }] });
    x = (await srv.pull(a.token, 0)).comments.find(y => y.id === c1)!;
    expect([x.text, x.removed]).toEqual(['from phone', false]);
  });

  it('comments and activity: a later member receives them, a removed member is revoked, a moved task takes them along', async () => {
    const v = await join('Vic');
    const L1 = ids('L1'), t1 = ids('t1'), c1 = ids('c1');
    const L: List = { id: L1, name: 'Team', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 };
    await srv.push(a.token, { lists: [L], tasks: [task(t1, L1, 1)] });
    await srv.push(b.token, { comments: [cmt(c1, t1, 'hello', 10)] });
    const cp = (await srv.pull(v.token, 0)).checkpoint;
    await srv.push(a.token, { lists: [{ ...L, members: { [b.user.id]: 'edit', [v.user.id]: 'view' }, mtime: 2 }] });
    let p = await srv.pull(v.token, cp);
    expect(p.comments.map(x => x.id)).toEqual([c1]);
    expect(acts(p.activity, [t1])).toEqual([[t1, 'created', a.user.id, null]]);
    // Removing a member revokes the list; their client drops its comments and activity.
    const cpv = p.checkpoint;
    await srv.push(a.token, { lists: [{ ...L, members: { [b.user.id]: 'edit' }, mtime: 3 }] });
    p = await srv.pull(v.token, cpv);
    expect(p.revoked).toEqual([L1]);
    const db = emptyDb();
    applyPull(db, await srv.pull(b.token, 0));
    expect(Object.keys(db.comments)).toEqual([c1]);
    // Moving the task out: its comments and activity follow it; old members get tombstones.
    const cpb = db.checkpoint;
    const inbox = 'inbox-' + a.user.id;
    await srv.push(a.token, { tasks: [task(t1, inbox, 5)] });
    p = await srv.pull(b.token, cpb);
    expect(p.tasks).toEqual([{ id: t1, removed: true }]);
    expect(p.comments).toEqual([{ id: c1, removed: true }]);
    expect(p.activity.length).toBeGreaterThan(0);
    expect(p.activity.every(x => x.removed && !x.fm)).toBe(true);
    applyPull(db, p);
    expect([Object.keys(db.comments), Object.keys(db.activity)]).toEqual([[], []]);
    const mine = await srv.pull(a.token, 0);
    expect(mine.comments.find(x => x.id === c1)).toMatchObject({ listId: inbox, text: 'hello' });
    expect(mine.activity.filter(x => x.taskId === t1).every(x => x.listId === inbox)).toBe(true);
  });

  it('comments and activity: deleting a list tombstones them; Trash purge deletes them for good', async () => {
    const L1 = ids('L1'), L2 = ids('L2'), t1 = ids('t1'), t2 = ids('t2'), c1 = ids('c1'), c2 = ids('c2');
    const t0 = Date.now();
    const L: List = { id: L1, name: 'Gone', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 };
    await srv.push(a.token, {
      lists: [L, { id: L2, name: 'Kept', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 2, mtime: 1 }],
      tasks: [task(t1, L1, 1), task(t2, L2, 1)],
    });
    await srv.push(b.token, { comments: [cmt(c1, t1, 'on t1', 10), cmt(c2, t2, 'on t2', 10)] });
    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await srv.push(a.token, { lists: [{ ...L, removed: true, mtime: 2 }] });
    const p = await srv.pull(b.token, cp);
    expect(p.lists.map(l => [l.id, l.removed])).toEqual([[L1, true]]);
    const db = emptyDb();
    db.comments[c1] = { ...cmt(c1, t1, 'on t1', 10), listId: L1 };
    applyPull(db, p);
    expect(db.comments[c1]).toBeUndefined();
    // A late edit of a comment in the deleted list is refused.
    expect((await srv.push(b.token, { comments: [cmt(c1, t1, 'late', Date.now())] })).id2error).toEqual({ [c1]: 'NO_PERMISSION' });
    // Trash: t2 deleted 31 days ago is purged with its comments and activity.
    expect((await srv.pull(a.token, 0)).comments.map(x => x.id)).toContain(c2);
    const cpb = (await srv.pull(b.token, 0)).checkpoint;
    await srv.push(a.token, { tasks: [task(t2, L2, t0, { deleted: true, fm: { deleted: t0 - 31 * 864e5 } })] });
    await purge(srv, t0);
    const after = await srv.pull(b.token, cpb);
    expect(after.tasks.find(t => t.id === t2)!.removed).toBe(true);
    const all = await srv.pull(a.token, 0);
    expect(all.comments.filter(x => x.taskId === t2 || x.id === c2)).toEqual([]);
    expect(all.activity.filter(x => x.taskId === t2)).toEqual([]);
    // The client drops them with the task's tombstone.
    const db2 = emptyDb();
    db2.comments[c2] = { ...cmt(c2, t2, 'on t2', 10), listId: L2 };
    db2.activity.x = { id: 'x', taskId: t2, listId: L2, actorId: a.user.id, kind: 'created', at: 1 };
    applyPull(db2, after);
    expect([db2.comments[c2], db2.activity.x]).toEqual([undefined, undefined]);
  });

  it('activity: all six kinds with actor and target; repeat completion counts on the original; clients cannot push it; unshared lists write none', async () => {
    const L1 = ids('L1'), L2 = ids('L2'), t1 = ids('t1'), copy = ids('copy'), solo = ids('solo');
    const inbox = 'inbox-' + a.user.id;
    await srv.push(a.token, { lists: [
      { id: L1, name: 'Team', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 },
      { id: L2, name: 'Next', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 2, mtime: 1 },
    ] });
    let x = task(t1, L1, 1);
    const step = async (s: Session, o: Partial<Task>) => {
      const at = Date.now();
      x = { ...x, ...o, mtime: at, fm: { ...x.fm, ...Object.fromEntries(Object.keys(o).map(k => [k, at])) } };
      expect((await srv.push(s.token, { tasks: [x] })).id2error).toEqual({});
      await sleep(2);
    };
    expect((await srv.push(a.token, { tasks: [x] })).id2error).toEqual({});
    x = (await srv.pull(a.token, 0)).tasks.find(t => t.id === t1)!;
    await step(b, { done: true, doneAt: 5 });
    await step(b, { done: false, doneAt: null });
    await step(a, { assignee: b.user.id });
    await step(a, { assignee: null });
    await step(b, { due: '2026-12-20' });
    await step(b, { due: null });
    await step(a, { listId: L2 });
    await step(b, { title: 'renamed' }); // other fields write nothing
    // Repeating completion: a done copy of the task, logged once against the original.
    expect((await srv.push(b.token, { tasks: [task(copy, L2, Date.now(), { done: true, doneAt: 9, repeatOf: t1 })] })).id2error).toEqual({});
    // A client push naming activity is ignored.
    const forged = { id: ids('forged'), taskId: t1, listId: L2, actorId: a.user.id, kind: 'completed', at: 1, mtime: 1 } as Activity;
    expect((await srv.push(b.token, { activity: [forged] } as Partial<Changes>)).id2error).toEqual({});
    // Unshared: nothing at all.
    await srv.push(a.token, { tasks: [task(solo, inbox, 1)] });
    await srv.push(a.token, { tasks: [task(solo, inbox, 2, { done: true, fm: { done: Date.now() } })] });

    const p = await srv.pull(b.token, 0);
    expect(acts(p.activity, [t1, copy, solo])).toEqual([
      [t1, 'created', a.user.id, null],
      [t1, 'completed', b.user.id, null],
      [t1, 'reopened', b.user.id, null],
      [t1, 'assigned', a.user.id, b.user.id],
      [t1, 'assigned', a.user.id, ''],
      [t1, 'due', b.user.id, '2026-12-20'],
      [t1, 'due', b.user.id, ''],
      [t1, 'moved', a.user.id, L2],
      [t1, 'completed', b.user.id, null],
    ]);
    expect(p.activity.every(y => y.listId === L2)).toBe(true);
    expect(p.activity.some(y => y.id === forged.id)).toBe(false);
    expect((await srv.pull(a.token, 0)).activity.filter(y => y.taskId === solo)).toEqual([]);
  });

  it('deleting an account erases its data and needs the password', async () => {
    const mine = ids('mine'), theirs = ids('theirs'), t1 = ids('t1'), t2 = ids('t2'), h1 = ids('h1');
    await srv.push(a.token, {
      lists: [{ id: mine, name: 'Ann private', color: '0,0,0', ownerId: a.user.id, members: { [b.user.id]: 'edit' }, order: 1, mtime: 1 }],
      tasks: [task(t1, mine, 1, { title: 'secret' })],
      habits: [{ id: h1, name: 'Run', color: '0,0,0', checks: {}, order: 0, created: 1, mtime: 1 }],
    });
    await srv.push(b.token, {
      lists: [{ id: theirs, name: 'Bob', color: '0,0,0', ownerId: b.user.id, members: { [a.user.id]: 'edit' }, order: 1, mtime: 1 }],
      tasks: [task(t2, theirs, 1, { assignee: a.user.id })],
      comments: [cmt(ids('cm'), t1, 'secret reply', 2)],
    });
    // Ann's comment on Bob's list stays (shown as a former member); her own list's comments go.
    await srv.push(a.token, { comments: [cmt(ids('ct'), t2, 'kept note', 2)] });
    const cp = (await srv.pull(b.token, 0)).checkpoint;
    await expect(srv.deleteAccount(a.token, 'wrong-password')).rejects.toMatchObject({ status: 401 });
    await srv.deleteAccount(a.token, pw);

    await expect(srv.login({ email: emailA, password: pw })).rejects.toMatchObject({ status: 401 });
    await expect(srv.pull(a.token, 0)).rejects.toMatchObject({ status: 401 });
    expect(await srv.findUser(b.token, emailA)).toBeNull();
    const p = await srv.pull(b.token, cp);
    expect(p.revoked).toEqual([mine]);
    expect(p.lists.find(l => l.id === theirs)!.members).toEqual({});
    expect(p.tasks.find(t => t.id === t2)!.assignee).toBeNull();
    expect(JSON.stringify(await srv.pull(b.token, 0))).not.toContain('secret');
    expect((await srv.pull(b.token, 0)).comments.find(x => x.id === ids('ct'))).toMatchObject({ authorId: a.user.id, text: 'kept note' });
    // The email can sign up again, as a new account.
    const again = await srv.signup({ name: 'Ann', email: emailA, password: pw });
    expect(again.user.id).not.toBe(a.user.id);
    expect((await srv.pull(again.token, 0)).habits).toEqual([]);
  });
});

/**
 * canComment (and canRead/canWrite) in both backends, checked as functions: LocalServer's export
 * and the PocketBase hook's, loaded from server/pb_hooks/xairos_lib.js. The comment cases above
 * cover the push paths that call them.
 */
describe('list permissions are the same in both backends', () => {
  const mod = { exports: {} as Record<string, (l: unknown, me: string) => boolean> };
  new Function('module', 'exports', readFileSync(new URL('../server/pb_hooks/xairos_lib.js', import.meta.url), 'utf8'))(mod, mod.exports);
  const pbPerm = mod.exports;
  const l: List = { id: 'L', name: 'L', color: '0,0,0', ownerId: 'own', members: { ed: 'edit', co: 'comment', vi: 'view' }, order: 1 };
  const table: [string, boolean, boolean, boolean][] = [
    // who, canRead, canWrite, canComment
    ['own', true, true, true], ['ed', true, true, true], ['co', true, false, true], ['vi', true, false, false], ['stranger', false, false, false],
  ];
  it.each(table)('%s: read %s, write %s, comment %s', (who, r, w, c) => {
    for (const [name, impl] of [['LocalServer', { canRead, canWrite, canComment }], ['PocketBase', pbPerm]] as const) {
      expect([name, impl.canRead!(l, who), impl.canWrite!(l, who), impl.canComment!(l, who)]).toEqual([name, r, w, c]);
      expect(impl.canComment!({ ...l, removed: true }, who)).toBe(false);
    }
  });
});
