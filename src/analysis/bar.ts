// Barbell tracking. In a side view the bar points at the camera, so the centre of the
// nearest weight plate IS the bar position. We find the plate as a circle (gradient Hough
// transform), starting near the lifter's upper body, then follow it frame to frame.

export interface Circle {
  x: number;
  y: number;
  r: number;
  /** fraction of the rim (in 4° bins) supported by same-polarity edges: 0..1 */
  coverage: number;
  /** 0..1, how even the plate interior is */
  uniformity?: number;
}

export interface Region {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return g;
}

/**
 * Find the strongest circle whose centre lies in `center` and radius in [rMin, rMax].
 * Edges are read from the centre region expanded by rMax.
 */
export function detectCircle(
  gray: Float32Array,
  W: number,
  H: number,
  center: Region,
  rMin: number,
  rMax: number,
  rank: "arc" | "coverage" = "arc",
): Circle | null {
  rMin = Math.max(4, Math.floor(rMin));
  rMax = Math.max(rMin + 1, Math.ceil(rMax));
  const cx0 = Math.max(1, Math.floor(center.x0));
  const cy0 = Math.max(1, Math.floor(center.y0));
  const cx1 = Math.min(W - 2, Math.ceil(center.x1));
  const cy1 = Math.min(H - 2, Math.ceil(center.y1));
  if (cx1 <= cx0 || cy1 <= cy0) return null;
  const ex0 = Math.max(1, cx0 - rMax);
  const ey0 = Math.max(1, cy0 - rMax);
  const ex1 = Math.min(W - 2, cx1 + rMax);
  const ey1 = Math.min(H - 2, cy1 + rMax);

  // Sobel gradients in the edge region
  const edges: { x: number; y: number; ux: number; uy: number }[] = [];
  let maxMag = 0;
  const mags: number[] = [];
  const grads: number[] = [];
  for (let y = ey0; y <= ey1; y++) {
    for (let x = ex0; x <= ex1; x++) {
      const i = y * W + x;
      const gx = gray[i - W + 1] + 2 * gray[i + 1] + gray[i + W + 1] - gray[i - W - 1] - 2 * gray[i - 1] - gray[i + W - 1];
      const gy = gray[i + W - 1] + 2 * gray[i + W] + gray[i + W + 1] - gray[i - W - 1] - 2 * gray[i - W] - gray[i - W + 1];
      const m = Math.hypot(gx, gy);
      if (m > maxMag) maxMag = m;
      mags.push(m);
      grads.push(x, y, gx, gy);
    }
  }
  const thr = Math.max(40, 0.18 * maxMag);
  for (let k = 0; k < mags.length; k++) {
    const m = mags[k];
    if (m < thr) continue;
    edges.push({ x: grads[4 * k], y: grads[4 * k + 1], ux: grads[4 * k + 2] / m, uy: grads[4 * k + 3] / m });
  }
  if (edges.length < 20) return null;

  // Vote for centres along both gradient directions
  const aw = cx1 - cx0 + 1;
  const ah = cy1 - cy0 + 1;
  const acc = new Float32Array(aw * ah);
  for (const e of edges) {
    for (let r = rMin; r <= rMax; r++) {
      for (const s of [-1, 1]) {
        const cx = Math.round(e.x + s * r * e.ux) - cx0;
        const cy = Math.round(e.y + s * r * e.uy) - cy0;
        if (cx >= 0 && cy >= 0 && cx < aw && cy < ah) acc[cy * aw + cx] += 1;
      }
    }
  }
  // 3x3 box blur, then keep the strongest few separated peaks as candidates.
  // Raw vote count favours cluttered backgrounds, so candidates are ranked by how
  // complete their rim is (coverage), not by votes. (Caught on the sample: the
  // vote-max picked gym clutter above the plate at the bottom of the squat.)
  const blurred = new Float32Array(aw * ah);
  for (let y = 1; y < ah - 1; y++) {
    for (let x = 1; x < aw - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += acc[(y + dy) * aw + x + dx];
      blurred[y * aw + x] = s;
    }
  }
  const peaks: { x: number; y: number; v: number }[] = [];
  for (let y = 2; y < ah - 2; y++) {
    for (let x = 2; x < aw - 2; x++) {
      const v = blurred[y * aw + x];
      if (v <= 0) continue;
      let isMax = true;
      for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) if (blurred[(y + dy) * aw + x + dx] > v) { isMax = false; break; }
      if (isMax) peaks.push({ x: x + cx0, y: y + cy0, v });
    }
  }
  peaks.sort((a, b) => b.v - a.v);
  const candidates: { x: number; y: number }[] = [];
  for (const p of peaks) {
    if (candidates.every((c) => Math.hypot(c.x - p.x, c.y - p.y) >= 8)) candidates.push(p);
    if (candidates.length >= 8) break;
  }
  let best: Circle | null = null;
  let bestScore = -1;
  // Score every candidate at its peak, then refine only the two best (refinement costs ~34 rim fits).
  const prelim = candidates
    .map((c) => { const f = fitRadius(edges, c.x, c.y, rMin, rMax); return { c, s: (rank === 'arc' ? f.coverage * f.r : f.coverage) * interiorUniformity(gray, W, H, c.x, c.y, f.r) }; })
    .sort((a, b) => b.s - a.s)
    .slice(0, 2)
    .map((p) => p.c);
  for (const c0 of prelim) {
    // Vote peaks can sit a few pixels off the true centre (gradient directions are coarse
    // on sharp edges: caught by the synthetic-plate unit test), so nudge each candidate
    // to the nearby centre with the most complete rim: coarse 2 px steps, then 1 px.
    let c = { x: c0.x, y: c0.y };
    let fit = fitRadius(edges, c.x, c.y, rMin, rMax);
    for (const step of [2, 1]) {
      const base = c;
      for (let dy = -2 * step; dy <= 2 * step; dy += step) {
        for (let dx = -2 * step; dx <= 2 * step; dx += step) {
          if (!dx && !dy) continue;
          const f = fitRadius(edges, base.x + dx, base.y + dy, rMin, rMax);
          if (f.coverage > fit.coverage) { fit = f; c = { x: base.x + dx, y: base.y + dy }; }
        }
      }
    }
    const uni = interiorUniformity(gray, W, H, c.x, c.y, fit.r);
    // Plates have a consistent-polarity rim and a fairly uniform interior; clutter does not.
    // "arc" (initial search) also prefers larger rims, because small background rings can look complete.
    const score = (rank === 'arc' ? fit.coverage * fit.r : fit.coverage) * uni;
    if (score > bestScore) { bestScore = score; best = { x: c.x, y: c.y, ...fit, uniformity: uni }; }
  }
  return best;
}

