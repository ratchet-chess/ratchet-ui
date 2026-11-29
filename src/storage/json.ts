/** Minimal runtime JSON record validators shared by OPFS record, bundle, and rating parsers. */

export type Rec = Record<string, unknown>;

/** Whether `x` is a non-null, non-array plain object record. */
export const isRec = (x: unknown): x is Rec =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** Asserts that `x` is a JSON object record, throwing with `what` otherwise. */
export function reqRec(x: unknown, what: string): Rec {
  if (!isRec(x)) throw new Error(`${what} is not an object`);
  return x;
}

/** Reads required string field `k` from `r`, throwing if missing or not a string. */
export function reqStr(r: Rec, k: string): string {
  const v = r[k];
  if (typeof v !== 'string') throw new Error(`${k} is not a string`);
  return v;
}

/** Reads required finite number field `k` from `r`, throwing if missing or non-finite. */
export function reqNum(r: Rec, k: string): number {
  const v = r[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${k} is not a number`);
  return v;
}

/** Reads optional finite number field `k` from `r`, returning `null` if absent or non-finite. */
export function optNum(r: Rec, k: string): number | null {
  const v = r[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
