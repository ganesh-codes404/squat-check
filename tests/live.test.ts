// Live camera mode: the rep counter and framing checks, on the common sample's recorded hip track
// and on synthetic poses.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LiveAnalyser, RepCounter, readFrame, type Landmark, type LiveReading } from '../src/analysis/live';
import { DEFAULT_SKILL_YAML, parseSkill } from '../src/skill/skill';

const cfg = parseSkill(DEFAULT_SKILL_YAML).measurement;
const report = JSON.parse(readFileSync(new URL('../evidence/common_sample/report.json', import.meta.url), 'utf8'));
const thigh: number = report.quality.thighPx;
const track: [number, number | null, string][] = report.track;

const reading = (t: number, hipY: number | null, extra: Partial<LiveReading> = {}): LiveReading =>
  ({ t, found: true, side: 0, missing: [], thighPx: thigh, sideRatio: 0.07, hipY, footTiltDeg: 0.8,
    ankle: { x: 700, y: 1770 }, shinPx: thigh, kneeDeg: 90, thighTiltDeg: 80, plate: true, ...extra });

// A deterministic pseudo-random source, so the noisy test is repeatable.
const rng = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe('live rep counter on the common sample', () => {
  it('finds the same two reps as the full analysis, with bottoms close to it', () => {
    const live = new LiveAnalyser(cfg);
    for (const [i, y] of track) live.push(reading(i / 30, y));
    expect(live.reps.reps).toBe(2);
    expect(Math.abs(live.reps.bottoms[0] - 1.68)).toBeLessThan(0.4);
    expect(Math.abs(live.reps.bottoms[1] - 6.32)).toBeLessThan(0.4);
  });

  it('still counts two reps at a slow camera rate (7.5 fps) with jitter and dropped frames', () => {
    const live = new LiveAnalyser(cfg);
    const r = rng(7);
    for (const [i, y] of track) {
      if (i % 4 !== 0) continue;
      const lost = r() < 0.1;
      live.push(reading(i / 30, lost || y === null ? null : y + (r() - 0.5) * 0.06 * thigh));
    }
    expect(live.reps.reps).toBe(2);
  });
});

describe('RepCounter', () => {
  it('ignores shallow dips and counts only descents deeper than the minimum', () => {
    const c = new RepCounter(0.35);
    const drops = [0, 0.05, 0.2, 0.25, 0.2, 0.05, 0, 0.3, 0.5, 0.8, 0.9, 0.85, 0.6, 0.3, 0.1, 0.02];
    drops.forEach((d, i) => c.update(i * 0.2, d));
    expect(c.reps).toBe(1);
    expect(c.bottoms[0]).toBeCloseTo(10 * 0.2);
  });
  it('does not count a rep that has not come back up', () => {
    const c = new RepCounter(0.35);
    [0, 0.3, 0.6, 0.9, 0.7, 0.4].forEach((d, i) => c.update(i, d));
    expect(c.reps).toBe(0);
    expect(c.phase).toBe('ascending');
  });
});

/** A side-on standing pose (normalised coordinates), facing left, right side towards the camera. */
function pose(opts: { shift?: number; toeX?: number; hipGap?: number } = {}): Landmark[] {
  const p: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.2 }));
  const set = (k: number, x: number, y: number, v = 0.95) => { p[k] = { x: x + (opts.shift ?? 0), y, visibility: v }; };
  // right side (even indices of the pairs: 12 shoulder, 24 hip, 26 knee, 28 ankle, 30 heel, 32 toe) well seen
  set(12, 0.5, 0.3); set(24, 0.5, 0.55); set(26, 0.48, 0.72); set(28, 0.5, 0.88); set(30, 0.52, 0.9); set(32, opts.toeX ?? 0.44, 0.9);
  // left side faintly seen
  set(11, 0.5, 0.3, 0.4); set(23, 0.5 + (opts.hipGap ?? 0.005), 0.55, 0.4); set(25, 0.48, 0.72, 0.4); set(27, 0.5, 0.88, 0.4); set(29, 0.52, 0.9, 0.4); set(31, 0.44, 0.9, 0.4);
  return p;
}

describe('live framing checks', () => {
  it('reads a clean side-on frame: right side chosen, nothing missing, level floor', () => {
    const r = readFrame(0, pose(), 720, 1280, cfg, true);
    expect(r.side).toBe(1);
    expect(r.missing).toEqual([]);
    expect(r.thighPx).toBeGreaterThan(200);
    expect(r.sideRatio!).toBeLessThan(0.1);
    expect(Math.abs(r.footTiltDeg!)).toBeLessThan(1);
  });

  it('flags a toe outside the picture as not seen, even if the model is confident', () => {
    const r = readFrame(0, pose({ toeX: 1.02 }), 720, 1280, cfg, true);
    expect(r.missing).toContain('toe');
  });

  it('turns readings into the checklist: all ok for a good setup', () => {
    const live = new LiveAnalyser(cfg);
    for (let i = 0; i < 40; i++) live.push(readFrame(i / 20, pose(), 720, 1280, cfg, true));
    const c = Object.fromEntries(live.checks().map((x) => [x.id, x.state]));
    expect(c).toEqual({ lifter: 'ok', body: 'ok', side: 'ok', size: 'ok', plate: 'ok', level: 'ok' });
  });

  it('says not side-on, too small and no plate when that is the case', () => {
    const live = new LiveAnalyser(cfg);
    // a 240 px wide picture makes the thigh tiny; a wide hip gap means facing the camera
    for (let i = 0; i < 40; i++) live.push(readFrame(i / 20, pose({ hipGap: 0.2 }), 140, 250, cfg, false));
    const c = Object.fromEntries(live.checks().map((x) => [x.id, x.state]));
    expect(c.side).toBe('bad');
    expect(c.size).toBe('bad');
    expect(c.plate).toBe('warn');
  });
});

