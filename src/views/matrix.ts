import { $, esc, keepScroll } from '../lib/util';
import { inMatrixList, matrixHash } from '../lib/matrixhash';
import { canWrite, inboxId, listName, live, sortTasks, ui, userLists } from '../store';
import { go } from '../app';
import { I } from '../ui/icons';
import { menu } from '../ui/popover';
import { bindQuickAdd, bindRows, rowHtml } from './tasks';

const Q = [
  { p: 5, name: 'Urgent & Important', c: 'var(--prio-high)' },
  { p: 3, name: 'Not Urgent & Important', c: 'var(--prio-med)' },
  { p: 1, name: 'Urgent & Unimportant', c: 'var(--prio-low)' },
  { p: 0, name: 'Not Urgent & Unimportant', c: 'var(--text-3)' },
];

/** The control to focus once the next render has replaced it. */
let focusAfter = '';
/** Go to a matrix hash and put focus back on `sel` after the render that follows. */
export function goMatrix(list: string | null, quad: number | null, sel: string) {
  const h = matrixHash({ list, quad }, inboxId());
  if (h === location.hash) return;
  focusAfter = sel;
  go(h);
}

// A function declaration, not a const: app.ts imports this at load time.
export function renderMatrix() { keepScroll($('#main'), `matrix:${ui.matrixList ?? ''}:${ui.matrixQuad ?? ''}`, drawMatrix); }

function drawMatrix() {
  const main = $('#main');
  const list = ui.matrixList, quad = ui.matrixQuad;
  const L = live().filter(t => !t.done && inMatrixList(t, list));
  const ro = !!list && !canWrite(list);
  const shown = Q.map((q, i) => ({ q, i })).filter(({ i }) => !quad || quad === i + 1);
  main.innerHTML = `<div class="topbar"><h1>Eisenhower Matrix</h1><button class="btn sec mx-pick" id="mx-list" aria-haspopup="menu" aria-expanded="false" aria-label="List: ${esc(list ? listName(list) : 'All lists')}"><span class="nm">${esc(list ? listName(list) : 'All lists')}</span>${I.caret.replace('<svg', '<svg aria-hidden="true" style="width:14px;height:14px"')}</button></div><div class="content"><div class="matrix${quad ? ' one' : ''}">${shown.map(({ q, i }) => { const items = sortTasks(L.filter(t => (t.priority || 0) === q.p)), open = quad === i + 1; return `
    <div class="quad" data-drop="zone" data-zone data-pri="${q.p}" style="--qc:${q.c}"><h3><span class="num" aria-hidden="true">${['I', 'II', 'III', 'IV'][i]}</span><span class="nm">${q.name}</span><span class="cnt" aria-label="${items.length} open">${items.length}</span><button class="icon-btn xb" id="mx-x${i}" aria-pressed="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${q.name}">${open ? I.shrink : I.expand}</button></h3>
      <div class="list"${items.length ? ` role="list" aria-label="${q.name}"` : ''}>${items.map(t => rowHtml(t, { showList: !list, drop: true })).join('') || `<div class="qe">Drop tasks here</div>`}</div>
      <label class="qa"><svg class="plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><input id="mq${i}" placeholder="${ro ? 'View-only list' : 'Add task'}" autocomplete="off"${ro ? ' disabled' : ''}><span class="chips" id="mqc${i}"></span></label>
    </div>`; }).join('')}</div></div>`;
  bindRows(main);
  if (focusAfter) { $(focusAfter)?.focus({ preventScroll: true }); focusAfter = ''; }
  $('#mx-list').onclick = e => menu(e.currentTarget as Element, [
    ['All lists', () => goMatrix(null, quad, '#mx-list'), !list],
    ['Inbox', () => goMatrix(inboxId(), quad, '#mx-list'), list === inboxId()],
    ...userLists().map((l): [string, () => void, boolean] => [l.name, () => goMatrix(l.id, quad, '#mx-list'), list === l.id]),
  ]);
  shown.forEach(({ q, i }) => {
    bindQuickAdd($<HTMLInputElement>('#mq' + i), $('#mqc' + i), () => ({ priority: q.p, ...(list ? { listId: list } : {}) }));
    $('#mx-x' + i).onclick = () => goMatrix(list, quad === i + 1 ? null : i + 1, '#mx-x' + i);
  });
}
