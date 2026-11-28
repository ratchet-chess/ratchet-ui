import { describe, expect, it } from 'vitest';
import { latestTags, releaseOf } from './releases';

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
  it('keeps the highest revision of each folder, compared as numbers', () => {
    const tags = ['stash-15.3', 'stash-15.3-r10', 'stash-15.3-r3', 'stash-15.30', 'clovis-iii'];
    expect(latestTags(tags)).toEqual(
      new Map([
        ['stash-15.3', 'stash-15.3-r10'],
        ['stash-15.30', 'stash-15.30'],
        ['clovis-iii', 'clovis-iii'],
      ]),
    );
  });
});
