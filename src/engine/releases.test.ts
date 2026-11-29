import { describe, expect, it } from 'vitest';
import { latestMetaTag, latestTags, metaRevisionOf, releaseOf } from './releases';

describe('releaseOf', () => {
  it('reads a first release as revision 1 of its own id', () => {
    expect(releaseOf('stockfish-19')).toEqual({ id: 'stockfish-19', revision: 1 });
    expect(releaseOf('stash-15.3')).toEqual({ id: 'stash-15.3', revision: 1 });
  });

  it('reads a revision tag as its folder and number', () => {
    expect(releaseOf('stash-15.3-r2')).toEqual({ id: 'stash-15.3', revision: 2 });
    expect(releaseOf('pawnocchio-2.0-r12')).toEqual({ id: 'pawnocchio-2.0', revision: 12 });
  });

  it('takes no revision below 2 or with a leading zero', () => {
    expect(releaseOf('stockfish-19-r1')).toEqual({ id: 'stockfish-19-r1', revision: 1 });
    expect(releaseOf('stockfish-19-r02')).toEqual({ id: 'stockfish-19-r02', revision: 1 });
  });
});

describe('latestTags', () => {
  it('keeps the highest revision of each folder, compared as numbers, and skips meta-r<N> tags', () => {
    const tags = [
      'stash-15.3',
      'stash-15.3-r10',
      'stash-15.3-r3',
      'stash-15.30',
      'clovis-iii',
      'meta-r1',
      'meta-r2',
    ];
    expect(latestTags(tags)).toEqual(
      new Map([
        ['stash-15.3', 'stash-15.3-r10'],
        ['stash-15.30', 'stash-15.30'],
        ['clovis-iii', 'clovis-iii'],
      ]),
    );
  });
});

describe('metaRevisionOf and latestMetaTag', () => {
  it('parses meta-r<N> bundle tags from 1 and finds the highest revision', () => {
    expect(metaRevisionOf('meta-r1')).toBe(1);
    expect(metaRevisionOf('meta-r12')).toBe(12);
    expect(metaRevisionOf('meta-r0')).toBeUndefined();
    expect(metaRevisionOf('meta-r01')).toBeUndefined();
    expect(metaRevisionOf('stockfish-10')).toBeUndefined();
    expect(latestMetaTag(['stockfish-10', 'meta-r2', 'meta-r10', 'meta-r3'])).toBe('meta-r10');
    expect(latestMetaTag(['stockfish-10'])).toBeUndefined();
  });
});
