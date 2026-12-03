/** Search keeps focus across re-renders (personal-wave-1#09): the selector that finds a control again. */
import { describe, expect, it } from 'vitest';
import { controlKey, pickFocus } from '../src/lib/util';

const el = (attrs: Record<string, string>, rowId?: string) => ({
  id: attrs.id || '',
  attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })) as unknown as NamedNodeMap,
  closest: (sel: string) => (sel === '.row[data-id]' && rowId ? ({ getAttribute: () => rowId } as unknown as Element) : null),
});

describe('controlKey', () => {
  it('uses the id first, quoted so any id is a valid selector', () => {
    expect(controlKey(el({ id: 's-in', 'aria-label': 'Search tasks' }))).toBe('[id="s-in"]');
    expect(controlKey(el({ id: '1a.b:c' }))).toBe('[id="1a.b:c"]');
  });
  it('finds chips, Add filter, Clear and save buttons by their data hook', () => {
    expect(controlKey(el({ type: 'button', class: 'fchip-x', 'data-x': 'due' }))).toBe('[data-x="due"]');
    expect(controlKey(el({ class: 'fchip-l', 'data-f': 'tags' }))).toBe('[data-f="tags"]');
    expect(controlKey(el({ class: 'fchip-add', 'data-add': '' }))).toBe('[data-add]');
    expect(controlKey(el({ 'data-clear': '' }))).toBe('[data-clear]');
    expect(controlKey(el({ 'data-sv': 'changes' }))).toBe('[data-sv="changes"]');
  });
  it('scopes a result row control to its task', () => {
    expect(controlKey(el({ class: 'cb', 'data-cb': '' }, 'ab12'))).toBe('.row[data-id="ab12"] [data-cb]');
  });
  it('quotes values and returns null with no hook', () => {
    expect(controlKey(el({ 'data-f': 'a"b' }))).toBe('[data-f="a\\"b"]');
    expect(controlKey(el({ 'data-f': 'a\nb' }))).toBe('[data-f="a\\a b"]');
    expect(controlKey(el({ class: 'x' }))).toBeNull();
  });
});

describe('pickFocus', () => {
  it('first open always focuses the box', () => {
    expect(pickFocus(false, null, false, true)).toBe('box');
    expect(pickFocus(false, '[data-add]', true, false)).toBe('box');
  });
  it('a re-render goes back to the same control while it exists', () => {
    expect(pickFocus(true, '[data-x="due"]', true, false)).toBe('back');
  });
  it('the box when the control is gone or had no hook', () => {
    expect(pickFocus(true, '[data-x="due"]', false, false)).toBe('box');
    expect(pickFocus(true, null, false, false)).toBe('box');
  });
  it('leaves focus on a live element outside the view; body or a removed element gets the box', () => {
    expect(pickFocus(true, null, false, true)).toBe('stay');
    expect(pickFocus(true, null, false, false)).toBe('box');
  });
});
