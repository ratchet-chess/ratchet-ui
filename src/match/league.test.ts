import { describe, expect, it } from 'vitest';
import { seasonStandings } from '../stores/leagues.ts';
import type { Item as TournamentItem } from '../stores/tournaments.ts';
import { stateOf } from './runner.ts';
import {
  bookForBand,
  defaultBookRules,
  divisionTournamentConfig,
  fallbackFamily,
  filterLatestPerFamily,
  milderBook,
  planNextSeason,
  planPlayoffs,
  playoffTournamentConfig,
  sliceDivisions,
  type BookRule,
  type LeagueConfig,
  type LeagueEntry,
  type SeasonRecord,
} from './league.ts';
import { leagueConfigOf, seasonsOf } from './records.ts';

const RULES: BookRule[] = [
  { minElo: 3000, book: 'avt-fringe-2026.epd' },
  { minElo: 2400, book: 'avt_iccf_8m.epd' },
  { minElo: null, book: '8moves_v3.pgn' },
];

const entry = (id: string, elo: number | null, family?: string, version?: string): LeagueEntry => ({
  id,
  family: family ?? id.replace(/-\d.*$/, ''),
  elo,
  version: version ?? id,
});

const baseConfig = (overrides: Partial<LeagueConfig> = {}): LeagueConfig => ({
  id: 'amateur-series',
  name: 'Amateur Series',
  created: '2026-11-28T00:00:00Z',
  targetSize: 4,
  cycles: 1,
  seam: { kind: 'playoff', count: 1, pairs: 2 },
  transition: 'promo-rel',
  movers: 1,
  latestPerFamily: false,
  control: '10+0.1',
  bookRules: RULES,
  rules: 'standard',
  adjudication: null,
  concurrency: 4,
  paired: true,
  ...overrides,
});

describe('filterLatestPerFamily', () => {
  it('keeps only the latest natural version per family', () => {
    const out = filterLatestPerFamily([
      entry('stash-9.0.1', 2500, 'Stash', '9.0.1'),
      entry('stash-37.0', 3100, 'Stash', '37.0'),
      entry('stash-10.2', 2600, 'Stash', '10.2'),
      entry('ratchet-0.3.12', 2100, 'Ratchet', '0.3.12'),
      entry('ratchet-0.3.14', 2200, 'Ratchet', '0.3.14'),
    ]);
    expect(out.map((e) => e.id).toSorted()).toEqual(['ratchet-0.3.14', 'stash-37.0']);
  });

  it('falls back to id when version is empty and compares bare numeric versions against prefixed ids', () => {
    const out = filterLatestPerFamily([
      { id: 'stockfish-17', family: 'Stockfish', elo: 3600, version: '17' },
      { id: 'stockfish-16', family: 'Stockfish', elo: 3550, version: '' },
      { id: 'lc0-0.30', family: 'Lc0', elo: 3400, version: '' },
      { id: 'lc0-0.31', family: 'Lc0', elo: 3450, version: '0.31' },
    ]);
    expect(out.map((e) => e.id).toSorted()).toEqual(['lc0-0.31', 'stockfish-17']);
    expect(fallbackFamily('stockfish-17.1')).toBe('stockfish');
    expect(fallbackFamily('lc0-0.30')).toBe('lc0');
    expect(fallbackFamily('custom')).toBe('custom');
  });
});

describe('book rules and milderBook', () => {
  it('assigns opening books by top Elo band and picks the milder adjacent book for playoffs', () => {
    expect(bookForBand(3400, RULES)).toBe('avt-fringe-2026.epd');
    expect(bookForBand(2800, RULES)).toBe('avt_iccf_8m.epd');
    expect(bookForBand(2100, RULES)).toBe('8moves_v3.pgn');
    expect(bookForBand(null, RULES)).toBe('8moves_v3.pgn');
    expect(milderBook('avt-fringe-2026.epd', 'avt_iccf_8m.epd', RULES)).toBe('avt_iccf_8m.epd');
    expect(milderBook('avt_iccf_8m.epd', '8moves_v3.pgn', RULES)).toBe('8moves_v3.pgn');
    expect(milderBook('avt-fringe-2026.epd', '', RULES)).toBe('');
  });
});

