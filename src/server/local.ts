/**
 * LocalServer: a mock backend that lives in this browser's localStorage.
 * It implements the same contract a real server would (ROADMAP.md §3).
 * Every tab of this origin talks to the same "server"; BroadcastChannel
 * plays the role of the WebSocket push ("needSync").
 */
import type { Activity, Changes, Entity, EntityType, FocusRecord, Habit, Layout, List, PullResult, PushResult, Role, SavedSearch, Session, SyncError, Task, TaskComment, User } from '../types';
import { COMMENT_MAX } from '../types';
import type { InviteAccepted, InviteKind, InvitesApi, ServerAdapter, SignupResult } from './adapter';
import type { Filter } from '../lib/filter';
import { apiErr, clone, lsGet, lsSet, randHex, sleep, uid } from '../lib/util';
import { mergeEntity, seedStamps } from '../sync/fields';
import { trashExpired } from '../lib/trash';
import { activityDiff } from './activity';

export const SRV_KEY = 'xairos.server.v1';
const CLIENT_ID = uid();

interface StoredUser extends User { salt: string; hash: string; created: number }
type Owned<T> = T & { ownerId: string; seq: number };
/** A comment or activity row: it follows its task's list, and `prevListId` its last one. */
type Feed<T> = T & { seq: number; prevListId?: string | null };
type FeedType = 'comments' | 'activity';
interface ServerDb {
  seq: number;
  users: Record<string, StoredUser>;
  sessions: Record<string, string>;
  /** The browser's session, like PocketBase's httpOnly cookie: an empty token means this one. */
  cookie?: string;
  lists: Record<string, List & { seq: number }>;
  tasks: Record<string, Task & { seq: number }>;
  habits: Record<string, Owned<Habit>>;
  focus: Record<string, Owned<FocusRecord>>;
  searches: Record<string, Owned<SavedSearch>>;
  layouts: Record<string, Owned<Layout>>;
  comments: Record<string, Feed<TaskComment>>;
  activity: Record<string, Feed<Activity>>;
  revoked: Record<string, { listId: string; seq: number }[]>;
  invites: Record<string, StoredInvite>;
}
/** An invite link. Only a hash of its token is kept. Mirrors the `invites` collection. */
interface StoredInvite {
  id: string; tokenHash: string; kind: InviteKind; targetId: string; role: Role | ''; createdBy: string; email: string;
  created: number; expiresAt: number; usedBy: string; usedAt: number; revokedAt: number;
  /** Search invites: the filter as it was when the link was made. */
  data?: { name: string; filter: Filter; text: string };
}
const INVITE_MS = 7 * 864e5, MAX_PENDING = 50;
const ROLE_RANK: Record<string, number> = { view: 1, comment: 2, edit: 3 };
/** One answer for unknown, used, revoked and expired tokens. */
const inviteGone = () => apiErr(404, 'This invite link is not valid. Ask for a new one.');
async function sha256(s: string): Promise<string> {
  // Insecure context (the mock over plain http on a LAN) has no Web Crypto: the token is then kept
  // as is. Same-origin localStorage only, which already holds the mock's raw session tokens.
  if (!crypto.subtle) return 'plain:' + s;
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function pbkdf2(pw: string, saltHex: string): Promise<string> {
  if (!crypto.subtle) { let x = 0; for (const c of pw + saltHex) x = (x * 31 + c.charCodeAt(0)) | 0; return 'weak:' + x; }
  const salt = new Uint8Array(saltHex.match(/../g)!.map(b => parseInt(b, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
}
/** Server-side change to some fields, stamped so merges see it as the newest. */
function stampServer(type: EntityType, e: Entity, fields: string[]) {
  const at = Math.max(Date.now(), (e.mtime || 0) + 1);
  e.fm = { ...(e.fm || seedStamps(type, e)) };
  e.mtime = at;
  for (const f of fields) e.fm[f] = at;
}
/** Types only their owner can read or write. */
const PRIVATE = ['habits', 'focus', 'searches', 'layouts'] as const;
type Private = Habit | FocusRecord | SavedSearch | Layout;
const pubUser = (u: StoredUser | undefined): User | null => (u ? { id: u.id, name: u.name, email: u.email } : null);

/**
 * The day's check-ins after a Shortcuts action. "done": up to the goal (no
 * change once met). "+1": one more, past the goal too. "undo": one fewer (a
 * goal of 1 clears the day). -1: unknown action. Keep in step with habitStep
 * in server/pb_hooks/xairos_lib.js.
 */
function habitStep(goal: number, n: number, action: string): number {
  if (action === 'done') return Math.max(n, goal);
  if (action === '+1') return goal === 1 ? Math.max(n, 1) : Math.min(999, n + 1);
  if (action === 'undo') return goal === 1 ? 0 : Math.max(0, n - 1);
  return -1;
}
const ymdOk = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''));
/** A comment's `created` from the client (written offline, synced later), or now if it is not a sane time. Keep in step with xairos_lib.js. */
const saneMs = (v: unknown, now: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 1e15 ? Math.floor(n) : now; };
const createdAt = (v: unknown, now: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= now + 60000 ? Math.floor(n) : now; };
const localToday = () => { const d = new Date(), z = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };

/** Dev-only demo account for the mock backend. Read DEV on every call; a build drops the strings. */
export function demoUser(): { email: string; password: string } | null {
  return import.meta.env.DEV ? { email: 'admin@xairos.local', password: '12345678' } : null;
}

/** List permissions. Keep in step with canRead/canWrite/canComment in server/pb_hooks/xairos_lib.js. */
export const ROLES: readonly Role[] = ['edit', 'comment', 'view'];
export const canRead = (l: List | undefined, me: string) => !!l && !l.removed && (l.ownerId === me || !!(l.members || {})[me]);
export const canWrite = (l: List | undefined, me: string) => !!l && !l.removed && (l.ownerId === me || (l.members || {})[me] === 'edit');
/** Owner, edit and comment members: who may add comments. */
export const canComment = (l: List | undefined, me: string) => !!l && !l.removed && (l.ownerId === me || ['edit', 'comment'].includes((l.members || {})[me]!));

export interface HabitCheckResult { id: string; name: string; day: string; count: number; goal: number; done: boolean; message: string }

export class LocalServer implements ServerAdapter {
  private chan: BroadcastChannel | null;
  /** Simulated network latency in ms (0 in tests). */
  constructor(private latency = 80) {
    this.chan = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('xairos-push') : null;
  }
  private db(): ServerDb {
    const d = lsGet<ServerDb>(SRV_KEY) || { seq: 0, users: {}, sessions: {}, lists: {}, tasks: {}, habits: {}, focus: {}, searches: {}, layouts: {}, comments: {}, activity: {}, revoked: {}, invites: {} };
    d.searches ||= {}; // a db saved before saved searches
    d.layouts ||= {};
    d.invites ||= {};
    d.comments ||= {}; // a db saved before comments
    d.activity ||= {};
    return d;
  }
  private save(d: ServerDb) { lsSet(SRV_KEY, d); }
  private async lat() { if (this.latency) await sleep(this.latency + Math.random() * this.latency); }
  private auth(d: ServerDb, token: string): string {
    const u = d.sessions[token || d.cookie || ''];
    if (!u || !d.users[u]) throw apiErr(401, 'Session expired. Please sign in again.');
    return u;
  }
  private canRead(l: List | undefined, me: string) { return canRead(l, me); }
  private canWrite(l: List | undefined, me: string) { return canWrite(l, me); }
  private people(l: List | undefined): string[] { return l ? [l.ownerId, ...Object.keys(l.members || {})] : []; }
  private notify(users: Iterable<string>) { this.chan?.postMessage({ type: 'needSync', users: [...users], origin: CLIENT_ID }); }
  /** Comment and activity rows that `match` selects. Mirrors feedRows in server/pb_hooks/xairos_lib.js. */
  private feed(d: ServerDb, match: (x: Feed<Entity & { listId: string; taskId: string }>) => boolean): [FeedType, Feed<TaskComment | Activity>][] {
    const out: [FeedType, Feed<TaskComment | Activity>][] = [];
    for (const type of ['comments', 'activity'] as const) for (const x of Object.values(d[type])) if (match(x)) out.push([type, x]);
    return out;
  }
  /** Bump (and, for a deleted list, tombstone) a list's comments and activity, as its tasks. */
  private bumpFeed(d: ServerDb, listId: string, remove: boolean) {
    for (const [type, x] of this.feed(d, x => x.listId === listId)) {
      if (remove && !x.removed) { x.removed = true; stampServer(type, x, ['removed']); }
      x.seq = ++d.seq;
    }
  }
  /** The activity a task push writes, only in lists with at least one member. Mirrors logActivity. */
  private logActivity(d: ServerDb, me: string, ex: Task | undefined, t: Task) {
    const L = d.lists[t.listId];
    if (!L || !Object.keys(L.members || {}).length) return;
    const now = Date.now();
    for (const a of activityDiff(ex, t)) {
      const id = uid();
      d.activity[id] = { id, taskId: a.taskId, listId: t.listId, actorId: me, kind: a.kind, at: now, ...(a.to !== undefined ? { to: a.to } : {}), mtime: now, seq: ++d.seq };
    }
  }

  /** Create the dev demo user if missing. Skips the sign-up checks on purpose; no-op outside DEV. */
  private async seedDemo() {
    const demo = demoUser();
    if (!demo || Object.values(this.db().users).some(u => u.email === demo.email)) return;
    const salt = randHex(16), hash = await pbkdf2(demo.password, salt);
    const d = this.db();
    if (Object.values(d.users).some(u => u.email === demo.email)) return;
    const id = uid(), now = Date.now(), inbox = 'inbox-' + id;
    d.users[id] = { id, name: 'Demo', email: demo.email, salt, hash, created: now };
    d.lists[inbox] = { id: inbox, name: 'Inbox', color: '120,120,130', ownerId: id, members: {}, inbox: true, order: 0, mtime: now, seq: ++d.seq };
    this.save(d);
  }

  /** The mock's sign-up is always open; an invite that still works is accepted with it. */
  async signup({ name, email, password, invite }: { name: string; email: string; password: string; invite?: string }): Promise<SignupResult> {
    await this.lat(); await this.seedDemo();
    email = String(email || '').trim().toLowerCase(); name = String(name || '').trim();
    if (!name) throw apiErr(400, 'Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw apiErr(400, 'Please enter a valid email.');
    if (String(password || '').length < 8) throw apiErr(400, 'Password must be at least 8 characters.');
    const salt = randHex(16), hash = await pbkdf2(password, salt);
    const d = this.db();
    if (Object.values(d.users).some(u => u.email === email)) throw apiErr(409, 'An account with this email already exists.');
    const id = uid(), now = Date.now();
    d.users[id] = { id, name, email, salt, hash, created: now };
    const inbox = 'inbox-' + id;
    d.lists[inbox] = { id: inbox, name: 'Inbox', color: '120,120,130', ownerId: id, members: {}, inbox: true, order: 0, mtime: now, seq: ++d.seq };
    const token = randHex(24); d.sessions[token] = id; d.cookie = token;
    this.save(d);
    let joined: InviteAccepted | undefined;
    if (invite) { try { joined = await this.invites.accept(token, invite); } catch { /* used or expired: a plain sign-up */ } }
    return { token, user: pubUser(d.users[id])!, ...(joined ? { invite: joined } : {}) };
  }

  async login({ email, password }: { email: string; password: string }): Promise<Session> {
    await this.lat(); await this.seedDemo();
    email = String(email || '').trim().toLowerCase();
    const u = Object.values(this.db().users).find(x => x.email === email);
    const hash = u ? await pbkdf2(password, u.salt) : await pbkdf2(password, randHex(16));
    if (!u || hash !== u.hash) throw apiErr(401, 'Wrong email or password.');
    const d = this.db(); const token = randHex(24); d.sessions[token] = u.id; d.cookie = token; this.save(d);
    return { token, user: pubUser(u)! };
  }

  async logout(token: string) {
    const d = this.db(), t = token || d.cookie || '';
    delete d.sessions[t];
    if (d.cookie === t) delete d.cookie;
    this.save(d);
  }

  async findUser(token: string, email: string) {
    await this.lat(); const d = this.db(); this.auth(d, token);
    return pubUser(Object.values(d.users).find(u => u.email === String(email).trim().toLowerCase()));
  }

  async leaveList(token: string, listId: string) {
    await this.lat(); const d = this.db(); const me = this.auth(d, token);
    const l = d.lists[listId];
    if (!l || !(l.members || {})[me]) throw apiErr(404, 'Not a member of this list.');
    const people = this.people(l);
    delete l.members[me]; stampServer('lists', l, ['members']); l.seq = ++d.seq;
    (d.revoked[me] = d.revoked[me] || []).push({ listId, seq: l.seq });
    this.save(d); this.notify(people);
  }

  async deleteAccount(token: string, password: string) {
    await this.lat(); const d0 = this.db(); const me = this.auth(d0, token);
    const u = d0.users[me]!;
    if (await pbkdf2(password, u.salt) !== u.hash) throw apiErr(401, 'Wrong password.');
    const d = this.db(), affected = new Set<string>(), now = Date.now();
    for (const l of Object.values(d.lists)) {
      const ppl = this.people(l);
      if (!ppl.includes(me)) continue;
      ppl.forEach(x => affected.add(x));
      const tasks = Object.values(d.tasks).filter(t => t.listId === l.id);
      if (l.ownerId === me) {
        const seq = ++d.seq;
        if (!l.removed) for (const x of ppl) if (x !== me) (d.revoked[x] = d.revoked[x] || []).push({ listId: l.id, seq });
        // Tombstones keep only ids, so no content outlives the account.
        for (const t of tasks) d.tasks[t.id] = { id: t.id, listId: l.id, removed: true, mtime: now, seq: ++d.seq } as Task & { seq: number };
        for (const [type, x] of this.feed(d, x => x.listId === l.id)) (d[type] as Record<string, Entity>)[x.id] = { id: x.id, listId: l.id, taskId: x.taskId, removed: true, mtime: now, seq: ++d.seq } as Entity;
        d.lists[l.id] = { id: l.id, ownerId: me, members: {}, removed: true, mtime: now, seq } as unknown as List & { seq: number };
      } else if (!l.removed && l.members[me]) {
        delete l.members[me]; stampServer('lists', l, ['members']); l.seq = ++d.seq;
        for (const t of tasks) if (t.assignee === me) { t.assignee = null; stampServer('tasks', t, ['assignee']); t.seq = ++d.seq; }
      }
    }
    for (const type of PRIVATE) for (const [id, x] of Object.entries(d[type])) if (x.ownerId === me) delete d[type][id];
    // Invites they made go; invites they used keep their used mark but not their id.
    for (const [id, inv] of Object.entries(d.invites)) { if (inv.createdBy === me) delete d.invites[id]; else if (inv.usedBy === me) inv.usedBy = ''; }
    for (const [tok, uid2] of Object.entries(d.sessions)) if (uid2 === me) delete d.sessions[tok];
    delete d.revoked[me]; delete d.users[me];
    this.save(d); affected.delete(me); this.notify(affected);
  }

  /** Delete for good the tasks in Trash past the retention (src/lib/trash.ts). Returns how many. */
  purgeTrash(now = Date.now()): number {
    const d = this.db(), affected = new Set<string>();
    let n = 0;
    for (const t of Object.values(d.tasks)) if (trashExpired(t, now)) {
      t.removed = true; stampServer('tasks', t, ['removed']); t.seq = ++d.seq; n++;
      this.people(d.lists[t.listId]).forEach(u => affected.add(u));
      // Its comments and activity go for good; clients drop them with the task's tombstone.
      for (const [type, x] of this.feed(d, x => x.taskId === t.id)) delete d[type][x.id];
    }
    if (n) { this.save(d); this.notify(affected); }
    return n;
  }

  async pull(token: string, cp: number): Promise<PullResult> {
    await this.lat(); this.purgeTrash(); const d = this.db(); const me = this.auth(d, token);
    const vis = new Set(Object.values(d.lists).filter(l => this.canRead(l, me)).map(l => l.id));
    const out: PullResult = { checkpoint: d.seq, lists: [], tasks: [], habits: [], focus: [], searches: [], layouts: [], comments: [], activity: [], users: [], revoked: [] };
    for (const l of Object.values(d.lists)) {
      if (l.seq > cp && (vis.has(l.id) || (l.removed && (l.ownerId === me || (l.members || {})[me])))) out.lists.push(l);
    }
    for (const t of Object.values(d.tasks)) if (t.seq > cp) {
      if (vis.has(t.listId)) out.tasks.push(t);
      else if (t.prevListId && vis.has(t.prevListId)) out.tasks.push({ id: t.id, removed: true } as Task);
    }
    // Comments and activity: seen by whoever sees their list, like tasks.
    for (const [type, x] of this.feed(d, x => x.seq > cp)) {
      if (vis.has(x.listId)) (out[type] as Entity[]).push(x);
      else if (x.prevListId && vis.has(x.prevListId)) (out[type] as Entity[]).push({ id: x.id, removed: true });
    }
    for (const type of PRIVATE) for (const x of Object.values(d[type])) if (x.ownerId === me && x.seq > cp) (out[type] as Entity[]).push(x);
    out.revoked = (d.revoked[me] || []).filter(r => r.seq > cp).map(r => r.listId);
    const people = new Set([me]);
    for (const id of vis) this.people(d.lists[id]).forEach(u => people.add(u));
    out.users = [...people].map(u => pubUser(d.users[u])).filter((u): u is User => !!u);
    return clone(out);
  }

  async push(token: string, ch: Partial<Changes>): Promise<PushResult> {
    await this.lat(); const d = this.db(); const me = this.auth(d, token);
    const id2error: Record<string, SyncError> = {}, affected = new Set([me]);
    for (const inc of ch.lists || []) {
      const ex = d.lists[inc.id];
      if (ex && !this.canWrite(ex, me)) { id2error[inc.id] = 'NO_PERMISSION'; continue; }
      // Per-field merge with the stored copy (no STALE rejection).
      const l = ex ? mergeEntity('lists', ex, inc) : inc;
      const isOwner = !ex || ex.ownerId === me;
      if (l.removed && !ex?.removed && !isOwner) { id2error[inc.id] = 'NO_PERMISSION'; continue; }
      let mem: Record<string, string> = isOwner ? { ...(l.members || {}) } : { ...(ex!.members || {}) };
      const owner = ex ? ex.ownerId : me;
      if (ex?.inbox) mem = {};
      for (const u of Object.keys(mem)) if (!d.users[u] || u === owner || !ROLES.includes(mem[u] as Role)) delete mem[u];
      const seq = ++d.seq;
      const next = { ...l, ownerId: owner, members: mem as List['members'], inbox: !!ex?.inbox, seq };
      const before = new Set(this.people(ex)), after = new Set(this.people(next));
      for (const u of before) if (!after.has(u)) (d.revoked[u] = d.revoked[u] || []).push({ listId: l.id, seq });
      // Deleting the list or removing a member voids its pending invite links.
      if (ex && (next.removed || [...before].some(u => !after.has(u)))) this.revokeInvites(d, 'list', l.id);
      const added = [...after].some(u => !before.has(u));
      for (const t of Object.values(d.tasks)) if (t.listId === l.id) {
        if (next.removed && !t.removed) { t.removed = true; stampServer('tasks', t, ['removed']); }
        if (next.removed || (added && ex)) t.seq = ++d.seq;
      }
      if (next.removed || (added && ex)) this.bumpFeed(d, l.id, !!next.removed);
      d.lists[l.id] = next;
      before.forEach(u => affected.add(u)); after.forEach(u => affected.add(u));
    }
    for (const inc of ch.tasks || []) {
      const ex = d.tasks[inc.id];
      const t = ex ? mergeEntity('tasks', ex, inc) : inc;
      const L = d.lists[t.listId];
      if (!this.canWrite(L, me) || (ex && !this.canWrite(d.lists[ex.listId], me))) { id2error[inc.id] = 'NO_PERMISSION'; continue; }
      const prevListId = ex && ex.listId !== t.listId ? ex.listId : (ex?.prevListId || null);
      d.tasks[t.id] = { ...t, prevListId, seq: ++d.seq };
      // A moved task takes its comments and activity along; the old list's members get tombstones.
      if (ex && ex.listId !== t.listId) for (const [type, x] of this.feed(d, x => x.taskId === t.id)) {
        x.prevListId = ex.listId; x.listId = t.listId; stampServer(type, x, ['listId']); x.seq = ++d.seq;
      }
      this.logActivity(d, me, ex, t);
      this.people(L).forEach(u => affected.add(u));
      if (ex) this.people(d.lists[ex.listId]).forEach(u => affected.add(u));
    }
    for (const inc of ch.comments || []) {
      const r = this.pushComment(d, me, inc);
      if (r.error) id2error[inc.id] = r.error; else r.people.forEach(u => affected.add(u));
    }
    // ch.activity, if a client sends it, is ignored: activity is server-written.
    for (const type of PRIVATE) {
      const table = d[type] as Record<string, Owned<Private>>;
      for (const inc of (ch[type] || []) as Private[]) {
        // One record per user: another user cannot claim this id first.
        if (type === 'layouts' && inc.id !== 'layout-' + me) { id2error[inc.id] = 'NO_PERMISSION'; continue; }
        const ex = table[inc.id];
        if (ex && ex.ownerId !== me) { id2error[inc.id] = 'NO_PERMISSION'; continue; }
        const x = ex ? mergeEntity(type, ex as Private, inc) : inc;
        table[inc.id] = { ...x, ownerId: me, seq: ++d.seq };
        // A deleted saved search voids its pending share links.
        if (type === 'searches' && x.removed && ex && !ex.removed) this.revokeInvites(d, 'search', x.id);
      }
    }
    this.save(d); this.notify(affected);
    return { id2error, checkpoint: d.seq };
  }

  /**
   * One pushed comment. Mirrors pushComment in server/pb_hooks/xairos_lib.js. New: the task must
   * exist and the pusher must be able to comment on its list; the server sets `authorId` and
   * `listId`. Stored: `taskId`, `listId`, `authorId` and `created` keep their stored values; only
   * the author changes `text`, and the author or the list owner deletes (or restores).
   */
  private pushComment(d: ServerDb, me: string, inc: TaskComment): { error?: SyncError; people: string[] } {
    const no = { error: 'NO_PERMISSION' as const, people: [] };
    if (!inc.id || typeof inc.id !== 'string') return no;
    const ex = d.comments[inc.id];
    if (!ex) {
      const task = d.tasks[inc.taskId], L = task && !task.removed ? d.lists[task.listId] : undefined;
      if (!task || task.removed || task.deleted || !canComment(L, me)) return no;
      // Built field by field: nothing else the client sent (ownerId, edited) is stored.
      const now = Date.now();
      const c: Feed<TaskComment> = { id: inc.id, taskId: task.id, listId: task.listId, authorId: me, text: String(inc.text ?? '').slice(0, COMMENT_MAX), created: createdAt(inc.created, now), prevListId: null, mtime: saneMs(inc.mtime, now), seq: ++d.seq };
      if (inc.removed) { c.removed = true; c.removedBy = me; }
      if (inc.fm && typeof inc.fm === 'object') c.fm = inc.fm;
      d.comments[c.id] = c;
      return { people: this.people(L) };
    }
    const L = d.lists[ex.listId], x = mergeEntity('comments', ex, inc);
    const author = ex.authorId === me && canComment(L, me);
    const textChanged = x.text !== ex.text, removedChanged = !!x.removed !== !!ex.removed;
    const task = d.tasks[ex.taskId];
    if (!task || task.removed || task.deleted || !canRead(L, me) || (textChanged && !author) || (removedChanged && !author && L!.ownerId !== me)) return no;
    // Owner moderation is final: a comment someone else deleted comes back only by the list owner.
    if (removedChanged && !x.removed && ex.removedBy && ex.removedBy !== me && L!.ownerId !== me) return no;
    const next: Feed<TaskComment> = { ...x, taskId: ex.taskId, listId: ex.listId, authorId: ex.authorId, created: ex.created, prevListId: ex.prevListId ?? null, text: String(x.text ?? '').slice(0, COMMENT_MAX), seq: ++d.seq };
    delete (next as Partial<Owned<TaskComment>>).ownerId;
    // Who deleted it: server-set, never from the client.
    if (!next.removed) delete next.removedBy;
    else if (removedChanged) next.removedBy = me;
    else if (ex.removedBy) next.removedBy = ex.removedBy; else delete next.removedBy;
    const edited = textChanged ? Date.now() : ex.edited;
    if (edited) next.edited = edited; else delete next.edited;
    d.comments[next.id] = next;
    return { people: this.people(L) };
  }

  // ---- Invite links. Mirrors createInvite … acceptInvite in server/pb_hooks/xairos_lib.js. ----

  private ownedTarget(d: ServerDb, kind: string, targetId: string, me: string) {
    if (kind === 'list') { const l = d.lists[targetId]; return l && !l.removed && !l.inbox && l.ownerId === me ? l : null; }
    if (kind === 'search') { const x = d.searches[targetId]; return x && !x.removed && x.ownerId === me ? x : null; }
    return null;
  }
  private pendingOf(d: ServerDb, kind: string, targetId: string) {
    return Object.values(d.invites).filter(i => i.kind === kind && i.targetId === targetId && !i.usedAt && !i.revokedAt);
  }
  private revokeInvites(d: ServerDb, kind: InviteKind, targetId: string) {
    const now = Date.now();
    for (const i of this.pendingOf(d, kind, targetId)) i.revokedAt = now;
  }
  /** The stored hash for a token, or null when it cannot be a token. Async (Web Crypto): call before reading the db. */
  private async inviteHash(token: string): Promise<string | null> {
    token = String(token || '');
    return /^[A-Za-z0-9]{20,64}$/.test(token) ? sha256(token) : null;
  }
  /** A usable invite for this hash, or the one 404. Synchronous, so a read-check-write cannot interleave. */
  private liveInvite(d: ServerDb, h: string | null): StoredInvite {
    if (!h) throw inviteGone();
    const i = Object.values(d.invites).find(x => x.tokenHash === h);
    if (!i || i.usedAt || i.revokedAt || i.expiresAt <= Date.now() || !d.users[i.createdBy]) throw inviteGone();
    return i;
  }
  /** The list an invite joins, while its inviter still owns it. */
  private inviteList(d: ServerDb, i: StoredInvite) {
    const l = d.lists[i.targetId];
    if (!l || l.removed || l.inbox || l.ownerId !== i.createdBy) throw inviteGone();
    return l;
  }

  readonly invites: InvitesApi = {
    create: async (token, input) => {
      await this.lat(); const d = this.db(); const me = this.auth(d, token);
      const b = (input || {}) as Partial<typeof input>;
      const kind = String(b.kind || ''), targetId = String(b.targetId || '');
      if (kind !== 'list' && kind !== 'search') throw apiErr(400, 'Unknown invite kind.');
      const role = kind === 'list' ? String(b.role || '') : '';
      if (kind === 'list' && !ROLES.includes(role as Role)) throw apiErr(400, 'Pick a role: edit, comment or view.');
      const t = this.ownedTarget(d, kind, targetId, me);
      if (!t) throw apiErr(403, 'Only the owner can invite.');
      const now = Date.now();
      if (this.pendingOf(d, kind, targetId).filter(i => i.expiresAt > now).length >= MAX_PENDING) throw apiErr(400, 'Too many pending invites. Revoke some first.');
      const tok = randHex(24), id = uid();
      const inv: StoredInvite = {
        id, tokenHash: await sha256(tok), kind, targetId, role: role as Role | '', createdBy: me, email: String(b.email || '').trim().toLowerCase().slice(0, 200),
        created: now, expiresAt: now + INVITE_MS, usedBy: '', usedAt: 0, revokedAt: 0,
      };
      if (kind === 'search') { const x = t as SavedSearch; inv.data = clone({ name: String(x.name || ''), filter: x.filter || {}, text: String(x.text || '') }); }
      const d2 = this.db(); d2.invites[id] = inv; this.save(d2);
      const origin = typeof location !== 'undefined' ? location.origin : '';
      return { id, token: tok, url: origin + '/#/invite/' + tok, expiresAt: inv.expiresAt };
    },
    pending: async (token, targetId, kind) => {
      await this.lat(); const d = this.db(); const me = this.auth(d, token);
      kind = kind === 'search' ? 'search' : 'list'; // as the PocketBase route: anything else means list
      if (!this.ownedTarget(d, kind, String(targetId || ''), me)) throw apiErr(403, 'Only the owner can see invites.');
      const now = Date.now();
      return this.pendingOf(d, kind, targetId).filter(i => i.expiresAt > now).sort((x, y) => y.created - x.created)
        .map(i => ({ id: i.id, role: i.role, email: i.email, expiresAt: i.expiresAt }));
    },
    revoke: async (token, id) => {
      await this.lat(); const d = this.db(); const me = this.auth(d, token);
      const i = d.invites[String(id || '')];
      if (!i || !this.ownedTarget(d, i.kind, i.targetId, me)) throw apiErr(404, 'No such invite.');
      if (!i.usedAt && !i.revokedAt) { i.revokedAt = Date.now(); this.save(d); }
    },
    peek: async inviteToken => {
      await this.lat(); const h = await this.inviteHash(inviteToken); const d = this.db();
      const i = this.liveInvite(d, h);
      const name = i.kind === 'list' ? this.inviteList(d, i).name : i.data?.name;
      return { kind: i.kind, targetName: String(name || ''), role: i.role, inviterName: d.users[i.createdBy]!.name };
    },
    accept: async (token, inviteToken) => {
      await this.lat(); const h = await this.inviteHash(inviteToken);
      // From here on synchronous: read, check and write in one go, so two accepts cannot both pass.
      const d = this.db(), me = this.auth(d, token), i = this.liveInvite(d, h), now = Date.now();
      const used = () => { i.usedBy = me; i.usedAt = now; };
      if (i.kind === 'list') {
        const l = this.inviteList(d, i), want = i.role, cur = (l.members || {})[me];
        if (l.ownerId === me) return { kind: i.kind, targetId: l.id, role: want };
        used();
        if (cur && (ROLE_RANK[cur] || 0) >= (ROLE_RANK[want] || 0)) { this.save(d); return { kind: i.kind, targetId: l.id, role: cur }; }
        l.members = { ...(l.members || {}), [me]: want as Role };
        stampServer('lists', l, ['members']); l.seq = ++d.seq;
        // A new member's devices receive the existing tasks (as when the owner adds them).
        if (!cur) { for (const t of Object.values(d.tasks)) if (t.listId === l.id) t.seq = ++d.seq; this.bumpFeed(d, l.id, false); }
        this.save(d); this.notify(this.people(l));
        return { kind: i.kind, targetId: l.id, role: want };
      }
      const mine = Object.values(d.searches).filter(x => x.ownerId === me && !x.removed);
      const order = mine.reduce((m, x) => Math.max(m, (x.order || 0) + 1), 0);
      const x = { id: uid(), name: String(i.data?.name || 'Shared search').slice(0, 200), filter: clone(i.data?.filter || {}), text: String(i.data?.text || ''), order, ownerId: me, mtime: now } as Owned<SavedSearch>;
      x.fm = seedStamps('searches', x); x.seq = ++d.seq;
      d.searches[x.id] = x;
      used();
      this.save(d); this.notify([me]);
      return { kind: i.kind, targetId: x.id, role: '' };
    },
  };

  /** Test hook: make an invite expired now (PocketBase: POST /api/xairos/internal/invites/:id/expire). */
  expireInvite(id: string) { const d = this.db(); const i = d.invites[id]; if (i) { i.expiresAt = Date.now() - 1; this.save(d); } }

  /**
   * Habit check-in for Shortcuts, as the PocketBase routes GET /api/xairos/habits
   * and POST /api/xairos/habits/:id/check do it (there with an API token; this
   * mock has none, so it takes the session token). Contract-tested on both.
   */
  async habitList(token: string): Promise<{ id: string; name: string }[]> {
    await this.lat(); const d = this.db(); const me = this.auth(d, token);
    return Object.values(d.habits).filter(h => h.ownerId === me && !h.removed)
      .sort((a, b) => (a.order || 0) - (b.order || 0)).map(h => ({ id: h.id, name: h.name }));
  }

  async habitCheck(token: string, id: string, body: unknown): Promise<HabitCheckResult> {
    await this.lat(); const d = this.db(); const me = this.auth(d, token);
    const b = (body || {}) as { action?: unknown; today?: unknown };
    const action = String(b.action ?? '');
    if (b.today !== undefined && b.today !== null && !ymdOk(b.today)) throw apiErr(400, 'Send today as YYYY-MM-DD.');
    const today = ymdOk(b.today) ? String(b.today) : localToday();
    const h = d.habits[id];
    if (!h || h.removed || h.ownerId !== me) throw apiErr(404, 'No such habit.');
    const g = Math.max(1, Math.floor(h.goal || 1)), v = (h.checks || {})[today];
    const n = v === true ? g : typeof v === 'number' ? v : 0;
    const next = habitStep(g, n, action);
    if (next < 0) throw apiErr(400, 'Unknown action. Use done, +1 or undo.');
    const res = { id: h.id, name: h.name, day: today, count: next, goal: g, done: next >= g };
    if (next === n) return { ...res, message: action === 'undo' ? 'Nothing to undo.' : 'Already done today.' };
    const x = clone(h);
    x.checks = { ...(x.checks || {}) };
    if (!next) delete x.checks[today]; else x.checks[today] = g === 1 && next === 1 ? true : next;
    stampServer('habits', x, ['checks.' + today]);
    // The same merge path as a device's push.
    await this.push(token, { habits: [x] });
    const message = action === 'undo' && !next ? 'Undone.' : g === 1 || (action === 'done' && next === g) ? 'Done.' : `${next}/${g} today.`;
    return { ...res, message };
  }

  subscribe(token: string, on: { needSync(): void; sessionGone(): void }) {
    const tok = token || this.db().cookie || '', me = this.db().sessions[tok];
    const onMsg = (e: MessageEvent) => { if (e.data?.type === 'needSync' && me && e.data.users.includes(me)) on.needSync(); };
    const onStorage = (e: StorageEvent) => { if (e.key === SRV_KEY && !this.db().sessions[tok]) on.sessionGone(); };
    this.chan?.addEventListener('message', onMsg);
    addEventListener('storage', onStorage);
    return () => { this.chan?.removeEventListener('message', onMsg); removeEventListener('storage', onStorage); };
  }
}
