import { describe, expect, it } from 'vitest';
import { cloneName, formatShort, formatText } from './show.ts';

describe('cloneName', () => {
  it('numbers a clone after the highest number taken', () => {
    expect(cloneName('Swiss of 5', ['Swiss of 5'])).toBe('Swiss of 5 (2)');
    expect(cloneName('Swiss of 5', ['Swiss of 5', 'Swiss of 5 (2)', 'Swiss of 5 (4)'])).toBe(
      'Swiss of 5 (5)',
    );
  });

  it('counts a clone of a clone from the first name', () => {
    expect(cloneName('Swiss of 5 (2)', ['Swiss of 5', 'Swiss of 5 (2)'])).toBe('Swiss of 5 (3)');
  });

  it('leaves names that only start alike alone', () => {
    expect(cloneName('a vs b', ['a vs b', 'a vs bc (7)', 'a vs b (x)'])).toBe('a vs b (2)');
  });
});

describe('formatText and formatShort', () => {
  it('formats placement and multi-elim with proper pluralization', () => {
    expect(
      formatText({
        kind: 'placement',
        candidates: 1,
        rungElos: [2000, 2400],
        hints: [null],
        probePairs: 2,
        settlePairs: 4,
        settleOpponents: 4,
      }),
    ).toBe('placement, 1 candidate vs 2 rungs');
    expect(
      formatShort({
        kind: 'placement',
        candidates: 3,
        rungElos: [2000, 2400],
        hints: [null, null, null],
        probePairs: 2,
        settlePairs: 4,
        settleOpponents: 4,
      }),
    ).toBe('placement, 3 engines');
    expect(formatText({ kind: 'multielim', pairs: 1, losses: 1, maxRounds: 4 })).toBe(
      'multi-elim, 1 loss, 1 pair a round, up to 4 rounds',
    );
    expect(formatText({ kind: 'multielim', pairs: 2, losses: 3, maxRounds: 6 })).toBe(
      'multi-elim, 3 losses, 2 pairs a round, up to 6 rounds',
    );
    expect(formatShort({ kind: 'multielim', pairs: 2, losses: 3, maxRounds: 6 })).toBe(
      'multi-elim, 3L',
    );
  });
});
