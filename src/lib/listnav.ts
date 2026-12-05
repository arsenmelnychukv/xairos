/** Index after a navigation key in a list of `n` items, or null when the key does not move.
 * Lists stop at the ends; menus wrap (`wrap`). */
export function navIndex(key: string, i: number, n: number, wrap = false): number | null {
  if (n <= 0) return null;
  switch (key) {
    case 'ArrowDown': return i + 1 < n ? i + 1 : wrap ? 0 : n - 1;
    case 'ArrowUp': return i > 0 ? i - 1 : wrap ? n - 1 : 0;
    case 'Home': return 0;
    case 'End': return n - 1;
    default: return null;
  }
}