describe('sliceDivisions', () => {
  it('slices by target headcount, sorts by Elo descending, assigns books, and flags warnings', () => {
    const entries: LeagueEntry[] = [
      entry('sf-19', 3600, 'Stockfish'),
      entry('virid-20', 3500, 'Viridithas'),
      entry('berserk-14', 3400, 'Berserk'),
      entry('caissa-2', 3300, 'Caissa'),
      entry('stash-37', 2900, 'Stash'),
      entry('stash-35', 2800, 'Stash'),
      entry('ratchet-14', 2200, 'Ratchet'),
      entry('unrated-x', null, 'Unrated'),
    ];
    const divs = sliceDivisions(entries, baseConfig({ targetSize: 4 }));
    expect(divs).toHaveLength(2);
    expect(divs[0]?.entrants).toEqual(['sf-19', 'virid-20', 'berserk-14', 'caissa-2']);
    expect(divs[0]?.book).toBe('avt-fringe-2026.epd');
    expect(divs[0]?.warnings).toEqual([]);
    expect(divs[1]?.entrants).toEqual(['stash-37', 'stash-35', 'ratchet-14', 'unrated-x']);
    expect(divs[1]?.book).toBe('avt_iccf_8m.epd');
    expect(divs[1]?.warnings).toEqual([
      { kind: 'wide-span', span: 700 },
      { kind: 'same-family', family: 'Stash', engines: ['stash-37', 'stash-35'] },
    ]);
  });

  it('duplicates bottom seam engines into the next division in overlap mode', () => {
    const entries = Array.from({ length: 8 }, (_, i) => entry(`e${i}`, 3200 - i * 100));
    const divs = sliceDivisions(
      entries,
      baseConfig({ targetSize: 4, seam: { kind: 'overlap', count: 2, pairs: 2 } }),
    );
    expect(divs[0]?.entrants).toEqual(['e0', 'e1', 'e2', 'e3']);
    expect(divs[1]?.entrants).toEqual(['e2', 'e3', 'e4', 'e5', 'e6', 'e7']);
  });
});

describe('a Chess960 league', () => {
  it('plays the built-in starts in every division, whatever its book bands', () => {
    const entries = Array.from({ length: 8 }, (_, i) => entry(`e${i}`, 3600 - i * 100));
    const divs = sliceDivisions(entries, baseConfig({ targetSize: 4, rules: 'chess960' }));
    expect(divs.map((d) => d.book)).toEqual(['', '']);
  });
});

describe('planPlayoffs', () => {
  it('pairs bottom m of upper division vs top m of lower division with the milder book', () => {
    const season: SeasonRecord = {
      number: 1,
      created: '2026-11-28T00:00:00Z',
      divisions: [
        {
          index: 0,
          name: 'Division 1',
          tournamentId: 't1',
          entrants: ['a1', 'a2', 'a3', 'a4'],
          tags: {},
          book: 'avt-fringe-2026.epd',
          eloMin: 3100,
          eloMax: 3500,
        },
        {
          index: 1,
          name: 'Division 2',
          tournamentId: 't2',
          entrants: ['b1', 'b2', 'b3', 'b4'],
          tags: {},
          book: 'avt_iccf_8m.epd',
          eloMin: 2500,
          eloMax: 2900,
        },
      ],
      playoffs: [],
      placements: [],
    };
    const standings = new Map<number, readonly string[]>([
      [0, ['a2', 'a1', 'a4', 'a3']],
      [1, ['b3', 'b1', 'b2', 'b4']],
    ]);
    const plans = planPlayoffs(
      season,
      standings,
      baseConfig({ seam: { kind: 'playoff', count: 2, pairs: 4 } }),
    );
    expect(plans).toEqual([
      {
        upperDivision: 0,
        lowerDivision: 1,
        upperEntrants: ['a4', 'a3'],
        lowerEntrants: ['b3', 'b1'],
        book: 'avt_iccf_8m.epd',
      },
    ]);
  });
});

