/** Vitest global setup: start a throwaway PocketBase for the contract tests. */
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';

const root = resolve(import.meta.dirname, '..');
const bin = join(root, 'bin/pocketbase');

declare module 'vitest' {
  export interface ProvidedContext {
    pbUrl: string | null;
    /** Web Push settings the test PocketBase runs with. */
    pushEnv: { secret: string; publicKey: string; privateKey: string };
    /** Port the fake Google (test/google.test.ts) listens on; PocketBase points at it. */
    googlePort: number;
  }
}

export default async function setup(project: TestProject) {
  if (!existsSync(bin)) {
    console.warn('bin/pocketbase missing (run npm run pb:get): PocketBase contract tests are skipped');
    project.provide('pbUrl', null);
    project.provide('pushEnv', { secret: '', publicKey: '', privateKey: '' });
    project.provide('googlePort', 0);
    return;
  }
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const pushEnv = { secret: randomBytes(24).toString('base64url'), publicKey: ecdh.getPublicKey('base64url'), privateKey: ecdh.getPrivateKey('base64url') };
  project.provide('pushEnv', pushEnv);
  // Hooks use the app's parser through a generated bundle: rebuild it so tests run the current one.
  execSync('npx vite build -c vite.hooks.config.ts --logLevel error', { cwd: root, stdio: 'inherit' });
  const dir = mkdtempSync(join(tmpdir(), 'xairos-pb-'));
  const port = 18000 + Math.floor(Math.random() * 1000);
  const googlePort = port + 1000;
  project.provide('googlePort', googlePort);
  const url = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn(bin, [
    'serve', '--dir', dir, '--hooksDir', join(root, 'server/pb_hooks'),
    '--migrationsDir', join(root, 'server/pb_migrations'), '--http', `127.0.0.1:${port}`, '--hooksWatch=false',
  ], {
    env: {
      ...process.env, XAIROS_OPEN_SIGNUP: '1',
      // Push: test keys, and any host so a local fake push service is allowed.
      XAIROS_NOTIFIER_SECRET: pushEnv.secret, XAIROS_VAPID_PUBLIC: pushEnv.publicKey, XAIROS_PUSH_ANY_HOST: '1',
      // Google: a fake on googlePort stands in for accounts.google.com and oauth2.googleapis.com.
      XAIROS_GOOGLE_CLIENT_ID: 'test-client', XAIROS_GOOGLE_CLIENT_SECRET: 'test-secret', XAIROS_PUBLIC_URL: url,
      XAIROS_GOOGLE_AUTH_BASE: `http://127.0.0.1:${googlePort}`, XAIROS_GOOGLE_OAUTH_BASE: `http://127.0.0.1:${googlePort}`,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url + '/api/health')).ok) break; } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 100));
  }
  await liftApiLimit(url, dir);
  project.provide('pbUrl', url);
  return () => { proc.kill(); rmSync(dir, { recursive: true, force: true }); };
}

/**
 * Every test request comes from 127.0.0.1, and the files run in parallel, so the
 * whole suite can pass PocketBase's general per-IP limit ("/api/", 300 per 10 s).
 * Lift that one rule on the throwaway server; the xairos rules (login, account
 * delete, push action) stay as the migrations set them, and test/auth.test.ts checks them.
 */
async function liftApiLimit(url: string, dir: string) {
  const email = 'su@xairos.test', password = randomBytes(12).toString('hex');
  execSync(`"${bin}" superuser upsert ${email} ${password} --dir "${dir}"`, { stdio: 'ignore' });
  const auth = await (await fetch(url + '/api/collections/_superusers/auth-with-password', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: email, password }),
  })).json() as { token: string };
  const h = { Authorization: auth.token, 'Content-Type': 'application/json' };
  const s = await (await fetch(url + '/api/settings', { headers: h })).json() as { rateLimits: { rules: { label: string; maxRequests: number }[] } };
  const rules = s.rateLimits.rules.map(r => (r.label === '/api/' ? { ...r, maxRequests: 100000 } : r));
  const r = await fetch(url + '/api/settings', { method: 'PATCH', headers: h, body: JSON.stringify({ rateLimits: { ...s.rateLimits, rules } }) });
  if (!r.ok) throw new Error('could not lift the test API rate limit: ' + r.status);
}
