// Turns raw per-frame pose + plate detections into clean tracks, reps, measurements and
// quality checks. Pure functions (no browser APIs) so the logic is unit-testable.
import { fillGaps, hampelOutliers, median, noiseSigma, percentile, smooth, SMOOTHED_NOISE_FACTOR, type Series } from './signal';
import {
  JOINTS,
  LANDMARK_INDEX,
  type AnalysisResult,
  type BarPoint,
  type FrameOut,
  type JointName,
  type Metric,
  type PointSource,
  type QualityReport,
  type RawFrame,
  type Rep,
  type TrackedPoint,
} from './types';

export interface MeasurementConfig {
  landmark_min_visibility: number;
  max_camera_tilt_deg?: number;
  min_thigh_px?: number;
  max_gap_fill_frames: number;
  patella_top_above_knee_center: number;
  min_rep_depth_thigh_lengths: number;
  side_view_max_hip_separation: number;
  min_uncertainty: { depth_pct: number; foot_lengths: number; degrees: number };
}

interface Track {
  x: Series;
  y: Series;
  source: (PointSource | null)[];
  sigma: number; // per-frame noise (px) before smoothing, whole video
  rawX: Series; // model output before glitch removal (for local noise)
  rawY: Series;
  obs: boolean[];
}

const K = 2 * SMOOTHED_NOISE_FACTOR; // ≈95% band on a smoothed value, per unit σ
const deg = (rad: number) => (rad * 180) / Math.PI;