describe('planNextSeason', () => {
  const prevSeason: SeasonRecord = {
    number: 1,
    created: '2026-11-28T00:00:00Z',
    divisions: [
      {
        index: 0,
        name: 'Division 1',
        tournamentId: 't1',
        entrants: ['a1', 'a2', 'a3', 'a4'],
        tags: {},
        book: 'avt-fringe-2026.epd',
        eloMin: 3100,
        eloMax: 3500,
      },
      {
        index: 1,
        name: 'Division 2',
        tournamentId: 't2',
        entrants: ['b1', 'b2', 'b3', 'b4'],
        tags: {},
        book: 'avt_iccf_8m.epd',
        eloMin: 2500,
        eloMax: 2900,
      },
    ],
    playoffs: [
      {
        upperDivision: 0,
        lowerDivision: 1,
        tournamentId: 'po1',
        upperEntrants: ['a4'],
        lowerEntrants: ['b1'],
        book: 'avt_iccf_8m.epd',
      },
    ],
    placements: [],
  };
  const allById = new Map<string, LeagueEntry>([
    ['a1', entry('a1', 3500)],
    ['a2', entry('a2', 3400)],
    ['a3', entry('a3', 3250)],
    ['a4', entry('a4', 3100)],
    ['b1', entry('b1', 2950)],
    ['b2', entry('b2', 2800)],
    ['b3', entry('b3', 2650)],
    ['b4', entry('b4', 2500)],
  ]);

  it('promotes and relegates by playoff results and cascades newcomers downward', () => {
    const next = planNextSeason({
      prevSeason,
      standingsByDivision: new Map([
        [0, ['a1', 'a2', 'a3', 'a4']],
        [1, ['b1', 'b2', 'b3', 'b4']],
      ]),
      // b1 beats a4 in the playoff!
      playoffStandings: new Map([[0, ['b1', 'a4']]]),
      ratingsById: new Map(),
      newcomers: [entry('rookie-top', 3450, 'Rookie')],
      retired: new Set(),
      allById,
      config: baseConfig({ targetSize: 4, transition: 'promo-rel' }),
    });
    // Rookie enters Div 1 -> overflow prefers popping non-promoted a3 so newly promoted b1 stays in Div 1
    expect(next[0]?.entrants).toHaveLength(4);
    expect(next[0]?.entrants).toContain('rookie-top');
    expect(next[0]?.entrants).toContain('b1');
    expect(next[0]?.tags['rookie-top']).toBe('new');
    expect(next[0]?.tags.b1).toBe('promoted');
    expect(next[1]?.entrants).toContain('a3');
    expect(next[1]?.entrants).toContain('a4');
    expect(next[1]?.tags.a3).toBe('relegated');
    expect(next[1]?.tags.a4).toBe('relegated');
  });

  it('derives tags from final division delta when massive newcomer overflow pushes a promoted engine back down', () => {
    const next = planNextSeason({
      prevSeason,
      standingsByDivision: new Map([
        [0, ['a1', 'a2', 'a3', 'a4']],
        [1, ['b1', 'b2', 'b3', 'b4']],
      ]),
      playoffStandings: new Map([[0, ['b1', 'a4']]]),
      ratingsById: new Map(),
      newcomers: [
        entry('r1', 3550, 'R1'),
        entry('r2', 3520, 'R2'),
        entry('r3', 3510, 'R3'),
        entry('r4', 3505, 'R4'),
      ],
      retired: new Set(),
      allById,
      config: baseConfig({ targetSize: 4, transition: 'promo-rel' }),
    });
    expect(next[0]?.entrants).toEqual(['r1', 'r2', 'r3', 'r4']);
    // b1 started in Div 2 (index 1) and ended back in Div 2 (index 1) -> must not keep a stale 'promoted' tag
    const b1Div = next.find((d) => d.entrants.includes('b1'));
    expect(b1Div?.index).toBe(1);
    expect(b1Div?.tags.b1).toBeUndefined();
  });

  it('merges any 1-engine division into an adjacent division instead of dropping the survivor', () => {
    const next = planNextSeason({
      prevSeason,
      standingsByDivision: new Map([
        [0, ['a1', 'a2', 'a3', 'a4']],
        [1, ['b1', 'b2', 'b3', 'b4']],
      ]),
      playoffStandings: new Map(),
      ratingsById: new Map(),
      newcomers: [],
      retired: new Set(['b2', 'b3', 'b4']),
      allById,
      config: baseConfig({ targetSize: 4, transition: 'promo-rel', movers: 0 }),
    });
    expect(next).toHaveLength(1);
    expect(next[0]?.entrants).toEqual(['a1', 'a2', 'a3', 'a4', 'b1']);
    expect(next[0]?.tags.b1).toBe('promoted');
  });

  it('splits an oversized bottom division across multiple divisions around targetSize', () => {
    const rookies = Array.from({ length: 12 }, (_, i) => entry(`new-${i}`, 2400 - i * 20));
    const next = planNextSeason({
      prevSeason,
      standingsByDivision: new Map([
        [0, ['a1', 'a2', 'a3', 'a4']],
        [1, ['b1', 'b2', 'b3', 'b4']],
      ]),
      playoffStandings: new Map(),
      ratingsById: new Map(),
      newcomers: rookies,
      retired: new Set(),
      allById,
      config: baseConfig({ targetSize: 4, transition: 'promo-rel', movers: 0 }),
    });
    // Div 1 stays 4; Div 2 (4 + 12 = 16) splits cleanly into 4 divisions of 4 each
    expect(next.map((d) => d.entrants.length)).toEqual([4, 4, 4, 4, 4]);
    expect(next.flatMap((d) => d.entrants)).toHaveLength(20);
  });

  it('re-slices all active engines by updated Elo in reslice mode', () => {
    const next = planNextSeason({
      prevSeason,
      standingsByDivision: new Map(),
      playoffStandings: new Map(),
      ratingsById: new Map([
        ['b4', 3600], // huge leap!
        ['a4', 2400],
      ]),
      newcomers: [entry('new-mid', 3000)],
      retired: new Set(['b3']),
      allById,
      config: baseConfig({ targetSize: 4, transition: 'reslice' }),
    });
    expect(next[0]?.entrants[0]).toBe('b4');
    expect(next[1]?.entrants).toContain('a4');
    expect(next.flatMap((d) => d.entrants)).not.toContain('b3');
    expect(next.flatMap((d) => d.entrants)).toContain('new-mid');
  });
});

