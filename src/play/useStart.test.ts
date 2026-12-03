import { describe, expect, it } from 'vitest';
import { STANDARD } from '../chess/start.ts';
import { useStart } from './useStart.ts';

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
    s.loadBook('8moves_v3.pgn');
    expect(s.opening.value).toBeNull();
    expect(s.summary.value).toMatchObject({ text: '8moves_v3.pgn', bad: false });
  });

  it('starts every game from a picked book opening, until an edit makes it a position', () => {
    const s = useStart();
    s.loadBook('8moves_v3.pgn');
    expect(s.drawsFrom.value).toBe('8moves_v3.pgn');
    const opening = { fen: undefined, moves: ['e2e4', 'c7c5'], label: 'e4 c5' };
    s.pickBook('8moves_v3.pgn', { index: 1041, opening });
    expect(s.drawsFrom.value).toBe('');
    expect(s.summary.value).toMatchObject({ text: '8moves_v3.pgn #1042', note: 'e4 c5' });
    expect(s.opening.value).toEqual({ ...opening, label: '8moves_v3.pgn #1042' });
    expect(s.setup.value.board).toBe('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR');
    s.press('a7', 'erase', false);
    expect(s.source.value).toEqual({ kind: 'position', from: '8moves_v3.pgn #1042' });
    expect(s.opening.value?.moves).toEqual([]);
    s.loadBook('8moves_v3.pgn');
    expect(s.opening.value).toBeNull();
  });

  it('reads a pasted FEN, or says why not and keeps the setup', () => {
    const s = useStart();
    expect(s.paste('not a fen')).toBe('the board field is malformed');
    expect(s.setup.value).toEqual(STANDARD);
    expect(s.paste('4k3/8/8/8/8/8/8/R3K3 b Q - 0 1')).toBe('');
    expect(s.opening.value?.label).toBe('a FEN');
  });
});
