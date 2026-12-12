/**
 * The side panel's list order and folders, as pure functions: no DOM, no
 * store. A layout is `LayoutItem[]` (a list id, or a folder with its list
 * ids). `reconcile` turns it plus the live lists into a tree to draw; every
 * move takes the layout and returns a new one, never touching its input.
 */
import type { Folder, LayoutItem, List } from '../types';

export type SideNode = { list: List } | { folder: Folder; lists: List[] };

const isFolder = (it: LayoutItem | undefined): it is Folder => !!it && 'lists' in it;

/**
 * `lists` are the user's own non-removed, non-inbox lists. Placed lists come
 * first in layout order; stale ids and repeats are skipped (the first place
 * wins); the rest go last by `order`, then name.
 */
export function reconcile(items: LayoutItem[] | undefined, lists: List[]): SideNode[] {
  const byId = new Map(lists.map(l => [l.id, l]));
  const seen = new Set<string>();
  const take = (id: string) => {
    const l = byId.get(id);
    if (!l || seen.has(id)) return undefined;
    seen.add(id);
    return l;
  };
  const out: SideNode[] = [];
  for (const it of items || []) {
    if (isFolder(it)) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      out.push({ folder: it, lists: it.lists.map(take).filter((l): l is List => !!l) });
    } else {
      const l = take(it.id);
      if (l) out.push({ list: l });
    }
  }
  const rest = lists.filter(l => !seen.has(l.id))
    .sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name));
  for (const list of rest) out.push({ list });
  return out;
}

export const flatten = (tree: SideNode[]): List[] => tree.flatMap(n => ('list' in n ? [n.list] : n.lists));

/** The write form of a tree: ids only, stale ids gone. */
export const toItems = (tree: SideNode[]): LayoutItem[] =>
  tree.map(n => ('list' in n ? { id: n.list.id } : { id: n.folder.id, name: n.folder.name, lists: n.lists.map(l => l.id) }));

const clone = (items: LayoutItem[]): LayoutItem[] => items.map(it => (isFolder(it) ? { ...it, lists: [...it.lists] } : { ...it }));

type Loc = { folder?: Folder; i: number };
/** Where an id sits: a top-level index, or an index inside a folder. */
function find(items: LayoutItem[], id: string): Loc | null {
  const i = items.findIndex(it => it.id === id);
  if (i >= 0) return { i };
  for (const f of items) {
    if (!isFolder(f)) continue;
    const j = f.lists.indexOf(id);
    if (j >= 0) return { folder: f, i: j };
  }
  return null;
}

/** Swap a list or folder with its neighbour inside its own container. A no-op at either end. */
export function moveBy(items: LayoutItem[], id: string, delta: -1 | 1): LayoutItem[] {
  const out = clone(items);
  const loc = find(out, id);
  if (!loc) return out;
  const arr: unknown[] = loc.folder ? loc.folder.lists : out;
  const j = loc.i + delta;
  if (j < 0 || j >= arr.length) return out;
  [arr[loc.i], arr[j]] = [arr[j]!, arr[loc.i]!];
  return out;
}

/** Put a list at the end of a folder, or (null) at the top level, last. */
export function moveToFolder(items: LayoutItem[], listId: string, folderId: string | null): LayoutItem[] {
  const out = clone(items);
  const target = folderId === null ? null : out.find((it): it is Folder => isFolder(it) && it.id === folderId);
  if (target === undefined) return out;
  const src = find(out, listId);
  if (src) { if (src.folder) src.folder.lists.splice(src.i, 1); else out.splice(src.i, 1); }
  if (target) target.lists.push(listId); else out.push({ id: listId });
  return out;
}

/**
 * Place a list or folder before or after `targetId`, in the target's
 * container. A folder only lands among top-level items, so a target inside a
 * folder stands for that folder.
 */
export function dropAt(items: LayoutItem[], id: string, targetId: string, after: boolean): LayoutItem[] {
  const out = clone(items);
  const src = find(out, id), tgt = find(out, targetId);
  if (!src || !tgt) return out;
  const moved = src.folder ? undefined : out[src.i]!;
  if (isFolder(moved) && tgt.folder) targetId = tgt.folder.id;
  if (targetId === id) return out;
  if (src.folder) src.folder.lists.splice(src.i, 1); else out.splice(src.i, 1);
  const at = find(out, targetId)!;
  const k = at.i + (after ? 1 : 0);
  if (at.folder) at.folder.lists.splice(k, 0, id);
  else out.splice(k, 0, moved || { id });
  return out;
}

/** Remove a folder; its lists take its place, in order. */
export function deleteFolder(items: LayoutItem[], folderId: string): LayoutItem[] {
  const out = clone(items);
  const i = out.findIndex(it => it.id === folderId && isFolder(it));
  if (i >= 0) out.splice(i, 1, ...(out[i] as Folder).lists.map(id => ({ id })));
  return out;
}

/** The folder a list sits in, or null at the top level. */
export function folderOf(items: LayoutItem[], listId: string): string | null {
  for (const it of items) if (isFolder(it) && it.lists.includes(listId)) return it.id;
  return null;
}
