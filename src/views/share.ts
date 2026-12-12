import type { List, Role } from '../types';
import { $, esc } from '../lib/util';
import { S, avatarHtml, isOwner, listById, me, server, sess, upd, userOf } from '../store';
import { I } from '../ui/icons';
import { popover } from '../ui/popover';
import { toast } from '../ui/toast';
import { render } from '../app';
import { copyInvite, linkPop } from './invite';
import { syncNow } from '../sync/engine';

/** The roles in menu order, with their labels. */
export const ROLE_LABEL: Record<Role, string> = { edit: 'Can edit', comment: 'Can comment', view: 'Can view' };
const roleOptions = (sel: Role | '') => (Object.keys(ROLE_LABEL) as Role[]).map(r => `<option value="${r}" ${r === sel ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('');

export function shareDialog(anchor: Element, id: string) {
  const l = listById(id); if (!l) return;
  const owner = isOwner(id);
  const roleSel = (u: string, role: Role, name: string) => owner
    ? `<select data-role="${u}" aria-label="Role for ${esc(name)}">${roleOptions(role)}</select><button class="icon-btn" data-rm="${u}" aria-label="Remove ${esc(name)}">${I.close}</button>`
    : `<span class="role">${ROLE_LABEL[role] || ROLE_LABEL.view}</span>`;
  const ownerU = userOf(l.ownerId, 'Owner');
  const p = popover(anchor, `
    <h4>Share “${esc(l.name)}”</h4>
    ${owner ? `<div class="invite"><input id="sh-email" type="email" placeholder="Invite by email" aria-label="Email of a xairos account"><select id="sh-role" aria-label="Role">${roleOptions('edit')}</select><button class="btn pri" id="sh-go">Invite</button></div><div class="err" id="sh-err" role="alert"></div>
    <div class="inv-link"><button class="btn sec" id="sh-link">Copy invite link</button></div><div id="sh-out"></div><div id="sh-pend"></div>` : ''}
    <div class="member">${avatarHtml(ownerU)}<div class="who"><div>${esc(ownerU.name)}${l.ownerId === me() ? ' (you)' : ''}</div><div>${esc(ownerU.email || '')}</div></div><span class="role">Owner</span></div>
    ${Object.entries(l.members || {}).map(([u, role]) => { const usr = S.users[u] || { id: u, name: 'Unknown user', email: '' }; return `<div class="member">${avatarHtml(usr)}<div class="who"><div>${esc(usr.name)}${u === me() ? ' (you)' : ''}</div><div>${esc(usr.email || '')}</div></div>${roleSel(u, role, usr.name)}</div>`; }).join('')}
    <div class="note">${owner ? 'Invite by email needs an existing xairos account. For anyone else, copy an invite link for the chosen role.' : 'Only the owner can change sharing.'}</div>`, 360);
  if (!owner) return;
  const save = (members: List['members']) => { upd('lists', { ...S.lists[id]!, members }); render(); shareDialog(anchor, id); };
  const invite = async () => {
    const email = $<HTMLInputElement>('#sh-email', p).value.trim(), role = $<HTMLSelectElement>('#sh-role', p).value as Role, err = $('#sh-err', p);
    err.textContent = '';
    if (!email) return;
    if (email.toLowerCase() === sess().user.email) { err.textContent = 'That is you.'; return; }
    try {
      const u = await server.findUser(sess().token, email);
      if (!u) { err.textContent = 'No xairos account with that email.'; return; }
      S.users[u.id] = u;
      save({ ...(S.lists[id]!.members || {}), [u.id]: role });
      toast(`Shared with ${u.name}`);
    } catch (e) { err.textContent = (e as Error).message; }
  };
  $('#sh-go', p).onclick = invite;
  $('#sh-email', p).onkeydown = e => { if (e.key === 'Enter') invite(); };
  p.querySelectorAll<HTMLSelectElement>('[data-role]').forEach(s => s.onchange = () => save({ ...S.lists[id]!.members, [s.dataset.role!]: s.value as Role }));
  p.querySelectorAll<HTMLElement>('[data-rm]').forEach(b => b.onclick = () => { const m = { ...S.lists[id]!.members }; delete m[b.dataset.rm!]; save(m); });
  $('#sh-link', p).onclick = () => copyLink(anchor, p, id);
  loadPending(p, id);
  $('#sh-email', p).focus();
}

const expiry = (at: number) => 'Expires ' + new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Pending invite links for the list, each with a revoke button. Needs the server. */
async function loadPending(p: HTMLElement, id: string) {
  const box = $('#sh-pend', p);
  let pend;
  try { pend = await server.invites.pending(sess().token, id); }
  catch { box.innerHTML = ''; return; } // offline: the dialog still works for members
  if (!p.isConnected) return;
  box.innerHTML = pend.length ? `<div class="note" role="heading" aria-level="5">Pending invites</div>` + pend.map(i => {
    const role = ROLE_LABEL[i.role as Role] || ROLE_LABEL.view, who = i.email || 'Invite link', exp = expiry(i.expiresAt);
    return `<div class="member"><div class="who"><div>${esc(who)} · ${role}</div><div>${exp}</div></div><button class="icon-btn" data-revoke="${esc(i.id)}" aria-label="Revoke ${esc(who)}, ${role}, ${exp}">${I.close}</button></div>`;
  }).join('') : '';
  box.querySelectorAll<HTMLElement>('[data-revoke]').forEach(b => b.onclick = async () => {
    try { await server.invites.revoke(sess().token, b.dataset.revoke!); toast('Invite revoked'); }
    catch (e) { toast((e as Error).message); }
    $<HTMLButtonElement>('#sh-link', p).focus();
    loadPending(p, id);
  });
}

/** Make an invite link for the chosen role and copy it; show it in the dialog if the clipboard is refused. */
async function copyLink(anchor: Element, p: HTMLElement, id: string) {
  const btn = $<HTMLButtonElement>('#sh-link', p), err = $('#sh-err', p), out = $('#sh-out', p);
  const role = $<HTMLSelectElement>('#sh-role', p).value as Role;
  err.textContent = ''; out.innerHTML = ''; btn.disabled = true;
  try {
    await syncNow(); // a list made on this device must reach the server first
    const inv = await server.invites.create(sess().token, { kind: 'list', targetId: id, role });
    const what = `It adds one person who ${ROLE_LABEL[role].toLowerCase()}.`;
    const url = await copyInvite(inv, what);
    if (url && p.isConnected) {
      out.innerHTML = `<input class="dlg-input" readonly aria-label="Invite link" value="${esc(url)}">`;
      const inp = $<HTMLInputElement>('input', out); inp.focus(); inp.select();
    } else if (url) linkPop(anchor, url, what); // the dialog closed meanwhile: the link is shown once, so show it anyway
    if (p.isConnected) loadPending(p, id);
  } catch (e) { err.textContent = (e as Error).message; }
  btn.disabled = false;
}
