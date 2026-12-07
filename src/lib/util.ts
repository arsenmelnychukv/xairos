/** Query one element. Typed as present; callers use `?.` where it may be missing. */
export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T =>
  root.querySelector(sel) as T;

export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Build one element from an HTML string. */
export const h = (html: string): HTMLElement => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstChild as HTMLElement;
};

export const randHex = (n: number): string =>
  [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
export const uid = (): string => randHex(8);
export const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export const lsGet = <T = any>(k: string): T | null => {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; }
};
export const lsSet = (k: string, v: unknown): void => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('storage failed', e); }
};
export const lsDel = (k: string): void => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const apiErr = (status: number, msg: string) => new ApiError(status, msg);

export const isTyping = (el: Element | null = document.activeElement): boolean =>
  !!el && /INPUT|TEXTAREA|SELECT/.test(el.tagName);

/**
 * A selector that finds `el` again after its view is rebuilt: its id, or its first data-* hook,
 * scoped to its task row when it sits in one. Null when it has neither.
 */
export function controlKey(el: Pick<Element, 'id' | 'attributes' | 'closest'>): string | null {
  // A quoted CSS string, so any id or value makes a valid selector (no CSS.escape in node tests).
  const q = (v: string) => `"${v.replace(/["\\]/g, '\\$&').replace(/[\n\r\f]/g, c => `\\${c.charCodeAt(0).toString(16)} `)}"`;
  if (el.id) return `[id=${q(el.id)}]`;
  const a = Array.from(el.attributes).find(x => x.name.startsWith('data-') && x.name !== 'data-drop');
  if (!a) return null;
  const own = a.value ? `[${a.name}=${q(a.value)}]` : `[${a.name}]`;
  const row = a.name === 'data-id' ? null : el.closest('.row[data-id]')?.getAttribute('data-id');
  return row ? `.row[data-id=${q(row)}] ${own}` : own;
}

/**
 * Where focus goes after a view is rebuilt: 'back' to the control it was on, 'box' (the view's main
 * input), or 'stay' when it sits on a live element outside the view. First open always gets the box.
 */
export function pickFocus(again: boolean, key: string | null, found: boolean, liveOutside: boolean): 'back' | 'box' | 'stay' {
  if (!again) return 'box';
  if (key) return found ? 'back' : 'box';
  return liveOutside ? 'stay' : 'box';
}

/** Every container a view scrolls: the page, a matrix quadrant, a board, the habit heatmap, the focus side, the side panel, the detail body. */
const SCROLLERS = '.content, .kanban, .quad .list, .hm-scroll, .focus-r, .side-scroll, .d-body';

type Scroller = Pick<HTMLElement, 'className' | 'scrollTop' | 'scrollLeft' | 'getAttribute' | 'setAttribute'> & { closest(sel: string): Pick<Element, 'getAttribute'> | null };

/** Scrollers under `root`, keyed by class and quadrant, with a counter so two of one kind keep their order. */
function scrollers(root: { querySelectorAll(sel: string): Iterable<Scroller> }): [string, Scroller][] {
  const seen = new Map<string, number>();
  return [...root.querySelectorAll(SCROLLERS)].map(el => {
    const k = el.className + '|' + (el.closest('[data-pri]')?.getAttribute('data-pri') ?? ''), n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return [k + '#' + n, el];
  });
}

/**
 * Run `draw`, which rebuilds `root`, and keep the scroll of its containers when `view` is the one drawn
 * last time (same list, same task). A new view starts at the top. The marker sits on the first
 * container, so a different view that replaced the markup in between does not count as the same.
 */
export function keepScroll(root: { querySelectorAll(sel: string): Iterable<Scroller> }, view: string, draw: () => void): void {
  const before = scrollers(root);
  const saved = before[0]?.[1].getAttribute('data-sv') === view ? new Map(before.map(([k, el]) => [k, [el.scrollLeft, el.scrollTop] as const])) : null;
  draw();
  const after = scrollers(root);
  for (const [k, el] of after) { const s = saved?.get(k); if (s) { el.scrollLeft = s[0]; el.scrollTop = s[1]; } }
  after[0]?.[1].setAttribute('data-sv', view);
}
