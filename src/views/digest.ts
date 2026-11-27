/**
 * Daily digest: the account setting (Settings > Daily digest) and the in-app
 * toast. The notifier sends the push (server/notifier/scheduler.ts); both use
 * the counts from src/digest.ts.
 */
import type { DigestSetting } from '../server/adapter';
import { digestCounts, digestToast } from '../digest';
import { $, esc, lsGet, lsSet } from '../lib/util';
import { allZones, deviceTz, tzCity } from '../lib/tz';
import { S, hasDb, me, prefs, server, session } from '../store';
import { closePop, popover } from '../ui/popover';
import { clearLowToast, toast } from '../ui/toast';

let setting: DigestSetting | null = null;
/** Last day the toast was handled, also in memory: a failing localStorage must not repeat it. */
let shownDay: string | null = null;
export const digestSetting = () => setting;
/** Forget the signed-out account's setting, so the next account starts clean. */
export function clearDigest() { setting = null; shownDay = null; clearLowToast(); }

/** Read the account's setting (it may have changed on another device). Quiet when offline. */
export async function loadDigest() {
  if (!server.webPush || !session) return;
  const tok = session.token;
  try {
    const r = await server.webPush.digest(tok);
    // An account switch while this was in flight: the answer belongs to the old account.
    if (session?.token === tok) { setting = r; checkDigest(); }
  } catch { /* offline */ }
}

/**
 * Show the digest toast once per device per local day, at or after the digest time.
 * With nothing to report then, the day is done too, like the push.
 */
export function checkDigest(now = Date.now()) {
  if (!setting || !session || !hasDb()) return;
  const key = 'xairos.digest.' + me(), s = setting;
  try {
    const r = digestToast(now, s, shownDay ?? lsGet<string>(key), today =>
      digestCounts(Object.values(S.tasks), id => S.lists[id], Object.values(S.habits), me(), today, s.tz, prefs.weekStart));
    if (!r) return;
    // Mark the day only once the toast shows: one waiting behind "Reload" is lost on reload, and the next tick retries.
    const mark = () => { shownDay = r.day; lsSet(key, r.day); };
    if (r.text) toast(r.text, undefined, { low: true, onShow: mark }); else mark();
  } catch { /* a zone this browser does not know */ }
}

export async function digestPanel(anchor: Element) {
  if (!server.webPush || !session) return toast('This server cannot send a daily digest');
  try { setting = await server.webPush.digest(session.token); } catch (e) { return toast((e as Error).message); }
  const s = setting, tz = s.tz || deviceTz();
  const p = popover(anchor, `
    <h4>Daily digest</h4>
    <p class="hint">Once a day: how many tasks are due today or overdue, and how many habits are still open. Sent to every device with background reminders on, and shown in the app.</p>
    <div class="fld"><span class="lab"></span><label class="opt"><input type="checkbox" id="dg-on" ${s.on ? 'checked' : ''}>Send the daily digest</label></div>
    <div class="fld"><span class="lab">Time</span><input type="time" id="dg-t" aria-label="Digest time" value="${esc(s.time)}"></div>
    <div class="fld"><span class="lab">Zone</span><select id="dg-tz" aria-label="Digest time zone">
      ${[...new Set([deviceTz(), tz, ...allZones()])].map(z => `<option value="${esc(z)}" ${z === tz ? 'selected' : ''}>${esc(tzCity(z))}${z === deviceTz() ? ' (this device)' : ` · ${esc(z)}`}</option>`).join('')}
    </select></div>
    <div class="btns"><button class="btn sec" data-x>Cancel</button><button class="btn pri" data-ok>Save</button></div>`, 320);
  const on = $<HTMLInputElement>('#dg-on', p), zone = $<HTMLSelectElement>('#dg-tz', p);
  on.focus();
  // Turning it on starts from where this device is now.
  on.onchange = () => { if (on.checked && !s.on) zone.value = deviceTz(); };
  $('[data-x]', p).onclick = closePop;
  $('[data-ok]', p).onclick = async () => {
    try {
      setting = await server.webPush!.setDigest(session!.token, { on: on.checked, time: $<HTMLInputElement>('#dg-t', p).value, tz: zone.value });
      closePop();
      toast(setting.on ? 'Daily digest on' : 'Daily digest off');
    } catch (e) { toast((e as Error).message); }
  };
  p.addEventListener('keydown', e => { if (e.key === 'Escape') { closePop(); (anchor as HTMLElement).focus(); } });
}