describe('defaultBookRules', () => {
  it('maps 3200 / 2600 / fallback bands to pulled pinned books with graceful fallbacks', () => {
    const all = new Set([
      '8moves_v3.pgn',
      'noob_3moves.epd',
      'UHO_4060_v4.epd',
      'UHO_Lichess_4852_v1.epd',
    ]);
    expect(defaultBookRules(all)).toEqual([
      { minElo: 3200, book: 'UHO_Lichess_4852_v1.epd' },
      { minElo: 2600, book: 'UHO_4060_v4.epd' },
      { minElo: null, book: '8moves_v3.pgn' },
    ]);

    expect(defaultBookRules(new Set(['8moves_v3.pgn']))).toEqual([
      { minElo: 3200, book: '8moves_v3.pgn' },
      { minElo: 2600, book: '8moves_v3.pgn' },
      { minElo: null, book: '8moves_v3.pgn' },
    ]);

    expect(defaultBookRules(new Set())).toEqual([
      { minElo: 3200, book: '' },
      { minElo: 2600, book: '' },
      { minElo: null, book: '' },
    ]);
  });
});

describe('record parsing and tournament config builders', () => {
  it('round-trips LeagueConfig and SeasonRecord JSON and builds linked tournament configs', () => {
    const cfg = baseConfig();
    expect(leagueConfigOf(JSON.stringify(cfg))).toEqual(cfg);
    const seasons: SeasonRecord[] = [
      {
        number: 1,
        created: '2026-11-28T00:00:00Z',
        divisions: [
          {
            index: 0,
            name: 'Division 1',
            tournamentId: 't-div1',
            entrants: ['a', 'b'],
            tags: { a: 'new' },
            book: '8moves_v3.pgn',
            eloMin: 2000,
            eloMax: 2200,
          },
        ],
        playoffs: [],
        placements: [],
      },
    ];
    expect(seasonsOf(JSON.stringify(seasons))).toEqual(seasons);

    const divCfg = divisionTournamentConfig(
      cfg,
      1,
      {
        index: 0,
        name: 'Division 1',
        entrants: ['a', 'b'],
        tags: {},
        book: '8moves_v3.pgn',
        eloMin: 2000,
        eloMax: 2200,
        warnings: [],
      },
      'div-id',
      '2026-11-28T00:00:00Z',
      123,
    );
    expect(divCfg.league).toEqual({ id: cfg.id, season: 1, role: 'division', division: 0 });
    expect(divCfg.format).toEqual({ kind: 'roundrobin', cycles: 1 });

    const poCfg = playoffTournamentConfig(
      cfg,
      1,
      {
        upperDivision: 0,
        lowerDivision: 1,
        upperEntrants: ['a'],
        lowerEntrants: ['b'],
        book: '8moves_v3.pgn',
      },
      'po-id',
      '2026-11-28T00:00:00Z',
      456,
    );
    expect(poCfg.league).toEqual({ id: cfg.id, season: 1, role: 'playoff', division: 0 });
    expect(poCfg.format).toEqual({ kind: 'gauntlet', seeds: 1, cycles: 2 });
  });

  it('extracts ordered division and playoff standings via seasonStandings', () => {
    const cfg = baseConfig();
    const divCfg = divisionTournamentConfig(
      cfg,
      1,
      {
        index: 0,
        name: 'Division 1',
        entrants: ['alpha', 'beta'],
        tags: {},
        book: '',
        eloMin: 2000,
        eloMax: 2100,
        warnings: [],
      },
      't-div1',
      '2026-11-28T00:00:00Z',
      1,
    );
    const poCfg = playoffTournamentConfig(
      cfg,
      1,
      {
        upperDivision: 0,
        lowerDivision: 1,
        upperEntrants: ['beta'],
        lowerEntrants: ['gamma'],
        book: '',
      },
      't-po1',
      '2026-11-28T00:00:00Z',
      2,
    );
    const makeItem = (
      config: typeof divCfg,
      games: Parameters<typeof stateOf>[2],
    ): TournamentItem => ({
      config,
      state: stateOf(config, [], games),
      ended: 'done',
      elsewhere: false,
      endedAt: '2026-11-28T01:00:00Z',
      since: null,
      queued: null,
    });
    const byId = new Map<string, TournamentItem>([
      [
        't-div1',
        makeItem(divCfg, [
          { pair: 0, game: 0, white: 0, black: 1, result: '0-1', reason: '', plies: 40 },
        ]),
      ],
      [
        't-po1',
        makeItem(poCfg, [
          { pair: 0, game: 0, white: 0, black: 1, result: '0-1', reason: '', plies: 40 },
        ]),
      ],
    ]);
    const season: SeasonRecord = {
      number: 1,
      created: '2026-11-28T00:00:00Z',
      divisions: [
        {
          index: 0,
          name: 'Division 1',
          tournamentId: 't-div1',
          entrants: ['alpha', 'beta'],
          tags: {},
          book: '',
          eloMin: 2000,
          eloMax: 2100,
        },
      ],
      playoffs: [
        {
          upperDivision: 0,
          lowerDivision: 1,
          tournamentId: 't-po1',
          upperEntrants: ['beta'],
          lowerEntrants: ['gamma'],
          book: '',
        },
      ],
      placements: [],
    };
    const { divisions, playoffs } = seasonStandings(season, byId);
    expect(divisions.get(0)).toEqual(['beta', 'alpha']);
    expect(playoffs.get(0)).toEqual(['gamma', 'beta']);
    expect(seasonStandings(undefined, byId)).toEqual({
      divisions: new Map(),
      playoffs: new Map(),
    });
  });
});