export function processFrames(
  raw: RawFrame[],
  video: { name: string; width: number; height: number; duration: number },
  cfg: MeasurementConfig,
  meta: { fps: number; delegate: string; secondPersonFrames: number },
): AnalysisResult {
  const n = raw.length;
  const W = video.width;
  const H = video.height;
  const warnings: string[] = [];
  const lmAt = (i: number, idx: number) => {
    const a = raw[i].lm;
    return a ? { x: a[idx * 4] * W, y: a[idx * 4 + 1] * H, z: a[idx * 4 + 2], vis: a[idx * 4 + 3] } : null;
  };
  const poseFrames = raw.filter((f) => f.lm).length;
  const poseCoverage = n ? poseFrames / n : 0;

  // ── Which side faces the camera? Higher visibility wins; if close, the nearer (smaller z) side.
  let visL = 0, visR = 0, zL = 0, zR = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    for (const j of ['hip', 'knee', 'ankle', 'heel', 'toe'] as JointName[]) {
      const l = lmAt(i, LANDMARK_INDEX[j][0]);
      const r = lmAt(i, LANDMARK_INDEX[j][1]);
      if (!l || !r) continue;
      visL += l.vis; visR += r.vis; zL += l.z; zR += r.z; cnt++;
    }
  }
  const side: 'left' | 'right' | null = cnt === 0 ? null : Math.abs(visL - visR) / cnt > 0.05 ? (visL > visR ? 'left' : 'right') : zL < zR ? 'left' : 'right';
  const sideIdx = side === 'right' ? 1 : 0;

  // ── Build smoothed tracks for the near-side joints
  const tracks = {} as Record<JointName, Track>;
  for (const j of JOINTS) {
    const xs: Series = [], ys: Series = [], vis: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = lmAt(i, LANDMARK_INDEX[j][sideIdx]);
      xs.push(p ? p.x : null); ys.push(p ? p.y : null); vis.push(p ? p.vis : 0);
    }
    // Glitches (a point jumping away from its neighbours for a frame or two) become gaps,
    // so they are interpolated and marked estimated. (Caught on the dark/noisy test video,
    // where hip spikes at the bottom created fake reps and a false "meets" for depth.)
    const gy = hampelOutliers(ys, 3, 3, 0.01 * H);
    const glitch = hampelOutliers(xs, 3, 3, 0.01 * H).map((g, i) => g || gy[i]);
    const rawX = xs.slice(), rawY = ys.slice();
    glitch.forEach((g, i) => { if (g) { xs[i] = null; ys[i] = null; } });
    const fx = fillGaps(xs, cfg.max_gap_fill_frames);
    const fy = fillGaps(ys, cfg.max_gap_fill_frames);
    const sx = smooth(fx.values), sy = smooth(fy.values);
    // Observed = confident, not gap-filled, and inside the picture. The model also predicts
    // points outside the frame (e.g. cropped-off feet), sometimes with high visibility;
    // those are guesses, so they count as estimated (caught on the feet-cropped test video).
    const inFrame = (i: number) => {
      const x = xs[i], y = ys[i];
      return x !== null && y !== null && x >= 0 && x <= W && y >= 0 && y <= H;
    };
    const obs = vis.map((v, i) => v >= cfg.landmark_min_visibility && !fx.filled[i] && !glitch[i] && inFrame(i));
    const sigma = Math.max(noiseSigma(xs, sx, obs), noiseSigma(ys, sy, obs));
    tracks[j] = {
      x: sx,
      y: sy,
      sigma,
      source: sx.map((v, i) => (v === null ? null : obs[i] ? 'observed' : 'estimated')),
      rawX, rawY, obs: vis.map((v, i) => v >= cfg.landmark_min_visibility && inFrame(i)),
    };
  }
  const pt = (j: JointName, i: number): TrackedPoint | null => {
    const t = tracks[j];
    const x = t.x[i], y = t.y[i], s = t.source[i];
    return x === null || y === null || !s ? null : { x, y, source: s };
  };

  // ── Bar track (canvas → video pixels already applied in capture)
  const bx: Series = raw.map((f) => (f.bar ? f.bar.x : null));
  const by: Series = raw.map((f) => (f.bar ? f.bar.y : null));
  const fbx = fillGaps(bx, cfg.max_gap_fill_frames);
  const fby = fillGaps(by, cfg.max_gap_fill_frames);
  const sbx = smooth(fbx.values), sby = smooth(fby.values);
  const barSigma = Math.max(noiseSigma(bx, sbx), noiseSigma(by, sby));
  const detectedBar = raw.filter((f) => f.bar).length;
  const barCoverage = n ? detectedBar / n : 0;
  const barAt = (i: number): BarPoint | null => {
    const x = sbx[i], y = sby[i];
    if (x === null || y === null) return null;
    const r = raw[i].bar?.r ?? median(raw.filter((f) => f.bar).map((f) => f.bar!.r));
    return { x, y, r, source: raw[i].bar ? 'detected' : 'interpolated', coverage: raw[i].bar?.coverage ?? 0 };
  };

  // ── Body scale: thigh and foot length (px), facing direction
  const thighs: number[] = [], feet: number[] = [], toeMinusHeel: number[] = [];
  for (let i = 0; i < n; i++) {
    const h = pt('hip', i), k = pt('knee', i), he = pt('heel', i), to = pt('toe', i);
    if (h?.source === 'observed' && k?.source === 'observed') thighs.push(Math.hypot(h.x - k.x, h.y - k.y));
    if (he?.source === 'observed' && to?.source === 'observed') { feet.push(Math.hypot(he.x - to.x, he.y - to.y)); toeMinusHeel.push(to.x - he.x); }
  }
  const thigh = thighs.length >= 5 ? median(thighs) : null;
  const foot = feet.length >= 5 ? median(feet) : null;
  const facing: 1 | -1 = toeMinusHeel.length && median(toeMinusHeel) < 0 ? -1 : 1;

  // ── Side-view check: left and right hips should overlap horizontally in a true side view
  let sideViewRatio: number | null = null;
  let floorTiltDeg: number | null = null;
  if (thigh) {
    const seps: number[] = [];
    for (let i = 0; i < n; i++) {
      const l = lmAt(i, LANDMARK_INDEX.hip[0]), r = lmAt(i, LANDMARK_INDEX.hip[1]);
      if (l && r) seps.push(Math.abs(l.x - r.x) / thigh);
    }
    sideViewRatio = seps.length ? median(seps) : null;
  }

  // ── Frames for the overlay
  const frames: FrameOut[] = raw.map((f, i) => {
    const points: FrameOut['points'] = {};
    for (const j of JOINTS) { const p = pt(j, i); if (p) points[j] = p; }
    const he = points.heel, to = points.toe;
    const midfoot: TrackedPoint | null = he && to
      ? { x: (he.x + to.x) / 2, y: (he.y + to.y) / 2, source: he.source === 'observed' && to.source === 'observed' ? 'derived' : 'estimated' }
      : null;
    return { i, t: f.t, points, midfoot, bar: barAt(i) };
  });

  // ── Quality gate
  let fatal: string | null = null;
  if (poseCoverage < 0.6) fatal = 'We could not find a person in most of the video. Make sure your whole body is in frame and well lit.';
  else if (!thigh) fatal = 'Your hip and knee were not clearly visible. Film from the side with your whole body in frame.';
  else if (sideViewRatio !== null && sideViewRatio > cfg.side_view_max_hip_separation)
    fatal = 'This does not look like a side view (both hips are clearly visible). Place the camera directly to your side, at about hip height.';
  if (!fatal && sideViewRatio !== null && sideViewRatio > 0.6 * cfg.side_view_max_hip_separation)
    warnings.push('The camera may be at an angle rather than square to your side; horizontal measurements are less reliable.');
  if (!fatal && !foot) warnings.push('Your feet were not clearly visible, so foot-based checks (midfoot, knees vs toes, heels) cannot be assessed.');
  if (!fatal && barCoverage < 0.5) warnings.push('The barbell plate was tracked in only part of the video, so bar checks may be "cannot assess".');
  if (meta.secondPersonFrames > 0.3 * n) warnings.push('Another person appears in the video; the app analysed the largest person in frame.');

  // ── Reps from hip height
  const reps: Rep[] = [];
  const metrics: AnalysisResult['metrics'] = {};
  if (!fatal && thigh) {
    const hipY = tracks.hip.y;
    const known = hipY.filter((v): v is number => v !== null);
    const standing = percentile(known, 5);
    const d = hipY.map((v) => (v === null ? null : (v - standing) / thigh));
    // Camera tilt: while standing, flat feet should give a level heel→toe line. A tilted
    // camera shifts every horizontal comparison (bar vs midfoot, knee vs toe) by
    // height × sin(tilt), so beyond the limit those checks are not judged.
    const levels: number[] = [];
    for (let i = 0; i < n; i++) {
      const he = pt('heel', i), to = pt('toe', i);
      if (d[i] !== null && (d[i] as number) < 0.1 && he?.source === 'observed' && to?.source === 'observed')
        levels.push(deg(Math.atan2(to.y - he.y, (to.x - he.x) * facing)));
    }
    floorTiltDeg = levels.length >= 5 ? median(levels) : null;
    const tiltLimit = cfg.max_camera_tilt_deg ?? 6;
    if (floorTiltDeg !== null && Math.abs(floorTiltDeg) > tiltLimit)
      warnings.push(`The camera looks tilted (the floor line under your feet is about ${Math.abs(floorTiltDeg).toFixed(0)}° off level), so position and angle checks are not judged; only hip drive (a change of angle) is. Level the camera.`);
    const tilted = floorTiltDeg !== null && Math.abs(floorTiltDeg) > tiltLimit;
    // Too few pixels on the body: on a 240×426 copy of the sample (thigh ≈ 51 px) the model
    // agreed with itself mirrored and still put the hip ~27% of thigh length too low.
    const minThigh = cfg.min_thigh_px ?? 100;
    const small = thigh < minThigh;
    if (small) warnings.push(`You are small in the picture (thigh about ${Math.round(thigh)} pixels; at least ${minThigh} needed), so body-position checks are not judged. Record at 720p or higher with your whole body filling most of the frame height.`);
    reps.push(...findReps(d, cfg.min_rep_depth_thigh_lengths, Math.round(0.25 * meta.fps), Math.round(1.0 * meta.fps)));
    if (!reps.length) fatal = 'No squat repetitions were found. The hips need to travel down and back up clearly during the video.';
    for (const rep of reps) {
      // Noise is judged over this rep, not just the whole video: a burst of jitter near the
      // bottom must widen this rep's uncertainty (raw model output, glitches included).
      const repTracks = {} as Record<JointName, Track>;
      for (const j of JOINTS) {
        const t = tracks[j];
        const a = rep.start, b = rep.end + 1;
        const local = Math.max(noiseSigma(t.rawX.slice(a, b), t.x.slice(a, b), t.obs.slice(a, b)), noiseSigma(t.rawY.slice(a, b), t.y.slice(a, b), t.obs.slice(a, b)));
        repTracks[j] = { ...t, sigma: Math.max(t.sigma, local) };
      }
      metrics[rep.index] = repMetrics(rep, d as number[], frames, repTracks, { sbx, raw, barSigma }, { thigh, foot, facing, tilted, tiltDeg: floorTiltDeg, small, minThigh }, cfg, pt);
    }
  }

  const quality: QualityReport = {
    fatal,
    warnings,
    poseCoverage,
    barCoverage,
    sideViewRatio,
    floorTiltDeg,
    side,
    facing,
    thighPx: thigh,
    footPx: foot,
    delegate: meta.delegate,
    analysisFps: meta.fps,
  };
  return { video, frames, reps, metrics, quality, timings: {} };
}

