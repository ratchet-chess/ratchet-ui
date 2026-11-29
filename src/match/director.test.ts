import { describe, expect, it } from 'vitest';
import {
  bracket,
  bracketOrder,
  directorOf,
  knockoutGamesLeft,
  multiElimGamesLeft,
  multiElimRound,
  multiElimTable,
  placementGamesLeft,
  placementStatus,
  swissRound,
  TIEBREAK_PAIRS,
  type MultiElimRow,
  type MultiElimSummary,
  type Next,
  type PlacementCandidate,
  type PlacementRung,
} from './director.ts';
import { BYE, type Format } from './format.ts';
import type { GameRecord, PairRecord, Result } from './summary.ts';

/** a pair's two games, `a` White first */
const gamesOf = (p: PairRecord, first: Result, second: Result): GameRecord[] => [
  { pair: p.pair, game: 0, white: p.a, black: p.b, result: first, reason: '', plies: 60 },
  { pair: p.pair, game: 1, white: p.b, black: p.a, result: second, reason: '', plies: 60 },
];

/** a deterministic stream of results */
function results(seed: number): () => Result {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    const r = x % 3;
    return r === 0 ? '1-0' : r === 1 ? '0-1' : '1/2-1/2';
  };
}

/** plays a format to its end, each pair finished before the next is asked for */
function playOut(format: Format, n: number, result: (p: PairRecord) => [Result, Result]) {
  const director = directorOf(format, n);
  const pairs: PairRecord[] = [];
  const games: GameRecord[] = [];
  for (let guard = 0; guard < 10_000; guard++) {
    const next: Next = director.next(pairs, games);
    if (next === 'done') return { pairs, games };
    if (next === 'wait') throw new Error('a director waited with nothing in play');
    const p: PairRecord = { pair: pairs.length, ...next, opening: '' };
    pairs.push(p);
    if (p.b !== BYE) games.push(...gamesOf(p, ...result(p)));
  }
  throw new Error('the format never ended');
}

const met = (p: PairRecord) => (p.a < p.b ? `${p.a}-${p.b}` : `${p.b}-${p.a}`);

describe('a fixed schedule', () => {
  it('issues its pairs in order, then is done', () => {
    const { pairs } = playOut({ kind: 'match', pairs: 3, sprt: null }, 2, () => ['1-0', '1-0']);
    expect(pairs.map((p) => [p.a, p.b, p.round])).toEqual([
      [0, 1, 0],
      [0, 1, 1],
      [0, 1, 2],
    ]);
  });
});

