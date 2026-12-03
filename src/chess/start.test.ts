import { describe, expect, it } from 'vitest';
import {
  STANDARD,
  canCastle,
  chess960Setup,
  fenOf,
  hasCastle,
  material,
  oddsSetup,
  setupOf,
  startError,
  withBoard,
  withCastle,
} from './start.ts';
import { chess960Fen } from './chess960.ts';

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
  it('allows a standard right only with the king on e1 or e8 and that rook at home', () => {
    expect(STANDARD.castling).toBe('KQkq');
    const kingOff = setupOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBK1BNR w KQkq - 0 1', 'standard');
    expect(kingOff.castling).toBe('kq');
    expect(canCastle(kingOff, 'white', 'h')).toBe(false);
  });

  it('drops a right when an edit moves its rook', () => {
    expect(withBoard(STANDARD, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1').castling).toBe('Qkq');
  });

  it('reads a pasted FEN, keeping only the rights its board allows', () => {
    expect(setupOf('4k3/8/8/8/8/8/8/4K2R b KQ - 3 40', 'standard')).toEqual({
      board: '4k3/8/8/8/8/8/8/4K2R',
      turn: 'black',
      castling: 'K',
      rules: 'standard',
    });
    expect(() => setupOf('not a fen', 'standard')).toThrow();
    expect(() => setupOf('8/8/8/8/8/8/8/8 x - - 0 1', 'standard')).toThrow();
    expect(() => setupOf(chess960Fen(0), 'standard')).toThrow('the castling field is "HFhf"');
  });

  it('gives and takes one right at a time', () => {
    const noShort = withCastle(STANDARD, 'white', 'h', false);
    expect(noShort.castling).toBe('Qkq');
    expect(hasCastle(noShort, 'white', 'h')).toBe(false);
    expect(withCastle(noShort, 'white', 'h', true).castling).toBe('KQkq');
  });
});

describe('castling under Chess960', () => {
  it('holds a start’s rights as its rooks’ files', () => {
    expect(chess960Setup(0)).toEqual({
      board: 'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR',
      turn: 'white',
      castling: 'HFhf',
      rules: 'chess960',
    });
    expect(fenOf(chess960Setup(518))).toBe(chess960Fen(518));
  });

  it('reads X-FEN’s KQkq as the outermost rook on each side', () => {
    expect(setupOf('1r2k1r1/8/8/8/8/8/8/1R2K1R1 w KQkq - 0 1', 'chess960').castling).toBe('GBgb');
  });

  it('allows a right with the king anywhere on its back rank and a rook on that side', () => {
    const s = setupOf('4k3/8/8/8/8/8/8/1R4KR w - - 0 1', 'chess960');
    expect(canCastle(s, 'white', 'h')).toBe(true);
    expect(canCastle(s, 'white', 'a')).toBe(true);
    expect(canCastle(s, 'black', 'h')).toBe(false);
    expect(withCastle(withCastle(s, 'white', 'h', true), 'white', 'a', true).castling).toBe('HB');
  });

  it('keeps an inner rook’s right that a FEN names, while the outer rook has none', () => {
    const s = setupOf('4k3/8/8/8/8/8/8/RR2K3 w B - 0 1', 'chess960');
    expect(s.castling).toBe('B');
    expect(hasCastle(s, 'white', 'a')).toBe(true);
    expect(startError(s)).toBe('');
  });

  it('drops a right whose rook an edit moves, and keeps the rules', () => {
    const s = withBoard(chess960Setup(0), 'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNN1KR');
    expect(s).toMatchObject({ castling: 'Hhf', rules: 'chess960' });
  });
});

describe('startError', () => {
  it('passes a legal start', () => {
    expect(startError(STANDARD)).toBe('');
    expect(startError(setupOf('rnbqkbnr/pppppppp/8/8/8/8/8/4K3 w kq - 0 1', 'standard'))).toBe('');
  });

  it('names what makes a start illegal', () => {
    expect(startError(setupOf('8/8/8/8/8/8/8/8 w - - 0 1', 'standard'))).toBe('the board is empty');
    expect(startError(setupOf('8/8/8/8/8/8/8/4K3 w - - 0 1', 'standard'))).toBe(
      'each side needs one king',
    );
    expect(startError(setupOf('4k3/8/8/8/4R3/8/8/4K3 w - - 0 1', 'standard'))).toBe(
      'Black is in check with White to move',
    );
    expect(startError(setupOf('P3k3/8/8/8/8/8/8/4K3 w - - 0 1', 'standard'))).toBe(
      'a pawn is on the first or last rank',
    );
  });

  it('refuses a start where the game is already over', () => {
    expect(startError(setupOf('4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'standard'))).toBe(
      'the game would be over before a move',
    );
  });
});