/** Peaks in normalised hip depth, merged unless the hips rise at least halfway between them. */
export function findReps(dIn: Series, minDepth: number, minPhaseFrames = 0, minGapFrames = 0): Rep[] {
  // Frames with no pose are unknown, not "standing": bridge them linearly for segmentation only.
  // (Treating them as 0 split one rep into several on the feet-cropped test video.)
  const d = bridgeNulls(dIn);
  const n = d.length;
  let peaks: number[] = [];
  for (let i = 1; i < n - 1; i++) if (d[i] >= minDepth && d[i] >= d[i - 1] && d[i] > d[i + 1]) peaks.push(i);
  // merge peaks that are not separated by a real rise
  let merged = true;
  while (merged && peaks.length > 1) {
    merged = false;
    for (let k = 0; k < peaks.length - 1; k++) {
      const a = peaks[k], b = peaks[k + 1];
      let valley = Infinity;
      for (let i = a; i <= b; i++) valley = Math.min(valley, d[i]);
      // Merge unless the hips clearly rose between the two bottoms AND they are at least
      // minGapFrames apart (1 s): real reps need a stand-up in between. A ~6-frame tracking
      // glitch split one rep on the low-resolution test video.
      if (valley > 0.5 * Math.min(d[a], d[b]) || b - a < minGapFrames) {
        peaks.splice(d[a] >= d[b] ? k + 1 : k, 1);
        merged = true;
        break;
      }
    }
  }
  const startThr = 0.12;
  const reps = peaks.map((peak, k) => {
    const lo = k > 0 ? valleyBetween(d, peaks[k - 1], peak) : 0;
    const hi = k < peaks.length - 1 ? valleyBetween(d, peak, peaks[k + 1]) : n - 1;
    // Bottom = the deepest (smoothed, glitch-filtered) hip position. Judging depth at the
    // deepest point means the app never calls a rep shallow when it was deeper elsewhere.
    // (A "middle of the plateau" rule was tried and dropped: on a paused bottom it picked
    // an arbitrary frame half a second away.)
    const p = peak;
    let s = p;
    while (s > lo && d[s] >= startThr) s--;
    let e = p;
    while (e < hi && d[e] >= startThr) e++;
    // Was the bottom really seen? If the video starts or ends partway through the rep, the
    // deepest point recorded may just be where the video stops (found on a live recording
    // stopped mid-descent: "depth does not meet" was judged at a frame that wasn't the bottom).
    // Require the hips to be seen at least 0.2 thigh lengths higher, at least minPhaseFrames
    // before and after the bottom, ignoring the two edge frames where smoothing is unreliable.
    const edge = 2, minRise = 0.2;
    const lowest = (a: number, z: number) => { let m = Infinity; for (let i = Math.max(a, edge); i <= Math.min(z, n - 1 - edge); i++) m = Math.min(m, d[i]); return m; };
    const descentSeen = d[s] < startThr || d[p] - lowest(s, p - minPhaseFrames) >= minRise;
    const ascentSeen = d[e] < startThr || d[p] - lowest(p + minPhaseFrames, e) >= minRise;
    return {
      index: k + 1,
      start: s,
      bottom: p,
      end: e,
      complete: d[s] < startThr && d[e] < startThr,
      bottomConfirmed: descentSeen && ascentSeen,
      depthThighLengths: d[p],
    };
  });
  // A real descent or ascent takes time. A "rep" that drops or rises in under minPhaseFrames
  // (0.25 s) is a tracking glitch: on the dark/noisy test video the pose jumped for ~10 frames
  // and produced a 2-frame "descent". Phases cut off by the video's start/end are not judged.
  return reps
    .filter((r) => !((d[r.start] < startThr && r.bottom - r.start < minPhaseFrames) || (d[r.end] < startThr && r.end - r.bottom < minPhaseFrames)))
    .map((r, k) => ({ ...r, index: k + 1 }));
}

