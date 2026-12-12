import { describe, expect, it } from 'vitest';
import { deleteFolder, dropAt, flatten, folderOf, moveBy, moveToFolder, reconcile, toItems } from '../src/lib/sidebar-layout';
import { mergeEntity } from '../src/sync/fields';
import type { Folder, Layout, LayoutItem, List } from '../src/types';

const list = (id: string, o: Partial<List> = {}): List => ({ id, name: id, color: '0,0,0', ownerId: 'u1', members: {}, order: 1, ...o });
const folder = (id: string, lists: string[], name = id): Folder => ({ id, name, lists });
const ids = (items: LayoutItem[]) => items.map(it => ('lists' in it ? [it.id, ...it.lists] : [it.id]));
const copy = <T>(x: T): T => structuredClone(x);

describe('reconcile', () => {
  it('with no layout equals the order then name sort', () => {
    const lists = [list('x', { name: 'Zed', order: 2 }), list('y', { name: 'Alpha', order: 1 }), list('z', { name: 'Beta', order: 1 })];
    expect(flatten(reconcile(undefined, lists)).map(l => l.id)).toEqual(['y', 'z', 'x']);
    expect(flatten(reconcile([], lists)).map(l => l.id)).toEqual(['y', 'z', 'x']);
    expect(reconcile(undefined, lists).every(n => 'list' in n)).toBe(true);
  });

  it('puts lists missing from the layout last, by order then name', () => {
    const lists = [list('a', { order: 1 }), list('b'), list('c', { order: 0 })];
    expect(flatten(reconcile([{ id: 'b' }], lists)).map(l => l.id)).toEqual(['b', 'c', 'a']);
  });

  it('skips stale ids (not in the live lists) and keeps the folder', () => {
    const lists = [list('a'), list('b')];
    const tree = reconcile([{ id: 'gone' }, { id: 'b' }, folder('f', ['gone', 'a'])], lists);
    expect(flatten(tree).map(l => l.id)).toEqual(['b', 'a']);
    const f = tree.find(n => 'folder' in n);
    expect(f && 'folder' in f && f.lists.map(l => l.id)).toEqual(['a']);
    expect(toItems(tree)).toEqual([{ id: 'b' }, { id: 'f', name: 'f', lists: ['a'] }]);
  });

  it('keeps the first place of a repeated id', () => {
    const lists = [list('a'), list('b')];
    expect(flatten(reconcile([{ id: 'a' }, { id: 'b' }, { id: 'a' }], lists)).map(l => l.id)).toEqual(['a', 'b']);
    expect(flatten(reconcile([folder('f', ['a']), { id: 'a' }], lists)).map(l => l.id)).toEqual(['a', 'b']);
  });
});

