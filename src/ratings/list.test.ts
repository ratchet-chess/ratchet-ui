import { describe, expect, it } from 'vitest';
import { resolveControl, type TimeControl } from '../chess/clock.ts';
import {
  UNKNOWN_BOOK,
  bookLabel,
  booksOf,
  controlKey,
  controlLabel,
  controlsOf,
  named,
  ofRules,
  pairUp,
  rate,
  resolveNames,
  type Source,
} from './list.ts';
import type { ScannedGame } from './scan.ts';

const game = (
  white: string,
  black: string,
  score: number,
  round = '',
  extra: Partial<ScannedGame> = {},
): ScannedGame => ({
  white,
  black,
  score,
  forfeit: false,
  round,
  control: '',
  rules: 'standard',
  ...extra,
});

describe('pairUp', () => {
  it("pairs a tournament's games by their number, keeping a replayed game's later copy", () => {
    const src: Source = {
      id: 't-1',
      per: 2,
      control: '10+0.1',
      games: [
        game('a', 'b', 1, '1.1'),
        game('b', 'a', 0, '1.2'),
        game('c', 'd', 1, '2.4'),
        game('d', 'c', 1, '2.3'),
        game('a', 'b', 0, '1.1'),
      ],
    };
    const out = pairUp([src]);
    expect(out.map((g) => [g.round, g.score, g.pair])).toEqual([
      ['1.1', 0, 0],
      ['1.2', 0, 0],
      ['2.4', 1, 1],
      ['2.3', 1, 1],
    ]);
  });

  it('gives each game its own pair with one game per opening', () => {
    const out = pairUp([
      {
        id: 't',
        per: 1,
        control: null,
        games: [game('a', 'b', 1, '1.1'), game('b', 'a', 1, '1.2')],
      },
    ]);
    expect(new Set(out.map((g) => g.pair)).size).toBe(2);
  });

  it('pairs two adjacent games of a file with colors swapped, and numbers pairs across sources', () => {
    const file: Source = {
      id: 'f',
      per: null,
      control: null,
      games: [game('a', 'b', 1), game('b', 'a', 0), game('b', 'a', 1), game('c', 'a', 1)],
    };
    const out = pairUp([file, file]);
    expect(out.map((g) => g.pair)).toEqual([0, 0, 1, 2, 3, 3, 4, 5]);
  });

  it('treats Round "*.0" as no game number', () => {
    const out = pairUp([
      { id: 't1', per: 2, control: null, games: [game('a', 'b', 1, '1.1')] },
      { id: 't2', per: 2, control: null, games: [game('c', 'd', 1, '1.0')] },
    ]);
    expect(out[0]?.pair).toBe(0);
    expect(out[1]?.pair).toBe(1);
  });
});

/** a control that must read */
function control(text: string): TimeControl {
  const tc = resolveControl(text);
  if (!tc) throw new Error(`${text} does not read`);
  return tc;
}

describe('controls', () => {
  it('is one control whichever way it was written', () => {
    expect(controlKey(control('2m+1'))).toBe('120+1');
    expect(controlLabel('120+1')).toBe('2m+1');
    expect(controlLabel(controlKey(control('200k nodes')))).toBe('200k nodes');
    const sources: Source[] = [
      { id: 't', per: 2, control: '2m+1', games: [game('a', 'b', 1, '1.1')] },
      {
        id: 'f',
        per: null,
        control: null,
        games: [
          game('a', 'b', 1, '', { control: '120+1' }),
          game('a', 'b', 1, '', { control: '-' }),
        ],
      },
    ];
    expect([...controlsOf(sources)]).toEqual([
      ['120+1', 2],
      ['', 1],
    ]);
  });
});

