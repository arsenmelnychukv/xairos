import { $ } from '../lib/util';

let undoFn: (() => void) | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** A low-priority toast waiting for the current toast to go. Only one waits; later ones are dropped. */
let lowWaiting: { msg: string; onShow?: () => void } | null = null;

/** Drop a waiting low toast (on sign-out, so it never shows under the next account). */
export function clearLowToast() { lowWaiting = null; }

function hide() {
  $('#toast').classList.remove('on');
  if (lowWaiting) { const w = lowWaiting; lowWaiting = null; toast(w.msg, undefined, { low: true, onShow: w.onShow }); }
}

/**
 * Show a short message. With `action`, a button runs it (label "Undo" by default).
 * `sticky` keeps the toast until the button is used. `low` never replaces another
 * toast (low ones included): it waits until that one is gone, and any normal toast may replace it.
 * `onShow` runs when a low toast actually appears, not when it starts waiting.
 */
export function toast(msg: string, action?: () => void, opts: { label?: string; sticky?: boolean; low?: boolean; onShow?: () => void } = {}) {
  if (opts.low && $('#toast').classList.contains('on')) { lowWaiting ??= { msg, onShow: opts.onShow }; return; }
  $('#toast-msg').textContent = msg; undoFn = action || null;
  const btn = $('#toast-undo');
  btn.style.display = action ? '' : 'none';
  btn.textContent = opts.label || 'Undo';
  $('#toast').classList.add('on'); clearTimeout(toastTimer);
  if (!opts.sticky) toastTimer = setTimeout(hide, 4000);
  opts.onShow?.();
}

export function initToast() {
  $('#toast-undo').onclick = () => { if (undoFn) undoFn(); undoFn = null; hide(); };
}
