import type { Folder, LayoutItem, List, SavedSearch, Task } from '../types';
import { $, esc, keepScroll, uid } from '../lib/util';
import { TODAY, addDays, todayD, ymd } from '../lib/dates';
import {
  COLORS, S, allTags, tc, dueOf, allTasks, inboxId, isOwner, isShared, layoutItems, listById, listName, live, me, prefs, saveLayout, saveLocal, savePrefs,
  savedSearches, searchHits, server, sess, sideTree, ui, upd, userLists, userName,
} from '../store';
import { I } from '../ui/icons';
import { closePop, menu, popover } from '../ui/popover';
import type { MenuItem } from '../ui/popover';
import { toast } from '../ui/toast';
import { shareDialog } from './share';
import { nameDialog, openSaved, savedMenu } from './saved';
import { deleteFolder, folderOf, moveBy, moveToFolder } from '../lib/sidebar-layout';
import { makeDraggable } from '../ui/dnd';
import { go, render } from '../app';
import wmDark from '../../assets/wordmark.svg';
import wmLight from '../../assets/wordmark-light.svg';

export const SMART_KEYS = ['today', 'tomorrow', 'week', 'all', 'assigned', 'completed', 'trash'];

/** Tasks shown for a sidebar key: smart list, `tag:x`, or a list id. */
export function tasksFor(key: string): Task[] {
  const L = live(), t = TODAY();
  const d = (x: Task) => dueOf(x);
  if (key === 'today') return L.filter(x => (d(x) && d(x)! <= t && !x.done) || (x.done && d(x) === t));
  if (key === 'tomorrow') return L.filter(x => d(x) === ymd(addDays(todayD(), 1)));
  if (key === 'week') return L.filter(x => d(x) && d(x)! <= ymd(addDays(todayD(), 6)) && (!x.done || d(x)! >= t));
  if (key === 'all') return L;
  if (key === 'assigned') return L.filter(x => x.assignee === me());
  if (key === 'completed') return L.filter(x => x.done);
  if (key === 'trash') return allTasks().filter(x => x.deleted);
  if (key.startsWith('tag:')) return L.filter(x => (x.tags || []).includes(key.slice(4)));
  return L.filter(x => x.listId === key);
}
const countFor = (key: string) => tasksFor(key).filter(t => !t.done).length;

export function keyTitle(key: string): string {
  const smart: Record<string, string> = { today: 'Today', tomorrow: 'Tomorrow', week: 'Next 7 Days', all: 'All', assigned: 'Assigned to Me', completed: 'Completed', trash: 'Trash' };
  return smart[key] || (key.startsWith('tag:') ? '#' + key.slice(4) : listName(key));
}

/** The list the panel last opened a folder for, so collapsing a folder around the open list sticks. */
let lastKey = '';

export function renderSide() { keepScroll($('#side'), 'side', drawSide); }

