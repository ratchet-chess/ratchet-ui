import { describe, expect, it } from 'vitest';
import { ANCHOR_960_RATING, ANCHOR_NAME, ANCHOR_RATING } from '../ratings/list.ts';
import { settingsFileOf, unionOf } from './settings.ts';

describe('settingsFileOf', () => {
  it('reads a file with no anchor settings as the default', () => {
    const f = settingsFileOf({});
    expect(f.anchorName).toBe(ANCHOR_NAME);
    expect(f.anchorRating).toBe(ANCHOR_RATING);
    expect(f.chess960Anchor).toEqual({ name: ANCHOR_NAME, rating: ANCHOR_960_RATING, set: [] });
  });

  it("keeps the Chess960 pool's anchor apart from standard chess's", () => {
    const f = settingsFileOf({
      anchorRating: 3000,
      chess960Anchor: { name: null, set: [{ name: 'clover-9.1', rating: 3500 }, { name: '' }] },
    });
    expect(f.anchorRating).toBe(3000);
    expect(f.chess960Anchor).toEqual({
      name: null,
      rating: ANCHOR_960_RATING,
      set: [{ name: 'clover-9.1', rating: 3500 }],
    });
  });

  it('keeps a cleared anchor rating or cleared anchor name as null', () => {
    expect(settingsFileOf({ anchorRating: null })).toMatchObject({
      anchorName: ANCHOR_NAME,
      anchorRating: null,
    });
    expect(settingsFileOf({ anchorName: null, anchorRating: null })).toMatchObject({
      anchorName: null,
      anchorRating: null,
    });
    expect(settingsFileOf({ anchorName: '   ' }).anchorName).toBeNull();
  });

  it('keeps a custom anchor engine and rating the user set', () => {
    expect(
      settingsFileOf({ anchorName: 'Stockfish 10 64 POPCNT', anchorRating: 2900 }),
    ).toMatchObject({
      anchorName: 'Stockfish 10 64 POPCNT',
      anchorRating: 2900,
      anchorSet: [],
    });
  });

  it('reads, deduplicates, and sanitizes anchorSet entries', () => {
    const f = settingsFileOf({
      anchorSet: [
        { name: 'stockfish-10', rating: 3509 },
        { name: 'stash-37.0', rating: 3100 },
        { name: 'stockfish-10', rating: 3500 },
        { name: '  ', rating: 2000 },
        { name: 'bad', rating: Number.NaN },
      ],
    });
    expect(f.anchorSet).toEqual([
      { name: 'stockfish-10', rating: 3500 },
      { name: 'stash-37.0', rating: 3100 },
    ]);
  });

  it('reads valid engineOptions and drops invalid limits or non-primitive values', () => {
    const f = settingsFileOf({
      engineOptions: {
        'stockfish-10': {
          options: { 'Skill Level': 8, UCI_LimitStrength: true, bad: { x: 1 } },
          limit: 'depth 8',
        },
        'ratchet-0.3.14': {
          options: { Hash: 32 },
          limit: 'not a control',
        },
        empty: { options: {}, limit: '' },
      },
    });
    expect(f.engineOptions).toEqual({
      'stockfish-10': { options: { 'Skill Level': 8, UCI_LimitStrength: true }, limit: 'depth 8' },
      'ratchet-0.3.14': { options: { Hash: 32 } },
    });
  });

  it('defaults backupBooks and backupEngines to true unless explicitly false', () => {
    expect(settingsFileOf({}).backupBooks).toBe(true);
    expect(settingsFileOf({}).backupEngines).toBe(true);
    expect(settingsFileOf({ backupBooks: false, backupEngines: false })).toMatchObject({
      backupBooks: false,
      backupEngines: false,
    });
  });

  it('merges engineOptions in unionOf, keeping local entries on conflict', () => {
    const here = settingsFileOf({
      engineOptions: { 'stockfish-10': { options: { 'Skill Level': 5 } } },
    });
    const there = settingsFileOf({
      engineOptions: {
        'stockfish-10': { options: { 'Skill Level': 12 } },
        'ratchet-0.3.14': { options: { Hash: 64 }, limit: 'depth 10' },
      },
    });
    expect(unionOf(here, there).engineOptions).toEqual({
      'stockfish-10': { options: { 'Skill Level': 5 } },
      'ratchet-0.3.14': { options: { Hash: 64 }, limit: 'depth 10' },
    });
  });
});

describe('Ratings’ left-out engines and joined names', () => {
  it('keeps distinct names, and one join per PGN name that names another engine', () => {
    const f = settingsFileOf({
      ratingsLeftOut: ['ratchet-0.3.13', 'ratchet-0.3.13', '', 7],
      ratingsNames: [
        { from: 'Ratchet 0.3.14', to: 'ratchet-0.3.14' },
        { from: ' Ratchet 0.3.14 ', to: 'ratchet-0.3.14b' },
        { from: 'same', to: 'same' },
        { from: 'x' },
      ],
    });
    expect(f.ratingsLeftOut).toEqual(['ratchet-0.3.13']);
    expect(f.ratingsNames).toEqual([{ from: 'Ratchet 0.3.14', to: 'ratchet-0.3.14b' }]);
    expect(settingsFileOf({})).toMatchObject({ ratingsLeftOut: [], ratingsNames: [] });
  });
});