/**
 * A person seen by a still camera (1 m up, looking level), projected from 3-D: `z` metres away, hips `drop` metres
 * below standing, `swing` the near leg's step angle in degrees. `feet: false` hides the ankles and feet.
 */
function person(o: { z: number; x?: number; drop?: number; swing?: number; feet?: boolean }): Landmark[] {
  const f = 1.1, T = 0.42, S = 0.42, camY = 1.4, x0 = o.x ?? 0, sw = ((o.swing ?? 0) * Math.PI) / 180;
  const p: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.2 }));
  const set = (k: number, X: number, Y: number, v = 0.95) => { p[k] = { x: 0.5 + (f * X) / o.z, y: 0.35 + (f * (camY - Y)) / o.z, visibility: v }; };
  const hipY = T + S + 0.08 - (o.drop ?? 0), ankle = { x: x0 + Math.sin(sw) * 0.5, y: 0.08 };
  // knee from the two leg lengths, bending forwards (towards -x)
  const dx = ankle.x - x0, dy = ankle.y - hipY, d = Math.min(T + S - 1e-6, Math.hypot(dx, dy)), h = Math.sqrt(T * T - (d / 2) ** 2);
  const knee = { x: x0 + dx / 2 + (dy / d) * h, y: hipY + dy / 2 - (dx / d) * h };
  const v = o.feet === false ? 0.1 : 0.95;
  for (const side of [0, 1]) {
    const q = side ? 1 : 0.4;
    set(11 + side, x0 - (o.drop ?? 0) * 0.5, hipY + 0.5, 0.95 * q); set(23 + side, x0, hipY, 0.95 * q); set(25 + side, knee.x, knee.y, 0.95 * q);
    set(27 + side, ankle.x, ankle.y, v * q); set(29 + side, ankle.x + 0.05, 0.03, v * q); set(31 + side, ankle.x - 0.2, 0.03, v * q);
  }
  return p;
}

/** Plays a scene at `fps` through the live analyser; `at(t)` says where the person is. */
function play(seconds: number, fps: number, at: (t: number) => Parameters<typeof person>[0]): LiveAnalyser {
  const live = new LiveAnalyser(cfg);
  for (let i = 0; i < seconds * fps; i++) live.push(readFrame(i / fps, person(at(i / fps)), 1000, 1000, cfg, true));
  return live;
}
const step = (t: number) => 25 * Math.sin(2 * Math.PI * 0.9 * t);
const squat = (t: number, t0: number) => (t > t0 && t < t0 + 3 ? 0.25 * (1 - Math.cos((2 * Math.PI * (t - t0)) / 3)) : 0);

describe('walking in front of the live camera is not a rep', () => {
  for (const fps of [8, 30]) for (const feet of [true, false]) {
    const name = `${fps} fps, feet ${feet ? 'in view' : 'out of view'}`;
    it(`walking away from the camera and back, three times (${name})`, () => {
      const live = play(24, fps, (t) => ({ z: 3 - 1.3 * Math.cos((2 * Math.PI * t) / 8), swing: step(t), feet }));
      expect(live.reps.reps).toBe(0);
    });
    it(`walking across the picture (${name})`, () => {
      const live = play(12, fps, (t) => ({ z: 3.5, x: 1.2 * Math.sin((2 * Math.PI * t) / 6), swing: step(t), feet }));
      expect(live.reps.reps).toBe(0);
    });
  }
  for (const fps of [8, 30]) it(`squats still count with the feet out of view (${fps} fps)`, () => {
    expect(play(12, fps, (t) => ({ z: 3.5, feet: false, drop: squat(t, 2) + squat(t, 7) })).reps.reps).toBe(2);
  });
  for (const fps of [8, 30]) it(`walking in, two squats, walking out: exactly two reps (${fps} fps)`, () => {
    const live = play(20, fps, (t) => {
      const z = t < 4 ? 1.6 + 0.5 * t : t > 15 ? 3.6 - 0.5 * (t - 15) : 3.6;
      return { z, swing: t < 4 || t > 15 ? step(t) : 0, drop: squat(t, 5.5) + squat(t, 10) };
    });
    expect(live.reps.reps).toBe(2);
  });
});
