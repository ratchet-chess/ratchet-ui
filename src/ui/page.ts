/** Pure pagination math shared by paginated lists and tables. `size <= 0` means all rows. */

/** Number of pages (at least 1) for `total` rows at `size` per page (`0` = all). */
export function pageCount(total: number, size: number): number {
  if (size <= 0 || total <= 0) return 1;
  return Math.ceil(total / size);
}

/** Clamps a 0-based page index into `[0, pages - 1]`. */
export function clampPage(page: number, pages: number): number {
  return Math.min(Math.max(0, pages - 1), Math.max(0, page));
}

/** Starting row index of `page` (0-based), clamped to valid pages; `0` when showing all. */
export function pageOffset(total: number, page: number, size: number): number {
  if (size <= 0) return 0;
  return clampPage(page, pageCount(total, size)) * size;
}

/** Returns the rows visible on `page` at `size` per page (`0` = all). */
export function slicePage<T>(rows: readonly T[], page: number, size: number): readonly T[] {
  if (size <= 0) return rows;
  const start = pageOffset(rows.length, page, size);
  return rows.slice(start, start + size);
}

/** Keeps the top visible row in view when switching page size (`0` = all). */
export function remapPage(page: number, prevSize: number, nextSize: number): number {
  if (nextSize <= 0 || prevSize <= 0) return 0;
  return Math.floor((Math.max(0, page) * prevSize) / nextSize);
}

/** 0-based page holding item `index` at `size` per page (`0` when not found or showing all). */
export function pageOfIndex(index: number, size: number): number {
  if (index < 0 || size <= 0) return 0;
  return Math.floor(index / size);
}
