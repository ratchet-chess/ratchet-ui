import { describe, expect, it } from 'vitest';
import { applyGoForm } from './uci.ts';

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
