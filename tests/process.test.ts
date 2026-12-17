// processFrames on a synthetic side-view squat (facing left), built from landmark positions directly.
import { describe, expect, it } from 'vitest';
import { processFrames } from '../src/analysis/process';
import { DEFAULT_SKILL_YAML, parseSkill } from '../src/skill/skill';
import { LANDMARK_INDEX, type JointName, type RawFrame } from '../src/analysis/types';

const W = 1080, H = 1920, FPS = 30;
// (the clip is 9 s: rep 1 from 1 to 4 s, rep 2 from 5 to 8 s)
const cfg = parseSkill(DEFAULT_SKILL_YAML).measurement;

/** Two slow reps: hips drop 1.0 thigh lengths. The plate (r = 150 px) rides on the shoulder. */
function squatVideo(opts: { plateOnShoulder: boolean; straightLegDipAt?: number; unrackDipAt?: number; staticCircle?: boolean; zoom?: number; hipGap?: number; otherLifter?: boolean; sleeveEnd?: 'steady' | 'strayAtBottom'; hipSlide?: number }): RawFrame[] {
  const frames: RawFrame[] = [];
  const n = 9 * FPS;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / FPS;
    // 0..1 depth: standing 0–1 s, rep 1 over 1–4 s, standing, rep 2 over 5–8 s
    const phase = (a: number) => (t > a && t < a + 3 ? Math.sin(((t - a) / 3) * Math.PI) : 0);
    const dep = phase(1) + phase(5);
    const thigh = 240;
    const knee = { x: 520, y: 1560 };
    const hip = { x: 520 + thigh * Math.sin(dep * 1.4), y: 1560 - thigh * Math.cos(dep * 1.4) };
    // a hip "drop" of half a thigh length with the legs straight (like stepping back out of the rack)
    if (opts.straightLegDipAt !== undefined) {
      const a = opts.straightLegDipAt, dip = t > a && t < a + 1.2 ? Math.sin(((t - a) / 1.2) * Math.PI) : 0;
      hip.y += 0.5 * thigh * dip;
    }
    // taking the bar out of the rack: a shallow dip, knees forward and thigh about 28° from vertical
    if (opts.unrackDipAt !== undefined) {
      const a = opts.unrackDipAt, dip = t > a && t < a + 0.9 ? Math.sin(((t - a) / 0.9) * Math.PI) : 0;
      knee.x -= 40 * dip; knee.y += 70 * dip;
      if (dip) { hip.x = knee.x + thigh * Math.sin(0.49 * dip); hip.y = knee.y - thigh * Math.cos(0.49 * dip); }
    }
    const sh = { x: hip.x - 120 * dep, y: hip.y - 420 + 60 * dep };
    // the pose model putting the hip point forward along the thigh near the bottom (toward the hip crease)
    if (opts.hipSlide) { const f = opts.hipSlide * dep ** 2; hip.x += (knee.x - hip.x) * f; hip.y += (knee.y - hip.y) * f; }
    const pos: Record<JointName, { x: number; y: number }> = {
      ear: { x: sh.x - 20, y: sh.y - 110 }, shoulder: sh, hip, knee,
      ankle: { x: 600, y: 1800 }, heel: { x: 640, y: 1830 }, toe: { x: 470, y: 1835 },
    };
    const lm = new Float32Array(33 * 4);
    for (const [j, [l, r]] of Object.entries(LANDMARK_INDEX) as [JointName, [number, number]][]) {
      for (const [idx, dx] of [[l, 0], [r, j === 'hip' && opts.hipGap ? opts.hipGap : 8]] as const) {
        const p = pos[j];
        lm.set([(p.x + dx) / W, p.y / H, idx === l ? -0.1 : 0.1, 0.95], idx * 4);
      }
    }
    // plate centred on the bar just above/behind the shoulder; when not riding on it, it sits off to the side
    const bar = opts.staticCircle ? { x: 800, y: 260, r: 60, coverage: 0.9 } // e.g. a medicine ball on a shelf
      : opts.otherLifter ? { x: sh.x + 900, y: sh.y - 30, r: 150, coverage: 0.9 } // a second lifter squatting in step, further along
      : opts.plateOnShoulder ? { x: sh.x + 10, y: sh.y - 30, r: 150, coverage: 0.9 } : { x: sh.x + 10, y: sh.y - 220, r: 150, coverage: 0.9 };
    // a camera that moves in on the lifter: the plate grows steadily over the clip
    if (opts.zoom && !opts.staticCircle) bar.r *= opts.zoom ** (i / n);
    // the sleeve end 20 px toward the toes (camera a little off square to the bar); 'strayAtBottom' has the search
    // land on a ring 3 px from the plate centre for the whole slow part of each bottom, as on the live recording
    const sleeve = opts.sleeveEnd === 'strayAtBottom' && dep > 0.85 ? -3 : -20;
    frames.push({ t, lm, bar: opts.sleeveEnd ? { ...bar, hub: { x: bar.x + sleeve, y: bar.y + 4 } } : bar });
  }
  return frames;
}

