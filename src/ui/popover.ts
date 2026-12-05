import { $, esc, h } from '../lib/util';
import { navIndex } from '../lib/listnav';
import { I } from './icons';
import { flushPending } from '../app';

let popEl: HTMLElement | null = null, popAnchor: HTMLElement | null = null;
export const isPopOpen = () => !!popEl;

const focusables = (p: HTMLElement) => [...p.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],[tabindex]:not([tabindex="-1"])')]
  .filter(el => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0);

/** Close the open popover. If focus was inside it (or nowhere), it goes back to the anchor. */
export function closePop() {
  if (!popEl) return;
  const p = popEl, a = popAnchor, f = document.activeElement;
  popEl = popAnchor = null;
  p.remove();
  if (a?.hasAttribute('aria-haspopup')) a.setAttribute('aria-expanded', 'false');
  if (a?.isConnected && (!f || f === document.body || p.contains(f))) a.focus({ preventScroll: true });
  // Removing a focused input fires no focusout, so flush a render deferred while typing.
  setTimeout(flushPending);
}

/** Open a popover next to `anchor`. Only one is open at a time. Non-modal: focus moves in on open,
 * Escape closes it, and Tab past either end or focus moving elsewhere closes it; focus then returns to the anchor. */
export function popover(anchor: Element, html: string, width?: number, role: 'dialog' | 'menu' = 'dialog'): HTMLElement {
  closePop();
  const p = h(`<div class="pop" style="width:${width || 220}px;max-width:calc(100vw - 16px)">${html}</div>`);
  p.tabIndex = -1; p.setAttribute('role', role);
  if (role === 'dialog') p.setAttribute('aria-label', p.querySelector('h4')?.textContent?.trim() || anchor.getAttribute('aria-label') || 'Options');
  popEl = p; popAnchor = anchor as HTMLElement;
  if (anchor.hasAttribute('aria-haspopup')) anchor.setAttribute('aria-expanded', 'true');
  document.body.appendChild(p);
  const r = anchor.getBoundingClientRect(), pw = p.offsetWidth, ph = p.offsetHeight;
  let x = Math.min(r.left, innerWidth - pw - 8), y = r.bottom + 6;
  if (y + ph > innerHeight - 8) y = Math.max(8, r.top - ph - 6);
  if (anchor.closest('.rail') && innerWidth > 760) { x = r.right + 8; y = Math.max(8, Math.min(r.top, innerHeight - ph - 8)); }
  p.style.left = Math.max(8, x) + 'px'; p.style.top = y + 'px';
  p.addEventListener('mousedown', e => e.stopPropagation());
  p.addEventListener('keydown', e => {
    // Stop here so the app's Escape doesn't also clear the selection.
    if (e.key === 'Escape') { e.stopPropagation(); if (popEl === p) closePop(); return; }
    // Plain keys belong to the popover, not the app's single-key shortcuts underneath (Ctrl/Cmd+K still reaches the palette).
    if (!e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
    if (e.key !== 'Tab' || popEl !== p) return;
    const f = focusables(p), at = document.activeElement;
    // Leaving past either end: close, focus the anchor, and let the browser's Tab move on from there.
    if (!f.length || (e.shiftKey ? at === f[0] || at === p : at === f[f.length - 1])) closePop();
  });
  p.addEventListener('focusout', () => setTimeout(() => {
    const a = document.activeElement;
    if (popEl === p && a && a !== document.body && a !== popAnchor && !p.contains(a)) closePop();
  }));
  // Callers that focus a field do it right after this returns; otherwise focus the first control.
  setTimeout(() => { if (popEl === p && !p.contains(document.activeElement)) (focusables(p)[0] || p).focus({ preventScroll: true }); });
  return p;
}

/** [label, action, checked?] An item with a checked flag (true or false) is a checkbox item. */
export type MenuItem = [string, () => unknown, boolean?];

/** A simple menu. Labels are escaped unless `rawHtml`. */
export function menu(anchor: Element, items: MenuItem[], rawHtml = false) {
  const tick = `<span class="kbd" aria-hidden="true" style="color:var(--accent)">${I.check.replace('<svg', '<svg style="width:14px;height:14px"')}</span>`;
  if (anchor.tagName === 'BUTTON' && !anchor.hasAttribute('aria-haspopup')) anchor.setAttribute('aria-haspopup', 'menu');
  const p = popover(anchor, items.map(([label, , on], i) => {
    const role = on === undefined ? 'role="menuitem"' : `role="menuitemcheckbox" aria-checked="${on}"`;
    return `<div class="mi" data-i="${i}" ${role}>${rawHtml ? label : esc(label)}${on ? tick : ''}</div>`;
  }).join(''), 210, 'menu');
  p.querySelectorAll<HTMLElement>('.mi').forEach(el => {
    el.onclick = () => { const f = items[+el.dataset.i!]![1]; closePop(); f(); };
  });
  menuKeys(p);
}

/** ARIA menu keys for the `.mi` items in popover `p`: one Tab stop, Up/Down wrap, Home/End, Enter or Space runs.
 * Escape and Tab close it (popover()). Focuses the first item. */
export function menuKeys(p: HTMLElement) {
  const items = [...p.querySelectorAll<HTMLElement>('.mi')];
  items.forEach(el => { el.tabIndex = -1; if (!el.getAttribute('role')) el.setAttribute('role', 'menuitem'); });
  p.querySelectorAll('.sep').forEach(el => el.setAttribute('role', 'separator'));
  p.addEventListener('keydown', e => {
    const i = items.indexOf(document.activeElement as HTMLElement), to = navIndex(e.key, i, items.length, true);
    if (to !== null) { e.preventDefault(); items[to]!.focus(); }
    else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) { e.preventDefault(); items[i]!.click(); }
  });
  items[0]?.focus();
}

/** Popover with one text input and Save; calls `onOk` with the trimmed value. */
export function promptPop(anchor: Element, title: string, opts: { placeholder: string; value?: string; width?: number }, onOk: (v: string) => void) {
  const p = popover(anchor, `<h4>${esc(title)}</h4><input class="dlg-input" aria-label="${esc(title)}" placeholder="${esc(opts.placeholder)}" value="${esc(opts.value || '')}"><div class="btns"><button class="btn pri" data-ok>Save</button></div>`, opts.width || 240);
  const inp = $<HTMLInputElement>('input', p); inp.focus();
  const ok = () => onOk(inp.value.trim());
  $('[data-ok]', p).onclick = ok;
  inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
}

export function initPopover() { document.addEventListener('mousedown', () => closePop()); }