/**
 * Best radius for a given centre, and the fraction of that rim (90 bins of 4°) supported by
 * radially-aligned edges of ONE polarity (rim darker-inside or lighter-inside, not a mix).
 */
function fitRadius(edges: { x: number; y: number; ux: number; uy: number }[], cx: number, cy: number, rMin: number, rMax: number) {
  const aligned: { d: number; a: number; pol: number }[] = [];
  for (const e of edges) {
    const dx = e.x - cx;
    const dy = e.y - cy;
    const d = Math.hypot(dx, dy);
    if (d < rMin - 2 || d > rMax + 2) continue;
    const s = (dx * e.ux + dy * e.uy) / d;
    if (Math.abs(s) < 0.85) continue;
    aligned.push({ d, a: Math.atan2(dy, dx), pol: s > 0 ? 0 : 1 });
  }
  let r = rMin;
  let bestCov = 0;
  for (let rr = rMin; rr <= rMax; rr++) {
    const bins = [new Uint8Array(90), new Uint8Array(90)];
    for (const p of aligned) if (Math.abs(p.d - rr) <= 2) bins[p.pol][Math.floor(((p.a + Math.PI) / (2 * Math.PI)) * 90) % 90] = 1;
    const cov = Math.max(bins[0].reduce((s, v) => s + v, 0), bins[1].reduce((s, v) => s + v, 0)) / 90;
    if (cov > bestCov) { bestCov = cov; r = rr; }
  }
  return { r, coverage: bestCov };
}

/** 1 for a perfectly even interior, falling toward 0 as the inside gets busier (std of samples). */
function interiorUniformity(gray: Float32Array, W: number, H: number, cx: number, cy: number, r: number): number {
  const v: number[] = [];
  for (const f of [0.45, 0.6, 0.75, 0.88]) {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * 2 * Math.PI;
      const x = Math.round(cx + f * r * Math.cos(a));
      const y = Math.round(cy + f * r * Math.sin(a));
      if (x >= 0 && y >= 0 && x < W && y < H) v.push(gray[y * W + x]);
    }
  }
  if (v.length < 20) return 0;
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
  return 1 / (1 + sd / 25);
}

/**
 * The end of the bar's sleeve: a small circle near the plate's centre. Both it and the plate centre lie on the bar's
 * axis, so the offset between them shows how far the camera is from square to the bar (0 = looking straight down
 * the bar). `gray` may be a full-resolution crop; `plate` must be in the same coordinates.
 */
export function detectHub(gray: Float32Array, W: number, H: number, plate: { x: number; y: number; r: number }): Circle | null {
  // the sleeve end lies along the bar's axis; with the plate well above or below the camera it is up to ~0.45 R from
  // the plate centre (measured on the common sample while standing), so search a little beyond that
  const m = 0.55 * plate.r;
  const c = detectCircle(gray, W, H, { x0: plate.x - m, y0: plate.y - m, x1: plate.x + m, y1: plate.y + m }, 0.05 * plate.r, 0.2 * plate.r, 'coverage');
  return c && c.coverage >= 0.45 ? c : null;
}

export interface PoseHint {
  upper: Region; // where the plate should be (around the lifter's upper body)
  legLen: number; // hip-to-ankle length in canvas pixels, used to size the plate search
}

/** Frame-to-frame plate tracker with re-initialisation from the pose when lost. */
export class PlateTracker {
  private prev: Circle | null = null;
  private misses = 0;
  private readonly initCoverage: number;
  private readonly trackCoverage: number;
  constructor(initCoverage = 0.5, trackCoverage = 0.35) {
    this.initCoverage = initCoverage;
    this.trackCoverage = trackCoverage;
  }

  update(gray: Float32Array, W: number, H: number, hint: PoseHint | null): Circle | null {
    if (!this.prev) {
      if (!hint) return null;
      const c = detectCircle(gray, W, H, hint.upper, 0.2 * hint.legLen, 0.42 * hint.legLen, "arc");
      if (c && c.coverage >= this.initCoverage) {
        this.prev = c;
        this.misses = 0;
        return c;
      }
      return null;
    }
    const p = this.prev;
    const m = p.r * 0.3 + 8; // the bar moves only a few pixels per frame
    const c = detectCircle(gray, W, H, { x0: p.x - m, y0: p.y - m, x1: p.x + m, y1: p.y + m }, p.r * 0.85, p.r * 1.15, "coverage");
    if (c && c.coverage >= this.trackCoverage) {
      this.prev = { ...c, r: 0.8 * p.r + 0.2 * c.r };
      this.misses = 0;
      return c;
    }
    if (++this.misses > 10) this.prev = null; // lost: re-initialise from the pose next frame
    return null;
  }
}
