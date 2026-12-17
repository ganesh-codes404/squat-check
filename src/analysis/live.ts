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
  ankle: { x: number; y: number } | null;
  shinPx: number | null;
  kneeDeg: number | null; // hip–knee–ankle angle, 180 = straight leg
  thighTiltDeg: number | null; // thigh vs vertical, 0 = hip straight above the knee
  plate: boolean;
}

export type CheckId = 'lifter' | 'body' | 'side' | 'size' | 'plate' | 'level';
export interface LiveCheck { id: CheckId; label: string; state: 'ok' | 'warn' | 'bad' | 'pending'; detail: string }

const BODY: JointName[] = ['shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe'];
// What separates a squat from a walking step: a step swings the thigh up to about 35° from vertical and bends the
// knee to about 120°; squats measured 45–65° and 70–105° (live readings of a clip with a walk-out and squats).
const MIN_THIGH_TILT = 40;
const MAX_BENT_KNEE = 110;
const deg = (r: number) => (r * 180) / Math.PI;

export function readFrame(t: number, pose: Landmark[] | null, w: number, h: number, cfg: MeasurementConfig, plate: boolean): LiveReading {
  const empty: LiveReading = { t, found: false, side: 0, missing: BODY, thighPx: null, sideRatio: null, hipY: null, footTiltDeg: null, ankle: null, shinPx: null, kneeDeg: null, thighTiltDeg: null, plate };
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
  const ankle = seen('ankle') ? P('ankle') : null;
  const shinPx = ankle && seen('knee') ? Math.hypot(ankle.x - knee.x, ankle.y - knee.y) : null;
  let kneeDeg: number | null = null;
  if (ankle && thighPx && shinPx) {
    const cos = ((hip.x - knee.x) * (ankle.x - knee.x) + (hip.y - knee.y) * (ankle.y - knee.y)) / (thighPx * shinPx);
    kneeDeg = deg(Math.acos(Math.max(-1, Math.min(1, cos))));
  }
  const thighTiltDeg = thighPx ? deg(Math.atan2(Math.abs(hip.x - knee.x), knee.y - hip.y)) : null;
  return { t, found: true, side, missing, thighPx, sideRatio, hipY: seen('hip') ? hip.y : null, footTiltDeg, ankle, shinPx, kneeDeg, thighTiltDeg, plate };
}

/**
 * Counts reps from the hip's drop below standing height, in thigh lengths, using the same
 * thresholds as the full analysis: a rep must go deeper than `minDepth` (0.35) and it ends when
 * the hips are back within 0.12 of standing. `accept` has the last word on a finished movement
 * (walking also lowers and raises the hips in the picture).
 */
export class RepCounter {
  reps = 0;
  phase: 'standing' | 'descending' | 'ascending' = 'standing';
  bottoms: number[] = [];
  maxDrop = 0;
  private startT = 0;
  private bottomT = 0;
  constructor(private minDepth = 0.35, private endDepth = 0.12, private turn = 0.08,
    private accept: (startT: number, endT: number) => boolean = () => true) {}

  update(t: number, drop: number | null): void {
    if (drop === null) return;
    switch (this.phase) {
      case 'standing':
        if (drop > this.endDepth) { this.phase = 'descending'; this.maxDrop = drop; this.startT = t; this.bottomT = t; }
        break;
      case 'descending':
        if (drop > this.maxDrop) { this.maxDrop = drop; this.bottomT = t; }
        else if (drop < this.endDepth) this.phase = 'standing'; // a shallow dip, not a rep
        else if (this.maxDrop >= this.minDepth && drop < this.maxDrop - this.turn) this.phase = 'ascending';
        break;
      case 'ascending':
        if (drop > this.maxDrop) { this.phase = 'descending'; this.maxDrop = drop; this.bottomT = t; }
        else if (drop < this.endDepth) {
          if (this.accept(this.startT, t)) { this.reps++; this.bottoms.push(this.bottomT); }
          this.phase = 'standing';
        }
        break;
    }
  }

  /** For display: "bottom" while the hips are near their lowest point of a deep-enough descent. */
  displayPhase(drop: number | null): 'standing' | 'descending' | 'bottom' | 'ascending' {
    if (this.phase === 'descending' && drop !== null && this.maxDrop >= this.minDepth && drop >= this.maxDrop - 0.03) return 'bottom';
    return this.phase;
  }

  /** Drop the movement in progress without counting it. */
  cancel(): void { this.phase = 'standing'; this.maxDrop = 0; }

