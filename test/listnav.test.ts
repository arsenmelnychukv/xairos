/** Keyboard index logic for task lists and menus (personal-wave-2#14a, #14b): pure module, no DOM. */
import { describe, expect, it } from 'vitest';
import { navIndex } from '../src/lib/listnav';

describe('navIndex in a list (stops at the ends)', () => {
  it('moves down and up', () => {
    expect(navIndex('ArrowDown', 0, 3)).toBe(1);
    expect(navIndex('ArrowUp', 2, 3)).toBe(1);
  });
  it('stops at the first and last item', () => {
    expect(navIndex('ArrowDown', 2, 3)).toBe(2);
    expect(navIndex('ArrowUp', 0, 3)).toBe(0);
  });
  it('jumps with Home and End', () => {
    expect(navIndex('Home', 2, 3)).toBe(0);
    expect(navIndex('End', 0, 3)).toBe(2);
  });
  it('ignores other keys and empty lists', () => {
    expect(navIndex('Enter', 1, 3)).toBeNull();
    expect(navIndex('ArrowDown', 0, 0)).toBeNull();
  });
});

describe('navIndex in a menu (wraps)', () => {
  it('wraps past the ends', () => {
    expect(navIndex('ArrowDown', 2, 3, true)).toBe(0);
    expect(navIndex('ArrowUp', 0, 3, true)).toBe(2);
  });
  it('still moves normally inside', () => {
    expect(navIndex('ArrowDown', 0, 3, true)).toBe(1);
  });
});
