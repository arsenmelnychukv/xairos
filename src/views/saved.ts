/** Saved searches: a Search (filter plus text) kept under a name. Open, save, rename, reorder, delete. */
import type { SavedSearch } from '../types';
import { $, esc, uid } from '../lib/util';
import { knownLists, mergeFilter } from '../lib/filter';
import { S, hasList, me, savedSearches, server, sess, ui, upd } from '../store';
import { closePop, menu, popover } from '../ui/popover';
import { toast } from '../ui/toast';
import { go, render } from '../app';
import { syncNow } from '../sync/engine';
import { copyInvite, linkPop } from './invite';

/** Load a saved search into Search. List ids that no longer exist are dropped here; the stored copy stays. */
export function openSaved(id: string) {
  const s = S.searches[id]; if (!s || s.removed) return;
  ui.saved = id; ui.savedEdited = false; ui.sideOpen = false;
  ui.filter = mergeFilter({}, knownLists(s.filter || {}, hasList));
  ui.query = s.text || '';
  if (ui.route === 'search') render(); else go('#/search');
}

/** Ask for a name. `then` gets the trimmed name; empty names are refused. */
export function nameDialog(anchor: Element, title: string, value: string, then: (name: string) => void) {
  const p = popover(anchor, `<h4>${title}</h4><input class="dlg-input" aria-label="Name" placeholder="Name" value="${esc(value)}"><div class="btns"><button class="btn sec" data-x>Cancel</button><button class="btn pri" data-ok>Save</button></div>`, 260);
  const inp = $<HTMLInputElement>('input', p); inp.focus(); inp.select();
  const back = () => (anchor as HTMLElement).isConnected && (anchor as HTMLElement).focus();
  const ok = () => { const n = inp.value.trim(); if (!n) return inp.focus(); closePop(); then(n); };
  $('[data-ok]', p).onclick = ok;
  $('[data-x]', p).onclick = () => { closePop(); back(); };
  inp.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) ok(); };
}

/** Save the current Search as a new saved search ("Save", "Save as new"). */
export function saveNew(anchor: Element) {
  nameDialog(anchor, 'Save search', '', name => {
    const id = uid(), all = savedSearches();
    const order = all.length ? (all[all.length - 1]!.order || 0) + 1 : 0;
    upd('searches', { id, name, filter: mergeFilter({}, ui.filter), text: ui.query.trim(), order, ownerId: me() });
    ui.saved = id; ui.savedEdited = false;
    render(); toast(`Saved “${name}”`);
  });
}

/** Overwrite the opened saved search with the current chips and text. */
export function saveChanges() {
  const s = ui.saved ? S.searches[ui.saved] : undefined; if (!s) return;
  upd('searches', { ...s, filter: mergeFilter({}, ui.filter), text: ui.query.trim() });
  ui.savedEdited = false;
  render(); toast(`Saved “${s.name}”`);
}

/** Put `id` at `to` in the side panel order; renumber the ones that moved. */
function moveTo(id: string, to: number) {
  const all = savedSearches(), from = all.findIndex(x => x.id === id);
  if (from < 0) return;
  const [x] = all.splice(from, 1);
  all.splice(Math.max(0, Math.min(all.length, to)), 0, x!);
  all.forEach((s, i) => { if (s.order !== i) upd('searches', { ...s, order: i }); });
  render();
}

/** Drag drop: put `id` before or after `target`. */
export function dropSaved(id: string, target: string, after: boolean) {
  if (id === target) return;
  const rest = savedSearches().filter(x => x.id !== id), i = rest.findIndex(x => x.id === target);
  if (i >= 0) moveTo(id, i + (after ? 1 : 0));
}

const refocus = (id: string) => document.querySelector<HTMLElement>(`#side [data-ss="${CSS.escape(id)}"]`)?.focus();

export function savedMenu(anchor: Element, id: string) {
  const s = S.searches[id]; if (!s) return;
  const all = savedSearches(), i = all.findIndex(x => x.id === id);
  menu(anchor, [
    ['Rename…', () => nameDialog(anchor, 'Rename search', s.name, name => { const cur = S.searches[id]; if (!cur || cur.removed) return; upd('searches', { ...cur, name }); render(); refocus(id); })],
    ...(i > 0 ? [['Move up', () => { moveTo(id, i - 1); refocus(id); }] as [string, () => void]] : []),
    ...(i < all.length - 1 ? [['Move down', () => { moveTo(id, i + 1); refocus(id); }] as [string, () => void]] : []),
    ['Share…', () => share(anchor, id)],
    ['Delete', () => del(s)],
  ]);
}

/** A one-time link that gives someone a copy of this saved search (personal-wave-2#03). */
async function share(anchor: Element, id: string) {
  const what = 'The person gets their own copy, which shows only tasks they can already see.';
  try {
    await syncNow(); // a search saved on this device must reach the server first
    const inv = await server.invites.create(sess().token, { kind: 'search', targetId: id });
    const url = await copyInvite(inv, what);
    if (url) linkPop(anchor, url, what);
  } catch (e) { toast((e as Error).message); }
}

/** Removed for good (no Trash), with Undo. */
function del(s: SavedSearch) {
  upd('searches', { ...s, removed: true });
  if (ui.saved === s.id) { ui.saved = null; ui.savedEdited = false; }
  render();
  toast(`Deleted “${s.name}”`, () => { upd('searches', { ...s, removed: false }); render(); });
}
