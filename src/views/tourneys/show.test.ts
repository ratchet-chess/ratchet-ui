import { describe, expect, it } from 'vitest';
import { STANDARD_ADJUDICATION } from '../../match/adjudicate.ts';
import { multiElimRound, multiElimTable } from '../../match/director.ts';
import { BYE, type TournamentConfig } from '../../match/format.ts';
import { stateOf } from '../../match/runner.ts';
import type { GameRecord, PairRecord } from '../../match/summary.ts';
import type { Item } from '../../stores/tournaments.ts';
import {
  adjudicationToChoice,
  buildFormat,
  buildSetup,
  choiceToAdjudication,
  defaultConcurrency,
  defaultSetupForm,
  entrantsOf,
  setupToFormState,
  sortLadder,
  validateSetupForm,
} from './setupForm.ts';
import { cloneName, formatShort, formatText, gamesBoundText, tableOrder } from './show.ts';

describe('cloneName', () => {
  it('numbers a clone after the highest number taken', () => {
    expect(cloneName('Swiss of 5', ['Swiss of 5'])).toBe('Swiss of 5 (2)');
    expect(cloneName('Swiss of 5', ['Swiss of 5', 'Swiss of 5 (2)', 'Swiss of 5 (4)'])).toBe(
      'Swiss of 5 (5)',
    );
  });

  it('counts a clone of a clone from the first name', () => {
    expect(cloneName('Swiss of 5 (2)', ['Swiss of 5', 'Swiss of 5 (2)'])).toBe('Swiss of 5 (3)');
  });

  it('leaves names that only start alike alone', () => {
    expect(cloneName('a vs b', ['a vs b', 'a vs bc (7)', 'a vs b (x)'])).toBe('a vs b (2)');
  });
});

describe('formatText, formatShort and gamesBoundText', () => {
  it('formats placement and multi-elim with proper pluralization', () => {
    expect(
      formatText({
        kind: 'placement',
        candidates: 1,
        rungElos: [2000, 2400],
        hints: [null],
        probePairs: 2,
        settlePairs: 4,
        settleOpponents: 4,
      }),
    ).toBe('placement, 1 candidate vs 2 rungs');
    expect(
      formatShort({
        kind: 'placement',
        candidates: 3,
        rungElos: [2000, 2400],
        hints: [null, null, null],
        probePairs: 2,
        settlePairs: 4,
        settleOpponents: 4,
      }),
    ).toBe('placement, 3 engines');
    expect(formatText({ kind: 'multielim', pairs: 1, losses: 1, maxRounds: 4 })).toBe(
      'multi-elim, 1 loss, 1 pair a round, up to 4 rounds',
    );
    expect(formatText({ kind: 'multielim', pairs: 2, losses: 3, maxRounds: 6 })).toBe(
      'multi-elim, 3 losses, 2 pairs a round, up to 6 rounds',
    );
    expect(formatShort({ kind: 'multielim', pairs: 2, losses: 3, maxRounds: 6 })).toBe(
      'multi-elim, 3L',
    );
  });

  it('labels upper-bounded, lower-bounded, and exact formats consistently', () => {
    expect(
      gamesBoundText({
        kind: 'match',
        pairs: 500,
        sprt: { elo0: 0, elo1: 5, alpha: 0.05, beta: 0.05 },
      }),
    ).toBe('at most');
    expect(gamesBoundText({ kind: 'match', pairs: 500, sprt: null })).toBe('');
    expect(gamesBoundText({ kind: 'knockout', pairs: 2 })).toBe('at least');
    expect(gamesBoundText({ kind: 'multielim', pairs: 2, losses: 3, maxRounds: 6 })).toBe(
      'at most',
    );
    expect(gamesBoundText({ kind: 'roundrobin', cycles: 1 })).toBe('');
  });
});

