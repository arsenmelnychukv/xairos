/** Command palette: one modal box for commands, views, lists, tasks and habits, plus quick add. */
import { $, esc } from '../lib/util';
import { matchPalette, type Candidate } from '../lib/palette';
import { parseQuick } from '../parser';
import { S, inboxId, live, savedSearches, sortTasks, ui, userLists } from '../store';
import { openSaved } from './saved';
import { closePop } from '../ui/popover';
import { toast } from '../ui/toast';
import { go, render } from '../app';
import { select } from '../actions';
import { NAV, NEW_TASK_KEY } from './rail';
import { SMART_KEYS, keyTitle } from './side';
import { addQuick } from './tasks';
import { startFocus } from './focus';

type Row = Candidate & { run: () => void; hint?: string };

const MAX_ROWS = 50;

function candidates(): Row[] {
  const rows: Row[] = [
    { id: 'cmd-new', kind: 'command', label: 'New task', hint: NEW_TASK_KEY, keywords: ['add', 'create'], run: () => { go('#/tasks/' + encodeURIComponent(ui.listKey)); setTimeout(() => $('#qa')?.focus()); } },
    { id: 'cmd-focus', kind: 'command', label: 'Start focus', keywords: ['timer', 'pomodoro'], run: startFocus },
    ...NAV.map(n => ({
      id: 'go-' + n.route, kind: 'command' as const, hint: n.key, run: () => go(n.route === 'tasks' ? '#/tasks/' + encodeURIComponent(ui.listKey) : n.hash),
      label: n.route === 'search' ? 'Open search' : 'Go to ' + n.name, keywords: [n.name],
    })),
  ];
  for (const key of [...SMART_KEYS, inboxId(), ...userLists().map(l => l.id)]) {
    const label = keyTitle(key);
    rows.push({ id: 'list-' + key, kind: 'list', label, keywords: ['list'], run: () => go('#/tasks/' + encodeURIComponent(key === inboxId() ? 'inbox' : key)) });
  }
  for (const x of savedSearches()) rows.push({ id: 'search-' + x.id, kind: 'search', label: x.name, keywords: ['saved search'], run: () => openSaved(x.id) });
  for (const t of sortTasks(live())) rows.push({ id: 'task-' + t.id, kind: 'task', label: t.title || 'Untitled', keywords: t.tags || [], run: () => select(t.id) });
  for (const h of Object.values(S.habits)) if (!h.removed) rows.push({ id: 'habit-' + h.id, kind: 'habit', label: h.name, keywords: ['habit'], run: () => go('#/habits/' + h.id) });
  return rows;
}

export function openPalette() {
  if (document.querySelector('dialog.pal')) return;
  closePop();
  const opener = document.activeElement as HTMLElement | null;
  const all = candidates();
  const dlg = document.createElement('dialog');
  dlg.className = 'pal';
  dlg.setAttribute('aria-label', 'Command palette');
  dlg.innerHTML = `<div class="pal-body"><input class="pal-in" role="combobox" aria-expanded="false" aria-controls="pal-list" aria-autocomplete="list" aria-label="Search commands, views, lists, tasks and habits" placeholder="Type a command or search" autocomplete="off" spellcheck="false"><div class="pal-list" id="pal-list" role="listbox" aria-label="Results"></div><div class="sr-only" id="pal-status" role="status" aria-live="polite"></div></div>`;
  document.body.appendChild(dlg);
  const input = $<HTMLInputElement>('.pal-in', dlg), list = $('#pal-list', dlg), status = $('#pal-status', dlg);
  let rows: Row[] = [], active = 0;

  const paint = () => {
    list.innerHTML = rows.map((r, i) => `<div class="pal-row ${i === active ? 'on' : ''}" role="option" id="pal-o${i}" aria-selected="${i === active}" data-i="${i}"><span class="pal-k">${r.kind}</span><span class="pal-l">${esc(r.label)}</span>${r.hint ? `<span class="kbd">${esc(r.hint)}</span>` : ''}</div>`).join('');
    input.setAttribute('aria-expanded', String(rows.length > 0));
    if (rows.length) input.setAttribute('aria-activedescendant', 'pal-o' + active); else input.removeAttribute('aria-activedescendant');
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const refresh = () => {
    const q = input.value;
    rows = matchPalette(q, all).slice(0, MAX_ROWS) as Row[];
    if (q.trim() && parseQuick(q).title) rows.push({ id: 'cmd-add', kind: 'command', label: 'Add task: ' + q.trim(), run: () => { addQuick(q, {}); render(); toast('Task added'); } });
    status.textContent = !rows.length ? 'No results' : rows.length === 1 && rows[0]!.id === 'cmd-add' ? 'No matches. Press Enter to add as a task.' : rows.length === 1 ? '1 result' : rows.length + ' results';
    active = 0; paint();
  };
  const choose = (r: Row | undefined) => { if (!r) return; dlg.close(); r.run(); };

  input.oninput = refresh;
  list.onclick = e => { const el = (e.target as HTMLElement).closest<HTMLElement>('[data-i]'); if (el) choose(rows[+el.dataset.i!]); };
  dlg.addEventListener('keydown', e => {
    e.stopPropagation(); // the document handler must not see keys pressed in here
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length) { active = (active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length; paint(); }
    } else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); choose(rows[active]); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') e.preventDefault();
  });
  dlg.addEventListener('mousedown', e => e.stopPropagation()); // closePop listens on document
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); }); // backdrop
  dlg.addEventListener('close', () => {
    dlg.remove();
    const back = opener && opener.isConnected ? opener : document.getElementById('pal-btn');
    back?.focus();
  });
  refresh();
  dlg.showModal();
  input.focus();
  // A live region only announces changes made after it is shown, so set the opening count again; typing first wins.
  const said = status.textContent; status.textContent = '';
  setTimeout(() => { if (!status.textContent) status.textContent = said; }, 100);
}
