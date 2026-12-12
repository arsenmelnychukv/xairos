/**
 * Invite link tokens on the client (#/invite/<token>). Pure, so tests run without a DOM.
 * The app keeps the token in sessionStorage: it survives the sign-in or sign-up screen and a
 * reload of the tab, and goes once the invite is accepted, declined or found invalid.
 */
export const INVITE_KEY = 'xairos.invite';

/** The token in an invite link's hash, or null. */
export function parseInviteHash(hash: string): string | null {
  return /^#\/?invite\/([A-Za-z0-9]{20,64})\/?$/.exec(hash)?.[1] ?? null;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const keepInvite = (st: Store, token: string) => { try { st.setItem(INVITE_KEY, token); } catch { /* private mode: the link still works this once */ } };
export const readInvite = (st: Store): string | null => { try { return st.getItem(INVITE_KEY); } catch { return null; } };
export const dropInvite = (st: Store) => { try { st.removeItem(INVITE_KEY); } catch { /* ignore */ } };