describe('Swiss', () => {
  it('pairs the first round top half against bottom half, by seed', () => {
    expect(swissRound(6, [], []).map((m) => [m.a, m.b])).toEqual([
      [0, 3],
      [1, 4],
      [2, 5],
    ]);
  });

  it('gives an odd field’s bye to the lowest ranked engine', () => {
    expect(swissRound(5, [], []).map((m) => [m.a, m.b])).toEqual([
      [0, 2],
      [1, 3],
      [4, BYE],
    ]);
  });

  it('rematches only in a round where every pairing needs one', () => {
    /** whether `left` can be paired with no two that have met */
    const fresh = (left: number[], seen: Set<string>): boolean => {
      const [p, ...rest] = left;
      if (p === undefined) return true;
      return rest.some(
        (q) =>
          !seen.has(p < q ? `${p}-${q}` : `${q}-${p}`) &&
          fresh(
            rest.filter((x) => x !== q),
            seen,
          ),
      );
    };
    /** each round with a rematch, and whether a fresh pairing existed for it */
    const forced: boolean[] = [];
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const next = results(seed);
      const { pairs } = playOut({ kind: 'swiss', rounds: 7 }, 8, () => [next(), next()]);
      expect(pairs.length).toBe(28);
      for (let r = 0; r < 7; r++) {
        const before = new Set(pairs.filter((p) => p.round < r).map(met));
        const round = pairs.filter((p) => p.round === r);
        if (round.some((p) => before.has(met(p))))
          forced.push(!fresh([0, 1, 2, 3, 4, 5, 6, 7], before));
      }
    }
    // these seeds reach a rematch, so the check runs
    expect(forced.length).toBeGreaterThan(0);
    expect(forced.every(Boolean)).toBe(true);
  });

  it('gives each engine of an odd field one bye before any has two', () => {
    const next = results(9);
    const { pairs } = playOut({ kind: 'swiss', rounds: 5 }, 5, () => [next(), next()]);
    const byes = pairs.filter((p) => p.b === BYE).map((p) => p.a);
    expect(byes.toSorted((x, y) => x - y)).toEqual([0, 1, 2, 3, 4]);
  });

  it('pairs a round from the rounds before it, so engines on equal points meet', () => {
    const r0 = swissRound(4, [], []).map((m, i) => ({ pair: i, ...m, opening: '' }));
    // 0 and 1 win their pairs
    const games = r0.flatMap((p) => gamesOf(p, '1-0', '0-1'));
    expect(swissRound(4, r0, games).map((m) => [m.a, m.b, m.round])).toEqual([
      [0, 1, 1],
      [2, 3, 1],
    ]);
  });

  it('waits for a round to finish before pairing the next', () => {
    const director = directorOf({ kind: 'swiss', rounds: 2 }, 4);
    const pairs: PairRecord[] = [];
    for (const m of swissRound(4, [], [])) pairs.push({ pair: pairs.length, ...m, opening: '' });
    const [first] = pairs;
    if (!first) throw new Error('no pair');
    expect(director.next(pairs, gamesOf(first, '1-0', '1-0'))).toBe('wait');
  });
});

describe('a resumed tournament', () => {
  it('gets the rest of a Swiss round it had partly issued, as first paired', () => {
    const director = directorOf({ kind: 'swiss', rounds: 3 }, 6);
    const next = results(4);
    const pairs: PairRecord[] = [];
    const games: GameRecord[] = [];
    // round 1 played out, then round 2 issued as far as its first pair, which finished
    for (const m of swissRound(6, [], [])) {
      const p = { pair: pairs.length, ...m, opening: '' };
      pairs.push(p);
      games.push(...gamesOf(p, next(), next()));
    }
    const second = swissRound(6, pairs, games);
    const [first] = second;
    if (!first) throw new Error('no pair');
    const p = { pair: pairs.length, ...first, opening: '' };
    pairs.push(p);
    games.push(...gamesOf(p, '1-0', '1-0'));
    expect(director.next(pairs, games)).toEqual(second[1]);
  });

  it('plays a knockout tiebreak on from where it stopped', () => {
    const director = directorOf({ kind: 'knockout', pairs: 1 }, 2);
    const pairs: PairRecord[] = [];
    const games: GameRecord[] = [];
    for (let i = 0; i < 4; i++) {
      const p: PairRecord = { pair: i, a: 0, b: 1, round: 0, opening: '' };
      pairs.push(p);
      games.push(...gamesOf(p, '1-0', '1-0'));
    }
    expect(director.next(pairs, games)).toEqual({ a: 0, b: 1, round: 0 });
    const t = bracket(2, 1, pairs, games)[0]?.[0];
    expect(t).toMatchObject({ done: 4, winner: null });
  });
});

