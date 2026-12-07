/**
 * The matrix view state in the URL: `#/matrix/<list>/<quadrant>`. `<list>` is `all`,
 * `inbox` or a list id; `<quadrant>` is 1 to 4 (I to IV) and absent when none is
 * expanded. Pure: whether the list still exists is checked by the caller.
 */
export interface MatrixView {
  /** A list id, or null for all lists. */
  list: string | null;
  /** The expanded quadrant, 1 to 4, or null for all four. */
  quad: number | null;
}

/** Parse the hash parts after `matrix`. `inbox` is the user's Inbox id. */
export function parseMatrix(listPart: string | undefined, quadPart: string | undefined, inbox: string): MatrixView {
  let raw = '';
  try { raw = decodeURIComponent(listPart || ''); } catch { /* malformed escape: all lists */ }
  const list = !raw || raw === 'all' ? null : raw === 'inbox' ? inbox : raw;
  const quad = /^[1-4]$/.test(quadPart || '') ? +quadPart! : null;
  return { list, quad };
}

export function matrixHash(v: MatrixView, inbox: string): string {
  const list = v.list === null ? 'all' : v.list === inbox ? 'inbox' : encodeURIComponent(v.list);
  if (v.quad === null) return v.list === null ? '#/matrix' : '#/matrix/' + list;
  return `#/matrix/${list}/${v.quad}`;
}

/** The list filter: everything with no list chosen, else only that list. */
export const inMatrixList = (t: { listId: string }, list: string | null): boolean => !list || t.listId === list;
