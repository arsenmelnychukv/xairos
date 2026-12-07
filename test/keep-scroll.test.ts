/** Views keep their scroll across a re-render (matrix-fixes#02): keepScroll puts scroll back for the same view only. */
import { describe, expect, it } from 'vitest';
import { keepScroll } from '../src/lib/util';

/** A scroll container as the DOM gives it: it starts at 0 each time a view is rebuilt. */
const box = (className: string, pri?: string) => {
  const attrs: Record<string, string> = {};
  return {
    className, scrollTop: 0, scrollLeft: 0,
    getAttribute: (n: string) => attrs[n] ?? null,
    setAttribute: (n: string, v: string) => { attrs[n] = v; },
    closest: (sel: string) => (sel === '[data-pri]' && pri ? { getAttribute: (n: string) => (n === 'data-pri' ? pri : null) } : null),
  };
};
type Box = ReturnType<typeof box>;

/** A root whose `draw` swaps its containers for new ones, as `innerHTML` does. */
const rootOf = (make: () => Box[]) => {
  let els = make();
  return { root: { querySelectorAll: () => els as unknown as Iterable<never> }, rebuild: () => { els = make(); }, get els() { return els; } };
};
const matrix = () => [box('content'), box('list', '5'), box('list', '3'), box('list', '0')];

describe('keepScroll', () => {
  it('puts both axes back on the same view, matching quadrants by priority', () => {
    const r = rootOf(matrix);
    keepScroll(r.root, 'matrix', () => r.rebuild());
    r.els[0]!.scrollTop = 10; r.els[1]!.scrollTop = 300; r.els[3]!.scrollTop = 40; r.els[3]!.scrollLeft = 7;
    keepScroll(r.root, 'matrix', () => r.rebuild());
    expect(r.els.map(e => e.scrollTop)).toEqual([10, 300, 0, 40]);
    expect(r.els[3]!.scrollLeft).toBe(7);
  });
  it('keeps the position over repeated re-renders', () => {
    const r = rootOf(matrix);
    keepScroll(r.root, 'matrix', () => r.rebuild());
    r.els[1]!.scrollTop = 90;
    for (let i = 0; i < 3; i++) keepScroll(r.root, 'matrix', () => r.rebuild());
    expect(r.els[1]!.scrollTop).toBe(90);
  });
  it('starts at the top when the view changes, then keeps the new one', () => {
    const r = rootOf(matrix);
    keepScroll(r.root, 'tasks:inbox:l', () => r.rebuild());
    r.els[0]!.scrollTop = 200;
    keepScroll(r.root, 'tasks:today:l', () => r.rebuild());
    expect(r.els[0]!.scrollTop).toBe(0);
    r.els[0]!.scrollTop = 50;
    keepScroll(r.root, 'tasks:today:l', () => r.rebuild());
    expect(r.els[0]!.scrollTop).toBe(50);
  });
  it('does not restore over markup that another view drew in between', () => {
    const r = rootOf(matrix);
    keepScroll(r.root, 'matrix', () => r.rebuild());
    r.els[0]!.scrollTop = 120;
    r.rebuild(); // calendar, say: new containers without the marker
    r.els[0]!.scrollTop = 5;
    keepScroll(r.root, 'matrix', () => r.rebuild());
    expect(r.els[0]!.scrollTop).toBe(0);
  });
  it('skips a container that is gone and one that is new', () => {
    let wide = true;
    const r = rootOf(() => (wide ? [box('content'), box('kanban')] : [box('content')]));
    keepScroll(r.root, 'v', () => r.rebuild());
    r.els[0]!.scrollTop = 30; r.els[1]!.scrollLeft = 80;
    wide = false;
    expect(() => keepScroll(r.root, 'v', () => r.rebuild())).not.toThrow();
    expect(r.els[0]!.scrollTop).toBe(30);
    wide = true;
    keepScroll(r.root, 'v', () => r.rebuild());
    expect(r.els[1]!.scrollLeft).toBe(0);
  });
  it('keeps two containers of one kind apart, in order', () => {
    const r = rootOf(() => [box('content'), box('hm-scroll'), box('hm-scroll')]);
    keepScroll(r.root, 'habit', () => r.rebuild());
    r.els[1]!.scrollLeft = 11; r.els[2]!.scrollLeft = 22;
    keepScroll(r.root, 'habit', () => r.rebuild());
    expect([r.els[1]!.scrollLeft, r.els[2]!.scrollLeft]).toEqual([11, 22]);
  });
  it('does nothing when the view has no scroll container', () => {
    const r = rootOf(() => []);
    expect(() => keepScroll(r.root, 'v', () => r.rebuild())).not.toThrow();
  });
});
