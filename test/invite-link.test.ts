/** Invite link tokens on the client (personal-wave-2#03): parsed from the hash, kept through sign-in and reload. */
import { describe, expect, it } from 'vitest';
import { INVITE_KEY, dropInvite, keepInvite, parseInviteHash, readInvite } from '../src/lib/invite-link';

/** A sessionStorage stand-in. One instance plays the tab: a reload keeps it. */
const tabStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const tok = 'Ab3'.repeat(11);

describe('invite links', () => {
  it('parses the token from #/invite/<token> only', () => {
    expect(parseInviteHash('#/invite/' + tok)).toBe(tok);
    expect(parseInviteHash('#invite/' + tok + '/')).toBe(tok);
    expect(parseInviteHash('#/invite/short')).toBeNull();
    expect(parseInviteHash('#/invite/' + tok + '?x=1')).toBeNull();
    expect(parseInviteHash('#/tasks/' + tok)).toBeNull();
    expect(parseInviteHash('')).toBeNull();
  });

  it('the token survives the auth screen and a reload, and goes once used', () => {
    const tab = tabStorage();
    keepInvite(tab, parseInviteHash('#/invite/' + tok)!);
    // Sign-in screen, then a reload: the same tab storage, read again.
    expect(readInvite(tab)).toBe(tok);
    expect(readInvite(tab)).toBe(tok);
    dropInvite(tab);
    expect(readInvite(tab)).toBeNull();
    expect(tab.getItem(INVITE_KEY)).toBeNull();
  });

  it('blocked storage never throws', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(() => keepInvite(blocked, tok)).not.toThrow();
    expect(readInvite(blocked)).toBeNull();
    expect(() => dropInvite(blocked)).not.toThrow();
  });
});