function drawSide() {
  const side = $('#side');
  // Search shows the panel too, so saved searches can be opened and highlighted there.
  if (ui.route !== 'tasks' && ui.route !== 'search') { side.style.display = 'none'; lastKey = ''; return; }
  const onKey = (key: string) => ui.route === 'tasks' && ui.listKey === key;
  side.style.display = '';
  const fa = document.activeElement as HTMLElement | null;
  const refocus = fa && side.contains(fa) && (fa.dataset.k || fa.dataset.ss || fa.dataset.folder) ? { k: fa.dataset.k, ss: fa.dataset.ss, f: fa.dataset.folder } : null;
  side.classList.toggle('open', ui.sideOpen);
  $('#scrim').classList.toggle('on', ui.sideOpen);
  const todayIco = I.today.replace('DD', String(todayD().getDate()));
  const ico = (s: string) => s.replace('<svg', '<svg class="ico"');
  // Each item is its own Tab stop with a spoken name and count; the active one is aria-current.
  const a11y = (key: string, name: string, n: number, extra = '') =>
    `tabindex="0" role="link" aria-label="${esc(name + (n ? `, ${n} task${n > 1 ? 's' : ''}` : '') + extra)}"${onKey(key) ? ' aria-current="page"' : ''}`;
  const nav = (key: string, icon: string, name: string, drop = '', cnt = true) => {
    const n = cnt ? countFor(key) : 0;
    return `<div class="nav-item ${onKey(key) ? 'on' : ''}" data-k="${esc(key)}" ${drop} ${a11y(key, name, n)}>${icon}<span class="name">${esc(name)}</span>${cnt ? `<span class="cnt">${n || ''}</span>` : ''}</div>`;
  };
  const lc = prefs.sideClosed.lists, tagsClosed = prefs.sideClosed.tags;
  const anyShared = Object.values(S.lists).some(l => isShared(l) && !l.removed);
  // A link, the palette or a new list landing inside a closed folder opens it (once per list, so the user can still close it).
  const tree = sideTree();
  if (ui.route === 'tasks' && ui.listKey !== lastKey) {
    const fo = tree.find(n => 'folder' in n && n.lists.some(l => l.id === ui.listKey));
    if (fo && 'folder' in fo && prefs.sideClosed['folder:' + fo.folder.id]) { prefs.sideClosed['folder:' + fo.folder.id] = false; savePrefs(); }
  }
  lastKey = ui.route === 'tasks' ? ui.listKey : '';
  const listRow = (l: List, inFolder = false) => { const n = countFor(l.id); return `<div class="nav-item ${inFolder ? 'in-folder ' : ''}${onKey(l.id) ? 'on' : ''}" data-k="${l.id}" data-list="${l.id}" data-drop="list" data-v="${l.id}" ${a11y(l.id, l.name, n, isShared(l) ? ', shared' : '')} aria-keyshortcuts="Shift+F10"><span class="dot" style="background:rgb(${tc(l.color)})"></span><span class="name">${esc(l.name)}</span>${isShared(l) ? `<span class="shared" title="${l.ownerId === me() ? 'Shared' : 'Shared by ' + esc(userName(l.ownerId))}">${I.users}</span>` : ''}<span class="cnt">${n || ''}</span></div>`; };
  const folderRow = (f: Folder, lists: List[]) => {
    const closed = !!prefs.sideClosed['folder:' + f.id];
    return `<div class="nav-item side-folder ${closed ? 'closed' : ''}" data-folder="${esc(f.id)}" data-drop="folder" data-v="${esc(f.id)}" tabindex="0" role="button" aria-expanded="${!closed}" aria-keyshortcuts="Shift+F10">${I.caret.replace('<svg', '<svg class="fcaret"')}${ico(I.folder)}<span class="name">${esc(f.name)}</span></div>${closed ? '' : lists.map(l => listRow(l, true)).join('')}`;
  };
  const saved = savedSearches(), sc = prefs.sideClosed.saved;
  const savedRow = (x: SavedSearch) => {
    const on = ui.route === 'search' && ui.saved === x.id && !ui.savedEdited, n = searchHits(x.filter || {}, x.text || '').length;
    return `<div class="nav-item ${on ? 'on' : ''}" data-ss="${esc(x.id)}" data-drop="search" data-v="${esc(x.id)}" tabindex="0" role="button" aria-keyshortcuts="Shift+F10"${on ? ' aria-current="true"' : ''}>${ico(I.search)}<span class="name">${esc(x.name)}</span><span class="cnt">${n || ''}</span></div>`;
  };
  const savedHtml = saved.length ? `<div class="side-head ${sc ? 'closed' : ''}"><span class="caret" data-fold="saved" role="button" tabindex="0" aria-expanded="${!sc}">Saved searches ${I.caret}</span></div>${sc ? '' : saved.map(savedRow).join('')}<div class="side-sep"></div>` : '';
  side.innerHTML = `<div class="side-brand"><img class="wm wm-dark" src="${wmDark}" alt="xairos" height="22"><img class="wm wm-light" src="${wmLight}" alt="xairos" height="22"></div><nav class="side-scroll" aria-label="Lists">
    ${nav('today', ico(todayIco), 'Today', 'data-drop="smart" data-v="today"')}${nav('tomorrow', ico(I.tomorrow), 'Tomorrow', 'data-drop="smart" data-v="tomorrow"')}${nav('week', ico(I.week), 'Next 7 Days')}${nav(inboxId(), ico(I.inbox), 'Inbox', `data-drop="list" data-v="${inboxId()}"`)}
    ${anyShared ? nav('assigned', ico(I.person), 'Assigned to Me') : ''}
    <div class="side-sep"></div>
    ${savedHtml}
    <div class="side-head ${lc ? 'closed' : ''}"><span class="caret" data-fold="lists" role="button" tabindex="0" aria-expanded="${!lc}">Lists ${I.caret}</span><span class="side-acts"><button id="add-folder" aria-label="Add folder">${I.folder}</button><button id="add-list" aria-label="Add list">${I.plus}</button></span></div>
    ${lc ? '' : tree.map(n => 'list' in n ? listRow(n.list) : folderRow(n.folder, n.lists)).join('')}
    <div class="side-head ${tagsClosed ? 'closed' : ''}"><span class="caret" data-fold="tags" role="button" tabindex="0" aria-expanded="${!tagsClosed}">Tags ${I.caret}</span></div>
    ${tagsClosed ? '' : (allTags().map(t => nav('tag:' + t, ico(I.tag), t, `data-drop="tag" data-v="${esc(t)}"`)).join('') || '<div class="nav-item" style="color:var(--text-3);cursor:default;font-size:13px">Type #tag when adding tasks</div>')}
    <div class="side-sep"></div>
    ${nav('all', ico(I.list), 'All')}${nav('completed', ico(I.done), 'Completed', '', false)}${nav('trash', ico(I.trash), 'Trash', 'data-drop="trash"', false)}
  </nav>`;
  side.querySelectorAll<HTMLElement>('.nav-item[data-k]').forEach(el => {
    el.onclick = () => go('#/tasks/' + encodeURIComponent(el.dataset.k!));
    el.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
      else if (el.dataset.list && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) { e.preventDefault(); listMenu(el, el.dataset.list); }
    };
  });
  side.querySelectorAll<HTMLElement>('[data-list]').forEach(el => {
    el.oncontextmenu = e => { e.preventDefault(); listMenu(el, el.dataset.list!); };
    makeDraggable(el, el.dataset.list!, () => listMenu(el, el.dataset.list!));
  });
  side.querySelectorAll<HTMLElement>('[data-folder]').forEach(el => {
    const id = el.dataset.folder!;
    el.onclick = () => { const k = 'folder:' + id; prefs.sideClosed[k] = !prefs.sideClosed[k]; savePrefs(); renderSide(); };
    el.oncontextmenu = e => { e.preventDefault(); folderMenu(el, id); };
    el.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
      else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); folderMenu(el, id); }
    };
    makeDraggable(el, id, () => folderMenu(el, id));
  });
  // Opening an item re-renders the panel; keep keyboard focus on the same item.
  if (refocus && (ui.sideOpen || innerWidth > 760)) side.querySelector<HTMLElement>(`[data-k="${CSS.escape(refocus.k || '')}"], [data-ss="${CSS.escape(refocus.ss || '')}"], [data-folder="${CSS.escape(refocus.f || '')}"]`)?.focus({ preventScroll: true });
  side.querySelectorAll<HTMLElement>('[data-ss]').forEach(el => {
    const id = el.dataset.ss!;
    el.onclick = () => openSaved(id);
    el.oncontextmenu = e => { e.preventDefault(); savedMenu(el, id); };
    el.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSaved(id); }
      else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); savedMenu(el, id); }
    };
    makeDraggable(el, id, () => savedMenu(el, id));
  });
  side.querySelectorAll<HTMLElement>('[data-fold]').forEach(el => el.onclick = () => { const k = el.dataset.fold!; prefs.sideClosed[k] = !prefs.sideClosed[k]; savePrefs(); renderSide(); side.querySelector<HTMLElement>(`[data-fold="${k}"][tabindex]`)?.focus(); });
  side.querySelectorAll<HTMLElement>('[data-fold][tabindex]').forEach(el => el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } });
  $('#add-list').onclick = e => listDialog(e.currentTarget as Element);
  $('#add-folder').onclick = e => nameDialog(e.currentTarget as Element, 'Add folder', '', name => { saveLayout([...layoutItems(), { id: uid(), name, lists: [] }]); render(); });
}

