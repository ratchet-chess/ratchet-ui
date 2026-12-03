import { describe, expect, it } from 'vitest';
import { gameMemoryOf, gameOf, playMemoryOf, type GameMemory } from './memory.ts';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const kept: GameMemory = {
  startFen: START,
  rules: 'standard',
  moves: ['e2e4', 'c7c5', 'g1f3'],
  comments: ['book', 'book', '+0.30/12 0.5s'],
  bookPlies: 2,
  openingLabel: 'e4 c5',
  names: { white: 'You', black: 'RatchetHCE 0.4.0' },
  outcome: null,
  phase: 'playing',
  saved: false,
  clock: { left: { white: 61_000, black: 58_500 }, made: { white: 2, black: 1 } },
};

describe('gameMemoryOf', () => {
  it('reads a kept game back as it was kept, through JSON', () => {
    expect(gameMemoryOf(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
  });

  it('plays the moves again, with their comments and any outcome', () => {
    const g = gameOf({
      ...kept,
      phase: 'over',
      outcome: { result: '0-1', reason: 'white resigned', termination: 'normal' },
    });
    expect(g.san).toEqual(['e4', 'c5', 'Nf3']);
    expect(g.comments).toEqual(kept.comments);
    expect(g.outcome?.reason).toBe('white resigned');
  });

  it('reads a game kept before Chess960 as standard chess, and keeps a Chess960 game', () => {
    const { rules, ...older } = kept;
    void rules;
    expect(gameMemoryOf(older)?.rules).toBe('standard');
    const castle = {
      ...kept,
      startFen: 'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/5RKR w HFhf - 0 1',
      rules: 'chess960' as const,
      moves: ['g1f1'],
      comments: [''],
      bookPlies: 0,
    };
    expect(gameMemoryOf(castle)).toEqual(castle);
    expect(gameOf(castle).san).toEqual(['O-O-O']);
  });

  it('refuses a game that does not hold together', () => {
    for (const bad of [
      { ...kept, moves: ['e2e4', 'e2e4', 'g1f3'] },
      { ...kept, comments: [] },
      { ...kept, bookPlies: 4 },
      { ...kept, startFen: 'not a fen' },
      { ...kept, phase: 'starting' },
      { ...kept, outcome: { result: '2-0', reason: '', termination: 'normal' } },
      { ...kept, clock: { left: { white: 1 }, made: { white: 0, black: 0 } } },
      { ...kept, names: null },
      { ...kept, rules: 'crazyhouse' },
    ]) {
      expect(gameMemoryOf(bad)).toBeNull();
    }
  });
});

describe('playMemoryOf', () => {
  it('reads each part on its own, so one that does not read loses only itself', () => {
    const m = playMemoryOf({
      players: { white: { kind: 'person' }, black: { kind: 'engine', id: 'ratchet-hce-0.4.0' } },
      sides: {
        white: { options: {}, limit: '' },
        black: { options: { Hash: 32, Ponder: false, bad: {} }, limit: 'not a control' },
      },
      control: 'nonsense',
      start: { source: { kind: 'standard' }, fen: START },
      game: { ...kept, moves: ['e2e5'] },
    });
    expect(m?.players?.black).toEqual({ kind: 'engine', id: 'ratchet-hce-0.4.0' });
    expect(m?.sides.black).toEqual({ options: { Hash: 32, Ponder: false }, limit: '' });
    expect(m?.control).toBeNull();
    expect(m?.game).toBeNull();
    expect(playMemoryOf({ players: { white: { kind: 'engine' } } })?.players).toBeNull();
    expect(playMemoryOf('{{')).toBeNull();
  });

  it('keeps no clock as no clock', () => {
    expect(playMemoryOf({ control: '' })?.control).toBe('');
  });
});
