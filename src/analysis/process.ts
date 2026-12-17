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
  /** hip gap ÷ thigh above this (but below the maximum) = camera at an angle: only hip drive is judged */
  side_view_oblique_hip_separation?: number;
  /** within one rep: the ankle moving up or down more than this (thigh lengths) = the camera or the feet moved */
  max_ankle_shift_thigh_lengths?: number;
  /** within one rep: the shin or the plate changing size (90th ÷ 10th percentile) more than this = the camera moved or zoomed */
  max_size_change?: number;
  min_uncertainty: { depth_pct: number; foot_lengths: number; degrees: number };
  /** the plate is nearer the camera than the feet; see criteria.yaml */
  bar_perspective?: { k_min: number; k_max: number; allowance_without_bar_end_fl: number; drift_scale_uncertainty: number; min_plate_radius_px?: number };
  /** a "bottom" with the knee straighter than this (all three leg points seen) is not a squat: walking the bar out */
  max_bottom_knee_angle_deg?: number;
  /** a squat tips the thigh at least this far from vertical, or bends the knee to max_fold_knee_angle_deg, somewhere in the rep */
  min_fold_thigh_tilt_deg?: number;
  max_fold_knee_angle_deg?: number;
}

const DEFAULT_PERSPECTIVE = { k_min: 1.0, k_max: 1.9, allowance_without_bar_end_fl: 0.25, drift_scale_uncertainty: 0.2, min_plate_radius_px: 60 };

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
  rawIn: RawFrame[],
  video: { name: string; width: number; height: number; duration: number },
  cfg: MeasurementConfig,
  meta: { fps: number; delegate: string; secondPersonFrames: number },
): AnalysisResult {
  const n = rawIn.length;
  const W = video.width;
  const H = video.height;
  const warnings: string[] = [];
  // A barbell goes up and down with the lifter. A circle that stays put while the hips travel is something in the
  // background, not the bar. (Caught on a bodyweight-squat video: a medicine ball on a shelf was tracked as the
  // plate in every frame and "bar over midfoot" came out "does not meet".)
  const spread = (v: (number | null)[]) => { const k = v.filter((x): x is number => x !== null); return k.length >= 10 ? percentile(k, 95) - percentile(k, 5) : 0; };
  const hipSpread = spread(rawIn.map((f) => (f.lm ? ((f.lm[LANDMARK_INDEX.hip[0] * 4 + 1] + f.lm[LANDMARK_INDEX.hip[1] * 4 + 1]) / 2) * H : null)));
  const barSpread = spread(rawIn.map((f) => f.bar?.y ?? null));
  const barIsStatic = rawIn.some((f) => f.bar) && hipSpread > 0 && barSpread < 0.3 * hipSpread;
  // The bar sits on the lifter's upper back, so its plate is centred near the shoulders: well within one torso length
  // (shoulders to hips) of them. A plate further away belongs to something else. (Caught on a split-screen video of two
  // lifters: the pose was the left lifter and the plate the right lifter's, ~5 torso lengths away, and "bar over
  // midfoot" came out "does not meet" by 8 foot lengths on 11 reps.)
  const offBody = rawIn.map((f) => {
    if (!f.bar || !f.lm) return false;
    const P = (idx: number) => ({ x: f.lm![idx * 4] * W, y: f.lm![idx * 4 + 1] * H });
    const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const sh = mid(P(LANDMARK_INDEX.shoulder[0]), P(LANDMARK_INDEX.shoulder[1])), hp = mid(P(LANDMARK_INDEX.hip[0]), P(LANDMARK_INDEX.hip[1]));
    const torso = Math.hypot(sh.x - hp.x, sh.y - hp.y);
    return torso > 0 && Math.hypot(f.bar.x - sh.x, f.bar.y - sh.y) > torso;
  });
  const offBodyCount = offBody.filter(Boolean).length;
  const offBodyMostly = offBodyCount > 0.5 * rawIn.filter((f) => f.bar && f.lm).length;
  const raw = barIsStatic || offBodyCount ? rawIn.map((f, i) => (barIsStatic || offBody[i] ? { ...f, bar: null } : f)) : rawIn;
  if (barIsStatic) warnings.push('A round object was tracked, but it did not move up and down with you, so it is not your barbell; bar checks are not judged. Make sure the weight plate on the bar is in view.');
  else if (offBodyMostly) warnings.push("The weight plate that was found is not on your shoulders (another lifter's bar, or a plate on a rack or the floor), so it was not used. Film one lifter at a time with the plate on your bar in view.");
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

  // ── Bar track (canvas → video pixels already applied in capture)
  const bx: Series = raw.map((f) => (f.bar ? f.bar.x : null));
  const by: Series = raw.map((f) => (f.bar ? f.bar.y : null));
  const fbx = fillGaps(bx, cfg.max_gap_fill_frames);
  const fby = fillGaps(by, cfg.max_gap_fill_frames);
  const sbx = smooth(fbx.values), sby = smooth(fby.values);
  const barSigma = Math.max(noiseSigma(bx, sbx), noiseSigma(by, sby));
  const detectedBar = raw.filter((f) => f.bar).length;
  const barCoverage = n ? detectedBar / n : 0;
  // The near plate sits at the end of the bar, between the camera and the body, so a body point inside its circle
  // is hidden: the model's position there is a guess, however confident it says it is. (Caught on the common
  // sample: the shoulder was behind the plate at every bottom but counted as observed.)
  const plateR = detectedBar ? median(raw.filter((f) => f.bar).map((f) => f.bar!.r)) : null;
  const behindPlate = (i: number, x: number, y: number): boolean => {
    const b = raw[i].bar;
    const px = b ? b.x : fbx.values[i], py = b ? b.y : fby.values[i], r = b ? b.r : plateR;
    return px !== null && py !== null && r !== null && Math.hypot(x - px, y - py) < 0.96 * r;
  };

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
    // Observed = confident, not gap-filled, inside the picture and not behind the plate. The model also predicts
    // points outside the frame (e.g. cropped-off feet), sometimes with high visibility;
    // those are guesses, so they count as estimated (caught on the feet-cropped test video).
    const inFrame = (i: number) => {
      const x = xs[i], y = ys[i];
      return x !== null && y !== null && x >= 0 && x <= W && y >= 0 && y <= H;
    };
    const hidden = (i: number) => rawX[i] !== null && rawY[i] !== null && behindPlate(i, rawX[i] as number, rawY[i] as number);
    const obs = vis.map((v, i) => v >= cfg.landmark_min_visibility && !fx.filled[i] && !glitch[i] && inFrame(i) && !hidden(i));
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

  const barAt = (i: number): BarPoint | null => {
    const x = sbx[i], y = sby[i];
    if (x === null || y === null) return null;
    const r = raw[i].bar?.r ?? median(raw.filter((f) => f.bar).map((f) => f.bar!.r));
    return { x, y, r, source: raw[i].bar ? 'detected' : 'interpolated', coverage: raw[i].bar?.coverage ?? 0, hub: raw[i].bar?.hub ?? null };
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
  // Between a square side view and "not a side view" the camera is at an angle: front-to-back distances are
  // shortened, sideways offsets (the other foot, the plate at the end of the bar) mix in, and the hip and knee are
  // at different distances from the camera. (Caught on four YouTube clips filmed from 30–45° off the side, at a
  // hip-gap ratio of 0.29–0.31, against 0.05–0.17 for every square view: they gave impossible values such as the
  // bar two foot-lengths from the midfoot.)
  const oblique = !fatal && sideViewRatio !== null && sideViewRatio > (cfg.side_view_oblique_hip_separation ?? 0.27);
  if (oblique)
    warnings.push('The camera is at an angle to your side rather than square to it, which distorts positions and angles in the picture, so only hip drive (a change of angle) is judged. Place the camera directly to your side, at about hip height.');
  if (!fatal && !foot) warnings.push('Your feet were not clearly visible, so foot-based checks (midfoot, knees vs toes, heels) cannot be assessed.');
  if (!fatal && barCoverage < 0.5 && !barIsStatic) warnings.push('The barbell plate was tracked in only part of the video, so bar checks may be "cannot assess".');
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
    // In an angled view the heel→toe line is not level even with a level camera, and the same checks are already
    // off, so the tilt check is only made on a square side view.
    const tilted = !oblique && floorTiltDeg !== null && Math.abs(floorTiltDeg) > tiltLimit;
    if (tilted)
      warnings.push(`The camera looks tilted (the floor line under your feet is about ${Math.abs(floorTiltDeg as number).toFixed(0)}° off level), so position and angle checks are not judged; only hip drive (a change of angle) is. Level the camera.`);
    // Too few pixels on the body: on a 240×426 copy of the sample (thigh ≈ 51 px) the model
    // agreed with itself mirrored and still put the hip ~27% of thigh length too low.
    const minThigh = cfg.min_thigh_px ?? 100;
    const small = thigh < minThigh;
    if (small) warnings.push(`You are small in the picture (thigh about ${Math.round(thigh)} pixels; at least ${minThigh} needed), so body-position checks are not judged. Record at 720p or higher with your whole body filling most of the frame height.`);
    // A squat bends the knees: even a quarter squat that passes the depth threshold puts the knee near 110–130°.
    // A hip "drop" with straight legs is walking the bar out of the rack or noise in the hip point, not a rep.
    // (Caught on a YouTube clip: the walk-out was judged as a rep with five confident "does not meet" results.)
    const maxKnee = cfg.max_bottom_knee_angle_deg ?? 150;
    const kneeAngleAt = (i: number): number | null => {
      const h = pt('hip', i), k = pt('knee', i), a = pt('ankle', i);
      if (h?.source !== 'observed' || k?.source !== 'observed' || a?.source !== 'observed') return null;
      const ux = h.x - k.x, uy = h.y - k.y, vx = a.x - k.x, vy = a.y - k.y;
      return deg(Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))))));
    };
    // Taking the bar out of the rack is a shallow knee dip: deep enough for the hip-drop limit, but the legs never fold
    // (thigh 24–30° from vertical on two YouTube clips; every real squat reached 45° or more). The whole movement counts,
    // not just the bottom, where a plate can hide the hip: one real squat read 37° there and 53° on the way up.
    const minTilt = cfg.min_fold_thigh_tilt_deg ?? 40, maxFold = cfg.max_fold_knee_angle_deg ?? 110;
    const thighTiltAt = (i: number): number | null => {
      const h = pt('hip', i), k = pt('knee', i);
      return h?.source === 'observed' && k?.source === 'observed' ? deg(Math.atan2(Math.abs(h.x - k.x), k.y - h.y)) : null;
    };
    const neverFolds = (rep: Rep): boolean => {
      let seenAtBottom = 0, folded = 0;
      for (let i = rep.start; i <= rep.end; i++) {
        const tilt = thighTiltAt(i);
        if (tilt === null) continue;
        if (Math.abs(i - rep.bottom) <= 3) seenAtBottom++;
        if (tilt >= minTilt || (kneeAngleAt(i) ?? 180) <= maxFold) folded++;
      }
      return seenAtBottom >= 4 && folded < Math.max(2, Math.round(0.1 * meta.fps)); // hip or knee hidden at the bottom: can't tell, keep it
    };
    let straightLegged = 0, shallow = 0;
    const upright = Array.from({ length: n }, (_, i) => { const a = kneeAngleAt(i); return a === null ? null : a >= maxKnee; });
    for (const rep of findReps(d, cfg.min_rep_depth_thigh_lengths, Math.round(0.25 * meta.fps), Math.round(1.0 * meta.fps), upright, Math.round(0.2 * meta.fps))) {
      const angles: number[] = [];
      for (let i = Math.max(0, rep.bottom - 3); i <= Math.min(n - 1, rep.bottom + 3); i++) { const a = kneeAngleAt(i); if (a !== null) angles.push(a); }
      if (angles.length >= 4 && median(angles) > maxKnee) { straightLegged++; continue; }
      if (neverFolds(rep)) { shallow++; continue; }
      reps.push({ ...rep, index: reps.length + 1 });
    }
    if (straightLegged) warnings.push(`Ignored ${straightLegged} movement${straightLegged > 1 ? 's' : ''} where the knees stayed nearly straight (such as walking the bar out of the rack); ${straightLegged > 1 ? 'they are' : 'it is'} not counted as squat reps.`);
    if (shallow) warnings.push(`Ignored ${shallow} small dip${shallow > 1 ? 's' : ''} where the legs never folded into a squat (such as taking the bar out of the rack, or a squat cut off by the start or end of the video); ${shallow > 1 ? 'they are' : 'it is'} not counted as squat reps.`);
    if (!reps.length) fatal = 'No squat repetitions were found. The hips need to travel down and back up clearly during the video.';
    // The feet stay planted through a rep, and a still camera sees the shin and the plate at one size. An ankle that
    // moves up or down in the picture, or a shin or plate that changes size, means the camera moved or zoomed, the
    // video cut to another view, or the lifter stepped: positions within that rep cannot be compared. (Caught on a
    // hand-held slow-motion clip, where the camera followed one squat down and six "reps" were counted, and on two
    // edited instructional videos that cut between views. Still-camera reps measured 0.02–0.14 thigh lengths of
    // ankle movement and at most 1.15× in shin size.)
    const maxShift = cfg.max_ankle_shift_thigh_lengths ?? 0.3, maxSize = cfg.max_size_change ?? 1.3;
    const movedReason = (rep: Rep): string | null => {
      const ay: number[] = [], shin: number[] = [], plate: number[] = [];
      for (let i = rep.start; i <= rep.end; i++) {
        const a = pt('ankle', i), k = pt('knee', i);
        if (a?.source === 'observed') ay.push(a.y);
        if (a?.source === 'observed' && k?.source === 'observed') shin.push(Math.hypot(a.x - k.x, a.y - k.y));
        // seen at an angle the plate is an ellipse and the circle fit swings between its axes (35% within a rep on a
        // still camera, on a YouTube clip), so plate size is only used on a square side view
        if (raw[i].bar && !oblique) plate.push(raw[i].bar!.r);
      }
      const shift = ay.length >= 10 ? (percentile(ay, 95) - percentile(ay, 5)) / thigh : 0;
      const size = (v: number[]) => (v.length >= 10 ? percentile(v, 90) / percentile(v, 10) : 1);
      const grew = Math.max(size(shin), size(plate));
      if (shift > maxShift) return `Your ankle moved about ${shift.toFixed(1)} thigh lengths up or down in the picture during this rep, so the camera moved or your feet did. Keep the camera still (on a tripod) and your feet planted.`;
      if (grew > maxSize) return `Your ${size(shin) >= size(plate) ? 'shin' : 'weight plate'} changed size by about ${Math.round((grew - 1) * 100)}% in the picture during this rep, so the camera moved or zoomed, or the video cuts between views. Keep the camera still and do not zoom or edit the video.`;
      return null;
    };
    const moved = new Map<number, string>();
    for (const rep of reps) { const why = movedReason(rep); if (why) moved.set(rep.index, why); }
    // Every rep is still listed: each one is a real knee bend (straight-leg "reps" were dropped above), which camera
    // movement can't fake, so the count stands even when nothing can be judged. (Refusing the video hid the count on
    // a hand-held slow-motion clip of one squat.)
    if (reps.length && moved.size === reps.length) {
      warnings.push(`The camera moved, zoomed or cut to another view during ${reps.length > 1 ? 'every rep' : 'the rep'} (or your feet moved), so positions cannot be compared between frames and nothing is judged. Put the camera on a tripod or a steady surface, keep your feet planted, and upload unedited footage.`);
    } else if (moved.size) {
      const list = [...moved.keys()];
      warnings.push(`The camera or your feet moved during rep${list.length > 1 ? 's' : ''} ${list.join(', ')}, so ${list.length > 1 ? 'those reps are' : 'that rep is'} not judged.`);
    }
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
      metrics[rep.index] = repMetrics(rep, d as number[], frames, repTracks, { sbx, raw, barSigma }, { thigh, foot, facing, tilted, tiltDeg: floorTiltDeg, oblique, small, minThigh, moved: moved.get(rep.index) ?? null }, cfg, pt);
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
/**
 * `upright[i]`: legs straight (knee ≥ the straight-leg angle, with hip, knee and ankle all clearly seen) = true, bent =
 * false, not measurable = null. When given, two bottoms are separate reps only if the lifter is seen standing up
 * between them for at least `minUprightFrames` in a row (if the knee is measurable over at least half the gap).
 */