describe('rate', () => {
  const sources: Source[] = [
    {
      id: 'f',
      per: null,
      control: null,
      games: [
        game('a', 'b', 1),
        game('b', 'a', 0.5),
        game('a', 'b', 0.5),
        game('b', 'a', 0, '', { forfeit: true }),
        game('b', 'c', 1),
        game('c', 'b', 0.5),
        game('b', 'c', 0.5),
        game('c', 'b', 0.5),
        game('x', 'y', 1),
        game('y', 'x', 0.5),
      ],
    },
  ];
  const all = { collections: new Set(['f']), control: null, forfeits: true };

  it('counts forfeits unless the filter leaves them out', () => {
    const counted = rate(sources, all, null);
    const left = rate(sources, { ...all, forfeits: false }, null);
    const b = (l: typeof counted) => l.rows.find((r) => r.name === 'b');
    expect(b(counted)?.losses).toBe(2);
    expect(b(counted)?.forfeits).toBe(1);
    expect(b(left)?.losses).toBe(1);
    expect(left.games).toBe(counted.games - 1);
  });

  it('leaves an engine’s games out of the fit', () => {
    const list = rate(sources, { ...all, leftOut: new Set(['c']) }, null);
    expect(list.rows.map((r) => r.name).toSorted()).toEqual(['a', 'b', 'x', 'y']);
    expect(list.rows.find((r) => r.name === 'b')?.games).toBe(4);
    expect(list.records.some((m) => m.a === 'c' || m.b === 'c')).toBe(false);
  });

  it('reads joined names as one engine, so its games pair and count together', () => {
    const split: Source[] = [
      {
        id: 'g',
        per: null,
        control: null,
        // a file whose second game names b another way: no pair until the names are joined
        games: [game('a', 'b', 1), game('B 1.0', 'a', 0.5), game('a', 'b', 0)],
      },
    ];
    const filter = { collections: new Set(['g']), control: null, forfeits: true };
    expect(rate(split, filter, null).rows).toHaveLength(3);
    const joined = rate(split, { ...filter, names: new Map([['B 1.0', 'b']]) }, null);
    expect(joined.rows.map((r) => r.name).toSorted()).toEqual(['a', 'b']);
    expect(joined.rows.find((r) => r.name === 'b')?.games).toBe(3);
    // the first two games now pair, colors swapped
    expect(pairUp(named(split, new Map([['B 1.0', 'b']])))[1]?.pair).toBe(0);
  });

  it('follows joined names to the last, and drops a join that comes back to itself', () => {
    const names = resolveNames([
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'x', to: 'y' },
      { from: 'y', to: 'x' },
    ]);
    expect([...names]).toEqual([
      ['a', 'c'],
      ['b', 'c'],
    ]);
  });

  it("lists the anchor's pool first, ranked, with LOS only within a pool", () => {
    const list = rate(sources, all, { name: 'x', rating: 2000 });
    expect(list.anchored).toBe(true);
    expect(list.pools).toBe(2);
    expect(list.rows.map((r) => [r.name, r.pool])).toEqual([
      ['x', 0],
      ['y', 0],
      ['a', 1],
      ['b', 1],
      ['c', 1],
    ]);
    expect(list.rows[0]?.elo).toBe(2000);
    expect(list.rows[1]?.los).toBeNull();
    expect(list.rows[4]?.los).toBeNull();
    // x and y met in one pair, which shows no spread: the model's interval
    expect(list.rows[0]?.model).toBe(true);
    expect(list.rows[2]?.los).not.toBeNull();
  });

  it('lists each two engines that met once, the higher rated first, most games first', () => {
    const list = rate(sources, all, null);
    expect(list.records.map((m) => [m.a, m.b, m.games])).toEqual([
      ['a', 'b', 4],
      ['b', 'c', 4],
      ['x', 'y', 2],
    ]);
    expect(list.records[0]?.wins).toBe(2);
    // a and b met over two pairs, so the model's interval stands, read from the whole fit
    expect(list.records[0]?.error).toBeGreaterThan(0);
    expect(list.records[0]?.los).toBeGreaterThan(0.5);
    expect(list.records[0]?.mark).toBe('');
    expect(list.records[0]?.losses).toBe(0);
  });

  it('omits an engine that played only itself', () => {
    const selfOnly: Source[] = [
      {
        id: 's',
        per: null,
        control: null,
        games: [game('ratchet', 'ratchet', 1), game('ratchet', 'ratchet', 0)],
      },
    ];
    const list = rate(
      selfOnly,
      { collections: new Set(['s']), control: null, forfeits: true },
      null,
    );
    expect(list.rows).toEqual([]);
    expect(list.games).toBe(0);
  });

  it('tracks opening books across collections and filters by book', () => {
    const multi: Source[] = [
      {
        id: 't-1',
        per: 2,
        control: '10+0.1',
        book: '8moves_v3',
        games: [game('a', 'b', 1, '1.1'), game('b', 'a', 0.5, '1.2')],
      },
      {
        id: 't-2',
        per: 2,
        control: '10+0.1',
        book: '',
        games: [game('b', 'c', 1, '1.1'), game('c', 'b', 0.5, '1.2')],
      },
      {
        id: 'f-1',
        per: null,
        control: null,
        book: null,
        games: [game('a', 'c', 0.5), game('c', 'a', 0.5)],
      },
    ];
    expect(bookLabel('')).toBe('Standard');
    expect(bookLabel('', 'chess960')).toBe('Chess960 starts');
    expect(bookLabel(UNKNOWN_BOOK)).toBe('Unknown book');
    expect(bookLabel('8moves_v3')).toBe('8moves_v3');
    expect([...booksOf(multi)]).toEqual([
      ['8moves_v3', 2],
      ['', 2],
      [UNKNOWN_BOOK, 2],
    ]);

    const only8 = rate(
      multi,
      {
        collections: new Set(['t-1', 't-2', 'f-1']),
        control: null,
        book: '8moves_v3',
        forfeits: true,
      },
      null,
    );
    expect(only8.games).toBe(2);
    expect(only8.rows.map((r) => r.name).toSorted()).toEqual(['a', 'b']);
  });

  it('marks active members of an anchor set and preserves their mean reference Elo', () => {
    const list = rate(sources, all, [
      { name: 'a', rating: 2600 },
      { name: 'c', rating: 2400 },
    ]);
    expect(list.anchored).toBe(true);
    const anchoredRows = list.rows.filter((r) => r.anchor);
    expect(anchoredRows.map((r) => r.name).toSorted()).toEqual(['a', 'c']);
    const mean = anchoredRows.reduce((s, r) => s + r.elo, 0) / anchoredRows.length;
    expect(mean).toBeCloseTo(2500, 6);
  });
});

describe('ofRules', () => {
  const src = (id: string, games: ScannedGame[]): Source => ({
    id,
    games,
    per: null,
    control: null,
  });
  const c960 = { rules: 'chess960' as const };

  it("keeps each source's games under one rules, and leaves out a source with none", () => {
    const mixed = src('mixed', [game('a', 'b', 1), game('a', 'b', 0, '', c960)]);
    const chess = src('chess', [game('a', 'b', 1)]);
    const frc = src('frc', [game('a', 'b', 1, '', c960)]);
    const empty = src('empty', []);
    const all = [mixed, chess, frc, empty];
    const standard = ofRules(all, 'standard');
    expect(standard.map((s) => [s.id, s.games.length])).toEqual([
      ['mixed', 1],
      ['chess', 1],
      ['empty', 0],
    ]);
    // a source wholly under the rules is passed as it is
    expect(standard[1]).toBe(chess);
    expect(ofRules(all, 'chess960').map((s) => [s.id, s.games.length])).toEqual([
      ['mixed', 1],
      ['frc', 1],
    ]);
  });
});
