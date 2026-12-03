import { parseFen } from 'chessops/fen';
import { describe, expect, it } from 'vitest';
import { CHESS960_STARTS, chess960Fen, chess960Number, shredderFen } from './chess960.ts';

describe('chess960Fen', () => {
  it("numbers the starts as Scharnagl's table does, start 518 being standard chess", () => {
    expect(chess960Fen(0)).toBe('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1');
    expect(chess960Fen(1)).toBe('bqnbnrkr/pppppppp/8/8/8/8/PPPPPPPP/BQNBNRKR w HFhf - 0 1');
    expect(chess960Fen(518)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1');
    expect(chess960Fen(959)).toBe('rkrnnqbb/pppppppp/8/8/8/8/PPPPPPPP/RKRNNQBB w CAca - 0 1');
  });

  it('gives each number its own start, with the king between the rooks', () => {
    const ranks = new Set<string>();
    for (let n = 0; n < CHESS960_STARTS; n++) {
      const rank = chess960Fen(n).split('/')[7]?.split(' ')[0] ?? '';
      expect(rank, `start ${n}`).toMatch(/^[^K]*R[^R]*K[^R]*R[^K]*$/);
      ranks.add(rank);
    }
    expect(ranks.size).toBe(CHESS960_STARTS);
  });
});

describe('shredderFen', () => {
  const shredder = (fen: string) => shredderFen(parseFen(fen).unwrap());

  it('names each castling right by its rook file, outer rook first', () => {
    expect(shredder('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1',
    );
    expect(shredder('4k3/8/8/8/8/8/8/RR1K3R w HB - 0 1')).toBe('4k3/8/8/8/8/8/8/RR1K3R w HB - 0 1');
  });

  it('writes no rights as a dash', () => {
    expect(shredder('4k3/8/8/8/8/8/8/4K3 b - - 3 40')).toBe('4k3/8/8/8/8/8/8/4K3 b - - 3 40');
  });
});

describe('chess960Number', () => {
  it('reads back the number of every start, and of no other position', () => {
    for (let n = 0; n < CHESS960_STARTS; n++) expect(chess960Number(chess960Fen(n))).toBe(n);
    expect(chess960Number('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b HAha - 0 1')).toBeNull();
    expect(chess960Number('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HA - 0 1')).toBeNull();
    expect(chess960Number('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha - 0 1')).toBeNull();
  });
});
