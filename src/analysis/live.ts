// Live camera mode: per-frame framing checks and a rep counter, computed from raw pose points.
// No DOM here, so it can be unit-tested. Nothing in this file decides a criterion: verdicts
// only come from the full analysis of the recording (pipeline.ts), exactly as for an upload.
import { median, percentile } from './signal';
import type { MeasurementConfig } from './process';
import { LANDMARK_INDEX, type JointName } from './types';

export interface Landmark { x: number; y: number; visibility?: number }

/** What one camera frame tells us (video pixels; y grows downward). */
export interface LiveReading {
  t: number; // seconds since the session started
  found: boolean;
  side: 0 | 1; // which body side faces the camera (index into LANDMARK_INDEX pairs)
  missing: JointName[]; // body points of that side that are not clearly visible inside the picture
  thighPx: number | null;
  sideRatio: number | null; // gap between left and right hip, in thigh lengths (0 = perfectly side-on)
  hipY: number | null;
  footTiltDeg: number | null; // heel→toe line vs horizontal
  plate: boolean;
}

export type CheckId = 'lifter' | 'body' | 'side' | 'size' | 'plate' | 'level';
export interface LiveCheck { id: CheckId; label: string; state: 'ok' | 'warn' | 'bad' | 'pending'; detail: string }

const BODY: JointName[] = ['shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe'];
const deg = (r: number) => (r * 180) / Math.PI;

export function readFrame(t: number, pose: Landmark[] | null, w: number, h: number, cfg: MeasurementConfig, plate: boolean): LiveReading {
  const empty: LiveReading = { t, found: false, side: 0, missing: BODY, thighPx: null, sideRatio: null, hipY: null, footTiltDeg: null, plate };
  if (!pose) return empty;
  const vis = (k: number) => pose[k]?.visibility ?? 0;
  const score = (si: 0 | 1) => (['shoulder', 'hip', 'knee', 'ankle'] as JointName[]).reduce((s, j) => s + vis(LANDMARK_INDEX[j][si]), 0);
  const side: 0 | 1 = score(1) > score(0) ? 1 : 0;
  const P = (j: JointName) => { const l = pose[LANDMARK_INDEX[j][side]]; return { x: l.x * w, y: l.y * h }; };
  const seen = (j: JointName) => {
    const l = pose[LANDMARK_INDEX[j][side]];
    return (l.visibility ?? 0) >= cfg.landmark_min_visibility && l.x >= 0.005 && l.x <= 0.995 && l.y >= 0.005 && l.y <= 0.995;
  };
  const missing = BODY.filter((j) => !seen(j));
  const hip = P('hip'), knee = P('knee');
  const thighPx = seen('hip') && seen('knee') ? Math.hypot(hip.x - knee.x, hip.y - knee.y) : null;
  const lh = pose[LANDMARK_INDEX.hip[0]], rh = pose[LANDMARK_INDEX.hip[1]];
  const sideRatio = thighPx ? Math.abs(lh.x - rh.x) * w / thighPx : null;
  let footTiltDeg: number | null = null;
  if (seen('heel') && seen('toe')) {
    const he = P('heel'), to = P('toe');
    footTiltDeg = deg(Math.atan2(to.y - he.y, Math.abs(to.x - he.x)));
  }
  return { t, found: true, side, missing, thighPx, sideRatio, hipY: seen('hip') ? hip.y : null, footTiltDeg, plate };
}

/**
 * Counts reps from the hip's drop below standing height, in thigh lengths, using the same
 * thresholds as the full analysis: a rep must go deeper than `minDepth` (0.35) and it ends when
 * the hips are back within 0.12 of standing.
 */
export class RepCounter {
  reps = 0;
  phase: 'standing' | 'descending' | 'ascending' = 'standing';
  bottoms: number[] = [];
  maxDrop = 0;
  private bottomT = 0;
  constructor(private minDepth = 0.35, private endDepth = 0.12, private turn = 0.08) {}