describe('knockout', () => {
  it('counts the fewest games still to play: a tied match one pair more, a pair in play less', () => {
    // 4 engines, 1 pair a match: 3 matches, 6 games at the fewest
    expect(knockoutGamesLeft(4, 1, [], [])).toBe(6);
    const p0: PairRecord = { pair: 0, a: 0, b: 3, round: 0, opening: '' };
    const p1: PairRecord = { pair: 1, a: 1, b: 2, round: 0, opening: '' };
    const pairs = [p0, p1];
    // 0 beats 3; 1 and 2 split their pair, so play one more; the final waits
    const games = [...gamesOf(p0, '1-0', '0-1'), ...gamesOf(p1, '1-0', '1-0')];
    expect(knockoutGamesLeft(4, 1, pairs, games)).toBe(2 + 2);
    // one game of the tiebreak pair in play
    const p2: PairRecord = { pair: 2, a: 1, b: 2, round: 0, opening: '' };
    expect(
      knockoutGamesLeft(4, 1, [...pairs, p2], [...games, ...gamesOf(p2, '1-0', '1-0').slice(0, 1)]),
    ).toBe(1 + 2);
  });

  it('seeds a bracket so the top two meet only in the final', () => {
    expect(bracketOrder(8)).toEqual([0, 7, 3, 4, 1, 6, 2, 5]);
  });

  it('gives the top seeds the byes of a field short of a power of two', () => {
    const first = bracket(5, 1, [], [])[0] ?? [];
    expect(first.map((t) => [t.a, t.b, t.by])).toEqual([
      [0, null, 'bye'],
      [3, 4, null],
      [1, null, 'bye'],
      [2, null, 'bye'],
    ]);
    expect(directorOf({ kind: 'knockout', pairs: 1 }, 5).next([], [])).toEqual({
      a: 3,
      b: 4,
      round: 0,
    });
  });

  it('plays a tied match on, one pair at a time, then sends the higher seed through', () => {
    const { pairs } = playOut({ kind: 'knockout', pairs: 2 }, 2, () => ['1-0', '1-0']);
    expect(pairs.length).toBe(TIEBREAK_PAIRS);
    const final = bracket(
      2,
      2,
      pairs,
      pairs.flatMap((p) => gamesOf(p, '1-0', '1-0')),
    );
    expect(final[0]?.[0]).toMatchObject({ winner: 0, by: 'seed', done: TIEBREAK_PAIRS });
  });

  it('plays a field down to one winner', () => {
    const next = results(3);
    const { pairs, games } = playOut({ kind: 'knockout', pairs: 1 }, 6, () => [next(), next()]);
    const rounds = bracket(6, 1, pairs, games);
    expect(rounds.length).toBe(3);
    expect(rounds.at(-1)?.[0]?.winner).not.toBeNull();
    // each engine but the winner goes out once
    const out = rounds.flat().filter((t) => t.by !== 'bye').length;
    expect(out).toBe(5);
  });

  it('issues a match’s planned pairs at once, but a tiebreak pair only after the last', () => {
    const director = directorOf({ kind: 'knockout', pairs: 2 }, 2);
    const p0: PairRecord = { pair: 0, a: 0, b: 1, round: 0, opening: '' };
    expect(director.next([p0], [])).toEqual({ a: 0, b: 1, round: 0 });
    const p1: PairRecord = { ...p0, pair: 1 };
    // both pairs drawn, the second still playing
    const games = gamesOf(p0, '1/2-1/2', '1/2-1/2');
    expect(director.next([p0, p1], games)).toBe('wait');
  });
});

describe('a fixed schedule of one game per opening', () => {
  it('alternates a match’s colors, and a Swiss still pairs as with pairs', () => {
    const match = directorOf({ kind: 'match', pairs: 3, sprt: null }, 2, false);
    const issued: PairRecord[] = [];
    for (let next = match.next(issued, []); next !== 'done'; next = match.next(issued, [])) {
      if (next === 'wait') throw new Error('a fixed schedule waited');
      issued.push({ pair: issued.length, ...next, opening: '' });
    }
    expect(issued.map((p) => [p.a, p.b])).toEqual([
      [0, 1],
      [1, 0],
      [0, 1],
    ]);
    const first: PairRecord = { pair: 0, a: 0, b: 1, round: 0, opening: '' };
    const swiss = directorOf({ kind: 'swiss', rounds: 2 }, 2, false);
    // one game of the round's pair is not the pair finished
    expect(swiss.next([first], gamesOf(first, '1-0', '1-0').slice(0, 1))).toBe('wait');
  });
});