export function initSide() { $('#scrim').onclick = () => { ui.sideOpen = false; renderSide(); }; }

/** Spoken names for COLORS, same order. */
const COLOR_NAMES = ['Blue', 'Red', 'Amber', 'Green', 'Purple', 'Teal', 'Pink', 'Grey'];

function listDialog(anchor: Element, list?: List) {
  let color = list?.color || COLORS[0]!;
  const p = popover(anchor, `<h4>${list ? 'Edit List' : 'Add List'}</h4><input class="dlg-input" aria-label="Name" placeholder="Name" value="${esc(list?.name || '')}"><div class="swatches" role="group" aria-label="Colour">${COLORS.map((c, i) => `<button data-c="${c}" style="background:rgb(${tc(c)});color:rgb(${tc(c)})" class="${c === color ? 'on' : ''}" aria-label="${COLOR_NAMES[i] || 'Colour'}" aria-pressed="${c === color}"></button>`).join('')}</div><div class="btns"><button class="btn sec" data-x>Cancel</button><button class="btn pri" data-ok>Save</button></div>`, 260);
  const inp = $<HTMLInputElement>('input', p); inp.focus();
  p.querySelectorAll<HTMLElement>('[data-c]').forEach(b => b.onclick = () => { color = b.dataset.c!; p.querySelectorAll('[data-c]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); }); });
  const ok = () => {
    const n = inp.value.trim(); if (!n) return;
    if (list) upd('lists', { ...list, name: n, color });
    else { const id = uid(); upd('lists', { id, name: n, color, ownerId: me(), members: {}, order: userLists().length + 1, created: Date.now() }); go('#/tasks/' + id); }
    closePop(); render();
  };
  $('[data-ok]', p).onclick = ok; $('[data-x]', p).onclick = closePop;
  inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
}

const focusRow = (id: string) => document.querySelector<HTMLElement>(`#side [data-list="${CSS.escape(id)}"], #side [data-folder="${CSS.escape(id)}"]`)?.focus();
/** Write a new layout, redraw, and put focus back on the moved row. */
const place = (id: string, next: LayoutItem[]) => { saveLayout(next); render(); focusRow(id); };

/** Move up and Move down inside the row's own container, each hidden at its end. */
function moveItems(id: string): MenuItem[] {
  const items = layoutItems(), f = folderOf(items, id);
  const ids = f ? (items.find(x => x.id === f) as Folder).lists : items.map(x => x.id), i = ids.indexOf(id);
  return [
    ...(i > 0 ? [['Move up', () => place(id, moveBy(items, id, -1))] as MenuItem] : []),
    ...(i >= 0 && i < ids.length - 1 ? [['Move down', () => place(id, moveBy(items, id, 1))] as MenuItem] : []),
  ];
}

/** "Move to folder…": a second menu of the other folders, plus "No folder" when the list is in one. */
function folderItems(anchor: Element, id: string): MenuItem[] {
  const items = layoutItems(), cur = folderOf(items, id);
  const to: MenuItem[] = [
    ...items.filter((x): x is Folder => 'lists' in x && x.id !== cur).map(f => [f.name, () => { prefs.sideClosed['folder:' + f.id] = false; savePrefs(); place(id, moveToFolder(items, id, f.id)); }] as MenuItem),
    ...(cur ? [['No folder', () => place(id, moveToFolder(items, id, null))] as MenuItem] : []),
  ];
  return to.length ? [['Move to folder…', () => menu(anchor, to)]] : [];
}

function folderMenu(anchor: Element, id: string) {
  const items = layoutItems(), f = items.find((x): x is Folder => x.id === id && 'lists' in x); if (!f) return;
  menu(anchor, [
    ['Rename…', () => nameDialog(anchor, 'Rename folder', f.name, name => { saveLayout(layoutItems().map(x => x.id === id && 'lists' in x ? { ...x, name } : x)); render(); focusRow(id); })],
    ...moveItems(id),
    ['Delete folder', () => { saveLayout(deleteFolder(items, id)); render(); toast(`Deleted folder “${f.name}”`, () => { saveLayout(items); render(); }); }],
  ]);
}

function listMenu(anchor: Element, id: string) {
  const l = listById(id); if (!l) return;
  if (!isOwner(id)) return menu(anchor, [['Share details…', () => shareDialog(anchor, id)], ...moveItems(id), ...folderItems(anchor, id), ['Leave list', async () => {
    try {
      await server.leaveList(sess().token, id);
      delete S.lists[id];
      for (const t of Object.values(S.tasks)) if (t.listId === id) delete S.tasks[t.id];
      saveLocal();
      if (ui.listKey === id) go('#/tasks/today'); else render();
      toast(`Left “${l.name}”`);
    } catch (e) { toast((e as Error).message); }
  }]]);
  menu(anchor, [['Edit', () => listDialog(anchor, l)], ['Share…', () => shareDialog(anchor, id)], ...moveItems(id), ...folderItems(anchor, id), ['Delete', () => {
    if (!confirm(`Delete list “${l.name}” and its tasks${isShared(l) ? ' for everyone it is shared with' : ''}?`)) return;
    for (const t of Object.values(S.tasks)) if (t.listId === id) { delete S.tasks[t.id]; delete S.dirty.tasks[t.id]; }
    upd('lists', { ...l, removed: true });
    if (ui.listKey === id) go('#/tasks/' + encodeURIComponent(inboxId())); else render();
    toast(`Deleted list “${l.name}”`);
  }]]);
}
