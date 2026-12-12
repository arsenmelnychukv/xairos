/**
 * Invite links (#/invite/<token>): the token is kept through sign-in (src/lib/invite-link.ts);
 * signed in, a confirm screen asks before joining.
 */
import type { InviteAccepted, InviteCreated, InvitePeek } from '../server/adapter';
import type { Role } from '../types';
import { $, esc } from '../lib/util';
import { dropInvite, keepInvite, parseInviteHash, readInvite } from '../lib/invite-link';
import { S, server, session } from '../store';
import { syncNow } from '../sync/engine';
import { toast } from '../ui/toast';
import { popover } from '../ui/popover';
import { go, render } from '../app';
import { openSaved } from './saved';
import wmDark from '../../assets/wordmark.svg';
import wmLight from '../../assets/wordmark-light.svg';

// sessionStorage can throw when storage is blocked; the helpers in lib/invite-link catch that.
const store = () => { try { return sessionStorage; } catch { return null; } };
export const pendingInvite = (): string | null => { const st = store(); return st ? readInvite(st) : null; };
export const clearInvite = () => { const st = store(); if (st) dropInvite(st); };

/** An invite link in the address bar: keep its token, and take it out of the address. True if there was one. */
export function captureInvite(): boolean {
  const tok = parseInviteHash(location.hash);
  if (!tok) return false;
  const st = store(); if (st) keepInvite(st, tok);
  history.replaceState(null, '', location.pathname + location.search + '#/tasks/today');
  return true;
}

/** "an editor", for "Join … as an editor?". */
const ROLE_AS: Record<Role, string> = { edit: 'an editor', comment: 'a commenter', view: 'a viewer' };
const roleAs = (r: Role | '') => ROLE_AS[r as Role] || ROLE_AS.view;

/** The sign-in screen's subtitle names the invite, so the person knows why they are here. */
export async function fillAuthNote() {
  const tok = pendingInvite(); if (!tok) return;
  let info: InvitePeek;
  try { info = await server.invites.peek(tok); }
  catch (e) {
    // Offline (no status): keep the token for later. A server answer means the link will not work.
    if ((e as { status?: number }).status) clearInvite();
    const sub = document.querySelector('#auth .auth-sub'); if (sub) sub.textContent = (e as Error).message;
    return;
  }
  const sub = document.querySelector('#auth .auth-sub'); if (!sub) return;
  sub.textContent = info.kind === 'list'
    ? `${info.inviterName} invited you to “${info.targetName}”. Sign in or create an account to join as ${roleAs(info.role)}.`
    : `${info.inviterName} shared the saved search “${info.targetName}”. Sign in or create an account to add it.`;
}

/** After a successful accept: show what was joined. The sync must already have pulled it. */
export function openAccepted(r: InviteAccepted) {
  if (r.kind === 'list') { go('#/tasks/' + encodeURIComponent(r.targetId)); toast(`Joined “${S.lists[r.targetId]?.name || 'the list'}”`); }
  else { openSaved(r.targetId); toast(`Added “${S.searches[r.targetId]?.name || 'the search'}” to your saved searches`); }
}

function backToApp() { $('#auth').hidden = true; $('#app').hidden = false; render(); }

let showing = false;
/** Signed in with a pending invite: ask "Join … as …?", then accept and open it. */
export async function showInvite() {
  const tok = pendingInvite();
  if (!tok || !session || showing) return;
  showing = true;
  let info: InvitePeek;
  try { info = await server.invites.peek(tok); }
  catch (e) { if ((e as { status?: number }).status) clearInvite(); showing = false; toast((e as Error).message); return; }
  const list = info.kind === 'list';
  const a = $('#auth');
  $('#app').hidden = true; a.hidden = false;
  a.innerHTML = `<div class="auth-card" role="dialog" aria-modal="true" aria-labelledby="inv-q" aria-describedby="inv-d">
    <div class="brand"><img class="wm wm-dark" src="${wmDark}" alt="xairos" height="40"><img class="wm wm-light" src="${wmLight}" alt="xairos" height="40"></div>
    <h1 class="inv-q" id="inv-q">${list ? `Join “${esc(info.targetName)}” as ${roleAs(info.role)}?` : `Add the saved search “${esc(info.targetName)}”?`}</h1>
    <p class="auth-sub" id="inv-d">${list ? `${esc(info.inviterName)} invited you to this list.` : `${esc(info.inviterName)} shared it with you. You get your own copy, and it only shows tasks you can already see.`}</p>
    <div class="err" id="inv-err" role="alert"></div>
    <button class="btn pri" id="inv-yes">${list ? 'Join list' : 'Add search'}</button>
    <button class="btn sec" id="inv-no">Not now</button>
  </div>`;
  const yes = $<HTMLButtonElement>('#inv-yes');
  $('#inv-no').onclick = () => { clearInvite(); showing = false; backToApp(); };
  yes.onclick = async () => {
    yes.disabled = true;
    let r: InviteAccepted;
    try { r = await server.invites.accept(session!.token, tok); }
    catch (e) {
      const msg = (e as Error).message;
      // Offline: keep the token so the person can try again. Anything else: it will not work later either.
      if ((e as { status?: number }).status) { clearInvite(); showing = false; backToApp(); toast(msg); }
      else { $('#inv-err').textContent = msg; yes.disabled = false; }
      return;
    }
    clearInvite(); showing = false;
    try { await syncNow(); } catch { /* the sync retries on its own; the join already happened */ }
    backToApp(); openAccepted(r);
  };
  setTimeout(() => yes.focus());
}

/** Copy an invite link. Returns null when copied, or the link when the clipboard was refused (show it to copy by hand). */
export async function copyInvite(inv: InviteCreated, what: string): Promise<string | null> {
  const url = new URL(inv.url, location.origin).href;
  try {
    // Some browsers leave a clipboard permission request pending forever: give up after 2 s.
    await Promise.race([navigator.clipboard.writeText(url), new Promise((_, no) => setTimeout(() => no(new Error('clipboard timeout')), 2000))]);
    toast(`Invite link copied. ${what} It works once, for 7 days.`);
    return null;
  } catch { return url; }
}

/** A popover with a link to copy by hand. */
export function linkPop(anchor: Element, url: string, what: string) {
  const p = popover(anchor, `<h4>Invite link</h4><input class="dlg-input" readonly aria-label="Invite link" value="${esc(url)}"><div class="note">Copy this link and send it. ${esc(what)} It works once, for 7 days.</div>`, 300);
  const inp = $<HTMLInputElement>('input', p); inp.focus(); inp.select();
}
