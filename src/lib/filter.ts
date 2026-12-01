/**
 * Filters: conditions on task fields that pick the matching tasks (see the
 * workspace glossary). Pure: no store access, so Search, saved searches and
 * the palette can share it. Different fields AND together; several values in
 * one field OR together.
 */
import type { Task, Ymd } from '../types';
import { addDays, parseYmd, ymd } from './dates';
import { PRI } from '../parser';

export type DuePreset = 'overdue' | 'today' | 'tomorrow' | 'week' | 'none' | 'any';
export type DoneState = 'open' | 'done' | 'any';

/** Plain and serialisable: due presets stay relative to the day the filter runs. */
export interface Filter {
  due?: DuePreset[];
  /** Custom due range, inclusive; either end may be open. ORed with `due` presets. */
  range?: { from: Ymd | null; to: Ymd | null } | null;
  /** Exact levels: 5 high, 3 medium, 1 low, 0 none. */
  priority?: number[];
  /** List ids (the Inbox is a list). */
  lists?: string[];
  /** Exact tags, lowercase. */
  tags?: string[];
  repeat?: boolean;
  reminder?: boolean;
  /** Unset: 'open' (not done). */
  done?: DoneState;
}

export interface FilterCtx {
  today: Ymd;
  /** The task's due date as this device sees it (`dueOf` in the store). */
  dueOf: (t: Task) => Ymd | null;
}

export const DUE_PRESETS: DuePreset[] = ['overdue', 'today', 'tomorrow', 'week', 'none', 'any'];

const plus = (d: Ymd, n: number) => ymd(addDays(parseYmd(d), n));

function duePreset(p: DuePreset, d: Ymd | null, today: Ymd): boolean {
  switch (p) {
    case 'overdue': return !!d && d < today;
    case 'today': return d === today;
    case 'tomorrow': return d === plus(today, 1);
    case 'week': return !!d && d >= today && d <= plus(today, 6);
    case 'none': return !d;
    case 'any': return !!d;
  }
}

/** True when the filter has no condition at all (the done state counts as one only when set). */
export const isEmptyFilter = (f: Filter): boolean =>
  !f.due?.length && !f.range && !f.priority?.length && !f.lists?.length && !f.tags?.length && !f.repeat && !f.reminder && !f.done;

export function matchFilter(t: Task, f: Filter, ctx: FilterCtx): boolean {
  if (t.deleted || t.removed) return false;
  const done = f.done || 'open';
  if (done !== 'any' && t.done !== (done === 'done')) return false;
  if (f.due?.length || f.range) {
    const d = ctx.dueOf(t), r = f.range;
    const inRange = !!r && !!d && (!r.from || d >= r.from) && (!r.to || d <= r.to);
    if (!inRange && !(f.due || []).some(p => duePreset(p, d, ctx.today))) return false;
  }
  if (f.priority?.length && !f.priority.includes(t.priority || 0)) return false;
  if (f.lists?.length && !f.lists.includes(t.listId)) return false;
  if (f.tags?.length && !(t.tags || []).some(g => f.tags!.includes(g.toLowerCase()))) return false;
  if (f.repeat && !t.repeat) return false;
  if (f.reminder && !(t.reminders || []).length) return false;
  return true;
}