function valleyBetween(d: number[], a: number, b: number): number {
  let m = a;
  for (let i = a; i <= b; i++) if (d[i] < d[m]) m = i;
  return m;
}

type PtFn = (j: JointName, i: number) => TrackedPoint | null;

function repMetrics(
  rep: Rep,
  d: number[],
  frames: FrameOut[],
  tracks: Record<JointName, Track>,
  bar: { sbx: Series; raw: RawFrame[]; barSigma: number },
  scale: { thigh: number; foot: number | null; facing: 1 | -1; tilted: boolean; tiltDeg: number | null; small: boolean; minThigh: number },
  cfg: MeasurementConfig,
  pt: PtFn,
): Record<string, Metric> {
  const { thigh, foot, facing } = scale;
  const b = rep.bottom;
  const tAt = (i: number) => frames[i].t;
  const range: number[] = [];
  for (let i = rep.start; i <= rep.end; i++) range.push(i);
  const out: Record<string, Metric> = {};
  const fl = 'foot lengths';
  const minU = cfg.min_uncertainty;
  const empty = (unit: string, reason: string, inputs: Metric['inputs'] = []): Metric => ({ value: null, unit, frame: b, time: tAt(b), uncertainty: 0, inputs, reason });
  const observedShare = (j: JointName) => range.filter((i) => tracks[j].source[i] === 'observed').length / range.length;

  // Depth
  {
    const hip = pt('hip', b), knee = pt('knee', b);
    if (!hip || !knee) out.hip_below_patella_top_pct = empty('% of thigh length', 'Hip or knee not found at the bottom of the rep.');
    else {
      const kneeTopY = knee.y - cfg.patella_top_above_knee_center * thigh;
      const u = Math.max(minU.depth_pct, (K * Math.hypot(tracks.hip.sigma, tracks.knee.sigma) / thigh) * 100);
      out.hip_below_patella_top_pct = {
        value: ((hip.y - kneeTopY) / thigh) * 100,
        unit: '% of thigh length',
        frame: b,
        time: tAt(b),
        uncertainty: u,
        inputs: [{ name: 'hip', source: hip.source }, { name: 'knee', source: knee.source }, { name: 'kneecap top', source: 'derived' }],
        note: 'Positive = hip below the estimated top of the kneecap.',
        extra: { hip_below_knee_center_pct: ((hip.y - knee.y) / thigh) * 100, knee_top_y: kneeTopY, hip_x: hip.x, hip_y: hip.y, knee_x: knee.x, knee_y: knee.y },
      };
    }
  }

  // Bar vs midfoot, and bar path
  const barFrames = range.filter((i) => bar.sbx[i] !== null);
  const barShare = barFrames.length / range.length;
  const detectedShare = range.filter((i) => bar.raw[i].bar).length / range.length;
  const barSource = detectedShare >= 0.8 ? 'detected' : 'interpolated';
  const mids = range.filter((i) => frames[i].midfoot?.source === 'derived').map((i) => frames[i].midfoot!.x);
  const footShare = Math.min(observedShare('heel'), observedShare('toe'));
  const footSource: PointSource = footShare >= 0.6 ? 'observed' : 'estimated';
  if (!foot || mids.length < 5) {
    out.bar_midfoot_worst_offset_fl = empty(fl, 'The heel and toe were not visible enough to locate the midfoot.');
  } else if (barShare < 0.8) {
    out.bar_midfoot_worst_offset_fl = empty(fl, `The bar was tracked in only ${Math.round(barShare * 100)}% of this rep.`);
  } else {
    const mid = median(mids);
    let worst = barFrames[0];
    let worstOff = 0;
    for (const i of barFrames) {
      const off = (((bar.sbx[i] as number) - mid) * facing) / foot;
      if (Math.abs(off) > Math.abs(worstOff)) { worstOff = off; worst = i; }
    }
    const atBottom = bar.sbx[b] !== null ? (((bar.sbx[b] as number) - mid) * facing) / foot : NaN;
    const midSigma = Math.hypot(tracks.heel.sigma, tracks.toe.sigma) / 2 / Math.sqrt(mids.length);
    out.bar_midfoot_worst_offset_fl = {
      value: worstOff,
      unit: fl,
      frame: worst,
      time: tAt(worst),
      uncertainty: Math.max(minU.foot_lengths, (K * Math.hypot(bar.barSigma, midSigma)) / foot),
      inputs: [{ name: 'bar (plate centre)', source: barSource }, { name: 'heel', source: footSource }, { name: 'toe', source: footSource }, { name: 'midfoot', source: 'derived' }],
      note: 'Largest horizontal distance between the bar and the midfoot during the rep (+ = toward the toes).',
      extra: { offset_at_bottom_fl: atBottom, midfoot_x: mid },
    };
  }
  if (!foot) out.bar_path_drift_fl = empty(fl, 'Foot length unknown (feet not visible), so drift cannot be scaled.');
  else if (barShare < 0.8) out.bar_path_drift_fl = empty(fl, `The bar was tracked in only ${Math.round(barShare * 100)}% of this rep.`);
  else {
    const xs = barFrames.map((i) => bar.sbx[i] as number);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    out.bar_path_drift_fl = {
      value: (maxX - minX) / foot,
      unit: fl,
      frame: barFrames[xs.indexOf(facing === 1 ? maxX : minX)],
      time: tAt(barFrames[xs.indexOf(facing === 1 ? maxX : minX)]),
      uncertainty: Math.max(minU.foot_lengths, (K * bar.barSigma * Math.SQRT2) / foot),
      inputs: [{ name: 'bar (plate centre)', source: barSource }],
      note: 'Total side-to-side travel of the bar during the rep.',
    };
  }

  // Back angle: hip → shoulder if the shoulder is clearly visible, otherwise hip → bar (proxy)
  const useShoulder = observedShare('shoulder') >= 0.8;
  const topAt = (i: number): TrackedPoint | null => {
    if (useShoulder) return pt('shoulder', i);
    const x = bar.sbx[i];
    const fb = frames[i].bar;
    return x !== null && fb ? { x: fb.x, y: fb.y, source: 'proxy' } : null;
  };
  const angleAt = (i: number): number | null => {
    const hip = pt('hip', i), top = topAt(i);
    if (!hip || !top) return null;
    return deg(Math.atan2(hip.y - top.y, Math.abs(top.x - hip.x)));
  };
  const angleU = (i: number) => {
    const hip = pt('hip', i), top = topAt(i);
    if (!hip || !top) return minU.degrees;
    const len = Math.hypot(hip.x - top.x, hip.y - top.y);
    const s = Math.hypot(tracks.hip.sigma, useShoulder ? tracks.shoulder.sigma : bar.barSigma) * SMOOTHED_NOISE_FACTOR;
    return Math.max(minU.degrees, 2 * deg(Math.atan(s / len)));
  };
  const topName = useShoulder ? 'shoulder' : 'bar used as upper-back point';
  {
    const a = angleAt(b), hip = pt('hip', b), top = topAt(b);
    if (a === null || !hip || !top) out.back_angle_bottom_deg = empty('degrees', 'Hip or upper-back point not found at the bottom.');
    else out.back_angle_bottom_deg = {
      value: a,
      unit: 'degrees above horizontal',
      frame: b,
      time: tAt(b),
      // a small camera tilt (below the limit) adds directly to an absolute angle
      uncertainty: Math.hypot(angleU(b), scale.tiltDeg ?? 0),
      inputs: [{ name: 'hip', source: hip.source }, { name: topName, source: top.source }],
      note: useShoulder ? 'Torso line from hip to shoulder.' : 'Shoulder hidden (usually by the plate), so the torso line runs from hip to bar.',
    };
  }
  // Hip drive: torso rise during the first 30% of the ascent
  {
    let f: number | null = null;
    for (let i = b + 1; i <= rep.end; i++) if (d[i] <= 0.7 * d[b]) { f = i; break; }
    const a0 = angleAt(b), a1 = f !== null ? angleAt(f) : null;
    if (f === null || a0 === null || a1 === null) out.early_ascent_back_angle_change_deg = empty('degrees', 'The early ascent was not tracked (rep incomplete or torso line missing).');
    else out.early_ascent_back_angle_change_deg = {
      value: a1 - a0,
      unit: 'degrees of torso rise',
      frame: f,
      time: tAt(f),
      uncertainty: Math.max(minU.degrees, Math.SQRT2 * angleU(b)),
      inputs: [{ name: 'hip', source: pt('hip', b)!.source }, { name: topName, source: topAt(b)!.source }],
      note: `Back angle ${a0.toFixed(0)}° at the bottom → ${a1.toFixed(0)}° once the hips had risen 30%.`,
      extra: { angle_bottom: a0, angle_early_ascent: a1, bottom_frame: b },
    };
  }

  // Knee vs toe at the bottom
  {
    const knee = pt('knee', b);
    const toes = range.filter((i) => tracks.toe.source[i] === 'observed').map((i) => tracks.toe.x[i] as number);
    if (!knee || !foot || toes.length < 5) out.knee_ahead_of_toe_fl = empty(fl, 'Knee or toe not visible enough at the bottom.');
    else out.knee_ahead_of_toe_fl = {
      value: ((knee.x - median(toes)) * facing) / foot,
      unit: fl,
      frame: b,
      time: tAt(b),
      uncertainty: Math.max(minU.foot_lengths, (K * Math.hypot(tracks.knee.sigma, tracks.toe.sigma / Math.sqrt(toes.length))) / foot),
      inputs: [{ name: 'knee', source: knee.source }, { name: 'toe', source: footSource }],
      note: 'Knee joint centre relative to the toe tip (+ = knee in front).',
    };
  }

  // Heel lift
  {
    const heelYs = range.map((i) => tracks.heel.y[i]);
    const base = heelYs.slice(0, 5).filter((v): v is number => v !== null);
    const heelSource: PointSource = observedShare('heel') >= 0.6 ? 'observed' : 'estimated';
    if (!foot || base.length < 3) out.heel_lift_fl = empty(fl, 'Heel not visible enough to measure.');
    else {
      const baseline = median(base);
      let worst = rep.start;
      let lift = -Infinity;
      range.forEach((i, k) => { const y = heelYs[k]; if (y !== null && baseline - y > lift) { lift = baseline - y; worst = i; } });
      out.heel_lift_fl = {
        value: lift / foot,
        unit: fl,
        frame: worst,
        time: tAt(worst),
        uncertainty: Math.max(minU.foot_lengths, (K * tracks.heel.sigma * Math.SQRT2) / foot),
        inputs: [{ name: 'heel', source: heelSource }],
        note: 'Largest rise of the heel above its starting height during the rep.',
      };
    }
  }
  if (!rep.bottomConfirmed) {
    const why = 'The video starts or ends partway through this rep, so its bottom was not seen clearly (the hips were not seen going down to it and back up). Record each rep from standing to standing.';
    for (const k of Object.keys(out)) out[k] = { ...out[k], value: null, reason: why };
  }
  if (scale.small) {
    const why = `You are small in the picture (thigh about ${Math.round(scale.thigh)} pixels; at least ${scale.minThigh} needed), so the body points are not precise enough.`;
    for (const k of ['hip_below_patella_top_pct', 'back_angle_bottom_deg', 'knee_ahead_of_toe_fl', 'early_ascent_back_angle_change_deg']) {
      if (out[k]) out[k] = { ...out[k], value: null, reason: why };
    }
  }
  if (scale.tilted) {
    // A tilted picture shifts front-to-back positions, relative heights (depth) and absolute
    // angles (back angle). A change of angle (hip drive) is unaffected, so it is kept.
    const why = `The camera is tilted about ${Math.abs(scale.tiltDeg ?? 0).toFixed(0)}° (floor line under the feet), which shifts positions and angles in the picture. Level the camera.`;
    for (const k of ['bar_midfoot_worst_offset_fl', 'bar_path_drift_fl', 'knee_ahead_of_toe_fl', 'hip_below_patella_top_pct', 'back_angle_bottom_deg']) {
      if (out[k]) out[k] = { ...out[k], value: null, reason: why };
    }
  }
  return out;
}

