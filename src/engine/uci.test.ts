import { describe, expect, it } from 'vitest';
import { applyFenFields, applyGoForm } from './uci.ts';

describe('applyGoForm', () => {
  const forms = {
    depth: 'depth {n} movetime 1000000',
    movetime: null,
    nodes: 'wtime 1000000000 btime 1000000000 nodes {n}',
  };

  it("puts a lone limit in the engine's own go line", () => {
    expect(applyGoForm('depth 12', forms)).toBe('depth 12 movetime 1000000');
    expect(applyGoForm('nodes 200000', forms)).toBe(
      'wtime 1000000000 btime 1000000000 nodes 200000',
    );
  });

  it('sends the limits as they are with no form, a null form, or other limits', () => {
    expect(applyGoForm('movetime 1000', forms)).toBe('movetime 1000');
    expect(applyGoForm('depth 12', undefined)).toBe('depth 12');
    expect(applyGoForm('depth 12', { nodes: 'nodes {n}' })).toBe('depth 12');
    expect(applyGoForm('wtime 1000 btime 1000', forms)).toBe('wtime 1000 btime 1000');
  });
});

describe('applyFenFields', () => {
  const fen = 'rnbqkb1r/pp1p1ppp/2p2n2/8/3P4/5Q2/PPP2PPP/RNB1KBNR w KQkq - 0 1';
  const four = 'rnbqkb1r/pp1p1ppp/2p2n2/8/3P4/5Q2/PPP2PPP/RNB1KBNR w KQkq -';

  it("cuts a FEN to the engine's fields and keeps its moves", () => {
    expect(applyFenFields(`fen ${fen} moves f1d3 d7d5`, 4)).toBe(`fen ${four} moves f1d3 d7d5`);
    expect(applyFenFields(`fen ${fen}`, 4)).toBe(`fen ${four}`);
  });

  it('sends the position as it is with no fields or no FEN', () => {
    expect(applyFenFields(`fen ${fen} moves f1d3`, undefined)).toBe(`fen ${fen} moves f1d3`);
    expect(applyFenFields('startpos moves e2e4', 4)).toBe('startpos moves e2e4');
  });
});
