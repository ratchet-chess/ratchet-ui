import { describe, expect, it } from 'vitest';
import { clampPage, pageCount, pageOffset, pageOfIndex, remapPage, slicePage } from './page.ts';

describe('page helpers', () => {
  it('computes page counts for finite sizes and All (0)', () => {
    expect(pageCount(0, 10)).toBe(1);
    expect(pageCount(10, 10)).toBe(1);
    expect(pageCount(11, 10)).toBe(2);
    expect(pageCount(38, 10)).toBe(4);
    expect(pageCount(38, 25)).toBe(2);
    expect(pageCount(38, 0)).toBe(1);
  });

  it('clamps page indices into valid bounds', () => {
    expect(clampPage(-2, 4)).toBe(0);
    expect(clampPage(2, 4)).toBe(2);
    expect(clampPage(9, 4)).toBe(3);
    expect(clampPage(0, 0)).toBe(0);
  });

  it('computes offsets and slices rows without overflowing', () => {
    const rows = Array.from({ length: 15 }, (_, i) => i + 1);
    expect(pageOffset(15, 0, 10)).toBe(0);
    expect(pageOffset(15, 1, 10)).toBe(10);
    expect(pageOffset(15, 5, 10)).toBe(10);
    expect(pageOffset(15, 1, 0)).toBe(0);

    expect(slicePage(rows, 0, 10)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(slicePage(rows, 1, 10)).toEqual([11, 12, 13, 14, 15]);
    expect(slicePage(rows, 9, 10)).toEqual([11, 12, 13, 14, 15]);
    expect(slicePage(rows, 1, 0)).toEqual(rows);
  });

  it('remaps page to keep the top row in view on size change', () => {
    expect(remapPage(0, 10, 25)).toBe(0);
    expect(remapPage(2, 10, 25)).toBe(0); // row 20 falls on page 0 of 25
    expect(remapPage(3, 10, 25)).toBe(1); // row 30 falls on page 1 of 25
    expect(remapPage(1, 25, 10)).toBe(2); // row 25 falls on page 2 of 10
    expect(remapPage(2, 10, 0)).toBe(0);
    expect(remapPage(0, 0, 10)).toBe(0);
  });

  it('finds the page holding a given index', () => {
    expect(pageOfIndex(-1, 10)).toBe(0);
    expect(pageOfIndex(0, 10)).toBe(0);
    expect(pageOfIndex(9, 10)).toBe(0);
    expect(pageOfIndex(10, 10)).toBe(1);
    expect(pageOfIndex(27, 10)).toBe(2);
    expect(pageOfIndex(27, 0)).toBe(0);
  });
});
