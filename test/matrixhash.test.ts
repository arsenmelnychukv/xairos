/** Matrix hash and list filter (matrix-fixes#01): pure module, no DOM. */
import { describe, expect, it } from 'vitest';
import { inMatrixList, matrixHash, parseMatrix } from '../src/lib/matrixhash';

const INBOX = 'inbox-u1';

describe('parseMatrix', () => {
  it('reads all lists with no parts or `all`', () => {
    expect(parseMatrix(undefined, undefined, INBOX)).toEqual({ list: null, quad: null });
    expect(parseMatrix('', undefined, INBOX)).toEqual({ list: null, quad: null });
    expect(parseMatrix('all', '2', INBOX)).toEqual({ list: null, quad: 2 });
  });
  it('maps `inbox` to the Inbox id and decodes a list id', () => {
    expect(parseMatrix('inbox', undefined, INBOX)).toEqual({ list: INBOX, quad: null });
    expect(parseMatrix('a%2Fb', '4', INBOX)).toEqual({ list: 'a/b', quad: 4 });
  });
  it('ignores a bad quadrant and a malformed escape', () => {
    for (const q of ['0', '5', 'x', '12', '']) expect(parseMatrix('w', q, INBOX).quad).toBeNull();
    expect(parseMatrix('%E0%A4%A', '1', INBOX)).toEqual({ list: null, quad: 1 });
  });
});

describe('matrixHash', () => {
  it('builds the shortest hash', () => {
    expect(matrixHash({ list: null, quad: null }, INBOX)).toBe('#/matrix');
    expect(matrixHash({ list: 'w1', quad: null }, INBOX)).toBe('#/matrix/w1');
    expect(matrixHash({ list: null, quad: 3 }, INBOX)).toBe('#/matrix/all/3');
    expect(matrixHash({ list: INBOX, quad: 1 }, INBOX)).toBe('#/matrix/inbox/1');
  });
  it('round-trips', () => {
    for (const v of [{ list: null, quad: null }, { list: 'a/b', quad: 2 }, { list: INBOX, quad: null }, { list: null, quad: 4 }]) {
      const [, , l, q] = matrixHash(v, INBOX).split('/');
      expect(parseMatrix(l, q, INBOX)).toEqual(v);
    }
  });
});

describe('inMatrixList', () => {
  it('keeps all with no list, else only that list', () => {
    expect(inMatrixList({ listId: 'a' }, null)).toBe(true);
    expect(inMatrixList({ listId: 'a' }, 'a')).toBe(true);
    expect(inMatrixList({ listId: 'b' }, 'a')).toBe(false);
    expect(inMatrixList({ listId: INBOX }, INBOX)).toBe(true);
  });
});