export function findReps(dIn: Series, minDepth: number, minPhaseFrames = 0, minGapFrames = 0, upright?: (boolean | null)[], minUprightFrames = 0): Rep[] {
  // Frames with no pose are unknown, not "standing": bridge them linearly for segmentation only.
  // (Treating them as 0 split one rep into several on the feet-cropped test video.)
  const d = bridgeNulls(dIn);
  const n = d.length;
  // A real stand-up between reps straightens the knees. A pose glitch can make the hips jump up for a moment, but
  // the knee is then estimated or stays bent. (Found on a hand-held slow-motion clip of one squat: glitches during
  // the 35 s ascent split it into five "reps". Straight knees lasted at most 3 frames there, and at least 9 between
  // every pair of real reps in the evidence videos.)
  const standUpUnseen = (a: number, b: number): boolean => {
    if (!upright) return false;
    let measured = 0, run = 0, best = 0;
    for (let i = a; i <= b; i++) {
      if (upright[i] !== null && upright[i] !== undefined) measured++;
      run = upright[i] ? run + 1 : 0;
      best = Math.max(best, run);
    }
    return measured >= 0.5 * (b - a + 1) && best < minUprightFrames;
  };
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
      if (valley > 0.5 * Math.min(d[a], d[b]) || b - a < minGapFrames || standUpUnseen(a, b)) {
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
  scale: { thigh: number; foot: number | null; facing: 1 | -1; tilted: boolean; tiltDeg: number | null; oblique?: boolean; small: boolean; minThigh: number; moved?: string | null },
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
  // Camera angle to the bar. The plate is about 0.6 m nearer the camera than the feet, so unless the camera looks
  // straight down the bar, the plate shows up sideways of where the bar is above the feet. The sleeve end and the
  // plate centre both lie on the bar's axis: their offset measures that angle, and the bar's position in the plane of
  // the feet is the plate centre moved k times that offset the other way (k from the bar's geometry, see the skill).
  // (Caught on the common sample: the sleeve end sat 31 px toward the toes, putting the plate ~45 px ahead of the bar.)
  const P = cfg.bar_perspective ?? DEFAULT_PERSPECTIVE;
  // The sleeve end is about a tenth of the plate's radius: on a plate under ~60 px it is a few pixels across and the
  // detector finds noise (on a 240×426 copy of the sample it reported an offset of ~1 px where ~6 px was expected).
  const minPlateR = P.min_plate_radius_px ?? 60;
  const hubRaw = (i: number) => { const rb = bar.raw[i]?.bar; return rb?.hub && rb.r >= minPlateR ? { dx: rb.hub.x - rb.x, dy: rb.hub.y - rb.y } : null; };
  const rawHubDxs = range.map((i) => hubRaw(i)?.dx).filter((v): v is number => v != null);
  // In some frames, mostly while the plate sits still at the bottom, the search finds a ring near the plate's centre
  // instead of the sleeve end (2–4 px from the centre when the sleeve end is 13 px away, on the live recording of the
  // sample). Several such frames in a row outvote the true ones in the per-frame median and undo the correction, so a
  // sleeve end far from this rep's usual offset is ignored.
  const hubRef = rawHubDxs.length ? median(rawHubDxs) : 0;
  const hubTol = Math.max(3, 0.4 * Math.abs(hubRef));
  const hubOf = (i: number) => { const h = hubRaw(i); return h && Math.abs(h.dx - hubRef) <= hubTol ? h : null; };
  const hubDxAt = (i: number): number | null => hubOf(i)?.dx ?? null;
  const hubDxs = range.map(hubDxAt).filter((v): v is number => v !== null);
  const hubFound = hubDxs.length >= Math.max(5, 0.3 * range.length);
  const hubDx = hubFound ? median(hubDxs) : null;
  const kMid = (P.k_min + P.k_max) / 2, kHalf = (P.k_max - P.k_min) / 2;
  // The offset depends on where the plate is in the picture (it points away from the bar's vanishing point), so it is
  // taken per frame: the median over the nearest frames where the sleeve end was found, else the rep's median.
  const localHubDx = (i: number): number | null => {
    if (hubDx === null) return null;
    const near: number[] = [];
    for (let j = i - 8; j <= i + 8; j++) { const v = hubDxAt(j); if (v !== null) near.push(v); }
    return near.length >= 3 ? median(near) : hubDx;
  };
  const shiftAt = (i: number) => { const d = localHubDx(i); return d === null ? 0 : -kMid * d; };
  const perspUAt = (i: number): number => {
    const d = localHubDx(i);
    if (d === null || hubDx === null || !foot) return P.allowance_without_bar_end_fl;
    // Spread over every detection, ignored ones included, so a rep where the search often went astray is less certain.
    const spread = 1.4826 * median(rawHubDxs.map((v) => Math.abs(v - hubDx)));
    const hubErr = Math.max(2, (1.25 * spread) / Math.sqrt(hubDxs.length)); // ≥ 2 px: the plate centre comes from a ≤640 px copy
    return Math.hypot(kHalf * d, P.k_max * hubErr) / foot;
  };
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
      const off = (((bar.sbx[i] as number) + shiftAt(i) - mid) * facing) / foot;
      if (Math.abs(off) > Math.abs(worstOff)) { worstOff = off; worst = i; }
    }
    const atBottom = bar.sbx[b] !== null ? (((bar.sbx[b] as number) + shiftAt(b) - mid) * facing) / foot : NaN;
    const perspShiftPx = shiftAt(worst), perspU = perspUAt(worst);
    const midSigma = Math.hypot(tracks.heel.sigma, tracks.toe.sigma) / 2 / Math.sqrt(mids.length);
    const measU = Math.max(minU.foot_lengths, (K * Math.hypot(bar.barSigma, midSigma)) / foot);
    const shiftFl = (perspShiftPx * facing) / foot;
    out.bar_midfoot_worst_offset_fl = {
      value: worstOff,
      unit: fl,
      frame: worst,
      time: tAt(worst),
      uncertainty: Math.hypot(measU, perspU),
      inputs: [{ name: 'bar (plate centre)', source: barSource }, ...(hubDx !== null ? [{ name: 'bar end (camera angle)', source: 'detected' as PointSource }] : []),
        { name: 'heel', source: footSource }, { name: 'toe', source: footSource }, { name: 'midfoot', source: 'derived' }],
      note: hubDx !== null
        ? `Largest horizontal distance between the bar and the midfoot during the rep (+ = toward the toes). The camera was ${Math.abs(hubDx) < 4 ? 'square to the bar' : 'a little off square to the bar'} (bar end ${Math.abs(hubDx).toFixed(0)} px from the plate centre), so the plate position was moved ${Math.abs(shiftFl).toFixed(2)} foot lengths ${shiftFl > 0 ? 'toward the toes' : 'toward the heels'} to the plane of the feet; ±${perspU.toFixed(2)} of the uncertainty is for that correction.`
        : `Largest horizontal distance between the bar and the midfoot during the rep (+ = toward the toes). The end of the bar was not found, so the camera's angle to the bar is unknown: ±${perspU.toFixed(2)} foot lengths is included for it (the plate is about 0.6 m nearer the camera than the feet).`,
      extra: { offset_at_bottom_fl: atBottom, midfoot_x: mid, bar_end_dx_px: hubDx ?? 'not found', bar_end_frames: hubDxs.length, perspective_shift_px: perspShiftPx, perspective_uncertainty_fl: perspU, measurement_uncertainty_fl: measU },
    };
  }
  if (!foot) out.bar_path_drift_fl = empty(fl, 'Foot length unknown (feet not visible), so drift cannot be scaled.');
  else if (barShare < 0.8) out.bar_path_drift_fl = empty(fl, `The bar was tracked in only ${Math.round(barShare * 100)}% of this rep.`);
  else {
    // With the sleeve end found, the path is taken in the plane of the feet (each frame corrected as for bar over
    // midfoot), and the uncertainty covers the range of k. Without it, the plate's own path is used: the plate is
    // nearer the camera than the feet, so its movement looks larger (by about 10–30% at usual camera distances).
    const corrected = hubDx !== null;
    const pathAt = (k: number) => barFrames.map((i) => (bar.sbx[i] as number) - k * (localHubDx(i) ?? 0));
    const range = (v: number[]) => Math.max(...v) - Math.min(...v);
    const xs = pathAt(corrected ? kMid : 0);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const noiseU = Math.max(minU.foot_lengths, (K * bar.barSigma * Math.SQRT2) / foot);
    const corrU = corrected ? Math.abs(range(pathAt(P.k_max)) - range(pathAt(P.k_min))) / 2 / foot : P.drift_scale_uncertainty * ((maxX - minX) / foot);
    out.bar_path_drift_fl = {
      value: (maxX - minX) / foot,
      unit: fl,
      frame: barFrames[xs.indexOf(facing === 1 ? maxX : minX)],
      time: tAt(barFrames[xs.indexOf(facing === 1 ? maxX : minX)]),
      uncertainty: Math.max(noiseU, Math.hypot(noiseU, corrU)),
      inputs: [{ name: 'bar (plate centre)', source: barSource }, ...(corrected ? [{ name: 'bar end (camera angle)', source: 'detected' as PointSource }] : [])],
      note: corrected
        ? `Total side-to-side travel of the bar during the rep, in the plane of your feet (the plate's path corrected for the camera's angle to the bar, frame by frame; ±${corrU.toFixed(2)} of the uncertainty is for that correction).`
        : `Total side-to-side travel of the bar during the rep. The plate is nearer the camera than your feet, so its movement looks a little larger than it is; ±${Math.round(P.drift_scale_uncertainty * 100)}% of the value is included for that.`,
      extra: { plate_travel_fl: range(barFrames.map((i) => bar.sbx[i] as number)) / foot, correction_uncertainty_fl: corrU, noise_uncertainty_fl: noiseU },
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
  // The plate is nearer the camera than the body, so as an upper-back point it is off by the same perspective offset
  // as in the bar checks, vertically as well as sideways (on the common sample up to ~60 px). How much that moves the
  // angle, over the range of k, is added to the uncertainty.
  const proxyU = (i: number): number => {
    const fb = frames[i].bar, hip = pt('hip', i);
    if (useShoulder || !fb || !hip) return 0;
    const ang = (x: number, y: number) => deg(Math.atan2(hip.y - y, Math.abs(x - hip.x)));
    const base = ang(fb.x, fb.y);
    const dxs: number[] = [], dys: number[] = [];
    for (let j = i - 8; j <= i + 8; j++) { const h = hubOf(j); if (h) { dxs.push(h.dx); dys.push(h.dy); } }
    if (dxs.length >= 3) {
      const kx = median(dxs), ky = median(dys);
      return Math.max(...[P.k_min, P.k_max].map((k) => Math.abs(ang(fb.x - k * kx, fb.y - k * ky) - base)));
    }
    const shift = P.allowance_without_bar_end_fl * (foot ?? 0);
    return Math.max(...[[shift, shift], [-shift, shift], [shift, -shift], [-shift, -shift]].map(([sx, sy]) => Math.abs(ang(fb.x + sx, fb.y + sy) - base)));
  };
  // At the bottom of a deep squat the pose model can put the hip point forward along the thigh, toward the hip crease
  // (checked by hand: ~100 px on the common sample's rep 2, ~70 px on a YouTube clip). That makes the back look more
  // upright than it is, and the thigh then measures shorter than its usual length. Moving the hip back along the thigh
  // to the full length gives the other end of where the joint can be; the change in angle is added to the uncertainty.
  const hipSlide = (i: number): { u: number; short: number } => {
    const hip = pt('hip', i), knee = pt('knee', i), top = topAt(i), a = angleAt(i);
    if (!hip || !knee || !top || a === null) return { u: 0, short: 0 };
    const len = Math.hypot(hip.x - knee.x, hip.y - knee.y);
    const gap = thigh - len;
    if (gap <= 0 || len < 1) return { u: 0, short: 0 };
    const hx = hip.x + ((hip.x - knee.x) / len) * gap, hy = hip.y + ((hip.y - knee.y) / len) * gap;
    return { u: Math.abs(deg(Math.atan2(hy - top.y, Math.abs(top.x - hx))) - a), short: gap / thigh };
  };
  {
    const a = angleAt(b), hip = pt('hip', b), top = topAt(b);
    const slide = hipSlide(b);
    const slideNote = slide.short >= 0.05
      ? ` Your thigh measured ${Math.round(slide.short * 100)}% shorter here than its usual length, so the hip point may have slipped forward toward the hip crease; that adds ±${slide.u.toFixed(0)}°.`
      : '';
    if (a === null || !hip || !top) out.back_angle_bottom_deg = empty('degrees', 'Hip or upper-back point not found at the bottom.');
    else out.back_angle_bottom_deg = {
      value: a,
      unit: 'degrees above horizontal',
      frame: b,
      time: tAt(b),
      // a small camera tilt (below the limit) adds directly to an absolute angle
      uncertainty: Math.hypot(angleU(b), scale.tiltDeg ?? 0, proxyU(b), slide.u),
      inputs: [{ name: 'hip', source: hip.source }, { name: topName, source: top.source }],
      note: (useShoulder ? 'Torso line from hip to shoulder.' : `Shoulder hidden (usually by the plate), so the torso line runs from hip to bar. The plate is nearer the camera than the body, which adds ±${proxyU(b).toFixed(0)}° to the uncertainty.`) + slideNote,
      extra: { thigh_short_fraction: slide.short, hip_slide_uncertainty_deg: slide.u },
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
      // a hip point that slipped forward by the same amount in both frames cancels out; only the difference counts
      uncertainty: Math.max(minU.degrees, Math.hypot(Math.SQRT2 * angleU(b), Math.abs(hipSlide(b).u - hipSlide(f).u))),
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
  if (scale.moved) {
    for (const k of Object.keys(out)) out[k] = { ...out[k], value: null, reason: scale.moved };
  } else if (!rep.bottomConfirmed) {
    const why = 'The video starts or ends partway through this rep, so its bottom was not seen clearly (the hips were not seen going down to it and back up). Record each rep from standing to standing.';
    for (const k of Object.keys(out)) out[k] = { ...out[k], value: null, reason: why };
  }
  if (scale.small && !scale.moved) {
    const why = `You are small in the picture (thigh about ${Math.round(scale.thigh)} pixels; at least ${scale.minThigh} needed), so the body points are not precise enough.`;
    for (const k of ['hip_below_patella_top_pct', 'back_angle_bottom_deg', 'knee_ahead_of_toe_fl', 'early_ascent_back_angle_change_deg']) {
      if (out[k]) out[k] = { ...out[k], value: null, reason: why };
    }
  }
  if ((scale.tilted || scale.oblique) && !scale.moved) {
    // A tilted or angled picture shifts front-to-back positions, relative heights (depth) and absolute
    // angles (back angle). A change of angle (hip drive) is much less affected, so it is kept.
    const why = scale.oblique
      ? 'The camera is at an angle to your side rather than square to it, which distorts positions and angles in the picture. Place the camera directly to your side.'
      : `The camera is tilted about ${Math.abs(scale.tiltDeg ?? 0).toFixed(0)}° (floor line under the feet), which shifts positions and angles in the picture. Level the camera.`;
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
  let proxy = false; // set per rep: the back angle used the bar as its upper-back point
  const fns: Record<string, (a: Float32Array, i: number) => number | null> = {
    hip_below_patella_top_pct: (a) => ((P(a, 'hip').y - (P(a, 'knee').y - cfg.patella_top_above_knee_center * thigh)) / thigh) * 100,
    back_angle_bottom_deg: (a, i) => {
      const h = P(a, 'hip'), s = proxy ? result.frames[i]?.bar : P(a, 'shoulder');
      return s ? deg(Math.atan2(h.y - s.y, Math.abs(s.x - h.x))) : null;
    },
    knee_ahead_of_toe_fl: (a) => (foot ? ((P(a, 'knee').x - P(a, 'toe').x) * facing) / foot : null),
  };
  for (const rep of result.reps) {
    const ms = result.metrics[rep.index];
    if (!ms) continue;
    // With the bar as the upper-back point the same bar position is used with each orientation's hip, so the check
    // still measures the model's disagreement about the hip. (Before, proxy angles were skipped.)
    proxy = !!ms.back_angle_bottom_deg?.inputs.some((i) => i.name === 'bar used as upper-back point');
    for (const [key, f] of Object.entries(fns)) {
      const m = ms[key];
      if (!m || m.value === null) continue;
      const deltas: number[] = [];
      for (const i of [rep.bottom - 1, rep.bottom, rep.bottom + 1]) {
        const o = raw[i]?.lm, mi = mirrored.get(i);
        if (!o || !mi) continue;
        const a = f(o, i), b = f(mi, i);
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