describe('setupForm helpers', () => {
  const defaults = {
    defaultPair: ['eng-a', 'eng-b'] as [string, string],
    defaultBook: '8moves_v3.pgn',
    hardwareThreads: 8,
  };

  it('round-trips adjudication choices', () => {
    expect(adjudicationToChoice(STANDARD_ADJUDICATION)).toBe('standard');
    expect(adjudicationToChoice({ ...STANDARD_ADJUDICATION, resign: null })).toBe('draw');
    expect(adjudicationToChoice(null)).toBe('none');
    expect(choiceToAdjudication('standard')).toEqual(STANDARD_ADJUDICATION);
    expect(choiceToAdjudication('draw')).toEqual({ ...STANDARD_ADJUDICATION, resign: null });
    expect(choiceToAdjudication('none')).toBeNull();
  });

  it('scales default concurrency by control type', () => {
    expect(defaultConcurrency('10+0.1', 8)).toBe(3);
    expect(defaultConcurrency('10+0.1', 2)).toBe(1);
    expect(defaultConcurrency('200k nodes', 8)).toBe(8);
    expect(defaultConcurrency('depth 12', 8)).toBe(8);
  });

  it('validates and builds placement formats using fallback family names', () => {
    const form = defaultSetupForm(defaults);
    form.kind = 'placement';
    form.field = ['stockfish-16'];
    form.ladder = [
      { id: 'ratchet-0.4', elo: 2400, source: 'custom' },
      { id: 'gnuchess-6.2', elo: 1800, source: 'custom' },
    ];
    const sorted = sortLadder(form.ladder);
    const ids = new Set(['stockfish-16', 'ratchet-0.4', 'gnuchess-6.2']);
    expect(validateSetupForm(form, sorted, ids)).toBe('');

    const fmt = buildFormat(form, sorted, new Map());
    expect(fmt).toMatchObject({
      kind: 'placement',
      rungElos: [1800, 2400],
      families: ['stockfish', 'gnuchess', 'ratchet'],
    });

    const setup = buildSetup(form, fmt, entrantsOf(form, sorted));
    const reloaded = setupToFormState(setup, defaults);
    expect(reloaded.kind).toBe('placement');
    expect(reloaded.field).toEqual(['stockfish-16']);
    expect(reloaded.ladder.map((r) => r.id)).toEqual(['gnuchess-6.2', 'ratchet-0.4']);
    expect(reloaded.ladderTouched).toBe(true);
  });

  it('blocks invalid SPRT bounds and missing engines', () => {
    const form = defaultSetupForm(defaults);
    form.elo0 = 10;
    form.elo1 = 5;
    expect(validateSetupForm(form, [], new Set(['eng-a', 'eng-b']))).toBe(
      'Upper bound must exceed lower bound.',
    );
    form.elo0 = 0;
    form.elo1 = 5;
    expect(validateSetupForm(form, [], new Set(['eng-a']))).toBe('Missing engine: eng-b.');
  });
});

describe('tableOrder', () => {
  const config = (format: TournamentConfig['format']): TournamentConfig => ({
    id: 'a',
    name: 'A',
    created: '2026-12-11T08:00:00Z',
    format,
    entrants: ['a', 'b', 'c', 'd', 'e'],
    control: '10+0.1',
    book: '',
    rules: 'standard',
    adjudication: null,
    concurrency: 2,
    seed: 1,
    paired: true,
  });
  const itemOf = (c: TournamentConfig, pairs: PairRecord[], games: GameRecord[]): Item => ({
    config: c,
    state: stateOf(c, pairs, games),
    ended: 'stopped',
    elsewhere: false,
    endedAt: null,
    since: null,
    queued: null,
  });
  /** each match of a round as a pair, the lower entrant winning both games */
  const played = (round: { a: number; b: number; round: number }[], from: number) => {
    const pairs = round.map((m, k) => ({ pair: from + k, ...m, opening: '' }));
    const games = pairs.flatMap((p): GameRecord[] =>
      p.b === BYE
        ? []
        : [
            { pair: p.pair, game: 0, white: p.a, black: p.b, result: '1-0', reason: '', plies: 40 },
            { pair: p.pair, game: 1, white: p.b, black: p.a, result: '0-1', reason: '', plies: 40 },
          ],
    );
    return { pairs, games };
  };

  it('lists a multi-elim in its own table’s order', () => {
    const c = config({ kind: 'multielim', pairs: 1, losses: 1, maxRounds: 0 });
    const r0 = played(multiElimRound(5, 1, 1, [], []), 0);
    const i = itemOf(c, r0.pairs, r0.games);
    expect(tableOrder(i)).toEqual(
      multiElimTable(5, 1, 1, 0, r0.pairs, r0.games).rows.map((r) => r.entrant),
    );
  });

  it('lists a round robin in its standings’ order', () => {
    const c = config({ kind: 'roundrobin', cycles: 1 });
    const r = played(
      [
        { a: 3, b: 1, round: 0 },
        { a: 4, b: 0, round: 0 },
      ],
      0,
    );
    const i = itemOf(c, r.pairs, r.games);
    expect(tableOrder(i)).toEqual(i.state.summary.standings.map((s) => s.entrant));
    expect(
      tableOrder(i)
        .slice(0, 2)
        .toSorted((a, b) => a - b),
    ).toEqual([3, 4]);
  });
});
