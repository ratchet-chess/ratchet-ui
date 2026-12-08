/**
 * A race's curve as the job page reads it: the cards' words, the fitted curve with its 95% band, and the axis's
 * ticks. The manager fits the parabola; this only writes it out and draws it.
 */
import { count } from '../ui/format.ts';
import type { RaceParabola, RaceStandings } from './api.ts';

/** the z of a 95% interval, as the manager's every curve interval is */
const Z = 1.96;

/** a value as the race declared it, in full */
export const valueText = (x: number): string => (Number.isInteger(x) ? count(x) : String(x));

/** a fitted value or a tick on the axis: whole above a thousand, else three significant figures */
export const axisText = (x: number): string =>
  Math.abs(x) >= 1000 ? count(Math.round(x)) : String(Number(x.toPrecision(3)));

/** the fitted curve at x, with the half-width of its 95% band from the coefficients' covariance */
export function curveAt(p: RaceParabola, x: number): { value: number; ci: number } {
  const d = x - p.center;
  const c = (i: number, j: number) => p.cov[i]?.[j] ?? 0;
  // gᵀ Σ g for g = (1, d, d²)
  const v =
    c(0, 0) +
    2 * d * c(0, 1) +
    d * d * (c(1, 1) + 2 * c(0, 2)) +
    2 * d ** 3 * c(1, 2) +
    d ** 4 * c(2, 2);
  return {
    value: p.coef[0] + p.coef[1] * d + p.coef[2] * d * d,
    ci: Z * Math.sqrt(Math.max(0, v)),
  };
}

/** the values the race declared on its axis, the base's among them when it is on the curve */
export function curveValues(race: RaceStandings): number[] {
  const xs = race.candidates.flatMap((c) => (c.value === undefined ? [] : [c.value]));
  const base = race.curve?.base;
  return base === null || base === undefined ? xs : [...xs, base];
}

/** P(χ² ≥ x) on k whole degrees of freedom, by the regularized lower gamma's series */
export function chi2Above(x: number, k: number): number {
  const a = k / 2;
  const z = x / 2;
  if (z <= 0) return 1;
  let term = 1 / a;
  let sum = term;
  for (let n = 1; n < 500 && term > sum * 1e-12; n++) {
    term *= z / (a + n);
    sum += term;
  }
  return Math.min(1, Math.max(0, 1 - Math.exp(-z + a * Math.log(z) - logGammaHalf(a)) * sum));
}

/** ln Γ(a) for a whole or half-whole a > 0, exactly, from Γ(1) = 1 and Γ(½) = √π */
function logGammaHalf(a: number): number {
  let g = Number.isInteger(a) ? 0 : 0.5 * Math.log(Math.PI);
  for (let y = Number.isInteger(a) ? 1 : 0.5; y < a; y++) g += Math.log(y);
  return g;
}

/** a parabola check below this p strains the parabola, and the page marks it */
export const STRAINED = 0.1;

/** one card: its value and the line under it */
export interface CurveCard {
  value: string;
  sub: string;
}

/** the curve's four cards, in decision order: the best edge and the width lead, the peak sits beside its check */
export interface CurveRead {
  best: CurveCard;
  width: CurveCard;
  peak: CurveCard;
  check: CurveCard & { strained: boolean };
  /** the edge the peak lies past, when it lies outside the values */
  past: 'low' | 'high' | null;
}

const NONE: CurveCard = { value: '—', sub: 'no fit yet' };

/** the cards of a race's curve */
export function curveRead(race: RaceStandings): CurveRead {
  const p = race.curve?.parabola;
  const xs = curveValues(race);
  if (!p || xs.length === 0)
    return { best: NONE, width: NONE, peak: NONE, check: { ...NONE, strained: false }, past: null };
  const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
  const best = {
    value: p.edge === 'high' ? 'High edge' : p.edge === 'low' ? 'Low edge' : 'Inside',
    sub: `of ${valueText(lo)} to ${valueText(hi)}`,
  };
  const w = p.width;
  const width =
    w.lo === null
      ? { value: '—', sub: 'not bounded' }
      : {
          value: `≥ ${axisText(w.lo)}`,
          sub: w.value === null ? '95% low · no peak' : `95% low · fit ${axisText(w.value)}`,
        };
  const at = p.peak.value;
  const past = at === null ? null : at < lo ? 'low' : at > hi ? 'high' : null;
  const peak =
    at === null
      ? { value: 'None', sub: 'not concave' }
      : past
        ? { value: `Past the ${past} edge`, sub: `fit at ${axisText(at)}` }
        : {
            value: axisText(at),
            sub:
              p.peak.lo === null || p.peak.hi === null
                ? 'interval open at 95%'
                : `95% ${axisText(p.peak.lo)} to ${axisText(p.peak.hi)}`,
          };
  const above = p.df > 0 ? chi2Above(p.chi2, p.df) : null;
  const check =
    above === null
      ? { value: '—', sub: 'unchecked: 0 df', strained: false }
      : {
          value: `χ² ${p.chi2.toFixed(1)}`,
          sub: `on ${p.df} df, p ${above.toFixed(2)}`,
          strained: above < STRAINED,
        };
  return { best, width, peak, check, past };
}

/** about `n` round ticks over lo..hi, each a multiple of 1, 2, 2.5 or 5 times a power of ten */
export function niceTicks(lo: number, hi: number, n: number): number[] {
  if (!(hi > lo)) return [];
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-9; t += step)
    out.push(Number(t.toPrecision(12)));
  return out;
}