/** Linear interpolation across every gap (ends take the nearest known value); all-null → zeros. */
export function bridgeNulls(v: Series): number[] {
  const known = v.map((x, i) => (x === null ? -1 : i)).filter((i) => i >= 0);
  if (!known.length) return v.map(() => 0);
  return v.map((x, i) => {
    if (x !== null) return x;
    let a = -1, b = -1;
    for (const k of known) { if (k < i) a = k; else { b = k; break; } }
    if (a < 0) return v[b] as number;
    if (b < 0) return v[a] as number;
    return (v[a] as number) + (((v[b] as number) - (v[a] as number)) * (i - a)) / (b - a);
  });
}

/**
 * Mirror check: re-measure each rep's bottom on the model's answer for the mirrored picture.
 * Where the two disagree, the measurement's uncertainty becomes at least the disagreement.
 */
export function applyMirrorCheck(result: AnalysisResult, raw: RawFrame[], mirrored: Map<number, Float32Array | null>, cfg: MeasurementConfig): void {
  const q = result.quality;
  if (!q.thighPx || !q.side) return;
  const thigh = q.thighPx, foot = q.footPx, facing = q.facing;
  const W = result.video.width, H = result.video.height;
  const si = q.side === 'right' ? 1 : 0;
  const P = (a: Float32Array, j: JointName) => ({ x: a[LANDMARK_INDEX[j][si] * 4] * W, y: a[LANDMARK_INDEX[j][si] * 4 + 1] * H });
  const fns: Record<string, (a: Float32Array) => number | null> = {
    hip_below_patella_top_pct: (a) => ((P(a, 'hip').y - (P(a, 'knee').y - cfg.patella_top_above_knee_center * thigh)) / thigh) * 100,
    back_angle_bottom_deg: (a) => { const h = P(a, 'hip'), s = P(a, 'shoulder'); return deg(Math.atan2(h.y - s.y, Math.abs(s.x - h.x))); },
    knee_ahead_of_toe_fl: (a) => (foot ? ((P(a, 'knee').x - P(a, 'toe').x) * facing) / foot : null),
  };
  for (const rep of result.reps) {
    const ms = result.metrics[rep.index];
    if (!ms) continue;
    for (const [key, f] of Object.entries(fns)) {
      const m = ms[key];
      if (!m || m.value === null) continue;
      if (key === 'back_angle_bottom_deg' && !m.inputs.some((i) => i.name === 'shoulder')) continue; // proxy: skip
      const deltas: number[] = [];
      for (const i of [rep.bottom - 1, rep.bottom, rep.bottom + 1]) {
        const o = raw[i]?.lm, mi = mirrored.get(i);
        if (!o || !mi) continue;
        const a = f(o), b = f(mi);
        if (a !== null && b !== null) deltas.push(b - a);
      }
      if (!deltas.length) continue;
      const d = median(deltas);
      m.extra = { ...(m.extra ?? {}), mirror_check_delta: d };
      if (Math.abs(d) > m.uncertainty) {
        m.uncertainty = Math.abs(d);
        m.note = `Re-checked on the mirrored picture, the pose model's answer moved by ${Math.abs(d) < 1 ? Math.abs(d).toFixed(2) : Math.abs(d).toFixed(0)} ${m.unit}, so the uncertainty is at least that.`;
      }
    }
  }
}
