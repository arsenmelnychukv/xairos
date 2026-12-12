import type { Changes, PullResult, PushResult, Role, Session, User } from '../types';

/**
 * The backend contract (ROADMAP.md §3). `LocalServer` implements it in
 * localStorage for demo and offline use; `PocketBaseServer` is the real one.
 */
export interface ServerAdapter {
  /** `invite`: a pending invite token. It opens sign-up on a closed server and is accepted with it (`invite` in the result). */
  signup(input: { name: string; email: string; password: string; invite?: string }): Promise<SignupResult>;
  login(input: { email: string; password: string }): Promise<Session>;
  logout(token: string): Promise<void>;
  findUser(token: string, email: string): Promise<User | null>;
  leaveList(token: string, listId: string): Promise<void>;
  /**
   * Delete the account for good (asks for the password again). Owned lists and
   * their tasks are erased, shared lists lose the user, private data goes.
   */
  deleteAccount(token: string, password: string): Promise<void>;
  /** Everything visible to this user with `seq > checkpoint`. */
  pull(token: string, checkpoint: number): Promise<PullResult>;
  push(token: string, changes: Partial<Changes>): Promise<PushResult>;
  /**
   * Realtime hooks. `needSync` carries no data: the client pulls.
   * `sessionGone` fires when another tab or device ended this session.
   */
  subscribe(token: string, on: { needSync(): void; sessionGone(): void }): () => void;
  /** Invite links: join a list with a role, or take a copy of a saved search. Never part of /sync. */
  invites: InvitesApi;
  /** Web Push for background reminders. Absent when the backend cannot send pushes. */
  webPush?: PushApi;
  /** Google Calendar connection (step 10). Absent when the backend has none. */
  google?: GoogleApi;
  /** Personal API tokens for quick add from Apple Shortcuts (step 11). */
  tokens?: TokensApi;
}

export type SignupResult = Session & { invite?: InviteAccepted };
/** `list`: join a list with `role`. `search`: a one-time copy of a saved search (no role). */
export type InviteKind = 'list' | 'search';
export interface InviteCreated { id: string; token: string; url: string; expiresAt: number }
export interface PendingInvite { id: string; role: Role | ''; email: string; expiresAt: number }
/** What the public look-up gives a token holder, and nothing more. */
export interface InvitePeek { kind: InviteKind; targetName: string; role: Role | ''; inviterName: string }
/** `targetId`: the joined list, or the new saved search's id. */
export interface InviteAccepted { kind: InviteKind; targetId: string; role: Role | '' }
export interface InvitesApi {
  /** Owner of the target only (403 otherwise). The token and URL are in the result once, never again. Single use, 7 days. */
  create(token: string, input: { kind: InviteKind; targetId: string; role?: Role; email?: string }): Promise<InviteCreated>;
  /** Pending (unused, unrevoked, unexpired) invites for a target the caller owns. */
  pending(token: string, targetId: string, kind?: InviteKind): Promise<PendingInvite[]>;
  revoke(token: string, id: string): Promise<void>;
  /** Public, no session. 404 for an unknown, used, revoked or expired token alike. */
  peek(inviteToken: string): Promise<InvitePeek>;
  /** Needs a session. Same 404 as peek; a second accept of the same token fails. */
  accept(token: string, inviteToken: string): Promise<InviteAccepted>;
}

export interface ApiToken { id: string; name: string; prefix: string; created: number; lastUsed: number }
export interface TokensApi {
  list(token: string): Promise<ApiToken[]>;
  /** The full token is in the result once, never again. */
  create(token: string, name: string): Promise<ApiToken & { token: string }>;
  revoke(token: string, id: string): Promise<void>;
}

export interface GoogleStatus { configured: boolean; manual: boolean; connected: boolean; email: string; error: string; eventsAt: number }
/** An event read from the user's Google calendars. Timed: start/end ms. All-day: date/endDate (end exclusive). */
export interface ExtEvent { id: string; cal: string; calName: string; color: string; title: string; start?: number; end?: number; date?: string; endDate?: string; link?: string; location?: string }
export interface GoogleApi {
  status(token: string): Promise<GoogleStatus>;
  /** Start connecting. `manual`: Google returns to a dead loopback page, and the user pastes its address. */
  authUrl(token: string, tz: string): Promise<{ url: string; manual: boolean }>;
  finish(token: string, code: string, state: string): Promise<GoogleStatus>;
  disconnect(token: string): Promise<void>;
  events(token: string): Promise<{ events: ExtEvent[]; eventsAt: number }>;
}

export interface PushApi {
  /** The server's VAPID public key (base64url), or '' when push is not set up. */
  key(token: string): Promise<string>;
  /** Store or refresh this device's subscription. `tz` is the device's IANA zone. */
  subscribe(token: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, tz: string, weekStart?: number): Promise<void>;
  unsubscribe(token: string, endpoint: string): Promise<void>;
  /** The account's daily digest setting, the same on every device. */
  digest(token: string): Promise<DigestSetting>;
  setDigest(token: string, d: DigestSetting): Promise<DigestSetting>;
}

/** `time`: "HH:MM" in `tz`, an IANA zone. */
export interface DigestSetting { on: boolean; time: string; tz: string }
