/** Command palette matching. Pure: no DOM, store or views. */
export type Candidate = { id: string; kind: 'command' | 'view' | 'list' | 'search' | 'task' | 'habit'; label: string; keywords?: string[] };

/** 0 prefix, 1 word start, 2 substring, null no match. `q` is already lowercase. */
function score(q: string, text: string): number | null {
  const s = text.toLowerCase(), i = s.indexOf(q);
  if (i < 0) return null;
  if (i === 0) return 0;
  for (let j = i; j >= 0; j = s.indexOf(q, j + 1)) if (j === 0 || !/[\p{L}\p{N}]/u.test(s[j - 1]!)) return 1;
  return 2;
}

export function matchPalette(query: string, items: Candidate[]): Candidate[] {
  const q = query.trim().toLowerCase().replace(/^#/, '');
  if (!q) return items.filter(c => c.kind === 'command');
  const out: { c: Candidate; s: number; i: number }[] = [];
  items.forEach((c, i) => {
    let best: number | null = null;
    for (const t of [c.label, ...(c.keywords || [])]) { const s = score(q, t); if (s !== null && (best === null || s < best)) best = s; }
    if (best !== null) out.push({ c, s: best, i });
  });
  return out.sort((a, b) => a.s - b.s || a.i - b.i).map(x => x.c);
}