describe('processFrames', () => {
  const meta = { fps: FPS, delegate: 'CPU', secondPersonFrames: 0 };
  const video = { name: 'synthetic.mp4', width: W, height: H, duration: 9 };

  it('ignores sleeve-end detections far from the rep\'s usual offset, so a run of them at the bottom does not undo the correction', () => {
    const steady = processFrames(squatVideo({ plateOnShoulder: true, sleeveEnd: 'steady' }), video, cfg, meta);
    const stray = processFrames(squatVideo({ plateOnShoulder: true, sleeveEnd: 'strayAtBottom' }), video, cfg, meta);
    for (const rep of [1, 2]) {
      const a = steady.metrics[rep].bar_midfoot_worst_offset_fl, b = stray.metrics[rep].bar_midfoot_worst_offset_fl;
      expect(a.extra?.perspective_shift_px).toBeGreaterThan(20); // the correction is applied: 1.45 × 20 px
      expect(Math.abs((b.value as number) - (a.value as number))).toBeLessThan(0.01);
      expect(Math.abs((b.extra?.offset_at_bottom_fl as number) - (a.extra?.offset_at_bottom_fl as number))).toBeLessThan(0.01);
      expect(b.uncertainty).toBeGreaterThanOrEqual(a.uncertainty); // the stray frames still count against certainty
    }
  });

  it('widens the back-angle uncertainty when the thigh measures short at the bottom (hip point slipped toward the crease)', () => {
    const ok = processFrames(squatVideo({ plateOnShoulder: false }), video, cfg, meta);
    const slid = processFrames(squatVideo({ plateOnShoulder: false, hipSlide: 0.3 }), video, cfg, meta);
    const a = ok.metrics[1].back_angle_bottom_deg, b = slid.metrics[1].back_angle_bottom_deg;
    expect(a.extra?.thigh_short_fraction).toBeLessThan(0.02);
    expect(b.extra?.thigh_short_fraction).toBeGreaterThan(0.25);
    expect(b.value as number).toBeGreaterThan((a.value as number) + 5); // the slipped hip reads more upright
    expect(b.uncertainty).toBeGreaterThan(a.uncertainty + 5);
    // the full thigh length puts the hip back about where it really was, so the range covers the true angle
    expect((b.value as number) - b.uncertainty).toBeLessThan((a.value as number) + a.uncertainty);
    expect(b.note).toMatch(/shorter here than its usual length/);
  });

  it('counts a body point inside the plate circle as estimated (the plate hides it), and others as observed', () => {
    const r = processFrames(squatVideo({ plateOnShoulder: true }), video, cfg, meta);
    expect(r.quality.fatal).toBeNull();
    expect(r.reps.length).toBe(2);
    const b = r.reps[0].bottom;
    expect(r.frames[b].points.shoulder?.source).toBe('estimated');
    expect(r.frames[b].points.hip?.source).toBe('observed');
    expect(r.frames[b].points.knee?.source).toBe('observed');
    // so the back angle falls back to the bar as the upper-back point, and says so
    const back = r.metrics[1].back_angle_bottom_deg;
    expect(back.inputs.map((i) => `${i.name}:${i.source}`)).toEqual(['hip:observed', 'bar used as upper-back point:proxy']);
  });

  it('keeps a visible shoulder observed when the plate is elsewhere', () => {
    const r = processFrames(squatVideo({ plateOnShoulder: false }), video, cfg, meta);
    const b = r.reps[0].bottom;
    expect(r.frames[b].points.shoulder?.source).toBe('observed');
    expect(r.metrics[1].back_angle_bottom_deg.inputs.map((i) => i.name)).toEqual(['hip', 'shoulder']);
  });

  it('does not count a hip dip with straight legs (walking out of the rack) as a rep', () => {
    const r = processFrames(squatVideo({ plateOnShoulder: false, straightLegDipAt: 4.0 }), video, cfg, meta);
    expect(r.reps.length).toBe(2);
    expect(r.quality.warnings.some((w) => /knees stayed nearly straight/.test(w))).toBe(true);
  });

  it('does not count the dip under the bar when unracking as a rep', () => {
    const r = processFrames(squatVideo({ plateOnShoulder: false, unrackDipAt: 0.05 }), video, cfg, meta);
    expect(r.reps.map((x) => Math.round((x.bottom / FPS) * 2) / 2)).toEqual([2.5, 6.5]);
    expect(r.quality.warnings.some((w) => /legs never folded into a squat/.test(w))).toBe(true);
    // without the rule it would be listed
    const off = processFrames(squatVideo({ plateOnShoulder: false, unrackDipAt: 0.05 }), video, { ...cfg, min_fold_thigh_tilt_deg: 0 }, meta);
    expect(off.reps.length).toBe(3);
  });

  it('ignores a "plate" that does not move with the lifter (something in the background)', () => {
    const r = processFrames(squatVideo({ plateOnShoulder: false, staticCircle: true }), video, cfg, meta);
    expect(r.reps.length).toBe(2);
    expect(r.quality.barCoverage).toBe(0);
    expect(r.frames.every((f) => f.bar === null)).toBe(true);
    expect(r.metrics[1].bar_midfoot_worst_offset_fl.value).toBeNull();
    expect(r.quality.warnings.some((w) => /did not move up and down with you/.test(w))).toBe(true);
    // a real plate riding on the bar is kept
    expect(processFrames(squatVideo({ plateOnShoulder: true }), video, cfg, meta).quality.barCoverage).toBe(1);
  });

  it('judges nothing, but still counts the reps, when the camera zoomed during every rep (the plate changes size)', () => {
    // the plate grows 4× over the clip: about 1.45× within each rep
    const r = processFrames(squatVideo({ plateOnShoulder: false, zoom: 4 }), video, cfg, meta);
    expect(r.quality.fatal).toBeNull();
    expect(r.quality.warnings.some((w) => /camera moved, zoomed or cut to another view during every rep/.test(w))).toBe(true);
    expect(r.reps.length).toBe(2);
    for (const rep of [1, 2]) for (const m of Object.values(r.metrics[rep])) expect(m.value).toBeNull();
    // a still camera: same plate size throughout
    const still = processFrames(squatVideo({ plateOnShoulder: false }), video, cfg, meta);
    expect(still.quality.fatal).toBeNull();
    expect(still.quality.warnings.some((w) => /camera or your feet moved/.test(w))).toBe(false);
  });

  it('does not judge a rep during which the ankle moved in the picture (camera panned or feet moved)', () => {
    // the whole picture slides down 0.5 thigh lengths during rep 2 only (a hand-held camera tilting up)
    const frames = squatVideo({ plateOnShoulder: false }).map((f) => {
      if (!(f.t > 5 && f.t < 8) || !f.lm) return f;
      const lm = f.lm.slice(), dy = (0.5 * 240 * Math.sin(((f.t - 5) / 3) * Math.PI)) / H;
      for (let i = 0; i < 33; i++) lm[i * 4 + 1] += dy;
      return { ...f, lm, bar: f.bar && { ...f.bar, y: f.bar.y + dy * H } };
    });
    const r = processFrames(frames, video, cfg, meta);
    expect(r.quality.fatal).toBeNull();
    expect(r.quality.warnings.some((w) => /during rep 2,/.test(w))).toBe(true);
    expect(Object.values(r.metrics[2]).every((m) => m.value === null && /ankle moved/.test(m.reason ?? ''))).toBe(true);
    expect(r.metrics[1].hip_below_patella_top_pct.value).not.toBeNull();
  });

  it('judges only hip drive when the camera is at an angle to the side', () => {
    // hips 0.3 thigh lengths apart sideways: between a square view (≈0.03 here) and "not a side view" (0.45)
    const r = processFrames(squatVideo({ plateOnShoulder: false, hipGap: 0.3 * 240 }), video, cfg, meta);
    expect(r.quality.fatal).toBeNull();
    expect(r.reps.length).toBe(2);
    expect(r.quality.warnings.some((w) => /at an angle to your side/.test(w))).toBe(true);
    const m = r.metrics[1];
    for (const k of ['bar_midfoot_worst_offset_fl', 'bar_path_drift_fl', 'knee_ahead_of_toe_fl', 'hip_below_patella_top_pct', 'back_angle_bottom_deg'])
      expect(m[k].value, k).toBeNull();
    expect(m.early_ascent_back_angle_change_deg.value).not.toBeNull();
    // the square view keeps them
    const sq = processFrames(squatVideo({ plateOnShoulder: false }), video, cfg, meta);
    expect(sq.metrics[1].hip_below_patella_top_pct.value).not.toBeNull();
    expect(sq.quality.warnings.some((w) => /at an angle/.test(w))).toBe(false);
  });

  it("does not use a plate that is not on the lifter's shoulders (another lifter's bar)", () => {
    const r = processFrames(squatVideo({ plateOnShoulder: false, otherLifter: true }), video, cfg, meta);
    expect(r.reps.length).toBe(2);
    expect(r.quality.barCoverage).toBe(0);
    expect(r.metrics[1].bar_midfoot_worst_offset_fl.value).toBeNull();
    expect(r.quality.warnings.some((w) => /not on your shoulders/.test(w))).toBe(true);
  });

  it('does not read a plate seen at an angle (an ellipse, so its fitted size swings) as camera movement', () => {
    // angled view; the fitted radius jumps between two axes of the ellipse from frame to frame (±25%)
    const frames = squatVideo({ plateOnShoulder: false, hipGap: 0.3 * 240 }).map((f, i) => (f.bar ? { ...f, bar: { ...f.bar, r: f.bar.r * (i % 2 ? 1.25 : 0.8) } } : f));
    const r = processFrames(frames, video, cfg, meta);
    expect(r.quality.fatal).toBeNull();
    expect(r.quality.warnings.some((w) => /camera or your feet moved/.test(w))).toBe(false);
    expect(r.metrics[1].early_ascent_back_angle_change_deg.value).not.toBeNull();
    // the same swing on a square view is read as the camera zooming
    const sq = processFrames(squatVideo({ plateOnShoulder: false }).map((f, i) => (f.bar ? { ...f, bar: { ...f.bar, r: f.bar.r * (i % 2 ? 1.25 : 0.8) } } : f)), video, cfg, meta);
    expect(sq.quality.warnings.some((w) => /camera moved, zoomed or cut/.test(w))).toBe(true);
  });
});
