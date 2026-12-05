import { describe, expect, it } from 'vitest';
import type { Source } from './list.ts';
import { rate } from './list.ts';
import { opponentsOf, progressPlan, type ProgressPoint } from './progress.ts';
import type { ScannedGame } from './scan.ts';

const game = (white: string, black: string, score: number): ScannedGame => ({
  white,
  black,
  score,
  forfeit: false,
  round: '',
  control: '',
  rules: 'standard',
});
const source = (id: string, games: ScannedGame[]): Source => ({
  id,
  per: null,
  control: null,
  games,
});

/** every point of the plan, fitted at once */
function progressOf(...args: Parameters<typeof progressPlan>): ProgressPoint[] {
  const plan = progressPlan(...args);
  return plan.ids.map((_, k) => plan.at(k));
}

describe('an engine’s rating after each collection', () => {
  const sources = [
    source('1', [game('x', 'anchor', 0.5), game('anchor', 'x', 0.5)]),
    // a collection without x: no point of its own
    source('2', [game('y', 'anchor', 1), game('anchor', 'y', 0)]),
    // x meets z, which no game links to the anchor until collection 4
    source('3', [game('x', 'y', 1), game('y', 'x', 0.5)]),
    source('4', [game('z', 'w', 1), game('w', 'z', 0.5)]),
  ];
  const filter = {
    collections: new Set(['1', '2', '3', '4']),
    control: null,
    forfeits: true,
  };
  const anchor = { name: 'anchor', rating: 3000 };

  it('adds a point at each collection the engine played in, on the anchor’s scale', () => {
    const points = progressOf(sources, filter, anchor, 'x');
    expect(points.map((p) => p.id)).toEqual(['1', '3']);
    expect(points[0]?.elo).toBeCloseTo(3000, 0);
    expect(points[1]?.games).toBe(4);
    // the last point is the list's own rating
    const final = rate(sources, filter, anchor).rows.find((r) => r.name === 'x');
    expect(points[1]?.elo).toBeCloseTo(final?.elo ?? 0, 6);
  });

  it('has no rating where the engine is outside the anchor’s pool', () => {
    const points = progressOf(sources, filter, anchor, 'z');
    expect(points.map((p) => [p.id, p.elo, p.games])).toEqual([['4', null, 2]]);
  });

  it('counts only the chosen collections, under joined names', () => {
    const names = new Map([['X', 'x']]);
    const renamed = [source('1', [game('X', 'anchor', 0.5), game('anchor', 'X', 0.5)])];
    const points = progressOf(renamed, { ...filter, names }, anchor, 'x');
    expect(points.map((p) => p.id)).toEqual(['1']);
    const alone = progressOf(sources, { ...filter, collections: new Set(['3']) }, anchor, 'x');
    // the anchor is not in that fit: no rating on its scale
    expect(alone.map((p) => [p.id, p.elo, p.games])).toEqual([['3', null, 2]]);
  });
});

describe('a long run of collections', () => {
  it('spreads its points evenly, the oldest and the newest among them', () => {
    const many = Array.from({ length: 40 }, (_, k) =>
      source(String(k), [game('x', 'anchor', 0.5), game('anchor', 'x', 0.5)]),
    );
    const filter = { collections: new Set(many.map((s) => s.id)), control: null, forfeits: true };
    const plan = progressPlan(many, filter, { name: 'anchor', rating: 3000 }, 'x', 5);
    expect(plan.ids).toEqual(['0', '10', '20', '29', '39']);
    expect(plan.at(4).games).toBe(80);
  });
});

describe('an engine’s opponents', () => {
  it('turns each record to the engine’s side', () => {
    const list = rate(
      [source('1', [game('a', 'b', 1), game('b', 'a', 0.5), game('c', 'a', 1), game('a', 'c', 0)])],
      { collections: new Set(['1']), control: null, forfeits: true },
      null,
    );
    const mine = opponentsOf(list.records, 'a');
    expect(mine.map((m) => m.a)).toEqual(['a', 'a']);
    const vsC = mine.find((m) => m.b === 'c');
    expect(vsC).toMatchObject({ wins: 0, losses: 2 });
    expect(vsC?.gap).toBeLessThan(0);
    expect(opponentsOf(list.records, 'nobody')).toEqual([]);
  });
});
