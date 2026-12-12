/**
 * The task detail pane's feed: comments and activity of a task in a shared list, oldest
 * first, with a composer for those who may comment. Comments sync like tasks (type
 * `comments`); activity is written by the servers only (type `activity`).
 */
import type { Activity, Task, TaskComment } from '../types';
import { COMMENT_MAX } from '../types';
import { $, controlKey, esc, uid } from '../lib/util';
import { MON, fmtDue } from '../lib/dates';
import { S, avatarHtml, isShared, me, upd, listName } from '../store';
import { I } from '../ui/icons';
import { menu } from '../ui/popover';
import { toast } from '../ui/toast';
import { render } from '../app';

/** Owner, edit and comment members. Same rule as canComment in the servers. */
export function canComment(listId: string): boolean {
  const l = S.lists[listId];
  if (!l || l.removed) return false;
  const r = (l.members || {})[me()];
  return l.ownerId === me() || r === 'edit' || r === 'comment';
}

/** Unsent composer text per task, so a re-render (a pull) never loses it. */
const drafts = new Map<string, string>();
/** The comment being edited in place, and its unsaved text. */
let editing: { id: string; text: string } | null = null;
/** The feed control that had focus when the pane was rebuilt, to give it back (a pull re-renders the pane). */
let refocus: { key: string; start: number | null; end: number | null } | null = null;

type Entry = { at: number; c?: TaskComment; a?: Activity };
const entriesOf = (taskId: string): Entry[] => [
  ...Object.values(S.comments).filter(c => c.taskId === taskId && !c.removed).map(c => ({ at: c.created || 0, c })),
  ...Object.values(S.activity).filter(a => a.taskId === taskId && !a.removed).map(a => ({ at: a.at || 0, a })),
].sort((x, y) => x.at - y.at);

/** Shown for tasks in shared lists, and read-only where a list stopped being shared. Never for a task in Trash. */
const showsFeed = (t: Task, entries: Entry[]) => !t.deleted && (isShared(S.lists[t.listId]) || entries.length > 0);
const composes = (t: Task) => !t.deleted && isShared(S.lists[t.listId]) && canComment(t.listId);

const nameOf = (id: string) => id === me() ? 'You' : (S.users[id]?.name || 'Former member');
const userFor = (id: string) => S.users[id] || { id, name: nameOf(id), email: '' };

/** "now", "5m", "3h", "2d", then the date. Short, so it is set in mono. */
function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, now - at) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  if (s < 7 * 86400) return Math.floor(s / 86400) + 'd';
  const d = new Date(at);
  return `${d.getDate()} ${MON[d.getMonth()]}`;
}
const timeHtml = (at: number) => {
  const d = new Date(Number.isFinite(at) ? at : 0);
  if (Number.isNaN(d.getTime())) return '';
  return `<time class="mono" datetime="${d.toISOString()}" title="${esc(d.toLocaleString())}">${esc(ago(at))}</time>`;
};

/** One activity line, from the actor's side: "Bob moved this to Work". */
export function activityText(a: Activity): string {
  const who = nameOf(a.actorId);
  switch (a.kind) {
    case 'created': return `${who} created this`;
    case 'completed': return `${who} completed this`;
    case 'reopened': return `${who} reopened this`;
    case 'assigned': return a.to ? `${who} assigned this to ${a.to === a.actorId ? 'themselves' : a.to === me() ? 'you' : nameOf(a.to)}` : `${who} unassigned this`;
    case 'moved': return `${who} moved this to ${S.lists[a.to || ''] ? listName(a.to!) : 'another list'}`;
    case 'due': return a.to ? `${who} set the due date to ${fmtDue(a.to)}` : `${who} cleared the due date`;
    default: return `${who} changed this`;
  }
}

function commentHtml(c: TaskComment, t: Task): string {
  const mine = c.authorId === me() && canComment(t.listId);
  const ownerDel = !mine && S.lists[t.listId]?.ownerId === me();
  const head = `<div class="fd-meta"><span class="fd-who">${esc(nameOf(c.authorId))}</span>${timeHtml(c.created || 0)}${c.edited ? '<span class="fd-ed">edited</span>' : ''}</div>`;
  const body = editing?.id === c.id
    ? `<label class="sr-only" for="fd-edit">Edit comment</label><textarea class="fd-in" id="fd-edit" maxlength="${COMMENT_MAX}" rows="2">${esc(editing.text)}</textarea>
       <div class="fd-row"><button class="btn sec" data-fd-cancel>Cancel</button><button class="btn pri" data-fd-save>Save</button></div>`
    : `<p class="fd-text">${esc(c.text)}</p>`;
  const more = (mine || ownerDel) && editing?.id !== c.id
    ? `<button class="icon-btn fd-more" data-fd-more="${esc(c.id)}" aria-label="Comment actions">${I.dots}</button>` : '';
  return `<li class="fd-c" data-fd-c="${esc(c.id)}">${avatarHtml(userFor(c.authorId), 24)}<div class="fd-main">${head}${body}</div>${more}</li>`;
}