describe('placement', () => {
  const rungElos = [1200, 1500, 1800, 2100, 2400, 2700, 3000, 3300];
  const baseFormat = (
    overrides: Partial<Extract<Format, { kind: 'placement' }>> = {},
  ): Extract<Format, { kind: 'placement' }> => ({
    kind: 'placement',
    candidates: 1,
    rungElos,
    hints: [null],
    probePairs: 2,
    settlePairs: 4,
    settleOpponents: 4,
    ...overrides,
  });

  it('bisects rungs until an in-band split, then settles on nearest 4 without replaying probe pairs', () => {
    // candidate true strength ~2700: beats <=2400, draws 2700, loses >=3000
    const format = baseFormat();
    const { pairs, games } = playOut(format, 1 + rungElos.length, (p) => {
      const oppElo = rungElos[p.b - 1] ?? 0;
      if (oppElo < 2700) return ['1-0', '0-1']; // candidate wins both
      if (oppElo > 2700) return ['0-1', '1-0']; // candidate loses both
      return ['1/2-1/2', '1/2-1/2'];
    });
    const [status]: PlacementCandidate[] = placementStatus(
      format,
      1 + rungElos.length,
      pairs,
      games,
    );
    expect(status?.phase).toBe('done');
    // Step 0 probes mid=3 (2100) -> 4/4 -> lo=4; step 1 probes mid=5 (2700) -> 2/4 -> stops Phase 1!
    expect(status?.probes.map((pr: PlacementRung) => pr.rungElo)).toEqual([2100, 2700]);
    // Phase 2 picks 2 below (2400, 2700) and 2 above (3000, 3300), topping 2700 from 2 -> 4 pairs
    expect(status?.settling.map((s) => s.rungElo)).toEqual([2400, 2700, 3000, 3300]);
    expect(status?.settling.every((s) => s.done === 4)).toBe(true);
    // Total pairs: 2 (2100 probe) + 4*4 (settling, reusing 2700's 2 probe pairs) = 18 pairs = 36 games
    expect(pairs.length).toBe(18);
    expect(games.length).toBe(36);
    expect(status?.estimate).toBeCloseTo(2700, -1);
    expect(placementGamesLeft(format, 1 + rungElos.length, pairs, games)).toBe(0);
  });

  it('uses a starting hint on step 0 to jump straight to the nearest rung', () => {
    const format = baseFormat({ hints: [3050] });
    const director = directorOf(format, 1 + rungElos.length);
    // 3000 is rung index 6 -> entrant index 7
    expect(director.next([], [])).toEqual({ a: 0, b: 7, round: 0 });
  });

  it('skips same-family ladder opponents and falls back when the entire ladder shares the family', () => {
    const format = baseFormat({
      rungElos: [2000, 2400, 2700, 3000],
      settleOpponents: 2,
      families: ['Stash', 'Alpha', 'Stash', 'Beta', 'Stash'],
    });
    const { pairs, games } = playOut(format, 5, () => ['1/2-1/2', '1/2-1/2']);
    // Only entrants 1 (Alpha, 2000) and 3 (Beta, 2700) are eligible
    const opponents = new Set(pairs.map((p) => p.b));
    expect([...opponents].toSorted((a, b) => a - b)).toEqual([1, 3]);
    expect(placementStatus(format, 5, pairs, games)[0]?.phase).toBe('done');

    // Fallback when every ladder engine is Stash
    const allSame = baseFormat({
      rungElos: [2000, 2500],
      settleOpponents: 2,
      families: ['Stash', 'Stash', 'Stash'],
    });
    const res = playOut(allSame, 3, () => ['1/2-1/2', '1/2-1/2']);
    expect(res.pairs.length).toBeGreaterThan(0);
    expect(placementStatus(allSame, 3, res.pairs, res.games)[0]?.phase).toBe('done');
  });

  it('keeps Phase-2 settling opponents frozen even if Phase-2 results swing sharply', () => {
    const format = baseFormat();
    const director = directorOf(format, 1 + rungElos.length);
    const pairs: PairRecord[] = [];
    const games: GameRecord[] = [];
    // Finish Phase 1 with split at 2700 -> settling = [2400, 2700, 3000, 3300]
    let locked: number[] = [];
    const seenSettling: number[][] = [];
    for (let guard = 0; guard < 100; guard++) {
      const next = director.next(pairs, games);
      if (next === 'done') break;
      if (next === 'wait') throw new Error('unexpected wait');
      const p: PairRecord = { pair: pairs.length, ...next, opening: '' };
      pairs.push(p);
      const statusBefore = placementStatus(format, 1 + rungElos.length, pairs, games)[0];
      if (statusBefore?.phase === 'settling') {
        if (locked.length === 0) locked = statusBefore.settling.map((s) => s.rungElo);
        // Deliberately lose every Phase-2 game!
        games.push(...gamesOf(p, '0-1', '1-0'));
        const after = placementStatus(format, 1 + rungElos.length, pairs, games)[0];
        seenSettling.push(after?.settling.map((s) => s.rungElo) ?? []);
      } else {
        const oppElo = rungElos[p.b - 1] ?? 0;
        const [r1, r2]: [Result, Result] = oppElo < 2700 ? ['1-0', '0-1'] : ['1/2-1/2', '1/2-1/2'];
        games.push(...gamesOf(p, r1, r2));
      }
    }
    expect(locked).toEqual([2400, 2700, 3000, 3300]);
    expect(seenSettling.length).toBeGreaterThan(0);
    expect(seenSettling.every((s) => s.join(',') === locked.join(','))).toBe(true);
  });

  it('probes multiple candidates concurrently while an earlier candidate waits on in-flight games', () => {
    const format = baseFormat({ candidates: 2, hints: [null, null], probePairs: 2 });
    const director = directorOf(format, 2 + rungElos.length);
    const pairs: PairRecord[] = [];
    // Issue candidate 0's 2 probe pairs (still unfinished)
    for (let i = 0; i < 2; i++) {
      const m = director.next(pairs, []);
      expect(m).toEqual({ a: 0, b: 5, round: 0 });
      if (m !== 'wait' && m !== 'done') pairs.push({ pair: pairs.length, ...m, opening: '' });
    }
    // Candidate 0 is waiting, so director immediately probes candidate 1!
    expect(director.next(pairs, [])).toEqual({ a: 1, b: 5, round: 0 });
  });

  it('produces proper floor/ceiling bounds on a single finished game and resumes cleanly mid-phase', () => {
    const format = baseFormat({
      rungElos: [2000, 2400],
      probePairs: 2,
      settlePairs: 3,
      settleOpponents: 2,
    });
    const p0: PairRecord = { pair: 0, a: 0, b: 1, round: 0, opening: '' };
    // Single win vs 2000 -> floor bound strictly above 2000 (not clamped to 50% = 2000)
    const oneWin = placementStatus(format, 3, [p0], gamesOf(p0, '1-0', '1-0').slice(0, 1))[0];
    expect(oneWin?.bound).toBe('floor');
    expect(oneWin?.estimate).toBeGreaterThan(2100);
    // Single loss vs 2000 -> ceiling bound strictly below 2000
    const oneLoss = placementStatus(format, 3, [p0], gamesOf(p0, '0-1', '0-1').slice(0, 1))[0];
    expect(oneLoss?.bound).toBe('ceiling');
    expect(oneLoss?.estimate).toBeLessThan(1900);

    // Resuming from partially-completed probe and mid-settling reaches the exact same final count
    const director = directorOf(format, 3);
    const pairs: PairRecord[] = [p0];
    const games: GameRecord[] = [...gamesOf(p0, '1/2-1/2', '1/2-1/2')];
    expect(director.next(pairs, games)).toEqual({ a: 0, b: 1, round: 0 });
    for (let guard = 0; guard < 50; guard++) {
      const m = director.next(pairs, games);
      if (m === 'done') break;
      if (m === 'wait') throw new Error('unexpected wait');
      const p: PairRecord = { pair: pairs.length, ...m, opening: '' };
      pairs.push(p);
      games.push(...gamesOf(p, '1/2-1/2', '1/2-1/2'));
    }
    const final = placementStatus(format, 3, pairs, games)[0];
    expect(final?.phase).toBe('done');
    expect(final?.bound).toBeNull();
    expect(placementGamesLeft(format, 3, pairs, games)).toBe(0);
  });
});

