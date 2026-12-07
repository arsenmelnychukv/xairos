import { $, controlKey, esc, keepScroll, pickFocus } from '../lib/util';
import { fmtDue } from '../lib/dates';
import { DUE_PRESETS, isEmptyFilter, mergeFilter, takeTokens, type DoneState, type DuePreset, type Filter } from '../lib/filter';
import { S, allTags, inboxId, listName, searchHits, sortTasks, ui, userLists } from '../store';
import { renderSide } from './side';
import { render } from '../app';
import { saveChanges, saveNew } from './saved';
import { I, emptyArt } from '../ui/icons';
import { closePop, menu, popover, type MenuItem } from '../ui/popover';
import { bindRows, rowHtml } from './tasks';

const DUE_LABEL: Record<DuePreset, string> = { overdue: 'Overdue', today: 'Today', tomorrow: 'Tomorrow', week: 'Next 7 days', none: 'No date', any: 'Has date' };
const PRI_LEVELS: [number, string][] = [[5, 'High'], [3, 'Medium'], [1, 'Low'], [0, 'None']];
const DONE_LABEL: Record<DoneState, string> = { open: 'Not done', done: 'Done', any: 'Any status' };
type Field = 'due' | 'priority' | 'lists' | 'tags' | 'done' | 'repeat' | 'reminder';
const FIELDS: Field[] = ['due', 'priority', 'lists', 'tags', 'done', 'repeat', 'reminder'];

const listsForQuery = () => [{ id: inboxId(), name: 'Inbox' }, ...userLists()];
const toggle = <T>(a: T[] | undefined, v: T): T[] => (a?.includes(v) ? a.filter(x => x !== v) : [...(a || []), v]);

function chipText(k: Field, f: Filter): string | null {
  switch (k) {
    case 'due': {
      const parts = (f.due || []).map(p => DUE_LABEL[p]);
      if (f.range) parts.push(`${f.range.from ? fmtDue(f.range.from) : '…'} – ${f.range.to ? fmtDue(f.range.to) : '…'}`);
      return parts.length ? 'Due: ' + parts.join(', ') : null;
    }
    case 'priority': return f.priority?.length ? 'Priority: ' + PRI_LEVELS.filter(([v]) => f.priority!.includes(v)).map(x => x[1]).join(', ') : null;
    case 'lists': return f.lists?.length ? 'List: ' + f.lists.map(listName).join(', ') : null;
    case 'tags': return f.tags?.length ? f.tags.map(t => '#' + t).join(', ') : null;
    case 'done': return f.done ? DONE_LABEL[f.done] : null;
    case 'repeat': return f.repeat ? 'Repeats' : null;
    case 'reminder': return f.reminder ? 'Has reminder' : null;
  }
}

export function renderSearch() { keepScroll($('#main'), 'search:' + (ui.saved ?? ''), drawSearch); }