/** The feed's markup, or '' when the task shows none. */
export function feedHtml(t: Task): string {
  const a = document.activeElement as HTMLElement | null, key = a?.closest('.feed') ? controlKey(a) : null;
  refocus = key ? { key, start: a instanceof HTMLTextAreaElement ? a.selectionStart : null, end: a instanceof HTMLTextAreaElement ? a.selectionEnd : null } : null;
  const entries = entriesOf(t.id);
  if (!showsFeed(t, entries)) return '';
  const items = entries.map(e => e.c ? commentHtml(e.c, t) : `<li class="fd-a"><span>${esc(activityText(e.a!))}</span>${timeHtml(e.at)}</li>`).join('');
  const draft = drafts.get(t.id) || '';
  const comp = composes(t) ? `
    <div class="fd-comp">
      <label class="sr-only" for="fd-in">Add a comment</label>
      <textarea class="fd-in" id="fd-in" rows="2" maxlength="${COMMENT_MAX}" placeholder="Add a comment" aria-describedby="fd-hint">${esc(draft)}</textarea>
      <div class="fd-row"><span class="fd-hint" id="fd-hint">Ctrl+Enter to send</span><button class="btn pri" id="fd-send" ${draft.trim() ? '' : 'disabled'}>Send</button></div>
    </div>` : '';
  return `<section class="feed" aria-labelledby="fd-h">
    <span class="lbl" id="fd-h">Comments and activity</span>
    ${items ? `<ol class="fd-list">${items}</ol>` : '<p class="fd-empty">No comments yet.</p>'}
    ${comp}
  </section>`;
}

const sendKey = (e: KeyboardEvent) => e.key === 'Enter' && (e.ctrlKey || e.metaKey);

/** Wire the feed rendered by feedHtml into `pane`. */
export function bindFeed(t: Task, pane: HTMLElement) {
  const inp = pane.querySelector<HTMLTextAreaElement>('#fd-in');
  if (inp) {
    const send = $<HTMLButtonElement>('#fd-send', pane);
    const post = () => {
      const text = inp.value.trim().slice(0, COMMENT_MAX);
      if (!text) return;
      const now = Date.now();
      upd('comments', { id: uid(), taskId: t.id, listId: t.listId, authorId: me(), text, created: now });
      drafts.delete(t.id);
      render();
      // Keep the writer's place: the composer is new after the re-render.
      $<HTMLTextAreaElement>('#fd-in')?.focus();
    };
    inp.oninput = () => { drafts.set(t.id, inp.value); send.disabled = !inp.value.trim(); };
    inp.onkeydown = e => { if (sendKey(e)) { e.preventDefault(); post(); } };
    send.onclick = post;
  }
  const ed = pane.querySelector<HTMLTextAreaElement>('#fd-edit');
  if (ed && editing) {
    const id = editing.id;
    const back = () => { editing = null; render(); $<HTMLElement>(`[data-fd-more="${CSS.escape(id)}"]`)?.focus(); };
    const save = () => {
      const c = S.comments[id], text = ed.value.trim().slice(0, COMMENT_MAX);
      if (c && text && text !== c.text) upd('comments', { ...c, text, edited: Date.now() });
      back();
    };
    ed.oninput = () => { if (editing) editing.text = ed.value; };
    ed.onkeydown = e => {
      if (sendKey(e)) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back(); }
    };
    $('[data-fd-save]', pane).onclick = save;
    $('[data-fd-cancel]', pane).onclick = back;
  }
  const back = refocus && pane.querySelector<HTMLElement>(refocus.key);
  if (back && refocus && document.activeElement !== back) {
    back.focus({ preventScroll: true });
    if (back instanceof HTMLTextAreaElement && refocus.start !== null) back.setSelectionRange(refocus.start, refocus.end);
  }
  refocus = null;
  pane.querySelectorAll<HTMLElement>('[data-fd-more]').forEach(b => b.onclick = () => {
    const c = S.comments[b.dataset.fdMore!];
    if (!c) return;
    const items: [string, () => void][] = [];
    if (c.authorId === me()) items.push(['Edit', () => {
      editing = { id: c.id, text: c.text };
      render();
      const el = $<HTMLTextAreaElement>('#fd-edit');
      el?.focus(); el?.setSelectionRange(el.value.length, el.value.length);
    }]);
    items.push(['Delete', () => removeComment(c.id)]);
    menu(b, items);
  });
}

function removeComment(id: string) {
  const c = S.comments[id];
  if (!c) return;
  const kept = { ...c };
  upd('comments', { ...c, removed: true });
  render();
  // Undo puts it back, also when a sync has already dropped it locally.
  toast('Comment deleted', () => { upd('comments', { ...(S.comments[id] || kept), removed: false }); render(); });
}