describe('multi-elim', () => {
  it('returns done immediately when maxRounds or Swiss rounds is <= 0', () => {
    expect(directorOf({ kind: 'swiss', rounds: 0 }, 4).next([], [])).toBe('done');
    expect(
      directorOf({ kind: 'multielim', pairs: 1, losses: 2, maxRounds: 0 }, 4).next([], []),
    ).toBe('done');
    expect(multiElimTable(4, 1, 2, 0, [], []).done).toBe(true);
    expect(multiElimGamesLeft(4, 1, 2, 0, [], [])).toBe(0);
  });

  it('never marks a partially-issued mid-round or final round done with zero games left', () => {
    // 4 entrants, 1 pair/round, maxRounds=2, losses=1:
    // Mid-round 0: only 1 of 2 matches issued and finished -> not complete, no early elimination
    const r0 = multiElimRound(4, 1, 1, [], []);
    const [r0m0] = r0;
    if (!r0m0) throw new Error('expected round 0 match');
    const firstPair: PairRecord = { pair: 0, ...r0m0, opening: '' };
    const firstGames = gamesOf(firstPair, '1-0', '0-1');
    const midTable = multiElimTable(4, 1, 1, 2, [firstPair], firstGames);
    expect(midTable.done).toBe(false);
    expect(midTable.activeCount).toBe(4);
    expect(midTable.rows.every((r) => r.eliminatedRound === null)).toBe(true);
    expect(multiElimGamesLeft(4, 1, 1, 2, [firstPair], firstGames)).toBeGreaterThan(0);

    // Final round (round 1 of maxRounds=2, losses=3 so all 4 stay active):
    // Round 0 complete, round 1 has only 1 of 2 matches issued and finished
    const r0All: PairRecord[] = r0.map((m, i) => ({ pair: i, ...m, opening: '' }));
    const r0Games = r0All.flatMap((p) => gamesOf(p, '1-0', '0-1'));
    const r1 = multiElimRound(4, 1, 3, r0All, r0Games);
    expect(r1).toHaveLength(2);
    const [r1m0] = r1;
    if (!r1m0) throw new Error('expected round 1 match');
    const r1First: PairRecord = { pair: r0All.length, ...r1m0, opening: '' };
    const pairsPartialFinal = [...r0All, r1First];
    const gamesPartialFinal = [...r0Games, ...gamesOf(r1First, '1-0', '0-1')];
    const finalPartial = multiElimTable(4, 1, 3, 2, pairsPartialFinal, gamesPartialFinal);
    expect(finalPartial.done).toBe(false);
    expect(multiElimGamesLeft(4, 1, 3, 2, pairsPartialFinal, gamesPartialFinal)).toBe(2);
    expect(
      directorOf({ kind: 'multielim', pairs: 1, losses: 3, maxRounds: 2 }, 4).next(
        pairsPartialFinal,
        gamesPartialFinal,
      ),
    ).toEqual(r1[1]);

    // Odd active field: 5 entrants, both matches of round 0 finished but bye not yet issued
    const oddR0 = multiElimRound(5, 1, 2, [], []);
    const oddMatchesOnly: PairRecord[] = oddR0
      .filter((m) => m.b !== BYE)
      .map((m, i) => ({ pair: i, ...m, opening: '' }));
    const oddGames = oddMatchesOnly.flatMap((p) => gamesOf(p, '1-0', '0-1'));
    const oddTable = multiElimTable(5, 1, 2, 1, oddMatchesOnly, oddGames);
    expect(oddTable.done).toBe(false);
  });

  it('resumes a partially-issued round cleanly when pairsPerRound > 1', () => {
    const format: Format = { kind: 'multielim', pairs: 2, losses: 2, maxRounds: 2 };
    const director = directorOf(format, 4);
    const planned = multiElimRound(4, 2, 2, [], []);
    expect(planned).toHaveLength(4);
    const [m0, m1] = planned;
    if (!m0 || !m1) throw new Error('expected planned pairs');
    // Issue and finish only the first pair of match 0 (1 of 2 pairs)
    const p0: PairRecord = { pair: 0, ...m0, opening: '' };
    const g0 = gamesOf(p0, '1-0', '0-1');
    expect(multiElimTable(4, 2, 2, 2, [p0], g0).done).toBe(false);
    expect(director.next([p0], g0)).toEqual(m1);
    // Finish match 0's second pair; match 1 still unissued
    const p1: PairRecord = { pair: 1, ...m1, opening: '' };
    const g1 = [...g0, ...gamesOf(p1, '1-0', '0-1')];
    expect(multiElimTable(4, 2, 2, 2, [p0, p1], g1).done).toBe(false);
    expect(director.next([p0, p1], g1)).toEqual(planned[2]);
  });

  it('scores tied matches as half a win and half a loss, eliminating after 2*k consecutive ties', () => {
    const format: Format = { kind: 'multielim', pairs: 2, losses: 2, maxRounds: 6 };
    const { pairs, games } = playOut(format, 4, () => ['1/2-1/2', '1/2-1/2']);
    // Every round adds 0.5 loss -> 4 rounds reaches 2.0 losses for everyone and stops early!
    const table: MultiElimSummary = multiElimTable(4, 2, 2, 6, pairs, games);
    expect(table.done).toBe(true);
    expect(table.activeCount).toBe(0);
    expect(
      table.rows.every(
        (r: MultiElimRow) => r.matchLosses === 2 && r.matchWins === 2 && r.matchDraws === 4,
      ),
    ).toBe(true);
    expect(pairs.length).toBe(4 * 2 * 2); // 4 rounds * 2 matches * 2 pairs
    expect(multiElimGamesLeft(4, 2, 2, 6, pairs, games)).toBe(0);
  });

  it('drops eliminated engines out of later rounds and pairs survivors inside equal loss buckets', () => {
    // Lower entrant index always wins -> entrant 0 stays 0L, bottom engines exit at round 2 (3L)
    const format: Format = { kind: 'multielim', pairs: 1, losses: 3, maxRounds: 6 };
    const { pairs, games } = playOut(format, 16, (p) =>
      p.a < p.b ? ['1-0', '0-1'] : ['0-1', '1-0'],
    );
    const table = multiElimTable(16, 1, 3, 6, pairs, games);
    expect(table.done).toBe(true);
    // Engines eliminated in round 2 played only 3 matches (6 games), never appearing in rounds 3..5
    const outEarly = table.rows.filter((r) => r.eliminatedRound === 2);
    expect(outEarly.length).toBeGreaterThan(0);
    for (const r of outEarly) {
      expect(r.games).toBe(6);
      expect(pairs.some((p) => p.round > 2 && (p.a === r.entrant || p.b === r.entrant))).toBe(
        false,
      );
    }
    // Strongest engine (0) finishes undefeated on top
    expect(table.rows[0]?.entrant).toBe(0);
    expect(table.rows[0]?.matchLosses).toBe(0);
    // Far fewer pairs than a full 6-round Swiss of 16 (48 pairs)
    expect(pairs.length).toBeLessThan(48);
  });

  it('awards an odd active field bye to the lowest-ranked active engine without a prior bye', () => {
    const r0 = multiElimRound(5, 2, 3, [], []);
    const byes = r0.filter((p) => p.b === BYE);
    expect(byes).toEqual([{ a: 4, b: BYE, round: 0 }]);
    // Two non-bye matches * 2 pairs each + 1 bye = 5 pairings
    expect(r0.length).toBe(5);
  });
});