  reset(): void { this.reps = 0; this.bottoms = []; this.phase = 'standing'; this.maxDrop = 0; }
}

/** Keeps the recent readings and turns them into the framing checklist, the rep count and a trace. */
export class LiveAnalyser {
  readonly readings: LiveReading[] = [];
  readonly reps: RepCounter;
  private smoothY: number | null = null;
  private lastT = 0;
  private planted: { x: number; y: number; shin: number } | null = null; // where the feet are standing
  private plantedSince = 0;
  lastDrop: number | null = null;
  readonly trace: { t: number; drop: number | null }[] = [];

  constructor(private cfg: MeasurementConfig) {
    this.reps = new RepCounter(cfg.min_rep_depth_thigh_lengths, undefined, undefined, (start, end) => this.isSquat(start, end));
  }

  /**
   * Somewhere in the movement the legs must really fold: two frames with the thigh tipped past MIN_THIGH_TILT, or
   * the knee bent past MAX_BENT_KNEE. Any part of it counts, because a plate often hides the hip or knee at the bottom.
   */
  private isSquat(start: number, end: number): boolean {
    return this.readings.filter((r) => r.t >= start && r.t <= end
      && ((r.thighTiltDeg ?? 0) >= MIN_THIGH_TILT || (r.kneeDeg ?? 180) <= MAX_BENT_KNEE)).length >= 2;
  }

  /**
   * Walking moves the ankles or changes the shin's size in the picture; a squat does neither (same limits as the
   * full analysis). When the feet move, the movement in progress is not a rep, and standing height is learned
   * again at the new spot. Medians over 0.4 s, so one bad frame can't cancel a real rep.
   */
  private checkFeet(thigh: number | null, dt: number): void {
    const w = this.readings.filter((r) => r.t >= this.lastT - 0.4 && r.ankle && r.shinPx);
    if (w.length < 3 || !thigh) return;
    const now = { x: median(w.map((r) => r.ankle!.x)), y: median(w.map((r) => r.ankle!.y)), shin: median(w.map((r) => r.shinPx!)) };
    if (!this.planted) { this.planted = now; return; }
    const shift = Math.max(Math.abs(now.x - this.planted.x), Math.abs(now.y - this.planted.y)) / thigh;
    const size = Math.max(now.shin / this.planted.shin, this.planted.shin / now.shin);
    const walked = shift > (this.cfg.max_ankle_shift_thigh_lengths ?? 0.3) || size > (this.cfg.max_size_change ?? 1.3);
    const since = walked ? w[0].t : this.settledSince(thigh);
    if (since === null) {
      // while standing, follow small drift (pose noise, shuffling) so it can't add up to a "step" mid-squat
      if (this.reps.phase === 'standing') {
        const a = 1 - Math.exp(-dt / 1.5), p = this.planted;
        this.planted = { x: p.x + a * (now.x - p.x), y: p.y + a * (now.y - p.y), shin: p.shin + a * (now.shin - p.shin) };
      }
      return;
    }
    this.planted = now;
    this.plantedSince = since;
    this.reps.cancel();
  }

  /**
   * Standing still on straight legs, but below the standing height learned so far: that height came from the last
   * steps of a walk, so it is learned again from here. Null when there is nothing to correct.
   */
  private settledSince(thigh: number): number | null {
    const standing = this.standingY();
    const w = this.readings.filter((r) => r.t >= this.lastT - 1 && r.hipY !== null && r.kneeDeg !== null);
    if (standing === null || w.length < 5 || w[w.length - 1].t - w[0].t < 0.7) return null;
    const hips = w.map((r) => r.hipY as number);
    const still = (Math.max(...hips) - Math.min(...hips)) / thigh < 0.1;
    const straight = median(w.map((r) => r.kneeDeg as number)) > (this.cfg.max_bottom_knee_angle_deg ?? 150);
    return still && straight && (median(hips) - standing) / thigh > 0.1 ? w[0].t : null;
  }

  /** Standing hip height: 5th percentile of recent hip heights (the highest the hips get), as in the full analysis. */
  private standingY(): number | null {
    const ys = this.readings.filter((r) => r.hipY !== null && r.t >= Math.max(this.lastT - 20, this.plantedSince)).map((r) => r.hipY as number);
    return ys.length >= 5 ? percentile(ys, 5) : null;
  }

  private thigh(): number | null {
    const th = this.readings.filter((r) => r.thighPx !== null && r.t >= Math.max(this.lastT - 10, this.plantedSince)).map((r) => r.thighPx as number);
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
    this.checkFeet(this.thigh(), dt);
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