  update(t: number, drop: number | null): void {
    if (drop === null) return;
    switch (this.phase) {
      case 'standing':
        if (drop > this.endDepth) { this.phase = 'descending'; this.maxDrop = drop; this.bottomT = t; }
        break;
      case 'descending':
        if (drop > this.maxDrop) { this.maxDrop = drop; this.bottomT = t; }
        else if (drop < this.endDepth) this.phase = 'standing'; // a shallow dip, not a rep
        else if (this.maxDrop >= this.minDepth && drop < this.maxDrop - this.turn) this.phase = 'ascending';
        break;
      case 'ascending':
        if (drop > this.maxDrop) { this.phase = 'descending'; this.maxDrop = drop; this.bottomT = t; }
        else if (drop < this.endDepth) { this.reps++; this.bottoms.push(this.bottomT); this.phase = 'standing'; }
        break;
    }
  }

  /** For display: "bottom" while the hips are near their lowest point of a deep-enough descent. */
  displayPhase(drop: number | null): 'standing' | 'descending' | 'bottom' | 'ascending' {
    if (this.phase === 'descending' && drop !== null && this.maxDrop >= this.minDepth && drop >= this.maxDrop - 0.03) return 'bottom';
    return this.phase;
  }

  reset(): void { this.reps = 0; this.bottoms = []; this.phase = 'standing'; this.maxDrop = 0; }
}

/** Keeps the recent readings and turns them into the framing checklist, the rep count and a trace. */
export class LiveAnalyser {
  readonly readings: LiveReading[] = [];
  readonly reps: RepCounter;
  private smoothY: number | null = null;
  private lastT = 0;
  lastDrop: number | null = null;
  readonly trace: { t: number; drop: number | null }[] = [];

  constructor(private cfg: MeasurementConfig) {
    this.reps = new RepCounter(cfg.min_rep_depth_thigh_lengths);
  }

  /** Standing hip height: 5th percentile of recent hip heights (the highest the hips get), as in the full analysis. */
  private standingY(): number | null {
    const ys = this.readings.filter((r) => r.hipY !== null && r.t >= this.lastT - 20).map((r) => r.hipY as number);
    return ys.length >= 5 ? percentile(ys, 5) : null;
  }

  private thigh(): number | null {
    const th = this.readings.filter((r) => r.thighPx !== null && r.t >= this.lastT - 10).map((r) => r.thighPx as number);
    return th.length >= 3 ? median(th) : null;
  }

  push(r: LiveReading): void {
    const dt = Math.max(0, r.t - this.lastT);
    this.lastT = r.t;
    this.readings.push(r);
    while (this.readings.length && this.readings[0].t < r.t - 25) this.readings.shift();
    // Light smoothing of the hip height (time constant 0.1 s), whatever the camera frame rate.
    if (r.hipY !== null) {
      const a = this.smoothY === null ? 1 : 1 - Math.exp(-dt / 0.1);
      this.smoothY = this.smoothY === null ? r.hipY : this.smoothY + a * (r.hipY - this.smoothY);
    }
    const standing = this.standingY(), thigh = this.thigh();
    const drop = r.hipY !== null && this.smoothY !== null && standing !== null && thigh ? (this.smoothY - standing) / thigh : null;
    this.lastDrop = drop;
    this.reps.update(r.t, drop);
    this.trace.push({ t: r.t, drop });
    while (this.trace.length && this.trace[0].t < r.t - 15) this.trace.shift();
  }