describe('moves', () => {
  const top = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('moveBy swaps with the neighbour and is a no-op at either end', () => {
    expect(moveBy(top, 'a', -1)).toEqual(top);
    expect(moveBy(top, 'c', 1)).toEqual(top);
    expect(moveBy(top, 'b', 1)).toEqual([{ id: 'a' }, { id: 'c' }, { id: 'b' }]);
    expect(moveBy(top, 'b', -1)).toEqual([{ id: 'b' }, { id: 'a' }, { id: 'c' }]);
  });

  it('moveBy works inside a folder and moves a folder among top-level items', () => {
    const items: LayoutItem[] = [folder('f', ['x', 'y', 'z']), { id: 'a' }];
    expect(ids(moveBy(items, 'x', -1))).toEqual(ids(items));
    expect(ids(moveBy(items, 'z', 1))).toEqual(ids(items));
    expect(ids(moveBy(items, 'y', 1))).toEqual([['f', 'x', 'z', 'y'], ['a']]);
    expect(ids(moveBy(items, 'f', -1))).toEqual(ids(items));
    expect(ids(moveBy(items, 'f', 1))).toEqual([['a'], ['f', 'x', 'y', 'z']]);
  });

  it('never mutates its input', () => {
    const items: LayoutItem[] = [folder('f', ['x', 'y']), { id: 'a' }];
    const before = copy(items);
    moveBy(items, 'y', -1);
    moveToFolder(items, 'a', 'f');
    dropAt(items, 'a', 'x', false);
    deleteFolder(items, 'f');
    expect(items).toEqual(before);
  });

  it('moveToFolder puts a list at the end of a folder, out to the top (null), or between folders', () => {
    const items: LayoutItem[] = [{ id: 'a' }, { id: 'b' }, folder('F', ['c']), folder('G', ['d'])];
    expect(ids(moveToFolder(items, 'a', 'F'))).toEqual([['b'], ['F', 'c', 'a'], ['G', 'd']]);
    expect(ids(moveToFolder(items, 'c', null))).toEqual([['a'], ['b'], ['F'], ['G', 'd'], ['c']]);
    expect(ids(moveToFolder(items, 'd', 'F'))).toEqual([['a'], ['b'], ['F', 'c', 'd'], ['G']]);
    expect(folderOf(moveToFolder(items, 'd', 'F'), 'd')).toBe('F');
  });

  it('dropAt places a list before or after a target, within and across containers', () => {
    const items: LayoutItem[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, folder('F', ['d', 'e'])];
    expect(ids(dropAt(items, 'c', 'a', false))).toEqual([['c'], ['a'], ['b'], ['F', 'd', 'e']]);
    expect(ids(dropAt(items, 'a', 'c', true))).toEqual([['b'], ['c'], ['a'], ['F', 'd', 'e']]);
    expect(ids(dropAt(items, 'a', 'd', false))).toEqual([['b'], ['c'], ['F', 'a', 'd', 'e']]);
    expect(ids(dropAt(items, 'e', 'b', true))).toEqual([['a'], ['b'], ['e'], ['c'], ['F', 'd']]);
    expect(ids(dropAt(items, 'd', 'e', true))).toEqual([['a'], ['b'], ['c'], ['F', 'e', 'd']]);
  });

  it('dropAt on a list inside a folder lands the dragged folder next to that folder', () => {
    const items: LayoutItem[] = [{ id: 'a' }, folder('F', ['d', 'e']), folder('G', ['f'])];
    expect(ids(dropAt(items, 'G', 'e', false))).toEqual([['a'], ['G', 'f'], ['F', 'd', 'e']]);
    expect(ids(dropAt(items, 'G', 'e', true))).toEqual(ids(dropAt(items, 'G', 'F', true)));
    expect(ids(dropAt(items, 'G', 'e', true))).toEqual([['a'], ['F', 'd', 'e'], ['G', 'f']]);
    expect(ids(dropAt(items, 'G', 'a', false))).toEqual([['G', 'f'], ['a'], ['F', 'd', 'e']]);
  });

  it('dropAt moves a folder onto its own child as a no-op', () => {
    const items: LayoutItem[] = [{ id: 'a' }, folder('F', ['d', 'e'])];
    expect(ids(dropAt(items, 'F', 'd', false))).toEqual(ids(items));
  });

  it('deleteFolder puts its lists in its place, in order, and drops none', () => {
    const items: LayoutItem[] = [{ id: 'a' }, folder('F', ['d', 'e']), { id: 'b' }];
    const out = deleteFolder(items, 'F');
    expect(out).toEqual([{ id: 'a' }, { id: 'd' }, { id: 'e' }, { id: 'b' }]);
    const lists = [list('a'), list('b'), list('d'), list('e')];
    expect(flatten(reconcile(out, lists)).map(l => l.id)).toEqual(flatten(reconcile(items, lists)).map(l => l.id));
    expect(deleteFolder(items, 'nope')).toEqual(items);
  });

  it('folderOf finds the folder a list sits in, or null at the top level', () => {
    const items: LayoutItem[] = [{ id: 'a' }, folder('F', ['d'])];
    expect(folderOf(items, 'd')).toBe('F');
    expect(folderOf(items, 'a')).toBeNull();
    expect(folderOf(items, 'nope')).toBeNull();
  });
});

describe('layouts merge', () => {
  it('takes the newer whole items array, never a mix of both', () => {
    const a = { id: 'layout-u1', items: [{ id: 'L1' }, { id: 'L2' }], mtime: 2000, fm: { items: 2000 } } as Layout;
    const b = { id: 'layout-u1', items: [folder('F', ['L2']), { id: 'L1' }], mtime: 3000, fm: { items: 3000 } } as Layout;
    expect(mergeEntity('layouts', a, b).items).toEqual(b.items);
    expect(mergeEntity('layouts', b, a).items).toEqual(b.items);
    const older = { ...a, items: [{ id: 'L9' }], fm: { items: 1000 }, mtime: 1000 } as Layout;
    expect(mergeEntity('layouts', older, b).items).toEqual(b.items);
  });
});
