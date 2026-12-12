// Brand fonts (OFL), bundled so they work offline. Browsers fetch only the subsets a page uses.
import '@fontsource-variable/onest/wght.css';
import '@fontsource-variable/martian-mono/wght.css';
import './ui/tokens.css';
import './style.css';
import { $ } from './lib/util';
import { SESSION_KEY, flushLocal, loadLocal, saveSession, session } from './store';
import { initApp, readHash } from './app';
import { doSync, initSync, subscribeSync } from './sync/engine';
import { applyTheme } from './ui/theme';
import { initPopover } from './ui/popover';
import { initToast } from './ui/toast';
import { initDnd } from './ui/dnd';
import { initSide } from './views/side';
import { initImport } from './views/rail';
import { initCalendar } from './views/calendar';
import { initFocus } from './views/focus';
import { handleGoogleReturn, initGoogle, refreshGoogle } from './google';
import { checkReminders, initReminders, openTask } from './views/reminders';
import { refreshPush } from './push';
import { checkDigest, loadDigest } from './views/digest';
import { renderAuth } from './views/auth';
import { captureInvite, showInvite } from './views/invite';
import { registerSW } from 'virtual:pwa-register';
import { toast } from './ui/toast';

initApp(); initSync(); initPopover(); initToast(); initDnd(); initSide(); initImport(); initReminders(); initCalendar(); initFocus(); initGoogle();
applyTheme();

// Write pending changes before the page is hidden or closed (mobile kills background tabs).
addEventListener('pagehide', () => { flushLocal(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) flushLocal(); });
// One session per browser: a sign-in or sign-out in another tab switches this tab too.
addEventListener('storage', e => { if (e.key === SESSION_KEY) location.reload(); });

async function boot() {
  if (!session) { captureInvite(); return renderAuth('signin'); }
  saveSession();
  await loadLocal();
  subscribeSync();
  $('#app').hidden = false;
  if (!location.hash) location.hash = '#/tasks/today'; else readHash();
  doSync();
  setTimeout(checkReminders, 1500);
  refreshPush();
  loadDigest();
  handleGoogleReturn(); refreshGoogle(true);
  showInvite(); // a pending invite link, after a reload or from before sign-in
  // Opened from a reminder notification: /?task=<id>
  const open = new URLSearchParams(location.search).get('task');
  if (open) { history.replaceState(null, '', location.pathname + location.hash); openTask(open); }
}
boot();
// Both no-op while signed out; registered once, so a later sign-in gets them too.
setInterval(checkDigest, 60000);
// The setting may have changed on another device.
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadDigest(); });

// A reminder notification was clicked while the app was already open.
navigator.serviceWorker?.addEventListener('message', e => {
  if (e.data?.type === 'open-task' && session) openTask(String(e.data.id));
  if (e.data?.type === 'open-habits' && session) location.hash = '#/habits';
  if (e.data?.type === 'open-today' && session) location.hash = '#/tasks/today';
});

// Service worker (production builds only). A new version waits until the user reloads.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const update = registerSW({
    onNeedRefresh: () => toast('A new version of xairos is ready', () => update(true), { label: 'Reload', sticky: true }),
  });
}
