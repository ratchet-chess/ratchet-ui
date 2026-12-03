import { describe, expect, it } from 'vitest';
import {
  STANDARD,
  allowedCastling,
  fenOf,
  material,
  oddsSetup,
  setupOf,
  startError,
  withBoard,
} from './start.ts';

describe('odds', () => {
  it('takes the preset off the side that gives it', () => {
    expect(fenOf(oddsSetup('knight', 'black'))).toBe(
      'r1bqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    );
    expect(fenOf(oddsSetup('pawn', 'white'))).toBe(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPP1PP/RNBQKBNR w KQkq - 0 1',
    );
  });

  it('drops the castling right of a rook it takes', () => {
    expect(oddsSetup('rook', 'white').castling).toBe('Kkq');
    expect(oddsSetup('rook', 'black').castling).toBe('KQk');
  });

  it('gives the move to the side that receives pawn and move', () => {
    expect(oddsSetup('pawn-and-move', 'white').turn).toBe('black');
    expect(oddsSetup('pawn-and-move', 'black').turn).toBe('white');
  });

  it('takes a knight from the receiver for the exchange', () => {
    const m = material(oddsSetup('exchange', 'white').board);
    expect(m.black - m.white).toBe(2);
  });
});

describe('castling', () => {
  it('allows a right only with the king on e1 or e8 and that rook at home', () => {
    expect(allowedCastling(STANDARD.board)).toBe('KQkq');
    // chessops keeps K here, as Chess960 would; a standard engine cannot read it
    expect(allowedCastling('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBK1BNR')).toBe('kq');
  });

  it('drops a right when an edit moves its rook', () => {
    expect(withBoard(STANDARD, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1').castling).toBe('Qkq');
  });

  it('reads a pasted FEN, keeping only the rights its board allows', () => {
    expect(setupOf('4k3/8/8/8/8/8/8/4K2R b KQ - 3 40')).toEqual({
      board: '4k3/8/8/8/8/8/8/4K2R',
      turn: 'black',
      castling: 'K',
    });
    expect(() => setupOf('not a fen')).toThrow();
    expect(() => setupOf('8/8/8/8/8/8/8/8 x - - 0 1')).toThrow();
  });
});

describe('startError', () => {
  it('passes a legal start', () => {
    expect(startError(STANDARD)).toBe('');
    expect(startError(setupOf('rnbqkbnr/pppppppp/8/8/8/8/8/4K3 w kq - 0 1'))).toBe('');
  });

  it('names what makes a start illegal', () => {
    expect(startError(setupOf('8/8/8/8/8/8/8/8 w - - 0 1'))).toBe('the board is empty');
    expect(startError(setupOf('8/8/8/8/8/8/8/4K3 w - - 0 1'))).toBe('each side needs one king');
    expect(startError(setupOf('4k3/8/8/8/4R3/8/8/4K3 w - - 0 1'))).toBe(
      'Black is in check with White to move',
    );
    expect(startError(setupOf('P3k3/8/8/8/8/8/8/4K3 w - - 0 1'))).toBe(
      'a pawn is on the first or last rank',
    );
  });

  it('refuses a start where the game is already over', () => {
    expect(startError(setupOf('4k3/8/8/8/8/8/8/4K3 w - - 0 1'))).toBe(
      'the game would be over before a move',
    );
  });
});
