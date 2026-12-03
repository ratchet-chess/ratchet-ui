import { chess960Fen } from './chess960.ts';
import { describe, expect, it } from 'vitest';
import { Game } from './game.ts';

const playAll = (g: Game, moves: string) => {
  for (const m of moves.split(' ')) expect(g.play(m), m).toBe(true);
};

describe('Game', () => {
  it('plays a mate and names it', () => {
    const g = new Game();
    playAll(g, 'f2f3 e7e5 g2g4 d8h4');
    expect(g.san).toEqual(['f3', 'e5', 'g4', 'Qh4#']);
    expect(g.outcome).toEqual({ result: '0-1', reason: 'checkmate', termination: 'normal' });
    expect(g.play('a2a3')).toBe(false);
  });

  it('refuses an illegal move and leaves the game as it was', () => {
    const g = new Game();
    expect(g.play('e2e5')).toBe(false);
    expect(g.uci).toEqual([]);
  });

  it("writes castling as the king's move to its target square, from either form", () => {
    const g = new Game('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    playAll(g, 'e1g1 e8a8');
    expect(g.uci).toEqual(['e1g1', 'e8c8']);
    expect(g.san).toEqual(['O-O', 'O-O-O']);
  });

  it('draws on the third occurrence of a position', () => {
    const g = new Game();
    playAll(g, 'g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1');
    expect(g.outcome).toBeNull();
    g.play('f6g8');
    expect(g.outcome?.reason).toBe('threefold repetition');
    expect(g.outcome?.result).toBe('1/2-1/2');
  });

  it('draws on stalemate', () => {
    const g = new Game('7k/5Q2/6K1/8/8/8/8/8 w - - 0 1');
    playAll(g, 'f7f8');
    expect(g.outcome?.reason).toBe('checkmate');
    const s = new Game('7k/8/6K1/8/8/8/8/5Q2 w - - 0 1');
    playAll(s, 'f1f7');
    expect(s.outcome?.reason).toBe('stalemate');
    expect(s.outcome?.result).toBe('1/2-1/2');
  });

  it('draws a fallen flag when the other side cannot mate', () => {
    const g = new Game('8/8/8/4k3/8/8/8/4K2Q w - - 0 1');
    g.flag('black');
    expect(g.outcome?.result).toBe('1-0');
    const h = new Game('8/8/8/4k3/8/8/8/4K2Q w - - 0 1');
    h.flag('white');
    expect(h.outcome?.result).toBe('1/2-1/2');
  });

  it('knows a promotion', () => {
    const g = new Game('8/P6k/8/8/8/8/8/K7 w - - 0 1');
    expect(g.isPromotion('a7', 'a8')).toBe(true);
    expect(g.play('a7a8q')).toBe(true);
    expect(g.san).toEqual(['a8=Q']);
  });

  it("writes an engine's line in SAN, up to its first illegal move", () => {
    const g = new Game();
    expect(g.lineSan(['e2e4', 'e7e5', 'g1f3', 'a1a8', 'b8c6'])).toEqual(['e4', 'e5', 'Nf3']);
    expect(g.uci).toEqual([]);
  });

  it("writes each move's comment after it", () => {
    const g = new Game();
    playAll(g, 'e2e4');
    g.annotate('+0.25/12 0.500s');
    playAll(g, 'e7e5');
    expect(g.pgn({}).split('\n').at(-2)).toBe('1. e4 {+0.25/12 0.500s} e5 *');
  });

  it('tracks fens per ply and undoes moves while restoring position and repetition counts', () => {
    const g = new Game();
    expect(g.fens).toHaveLength(1);
    playAll(g, 'g1f3 g8f6 f3g1 f6g8');
    expect(g.fens).toHaveLength(5);
    g.annotate('+0.10/10 0.050s');
    expect(g.undo(2)).toBe(2);
    expect(g.san).toEqual(['Nf3', 'Nf6']);
    expect(g.uci).toEqual(['g1f3', 'g8f6']);
    expect(g.comments).toEqual(['', '']);
    expect(g.fens).toHaveLength(3);
    expect(g.fen).toBe(g.fens.at(-1));
    expect(g.turn).toBe('white');
    // repetition counts were rebuilt: returning to start once more is only occurrence #2, not #3
    playAll(g, 'f3g1 f6g8');
    expect(g.outcome).toBeNull();
    // undoing past start clamps to available plies and clears an ended outcome
    playAll(g, 'g1f3 g8f6 f3g1 f6g8');
    expect(g.outcome?.reason).toBe('threefold repetition');
    expect(g.undo(1)).toBe(1);
    expect(g.outcome).toBeNull();
    expect(g.undo(50)).toBe(7);
    expect(g.san).toEqual([]);
    expect(g.fens).toHaveLength(1);
  });

  it('writes PGN with the tag roster and the result', () => {
    const g = new Game();
    playAll(g, 'f2f3 e7e5 g2g4 d8h4');
    expect(g.pgn({ White: 'You', Black: 'Ratchet 0.3.14' })).toBe(
      [
        '[Event "?"]',
        '[Site "?"]',
        '[Date "????.??.??"]',
        '[Round "?"]',
        '[White "You"]',
        '[Black "Ratchet 0.3.14"]',
        '[Result "0-1"]',
        '[Termination "normal"]',
        '',
        '1. f3 e5 2. g4 Qh4# {checkmate} 0-1',
        '',
      ].join('\n'),
    );
  });

  it('keeps tags on one line, strips braces from comments, and wraps long comments', () => {
    const g = new Game();
    playAll(g, 'e2e4');
    g.annotate('bad {brace}\nline');
    g.forfeit('white', `engine failed: ${'word '.repeat(70)}`);
    const pgn = g.pgn({ Event: 'Line 1\r\nLine 2' });
    expect(pgn).toContain('[Event "Line 1 Line 2"]');
    expect(pgn).toContain('{bad brace line}');
    expect(pgn).not.toContain('\n\n\n');
    for (const line of pgn.split('\n')) expect(line.length).toBeLessThanOrEqual(79);
  });
});

describe('Game under Chess960', () => {
  it('is refused under standard rules from castling rights only Chess960 has', () => {
    expect(() => new Game(chess960Fen(0))).toThrow('castling rights are Chess960’s');
    expect(() => new Game('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w KQkq - 0 1')).toThrow();
    expect(new Game('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w - - 0 1').rules).toBe(
      'standard',
    );
    expect(new Game(chess960Fen(0), 'chess960').startFen).toBe(chess960Fen(0));
  });

  // start 0 with White's queen side cleared: king g1, rooks f1 and h1
  const cleared = 'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/5RKR w HFhf - 0 1';

  it('keeps its start and every FEN in Shredder-FEN', () => {
    const g = new Game('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'chess960');
    expect(g.startFen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1');
    playAll(g, 'e2e4');
    expect(g.fen).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha - 0 1');
    expect(g.fens).toEqual([g.startFen, g.fen]);
  });

  it('castles only as the king taking its own rook, and writes it so', () => {
    const g = new Game(cleared, 'chess960');
    expect(g.play('g1e1')).toBe(false);
    playAll(g, 'g1f1');
    expect(g.uci).toEqual(['g1f1']);
    expect(g.san).toEqual(['O-O-O']);
    expect(g.fen.split(' ')[0]).toBe('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/2KR3R');
  });

  it("refuses a king's two-file move that standard chess would read as a castle", () => {
    const g = new Game('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQK2R w HAha - 0 1', 'chess960');
    expect(g.play('e1g1')).toBe(false);
    playAll(g, 'e1h1');
    expect(g.san).toEqual(['O-O']);
  });

  it('gives chessground the king-takes-rook square', () => {
    const g = new Game(cleared, 'chess960');
    expect(g.dests().get('g1')).toEqual(['f1']);
  });

  it('steps back, undoes and reads a line with king-takes-rook castling', () => {
    const g = new Game(cleared, 'chess960');
    playAll(g, 'g1f1 e7e5');
    expect(g.positionAt(1).lastMove).toEqual(['g1', 'f1']);
    expect(g.positionAt(1).fen).toBe(g.fens[1]);
    expect(g.undo(1)).toBe(1);
    expect(g.fen).toBe(g.fens[1]);
    expect(new Game(cleared, 'chess960').lineSan(['g1f1', 'e7e5'])).toEqual(['O-O-O', 'e5']);
    expect(new Game(cleared, 'chess960').lineSan(['g1e1', 'e7e5'])).toEqual([]);
  });

  it('names the variant and its start in PGN, the standard start included', () => {
    const g = new Game('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1', 'chess960');
    const pgn = g.pgn({});
    expect(pgn).toContain('[Variant "Chess960"]');
    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain('[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1"]');
    expect(new Game().pgn({})).not.toContain('Variant');
  });
});
