import { describe, expect, it } from 'vitest';
import { openOf } from './folds.ts';

describe('the open panels a stored value names', () => {
  it('keeps the known panels and folds every other', () => {
    expect(openOf('["openings","search","bracket"]')).toEqual(['search', 'openings']);
  });

  it('starts folded on nothing stored or a broken value', () => {
    expect(openOf(null)).toEqual([]);
    expect(openOf('{')).toEqual([]);
    expect(openOf('"search"')).toEqual([]);
  });
});
