import { describe, expect, it } from 'vitest';
import { chess960Fen } from '../chess/chess960.ts';
import { parseCollection, replay, rulesOfVariant } from './pgn.ts';

/** the n-th game of a PGN text, which the test knows is there */
function nth(text: string, n: number) {
  const g = parseCollection(text).games[n];
  if (!g) throw new Error(`no game ${n}`);
  return g;
}

const TWO = `[Event "test"]
[White "A"]
[Black "B"]
[Result "0-1"]

1. f3 {+0.10/5 0.2s} e5 2. g4 Qh4# 0-1

[Event "test"]
[White "C"]
[Black "D"]
[Result "1-0"]
[SetUp "1"]
[FEN "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"]

1. O-O O-O-O 1-0
`;

describe('parseCollection', () => {
  it("lists each game's tags and main-line length", () => {
    const { summaries } = parseCollection(TWO);
    expect(summaries.map((s) => [s.tags.White, s.tags.Result, s.plies])).toEqual([
      ['A', '0-1', 4],
      ['C', '1-0', 2],
    ]);
  });
});

describe('replay', () => {
  it('gives each position, its move and its comments', () => {
    const r = replay(nth(TWO, 0));
    expect(r.error).toBe('');
    expect(r.steps.map((s) => s.san)).toEqual(['', 'f3', 'e5', 'g4', 'Qh4#']);
    expect(r.steps[1]?.comments).toEqual(['+0.10/5 0.2s']);
    expect(r.steps.at(-1)?.check).toBe(true);
  });

  it("starts from the FEN tag, and marks castling with the king's squares", () => {
    const r = replay(nth(TWO, 1));
    expect(r.steps[1]?.lastMove).toEqual(['e1', 'g1']);
    expect(r.steps[2]?.lastMove).toEqual(['e8', 'c8']);
  });

  it('stops at a move that is not legal, and says where', () => {
    const r = replay(nth('1. e4 e5 2. Ke3 *\n', 0));
    expect(r.steps).toHaveLength(3);
    expect(r.error).toBe('move 2, Ke3, is not legal here');

    const custom = replay(
      nth('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4K3/8 w - - 0 25"]\n\n25. Ke5 *\n', 0),
    );
    expect(custom.error).toBe('move 25, Ke5, is not legal here');
  });
});

describe('replay under Chess960', () => {
  const c960 = (variant: string, fen: string, moves: string) =>
    nth(`[Variant "${variant}"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n${moves} *\n`, 0);

  it('reads the Variant tag as other programs write it', () => {
    expect(['Chess960', 'chess 960', 'Fischerandom', 'Fischer Random'].map(rulesOfVariant)).toEqual(
      ['chess960', 'chess960', 'chess960', 'chess960'],
    );
    expect([undefined, 'Standard', 'chess'].map(rulesOfVariant)).toEqual([
      'standard',
      'standard',
      'standard',
    ]);
    expect(rulesOfVariant('Atomic')).toBeUndefined();
    expect(replay(c960('Atomic', chess960Fen(0), '')).error).toBe(
      'the variant Atomic is not supported',
    );
  });

  it('plays castling as king takes rook, and shows each FEN in Shredder-FEN', () => {
    const r = replay(
      c960('Chess960', '1r2k1r1/pppppppp/8/8/8/8/PPPPPPPP/1R2K1R1 w KQkq - 0 1', '1. O-O O-O-O'),
    );
    expect(r.rules).toBe('chess960');
    expect(r.error).toBe('');
    expect(r.steps[0]?.fen).toBe('1r2k1r1/pppppppp/8/8/8/8/PPPPPPPP/1R2K1R1 w GBgb - 0 1');
    expect(r.steps[1]?.lastMove).toEqual(['e1', 'g1']);
    expect(r.steps[1]?.fen).toBe('1r2k1r1/pppppppp/8/8/8/8/PPPPPPPP/1R3RK1 b gb - 1 1');
    expect(r.steps[2]?.lastMove).toEqual(['e8', 'b8']);
  });

  it('reads a game with no Variant tag as Chess960 when its castling rights are Chess960’s', () => {
    const fen = '1r2k1r1/pppppppp/8/8/8/8/PPPPPPPP/1R2K1R1 w KQkq - 0 1';
    const r = replay(nth(`[SetUp "1"]\n[FEN "${fen}"]\n\n1. O-O *\n`, 0));
    expect(r.rules).toBe('chess960');
    expect(r.error).toBe('');
    expect(r.steps).toHaveLength(2);
  });

  it('plays a Fischerandom game from a numbered start with no FEN tag as start 518', () => {
    const r = replay(nth('[Variant "Fischerandom"]\n\n1. e4 e5 *\n', 0));
    expect(r.steps[0]?.fen).toBe(chess960Fen(518));
    expect(r.steps).toHaveLength(3);
  });
});
