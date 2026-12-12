/** Per-IP rate limits on the invite routes that take a token (migration 1794700800). PocketBase only. */
import { describe, expect, inject, it } from 'vitest';
import { randHex } from '../src/lib/util';

const pbUrl = inject('pbUrl');

describe.skipIf(!pbUrl)('invite rate limits', () => {
  // PocketBase reads the client IP from X-Forwarded-For, so this test has a bucket of its own.
  const ip = '198.19.' + [...crypto.getRandomValues(new Uint8Array(2))].join('.'); // benchmarking range
  const call = (method: string, path: string, auth = '') => fetch(pbUrl + '/api/xairos/invites/' + path, {
    method, headers: { 'X-Forwarded-For': ip, ...(auth ? { Authorization: auth } : {}) },
  }).then(r => r.status);

  it('the public look-up and accept are limited per IP', async () => {
    const r = await fetch(pbUrl + '/api/xairos/signup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Rate', email: `rate-${randHex(4)}@xairos.test`, password: randHex(12) }),
    });
    const { token } = await r.json();
    const looks: number[] = [], accepts: number[] = [];
    for (let i = 0; i < 61; i++) looks.push(await call('GET', randHex(16)));
    for (let i = 0; i < 31; i++) accepts.push(await call('POST', randHex(16) + '/accept', token));
    expect(looks.slice(0, 60).every(s => s === 404)).toBe(true);
    expect(looks[60]).toBe(429);
    expect(accepts.slice(0, 30).every(s => s === 404)).toBe(true);
    expect(accepts[30]).toBe(429);
  });
});
