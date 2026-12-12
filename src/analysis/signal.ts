// Small signal-processing helpers (replaces SciPy in the browser).

export type Series = (number | null)[];

export function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function percentile(a: number[], p: number): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))));
  return s[idx];
}

export function std(a: number[]): number {
  if (a.length < 2) return 0;
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
}

/** Linearly fill gaps of at most `maxGap` frames between known values. Longer gaps stay null. */
export function fillGaps(vals: Series, maxGap: number): { values: Series; filled: boolean[] } {
  const out = [...vals];
  const filled = vals.map(() => false);
  let i = 0;
  while (i < vals.length) {
    if (vals[i] !== null) { i++; continue; }
    const start = i;
    while (i < vals.length && vals[i] === null) i++;
    const gap = i - start;
    const before = start - 1;
    const after = i;
    if (before >= 0 && after < vals.length && gap <= maxGap) {
      const a = vals[before] as number;
      const b = vals[after] as number;
      for (let k = start; k < after; k++) {
        out[k] = a + ((b - a) * (k - before)) / (after - before);
        filled[k] = true;
      }
    }
  }
  return { values: out, filled };
}

// Savitzky–Golay (quadratic) coefficients
const SG7 = [-2, 3, 6, 7, 6, 3, -2].map((c) => c / 21);
const SG5 = [-3, 12, 17, 12, -3].map((c) => c / 35);

/** Savitzky–Golay smoothing; uses a 7- or 5-point window where enough neighbours exist. */
export function smooth(vals: Series): Series {
  const n = vals.length;
  return vals.map((v, i) => {
    if (v === null) return null;
    for (const coeffs of [SG7, SG5]) {
      const h = (coeffs.length - 1) / 2;
      if (i - h < 0 || i + h >= n) continue;
      let s = 0;
      let ok = true;
      for (let k = -h; k <= h; k++) {
        const w = vals[i + k];
        if (w === null) { ok = false; break; }
        s += coeffs[k + h] * w;
      }
      if (ok) return s;
    }
    return v;
  });
}

/**
 * Estimate per-frame landmark noise (σ) from the residual between raw and smoothed values.
 * For SG7 on white noise, std(residual) ≈ 0.816σ. Real motion inflates this, so it is conservative.
 */
export function noiseSigma(raw: Series, smoothed: Series, mask?: boolean[]): number {
  const r: number[] = [];
  raw.forEach((v, i) => {
    const s = smoothed[i];
    if (v !== null && s !== null && (!mask || mask[i])) r.push(v - s);
  });
  return r.length > 10 ? std(r) / 0.816 : 0;
}

/** Noise of a smoothed (SG7) value given raw noise σ: σ·sqrt(1/3). */
export const SMOOTHED_NOISE_FACTOR = Math.sqrt(1 / 3);

/**
 * Hampel filter: a value further than k robust SDs (or `floor`) from the median of its
 * ±half-frame window is a glitch. Returns a mask of glitches; linear motion is never flagged.
 */
export function hampelOutliers(vals: Series, half = 3, k = 3, floor = 0): boolean[] {
  return vals.map((v, i) => {
    if (v === null) return false;
    const w: number[] = [];
    for (let j = Math.max(0, i - half); j <= Math.min(vals.length - 1, i + half); j++) if (vals[j] !== null) w.push(vals[j] as number);
    if (w.length < 4) return false;
    const m = median(w);
    const mad = median(w.map((x) => Math.abs(x - m)));
    return Math.abs(v - m) > Math.max(k * 1.4826 * mad, floor);
  });
}
