/** Command palette matching (personal-wave-1#05): pure module, no DOM. */
import { describe, expect, it } from 'vitest';
import { matchPalette, type Candidate } from '../src/lib/palette';

const cmd = (id: string, label: string, keywords?: string[]): Candidate => ({ id, kind: 'command', label, keywords });
const task = (id: string, label: string, keywords?: string[]): Candidate => ({ id, kind: 'task', label, keywords });
const ids = (xs: Candidate[]) => xs.map(x => x.id);

describe('matchPalette empty queries', () => {
  const items: Candidate[] = [
    task('t1', 'Buy milk'),
    cmd('c2', 'New task'),
    { id: 'v3', kind: 'view', label: 'Calendar' },
    cmd('c4', 'Start focus'),
    { id: 'l5', kind: 'list', label: 'Inbox' },
  ];

  it.each(['', '   ', '#', ' # '])('query %j returns only commands in input order', q => {
    expect(ids(matchPalette(q, items))).toEqual(['c2', 'c4']);
  });
});

describe('matchPalette ranking', () => {
  it('ranks prefix above word start above substring', () => {
    const items = [task('sub', 'Hatwork'), task('word', 'Start work'), task('pre', 'Work plan')];
    expect(ids(matchPalette('work', items))).toEqual(['pre', 'word', 'sub']);
  });

  it('keeps input order for ties', () => {
    const items = [task('a', 'Note A'), task('b', 'Note B'), task('c', 'Note C')];
    expect(ids(matchPalette('note', items))).toEqual(['a', 'b', 'c']);
  });

  it('matches case-insensitively', () => {
    const items = [task('a', 'Weekly REVIEW')];
    expect(ids(matchPalette('ReViEw', items))).toEqual(['a']);
    expect(ids(matchPalette('WEEKLY', items))).toEqual(['a']);
  });

  it('counts a keyword match when the label does not match', () => {
    const items = [task('a', 'Buy milk', ['errands']), task('b', 'Pay rent')];
    expect(ids(matchPalette('errand', items))).toEqual(['a']);
  });

  it('treats a leading # as a tag query that ranks like the bare word', () => {
    const items = [task('a', 'Plan', ['work']), task('b', 'Work plan'), task('c', 'Hatwork')];
    expect(ids(matchPalette('#work', items))).toEqual(ids(matchPalette('work', items)));
    expect(ids(matchPalette('#work', items))).toEqual(['a', 'b', 'c']);
  });

  it('returns an empty list when nothing matches', () => {
    const items = [cmd('c1', 'New task'), task('t2', 'Buy milk', ['errands'])];
    expect(matchPalette('zzzz', items)).toEqual([]);
  });
});