/** Search's text match: title, description or tag. `q` is trimmed and lowercase. */
export const textHit = (t: { title?: string; desc?: string; tags?: string[] }, q: string) =>
  (t.title || '').toLowerCase().includes(q) || (t.desc || '').toLowerCase().includes(q) || (t.tags || []).some(g => g.includes(q.replace(/^#/, '')));

/** The filter without list ids that no longer exist. Tags are kept as they are. */
export const knownLists = (f: Filter, hasList: (id: string) => boolean): Filter =>
  f.lists?.some(id => !hasList(id)) ? mergeFilter({}, { ...f, lists: f.lists.filter(hasList) }) : f;

/**
 * The tasks a search finds: text match AND filter. Search, the saved-search
 * badge and the palette all count with this. Empty text and filter find nothing.
 */
export function searchResults<T extends Task>(tasks: T[], filter: Filter, text: string, ctx: FilterCtx & { hasList: (id: string) => boolean }): T[] {
  const q = text.trim().toLowerCase(), f = knownLists(filter, ctx.hasList), on = !isEmptyFilter(f);
  if (!q && !on) return [];
  // With no filter set, text search keeps its old reach (done tasks included).
  return tasks.filter(t => (!q || textHit(t, q)) && (!on || matchFilter(t, f, ctx)));
}

const uniq = <T>(a: T[] | undefined, b: T[] | undefined): T[] | undefined =>
  a?.length || b?.length ? [...new Set([...(a || []), ...(b || [])])] : undefined;

/** `b` added onto `a`: lists union, flags OR, `b`'s done state and range win when set. */
export function mergeFilter(a: Filter, b: Filter): Filter {
  const out: Filter = {
    due: uniq(a.due, b.due), range: b.range || a.range, priority: uniq(a.priority, b.priority),
    lists: uniq(a.lists, b.lists), tags: uniq(a.tags, b.tags),
    repeat: a.repeat || b.repeat, reminder: a.reminder || b.reminder, done: b.done || a.done,
  };
  (Object.keys(out) as (keyof Filter)[]).forEach(k => { if (out[k] === undefined || out[k] === null || out[k] === false) delete out[k]; });
  return out;
}

const DUE_WORD: Record<string, DuePreset> = { overdue: 'overdue', today: 'today', tomorrow: 'tomorrow', tmr: 'tomorrow', week: 'week', none: 'none', any: 'any' };

/**
 * The typed form: pull filter tokens out of search text. Tokens are quick add's
 * `!high` `#tag` `^List`, plus `due:<preset>`, `is:done|open|any`,
 * `has:repeat|reminder`. Unknown tokens (and `^Name` for no list) stay as text.
 */
export function parseFilterQuery(raw: string, lists: { id: string; name: string }[]): { filter: Filter; text: string } {
  const f: Filter = {}, rest: string[] = [];
  const add = <K extends 'due' | 'priority' | 'lists' | 'tags'>(k: K, v: NonNullable<Filter[K]>[number]) => {
    const a = (f[k] || []) as unknown[];
    if (!a.includes(v)) (f[k] as unknown[]) = [...a, v];
  };
  for (const w of raw.split(/\s+/).filter(Boolean)) {
    let m: RegExpMatchArray | null;
    if ((m = w.match(/^!(high|med|medium|low|none|[0-3])$/i))) add('priority', PRI[m[1]!.toLowerCase()]!);
    else if ((m = w.match(/^#([\w-]+)$/))) add('tags', m[1]!.toLowerCase());
    else if ((m = w.match(/^\^([\w-]+)$/)) && lists.some(l => l.name.toLowerCase() === m![1]!.toLowerCase())) add('lists', lists.find(l => l.name.toLowerCase() === m![1]!.toLowerCase())!.id);
    else if ((m = w.match(/^due:(\w+)$/i)) && DUE_WORD[m[1]!.toLowerCase()]) add('due', DUE_WORD[m[1]!.toLowerCase()]!);
    else if ((m = w.match(/^is:(done|open|any)$/i))) f.done = m[1]!.toLowerCase() as DoneState;
    else if ((m = w.match(/^has:(repeat|reminder)$/i))) f[m[1]!.toLowerCase() as 'repeat' | 'reminder'] = true;
    else rest.push(w);
  }
  return { filter: f, text: rest.join(' ') };
}

/**
 * Move typed tokens out of the search box. While typing (`all` false) only
 * finished words, those followed by whitespace, move; on Enter everything does.
 * Returns null when nothing moved, so the input is left as it is.
 */
export function takeTokens(value: string, all: boolean, lists: { id: string; name: string }[]): { filter: Filter; value: string } | null {
  const cut = all ? value.length : value.search(/\S*$/), tail = value.slice(cut);
  const { filter, text } = parseFilterQuery(value.slice(0, cut), lists);
  if (isEmptyFilter(filter)) return null;
  return { filter, value: (text && (tail || !all) ? text + ' ' : text) + tail };
}
