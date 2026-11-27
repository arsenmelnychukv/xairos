/** Password brute-force protection on PocketBase (per-account lockout, built-in login off). */
import { describe, expect, inject, it } from 'vitest';
import { PocketBaseServer } from '../src/server/pocketbase';
import { randHex } from '../src/lib/util';

const pbUrl = inject('pbUrl');

describe.skipIf(!pbUrl)('login protection', () => {
  const srv = new PocketBaseServer(pbUrl!);

  it('locks an account after 10 wrong passwords, other accounts unaffected', async () => {
    const pw = randHex(12), email = `lock-${randHex(4)}@xairos.test`, other = `free-${randHex(4)}@xairos.test`;
    await srv.signup({ name: 'Lock', email, password: pw });
    await srv.signup({ name: 'Free', email: other, password: pw });
    for (let i = 0; i < 10; i++) await expect(srv.login({ email, password: 'wrong-' + i })).rejects.toMatchObject({ status: 401 });
    // Locked now: even the right password waits.
    await expect(srv.login({ email, password: pw })).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/Try again in 15 minutes/) });
    expect((await srv.login({ email: other, password: pw })).user.name).toBe('Free');
  });

  it('PocketBase\'s own password login is off', async () => {
    const pw = randHex(12), email = `pb-${randHex(4)}@xairos.test`;
    await srv.signup({ name: 'Pb', email, password: pw });
    const r = await fetch(pbUrl + '/api/collections/users/auth-with-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: email, password: pw }) });
    expect(r.ok).toBe(false);
  });
});

/** The web app's session is an httpOnly cookie (p0-auth-hardening#01). */
describe.skipIf(!pbUrl)('session cookie', () => {
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(pbUrl + '/api/xairos' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const cookieOf = (r: Response) => r.headers.getSetCookie().find(c => c.startsWith('xairos_session='));
  async function signIn() {
    const pw = randHex(12), email = `cookie-${randHex(4)}@xairos.test`;
    const r = await post('/signup', { name: 'Cookie', email, password: pw });
    const { user } = await r.json();
    return { user, email, pw, set: cookieOf(r)!, cookie: cookieOf(r)!.split(';')[0]! };
  }
  const pull = (cookie: string, headers: Record<string, string> = {}) =>
    fetch(pbUrl + '/api/xairos/sync?checkpoint=0', { headers: { cookie, ...headers } });

  it('signup and login set an httpOnly, Secure, SameSite=Strict cookie', async () => {
    const s = await signIn();
    for (const set of [s.set, cookieOf(await post('/login', { email: s.email, password: s.pw }))!]) {
      expect(set).toMatch(/HttpOnly/);
      expect(set).toMatch(/Secure/);
      expect(set).toMatch(/SameSite=Strict/);
      expect(set).toMatch(/Max-Age=7776000/);
    }
  });

  it('the cookie signs in only with the X-xairos-User header for that user (CSRF guard)', async () => {
    const s = await signIn(), other = await signIn();
    expect((await pull(s.cookie, { 'X-xairos-User': s.user.id })).status).toBe(200);
    expect((await pull(s.cookie)).status).toBe(401);
    expect((await pull(s.cookie, { 'X-xairos-User': other.user.id })).status).toBe(401);
    // A cross-site form post carries the cookie but cannot add the header.
    expect((await post('/sync', { tasks: [] }, { cookie: s.cookie })).status).toBe(401);
    expect((await post('/sync', { tasks: [] }, { cookie: s.cookie, 'X-xairos-User': s.user.id })).status).toBe(200);
  });

  it('a tampered or garbage cookie never signs in, even with the right header', async () => {
    const s = await signIn(), h = { 'X-xairos-User': s.user.id };
    const [name, tok] = s.cookie.split('=') as [string, string];
    const [head, body, sig] = tok.split('.');
    const flipped = sig!.slice(0, -2) + (sig!.endsWith('AA') ? 'BB' : 'AA');
    expect((await pull(`${name}=${head}.${body}.${flipped}`, h)).status).toBe(401);
    expect((await pull(`${name}=not-a-token`, h)).status).toBe(401);
    expect((await pull(`${name}=`, h)).status).toBe(401);
  });

  it('realtime subscriptions authenticate with the cookie', async () => {
    const s = await signIn();
    const ctl = new AbortController();
    const sse = await fetch(pbUrl + '/api/realtime', { headers: { cookie: s.cookie }, signal: ctl.signal });
    const reader = sse.body!.getReader(), dec = new TextDecoder();
    let buf = '';
    const until = async (re: RegExp) => { while (!re.test(buf)) buf += dec.decode((await reader.read()).value); return re.exec(buf)!; };
    const clientId = (await until(/"clientId":"([^"]+)"/))[1]!;
    const sub = await fetch(pbUrl + '/api/realtime', {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie: s.cookie, 'X-xairos-User': s.user.id },
      body: JSON.stringify({ clientId, subscriptions: ['signals/' + s.user.id] }),
    });
    expect(sub.status).toBe(204);
    // A push by this user bumps their signal, which only an authenticated subscriber sees.
    await post('/sync', { lists: [{ id: 'l-' + randHex(4), name: 'L', color: '1,1,1', ownerId: s.user.id, members: {}, order: 1, mtime: 1 }] }, { cookie: s.cookie, 'X-xairos-User': s.user.id });
    await until(/signals\//);
    ctl.abort();
  });

  it('logout and account deletion clear the cookie', async () => {
    const s = await signIn();
    expect(cookieOf(await post('/logout', {}, { cookie: s.cookie }))).toMatch(/^xairos_session=;.*Max-Age=0/);
    const del = await post('/account/delete', { password: s.pw }, { cookie: s.cookie, 'X-xairos-User': s.user.id });
    expect(del.status).toBe(204);
    expect(cookieOf(del)).toMatch(/^xairos_session=;.*Max-Age=0/);
  });

  it('API tokens (Shortcuts) still use the Authorization header, not the cookie', async () => {
    const s = await signIn(), h = { cookie: s.cookie, 'X-xairos-User': s.user.id };
    const { token } = await (await post('/tokens', { name: 'phone' }, h)).json();
    const add = (auth: Record<string, string>) => post('/quick-add', { text: 'Buy milk' }, auth);
    expect((await add({ Authorization: 'Bearer ' + token })).status).toBe(200);
    expect((await add(h)).status).toBe(401);
  });
});