  checks(): LiveCheck[] {
    const cfg = this.cfg;
    const recent = (s: number) => this.readings.filter((r) => r.t >= this.lastT - s);
    const w = recent(1.5);
    const frac = (rs: LiveReading[], f: (r: LiveReading) => boolean) => (rs.length ? rs.filter(f).length / rs.length : 0);
    const found = frac(w, (r) => r.found);
    const out: LiveCheck[] = [];

    out.push(w.length === 0 ? { id: 'lifter', label: 'Lifter in view', state: 'pending', detail: 'waiting for frames' }
      : found >= 0.6 ? { id: 'lifter', label: 'Lifter in view', state: 'ok', detail: `found in ${Math.round(found * 100)}% of frames` }
      : { id: 'lifter', label: 'Lifter in view', state: 'bad', detail: 'step into the picture' });

    const seenW = w.filter((r) => r.found);
    if (!seenW.length) {
      for (const [id, label] of [['body', 'Whole body in frame'], ['side', 'Side-on to the camera'], ['size', 'Big enough in the picture'], ['plate', 'Barbell plate found'], ['level', 'Camera level']] as [CheckId, string][])
        out.push({ id, label, state: 'pending', detail: '—' });
      return out;
    }

    const allIn = frac(seenW, (r) => r.missing.length === 0);
    const missing = [...new Set(seenW.flatMap((r) => r.missing))];
    out.push(allIn >= 0.8 ? { id: 'body', label: 'Whole body in frame', state: 'ok', detail: 'head to toes visible' }
      : { id: 'body', label: 'Whole body in frame', state: 'bad', detail: `not clearly seen: ${missing.join(', ')}` });

    const ratios = seenW.map((r) => r.sideRatio).filter((v): v is number => v !== null);
    const maxSep = cfg.side_view_max_hip_separation;
    // between the angled-view limit and the maximum, the analysis judges only hip drive, so that is not "ok" either
    const angled = cfg.side_view_oblique_hip_separation ?? 0.6 * maxSep;
    if (!ratios.length) out.push({ id: 'side', label: 'Side-on to the camera', state: 'pending', detail: 'need hips and knees' });
    else {
      const sr = median(ratios);
      out.push({ id: 'side', label: 'Side-on to the camera', state: sr > angled ? 'bad' : sr > 0.8 * angled ? 'warn' : 'ok',
        detail: `hip gap ${sr.toFixed(2)} thigh ${sr > angled ? '>' : '≤'} ${angled}${sr > maxSep ? ': turn side-on' : sr > angled ? ': at an angle, only hip drive would be judged; turn side-on' : sr > 0.8 * angled ? ': slightly angled' : ''}` });
    }

    const thigh = this.thigh();
    const minT = cfg.min_thigh_px ?? 0;
    if (thigh === null) out.push({ id: 'size', label: 'Big enough in the picture', state: 'pending', detail: 'need hips and knees' });
    else out.push({ id: 'size', label: 'Big enough in the picture', state: thigh >= minT ? 'ok' : 'bad',
      detail: `thigh ${thigh.toFixed(0)} px ${thigh >= minT ? '≥' : '<'} ${minT}${thigh >= minT ? '' : ': move closer or use a higher resolution'}` });

    const p = frac(recent(2), (r) => r.plate);
    out.push({ id: 'plate', label: 'Barbell plate found', state: p >= 0.5 ? 'ok' : 'warn',
      detail: p >= 0.5 ? `tracked in ${Math.round(p * 100)}% of frames` : 'no round plate seen: bar checks will say cannot assess' });

    const standing = this.standingY();
    const levels = thigh && standing !== null
      ? this.readings.filter((r) => r.footTiltDeg !== null && r.hipY !== null && (r.hipY - standing) / thigh < 0.1).map((r) => r.footTiltDeg as number)
      : [];
    const maxTilt = cfg.max_camera_tilt_deg ?? 6;
    if (levels.length < 5) out.push({ id: 'level', label: 'Camera level', state: 'pending', detail: 'stand still with feet visible' });
    else {
      const tilt = median(levels);
      out.push({ id: 'level', label: 'Camera level', state: Math.abs(tilt) <= maxTilt ? 'ok' : 'bad',
        detail: `floor line ${tilt.toFixed(1)}° ${Math.abs(tilt) <= maxTilt ? '≤' : '>'} ${maxTilt}°${Math.abs(tilt) <= maxTilt ? '' : ': level the camera'}` });
    }
    return out;
  }
}
