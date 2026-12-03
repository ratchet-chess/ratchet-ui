import { describe, expect, it } from 'vitest';
import { chess960Fen } from '../chess/chess960.ts';
import { STANDARD, fenOf } from '../chess/start.ts';
import { useStart } from './useStart.ts';

const STANDARD_FEN = fenOf(STANDARD);

const najdorf = {
  epd: 'rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq -',
  eco: 'B90',
  name: 'Sicilian Defense: Najdorf Variation',
};

describe('useStart', () => {
  it('starts a game from chess’s own start while standard', () => {
    const s = useStart();
    expect(s.opening.value).toBeUndefined();
    expect(s.summary.value).toMatchObject({ text: 'Standard', changed: false });
  });

  it('keeps odds as odds through an edit, marked edited', () => {
    const s = useStart();
    s.loadOdds('knight', 'black');
    expect(s.summary.value).toMatchObject({ text: 'Knight odds', note: 'Black gives · White +3' });
    s.press('g7', 'erase', false);
    expect(s.summary.value).toMatchObject({
      text: 'Knight odds, edited',
      note: 'Black gives · White +4',
    });
    expect(s.opening.value?.fen).toBe('r1bqkbnr/pppppp1p/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  });

  it('turns an edit of the standard start or a named opening into a position', () => {
    const s = useStart();
    s.press('d1', 'erase', false);
    expect(s.source.value).toEqual({ kind: 'position', from: 'Standard' });
    expect(s.opening.value?.label).toBe('Standard, edited');
    s.loadOpening(najdorf);
    expect(s.opening.value?.label).toBe('B90 Sicilian Defense: Najdorf Variation');
    s.press('e4', 'white knight', false);
    expect(s.source.value).toEqual({ kind: 'position', from: najdorf.name });
  });

  it('starts a cleared board as a position of its own, and no game while it is illegal', () => {
    const s = useStart();
    s.loadOdds('pawn', 'white');
    s.clear();
    expect(s.summary.value).toMatchObject({ text: 'Position', bad: true });
    expect(s.opening.value).toBeNull();
  });

  it('draws a book opening at New game, so it holds no opening of its own', () => {
    const s = useStart();
    s.loadBook('8moves_v3.pgn', 'standard');
    expect(s.opening.value).toBeNull();
    expect(s.summary.value).toMatchObject({ text: '8moves_v3.pgn', bad: false });
  });

  it('starts every game from a picked book opening, until an edit makes it a position', () => {
    const s = useStart();
    s.loadBook('8moves_v3.pgn', 'standard');
    expect(s.drawsFrom.value).toBe('8moves_v3.pgn');
    const opening = { fen: undefined, moves: ['e2e4', 'c7c5'], label: 'e4 c5' };
    s.pickBook('8moves_v3.pgn', { index: 1041, opening }, 'standard');
    expect(s.drawsFrom.value).toBe('');
    expect(s.summary.value).toMatchObject({ text: '8moves_v3.pgn #1042', note: 'e4 c5' });
    expect(s.opening.value).toEqual({ ...opening, label: '8moves_v3.pgn #1042' });
    expect(s.setup.value.board).toBe('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR');
    s.press('a7', 'erase', false);
    expect(s.source.value).toEqual({ kind: 'position', from: '8moves_v3.pgn #1042' });
    expect(s.opening.value?.moves).toEqual([]);
    s.loadBook('8moves_v3.pgn', 'standard');
    expect(s.opening.value).toBeNull();
  });

  it('reads a pasted FEN, or says why not and keeps the setup', () => {
    const s = useStart();
    expect(s.paste('not a fen')).toBe('the board field is malformed');
    expect(s.setup.value).toEqual(STANDARD);
    expect(s.paste('4k3/8/8/8/8/8/8/R3K3 b Q - 0 1')).toBe('');
    expect(s.opening.value?.label).toBe('a FEN');
  });

  it('keeps each kind of start through a record, as browser storage holds it', () => {
    const roundTrip = (s: ReturnType<typeof useStart>) => {
      const back = useStart();
      expect(back.restore(JSON.parse(JSON.stringify(s.record.value)))).toBe(true);
      expect(back.source.value).toEqual(s.source.value);
      expect(back.setup.value).toEqual(s.setup.value);
      expect(back.summary.value).toEqual(s.summary.value);
    };
    const s = useStart();
    roundTrip(s);
    s.loadOdds('rook', 'white');
    s.press('h7', 'erase', false);
    roundTrip(s);
    s.paste('4k3/8/8/8/8/8/8/R3K3 b Q - 0 1');
    roundTrip(s);
    s.loadOpening(najdorf);
    roundTrip(s);
    s.loadBook('8moves_v3.pgn', 'standard');
    roundTrip(s);
    s.pickBook(
      '8moves_v3.pgn',
      { index: 4, opening: { fen: undefined, moves: ['e2e4', 'c7c5'], label: 'e4 c5' } },
      'standard',
    );
    roundTrip(s);
    s.loadBook('frc.epd', 'chess960');
    roundTrip(s);
  });

  it('starts from the standard start when a record holds no start', () => {
    const s = useStart();
    s.loadOdds('queen', 'black');
    for (const bad of [
      null,
      'odds',
      { source: { kind: 'odds', odds: 'king', giver: 'white' }, fen: STANDARD_FEN },
      { source: { kind: 'position', from: '' }, fen: 'not a fen' },
      {
        source: {
          kind: 'book',
          id: 'b.pgn',
          pick: { index: 0, opening: { moves: ['e2e5'], label: 'x' } },
        },
        fen: STANDARD_FEN,
      },
      { source: { kind: 'chess960', n: 960 }, fen: STANDARD_FEN, rules: 'chess960' },
      { source: { kind: 'standard' }, fen: STANDARD_FEN, rules: 'crazyhouse' },
    ]) {
      expect(s.restore(bad)).toBe(false);
      expect(s.source.value).toEqual({ kind: 'standard' });
    }
  });

  describe('under Chess960', () => {
    it('starts every game from a numbered start, or draws one at each New game', () => {
      const s = useStart();
      s.loadChess960(0);
      expect(s.rules.value).toBe('chess960');
      expect(s.summary.value).toMatchObject({ text: 'Chess960 #0', bad: false });
      expect(s.opening.value).toEqual({ fen: chess960Fen(0), moves: [], label: 'Chess960 #0' });
      s.loadChess960();
      expect(s.drawsEachGame.value).toBe(true);
      expect(s.opening.value).toBeNull();
      expect(s.summary.value).toMatchObject({ text: 'Chess960', note: 'Random start each game' });
      s.loadStandard();
      expect(s.rules.value).toBe('standard');
    });

    it('keeps the rules through an edit, which makes a position', () => {
      const s = useStart();
      s.loadChess960(0);
      s.press('b1', 'erase', false);
      expect(s.source.value).toEqual({ kind: 'position', from: 'Chess960 #0' });
      expect(s.summary.value.note).toBe('Chess960 · White to move · Black +3');
      expect(s.opening.value?.fen).toBe('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/B1QNNRKR w HFhf - 0 1');
      s.clear();
      expect(s.rules.value).toBe('chess960');
    });

    it('reads a pasted Shredder-FEN as Chess960, and another FEN under the rules it had', () => {
      const s = useStart();
      expect(s.paste('4k3/8/8/8/8/8/8/1R2K3 w B - 0 1')).toBe('');
      expect(s.rules.value).toBe('chess960');
      expect(s.paste('4k3/8/8/8/8/8/8/1R2K3 w Q - 0 1')).toBe('');
      expect(s.setup.value).toMatchObject({ castling: 'B', rules: 'chess960' });
      s.loadStandard();
      expect(s.paste('4k3/8/8/8/8/8/8/1R2K3 w Q - 0 1')).toBe('');
      expect(s.setup.value).toMatchObject({ castling: '', rules: 'standard' });
    });

    it('restores a Chess960 start or position with its rules, and an older record as standard', () => {
      const s = useStart();
      s.loadChess960(312);
      const numbered = s.record.value;
      s.loadChess960(0);
      s.press('b1', 'erase', false);
      const edited = s.record.value;
      s.loadChess960();
      const drawn = s.record.value;

      const t = useStart();
      expect(t.restore(numbered)).toBe(true);
      expect(t.source.value).toEqual({ kind: 'chess960', n: 312 });
      expect(t.restore(edited)).toBe(true);
      expect(t.setup.value).toMatchObject({ castling: 'HFhf', rules: 'chess960' });
      expect(t.restore(drawn)).toBe(true);
      expect(t.drawsEachGame.value).toBe(true);
      expect(t.restore({ source: { kind: 'position', from: 'FEN' }, fen: STANDARD_FEN })).toBe(
        true,
      );
      expect(t.rules.value).toBe('standard');
      expect(t.restore({ source: { kind: 'book', id: 'b.pgn' }, fen: STANDARD_FEN })).toBe(true);
      expect(t.rules.value).toBe('standard');
    });

    it('plays a book under the rules it is read with', () => {
      const s = useStart();
      s.loadBook('frc.epd', 'chess960');
      expect(s.rules.value).toBe('chess960');
      expect(s.summary.value.note).toBe('Chess960 · Random opening each game');
      const frc = 'bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1';
      s.pickBook(
        'frc.epd',
        { index: 0, opening: { fen: frc, moves: [], label: '#1' } },
        'chess960',
      );
      expect(s.setup.value).toMatchObject({ castling: 'HFhf', rules: 'chess960' });
      expect(s.opening.value?.fen).toBe(frc);
      s.loadBook('frc.epd', 'standard');
      expect(s.rules.value).toBe('standard');
    });
  });
});