function drawSearch() {
  const main = $('#main'), was = document.activeElement as HTMLInputElement | null;
  // A re-render of open Search keeps focus on the same control; only the first open focuses the box.
  // render() rebuilds the side panel first, so a side row that had focus is already gone (activeElement is body).
  const again = !!document.getElementById('s-in'), inMain = !!was && main.contains(was);
  const key = again && inMain ? controlKey(was!) : null, liveOutside = !!was && was !== document.body && !inMain;
  const caret = was?.id === 's-in' ? [was.selectionStart, was.selectionEnd] : null;
  main.innerHTML = `<div class="topbar"><button class="icon-btn menu-toggle" id="menu-btn" aria-label="Lists">${I.menu}</button><h1 id="s-h">Search</h1></div><div class="content"><label class="search-box">${I.search}<input id="s-in" aria-label="Search tasks" placeholder="Search, or filter: !high #tag ^List due:today" value="${esc(ui.query)}" autocomplete="off"></label><div class="f-row" id="s-f" role="group" aria-label="Filters"></div><div id="s-res"></div></div>`;
  const inp = $<HTMLInputElement>('#s-in'), row = $('#s-f'), res = $('#s-res');
  $('#menu-btn').onclick = () => { ui.sideOpen = true; renderSide(); };

  /** Any change to chips or text: the opened saved search is now edited (its side row loses the highlight). */
  const edited = () => { if (ui.saved && !ui.savedEdited) { ui.savedEdited = true; renderSide(); } };

  /** Header and save buttons: "Save" for a plain search, "Save changes" and "Save as new" once a saved one is edited. */
  const saveBar = () => {
    const any = !!ui.query.trim() || !isEmptyFilter(ui.filter);
    if (!any) { ui.saved = null; ui.savedEdited = false; } // clearing everything leaves plain Search
    const s = ui.saved ? S.searches[ui.saved] : undefined;
    $('#s-h').innerHTML = s ? `${esc(s.name)}${ui.savedEdited ? '<span class="badge">edited</span>' : ''}` : 'Search';
    const bar = row.querySelector<HTMLElement>('#s-sv')!, focused = bar.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.sv : null;
    bar.innerHTML = !any ? '' : !s ? '<button type="button" class="fchip-add" data-sv="new">Save</button>'
      : ui.savedEdited ? '<button type="button" class="fchip-add" data-sv="changes">Save changes</button><button type="button" class="fchip-add" data-sv="new">Save as new</button>' : '';
    bar.querySelectorAll<HTMLElement>('[data-sv]').forEach(b => b.onclick = () => (b.dataset.sv === 'changes' ? saveChanges() : saveNew(b)));
    if (focused) bar.querySelector<HTMLElement>(`[data-sv="${focused}"]`)?.focus();
  };

  /** Set the filter, redraw, and put focus back on `focus` (or Add filter when that chip is gone). */
  const set = (f: Filter, focus?: string) => {
    ui.filter = mergeFilter({}, f); edited();
    // A re-render replaced this view while a menu was open: draw the new view, not the detached old one.
    const r: HTMLElement | null = row.isConnected ? (chips(), results(), row) : (render(), document.getElementById('s-f'));
    if (focus) (r?.querySelector<HTMLElement>(focus) || r?.querySelector<HTMLElement>('[data-add]'))?.focus();
  };

  /** Move typed filter tokens into chips. Only with the caret at the end while typing, so editing mid-text never jumps. */
  const take = (all: boolean) => {
    if (!all && inp.selectionStart !== inp.value.length) return;
    const t = takeTokens(inp.value, all, listsForQuery());
    if (!t) return;
    inp.value = t.value; ui.filter = mergeFilter(ui.filter, t.filter); edited(); chips();
  };

  const results = () => {
    ui.query = inp.value; saveBar();
    const q = ui.query.trim().toLowerCase(), on = !isEmptyFilter(ui.filter);
    if (!q && !on) { res.innerHTML = `<div class="empty">${emptyArt}<span>Find anything by title, description or #tag, or add a filter</span></div>`; return; }
    const hits = searchHits(ui.filter, ui.query, false);
    res.innerHTML = hits.length
      ? `<div class="sec-h" style="cursor:default"><span class="n">${hits.length}</span> result${hits.length > 1 ? 's' : ''}</div><div class="search-res" role="list" aria-label="Search results">` + sortTasks(hits).map(t => rowHtml(t, { showList: true, q: ui.query.trim() })).join('') + '</div>'
      : `<div class="empty"><span>${q ? `No results for “${esc(ui.query)}”` : 'No tasks match these filters'}</span></div>`;
    bindRows(res, false);
  };

  function fieldItems(k: Field, back: string): MenuItem[] {
    const f = ui.filter, pick = (n: Filter) => set(n, back);
    switch (k) {
      case 'due': return [
        ...DUE_PRESETS.map((p): MenuItem => [DUE_LABEL[p], () => pick({ ...f, due: toggle(f.due, p) }), !!f.due?.includes(p)]),
        ['Custom range…', () => rangePop(), !!f.range],
      ];
      case 'priority': return PRI_LEVELS.map(([v, lab]): MenuItem => [lab, () => pick({ ...f, priority: toggle(f.priority, v) }), !!f.priority?.includes(v)]);
      case 'lists': return listsForQuery().map((l): MenuItem => [l.name, () => pick({ ...f, lists: toggle(f.lists, l.id) }), !!f.lists?.includes(l.id)]);
      case 'tags': return allTags().map((g): MenuItem => ['#' + g, () => pick({ ...f, tags: toggle(f.tags, g.toLowerCase()) }), !!f.tags?.includes(g.toLowerCase())]);
      case 'done': return (Object.keys(DONE_LABEL) as DoneState[]).map((d): MenuItem => [DONE_LABEL[d], () => pick({ ...f, done: d === 'open' ? undefined : d }), (f.done || 'open') === d]);
      case 'repeat': return [['Has repeat', () => pick({ ...f, repeat: !f.repeat }), !!f.repeat]];
      case 'reminder': return [['Has reminder', () => pick({ ...f, reminder: !f.reminder }), !!f.reminder]];
    }
  }
  const fieldMenu = (k: Field, anchor: Element) => menu(anchor, fieldItems(k, `[data-f="${k}"]`));

  function addMenu(anchor: Element) {
    const sub = (lab: string, k: Field): MenuItem => [lab, () => fieldMenu(k, anchor)];
    menu(anchor, [
      sub('Due date', 'due'), sub('Priority', 'priority'), sub('List', 'lists'),
      ...(allTags().length ? [sub('Tag', 'tags')] : []),
      sub('Status', 'done'),
      ...fieldItems('repeat', '[data-add]'), ...fieldItems('reminder', '[data-add]'),
    ]);
  }

  function rangePop() {
    const anchor = row.querySelector('[data-f="due"]') || row.querySelector('[data-add]')!, r = ui.filter.range;
    const p = popover(anchor, `<h4>Due between</h4>
      <div class="fld"><label class="lab" for="fr-a">From</label><input type="date" id="fr-a" value="${esc(r?.from || '')}" aria-describedby="fr-err"></div>
      <div class="fld"><label class="lab" for="fr-b">To</label><input type="date" id="fr-b" value="${esc(r?.to || '')}" aria-describedby="fr-err"></div>
      <div class="fld"><span class="lab"></span><span class="err" id="fr-err" role="alert"></span></div>
      <div class="btns"><button class="btn sec" data-clr>Clear</button><button class="btn pri" data-ok>Apply</button></div>`, 280);
    const a = $<HTMLInputElement>('#fr-a', p), b = $<HTMLInputElement>('#fr-b', p), err = $('#fr-err', p);
    const done = (range: Filter['range']) => { closePop(); set({ ...ui.filter, range }, '[data-f="due"]'); };
    const ok = () => {
      const from = a.value || null, to = b.value || null;
      if (from && to && from > to) { err.textContent = 'From must be on or before To'; a.focus(); return; }
      done(from || to ? { from, to } : null);
    };
    $('[data-ok]', p).onclick = ok;
    $('[data-clr]', p).onclick = () => done(null);
    [a, b].forEach(x => { x.oninput = () => { err.textContent = ''; }; x.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } }; });
    a.focus();
  }

  function chips() {
    const f = ui.filter;
    row.innerHTML = FIELDS.map(k => {
      const t = chipText(k, f);
      if (!t) return '';
      const lab = esc(t);
      // Repeat and reminder have nothing to pick, so only their remove button is interactive.
      const body = k === 'repeat' || k === 'reminder'
        ? `<span class="fchip-l">${lab}</span>`
        : `<button type="button" class="fchip-l" data-f="${k}" aria-haspopup="menu" aria-label="Edit filter: ${lab}">${lab}</button>`;
      return `<span class="fchip">${body}<button type="button" class="fchip-x" data-x="${k}" aria-label="Remove filter: ${lab}">${I.close}</button></span>`;
    }).join('')
      + `<button type="button" class="fchip-add" data-add aria-haspopup="menu">${I.plus}Add filter</button>`
      + (isEmptyFilter(f) ? '' : '<button type="button" class="fchip-clear" data-clear>Clear</button>')
      + '<span class="s-sv" id="s-sv"></span>';
    row.querySelectorAll<HTMLElement>('[data-f]').forEach(el => el.onclick = () => fieldMenu(el.dataset.f as Field, el));
    row.querySelectorAll<HTMLElement>('[data-x]').forEach(el => el.onclick = () => {
      const k = el.dataset.x as Field, n: Filter = { ...ui.filter };
      delete n[k]; if (k === 'due') delete n.range;
      set(n, '[data-add]');
    });
    $('[data-add]', row).onclick = e => addMenu(e.currentTarget as Element);
    row.querySelector<HTMLElement>('[data-clear]')?.addEventListener('click', () => set({}, '[data-add]'));
  }

  // Never rewrite the box mid-IME: it cancels composition. keyCode 229 is Safari's composing Enter.
  inp.oninput = e => { edited(); if (!(e as InputEvent).isComposing) take(false); results(); };
  inp.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { take(true); results(); } };
  chips(); results();
  const back = key ? main.querySelector<HTMLElement>(key) : null, end = inp.value.length;
  const to = pickFocus(again, key, !!back, liveOutside);
  if (to === 'back') back!.focus();
  // Control gone, or back but disabled or hidden so focus() did nothing: the box.
  if (to === 'box' || (to === 'back' && document.activeElement !== back)) inp.focus();
  if (document.activeElement === inp) inp.setSelectionRange(caret?.[0] ?? end, caret?.[1] ?? end);
}
