import { describe, expect, it } from 'vitest';
import type { RaceParabola, RaceStandings } from './api.ts';
import { axisText, chi2Above, curveAt, curveRead, niceTicks, valueText } from './curve.ts';

const parabola = (over: Partial<RaceParabola> = {}): RaceParabola => ({
  center: 100,
  coef: [0, 0.16, -0.004],
  cov: [
    [0, 0, 0],
    [0, 0.00012, -0.0000004],
    [0, -0.0000004, 0.000000012],
  ],
  chi2: 2.1,
  df: 3,
  peak: { value: 120, lo: 114.2, hi: 126.9 },
  width: { value: 15.81, lo: 15.2, hi: 16.5 },
  edge: null,
  ...over,
});

const race = (p: RaceParabola | undefined, base: number | null = 100): RaceStandings => ({
  unit: 'Elo',
  candidates: [
    { name: 'a', games: 900, read: { value: 1.6, ci: 4 }, gap: null, value: 130 },
    { name: 'b', games: 900, read: { value: -8, ci: 4 }, gap: 1, value: 70 },
    { name: 'c', games: 900, read: { value: 3, ci: 4 }, gap: 1 },
  ],
  drop: { games: 1000, at: 2.77, open: true },
  curve: { axis: 'K', base, ...(p ? { parabola: p } : {}) },
});

describe("a race's curve", () => {
  it('writes axis values whole above a thousand, else to three figures', () => {
    expect(axisText(10838)).toBe('10,838');
    expect(axisText(40)).toBe('40');
    expect(axisText(94.058)).toBe('94.1');
    expect(axisText(0.51823)).toBe('0.518');
  });

  it('writes a declared value in full', () => {
    expect(valueText(10838)).toBe('10,838');
    expect(valueText(112.5)).toBe('112.5');
    expect(valueText(0.1875)).toBe('0.1875');
  });

  it('reads the curve and its band from the coefficients, with no width at a fixed base', () => {
    const p = parabola();
    expect(curveAt(p, 100)).toEqual({ value: 0, ci: 0 });
    const at = curveAt(p, 130);
    expect(at.value).toBeCloseTo(1.2, 9);
    // var = 30² · 1.2e-4 + 2 · 30³ · (−4e-7) + 30⁴ · 1.2e-8
    expect(at.ci).toBeCloseTo(1.96 * Math.sqrt(0.108 - 0.0216 + 0.00972), 9);
  });

  it('gives the χ² tail at known points', () => {
    expect(chi2Above(3.841, 1)).toBeCloseTo(0.05, 3);
    expect(chi2Above(2, 2)).toBeCloseTo(Math.exp(-1), 9);
    expect(chi2Above(0, 3)).toBe(1);
  });

  it('leads with the best edge and the width, and gives a closed peak its interval', () => {
    const r = curveRead(race(parabola()));
    expect(r.best).toEqual({ value: 'Inside', sub: 'of 70 to 130' });
    expect(r.width).toEqual({ value: '≥ 15.2', sub: '95% low · fit 15.8' });
    expect(r.peak).toEqual({ value: '120', sub: '95% 114 to 127' });
    expect(r.check.value).toBe('χ² 2.1');
    expect(r.check.strained).toBe(false);
    expect(r.past).toBeNull();
  });

  it('names a peak past an edge, an open peak, a curve that is not concave, and an unchecked fit', () => {
    const past = curveRead(
      race(parabola({ peak: { value: 600, lo: null, hi: null }, edge: 'high' })),
    );
    expect(past.best.value).toBe('High edge');
    expect(past.peak).toEqual({ value: 'Past the high edge', sub: 'fit at 600' });
    expect(past.past).toBe('high');
    const open = curveRead(race(parabola({ peak: { value: 120, lo: null, hi: null } })));
    expect(open.peak.sub).toBe('interval open at 95%');
    const flat = curveRead(
      race(
        parabola({
          peak: { value: null, lo: null, hi: null },
          width: { value: null, lo: 18.5, hi: null },
          df: 0,
        }),
      ),
    );
    expect(flat.peak).toEqual({ value: 'None', sub: 'not concave' });
    expect(flat.width).toEqual({ value: '≥ 18.5', sub: '95% low · no peak' });
    expect(flat.check).toEqual({ value: '—', sub: 'unchecked: 0 df', strained: false });
  });

  it('marks a strained parabola, and reads the values without a base off the curve', () => {
    expect(curveRead(race(parabola({ chi2: 9, df: 1 }))).check.strained).toBe(true);
    expect(curveRead(race(parabola(), null)).best.sub).toBe('of 70 to 130');
    expect(curveRead(race(parabola({ peak: { value: 60, lo: null, hi: null } }), null)).past).toBe(
      'low',
    );
  });

  it('shows no read before the fit carries a parabola', () => {
    expect(curveRead(race(undefined)).best).toEqual({ value: '—', sub: 'no fit yet' });
  });

  it('puts round ticks over a range', () => {
    expect(niceTicks(-34, 9, 5)).toEqual([-30, -20, -10, 0]);
    expect(niceTicks(5600, 11300, 6)).toEqual([6000, 7000, 8000, 9000, 10000, 11000]);
    expect(niceTicks(1, 1, 4)).toEqual([]);
  });
});
