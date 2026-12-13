import { describe, expect, it } from 'vitest';
import { fillGaps, hampelOutliers, median, noiseSigma, smooth } from '../src/analysis/signal';
import { bridgeNulls, findReps } from '../src/analysis/process';

describe('signal helpers', () => {
  it('median handles odd and even lengths', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('fills short gaps linearly and leaves long gaps empty', () => {
    const short = fillGaps([0, null, null, 3], 6);
    expect(short.values).toEqual([0, 1, 2, 3]);
    expect(short.filled).toEqual([false, true, true, false]);
    const long = fillGaps([0, null, null, null, 4], 2);
    expect(long.values.slice(1, 4)).toEqual([null, null, null]);
  });

  it('flags one-frame glitches but not steady motion', () => {
    const line: (number | null)[] = Array.from({ length: 30 }, (_, i) => 100 + 5 * i);
    expect(hampelOutliers(line, 3, 3, 10).some(Boolean)).toBe(false);
    line[15] = (line[15] as number) + 120; // the hip jumps for one frame
    const g = hampelOutliers(line, 3, 3, 10);
    expect(g[15]).toBe(true);
    expect(g.filter(Boolean)).toHaveLength(1);
  });

  it('smoothing keeps a straight line unchanged', () => {
    const line = Array.from({ length: 20 }, (_, i) => 2 * i + 1);
    const s = smooth(line);
    for (let i = 3; i < 17; i++) expect(s[i]!).toBeCloseTo(line[i], 6);
  });

  it('estimates noise close to the injected level', () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
    const raw = Array.from({ length: 400 }, (_, i) => Math.sin(i / 30) * 50 + rand() * Math.sqrt(12) * 2); // σ = 2
    const sigma = noiseSigma(raw, smooth(raw));
    expect(sigma).toBeGreaterThan(1.4);
    expect(sigma).toBeLessThan(2.8);
  });
});

describe('rep detection', () => {
  // normalised hip depth: 0 standing, 1 = one thigh length down
  const rep = (n: number, depth: number) => Array.from({ length: n }, (_, i) => depth * Math.sin((Math.PI * i) / (n - 1)));
  const still = (n: number) => Array(n).fill(0);

  it('finds two separate reps with their bottoms', () => {
    const d = [...still(10), ...rep(40, 0.8), ...still(10), ...rep(40, 0.7), ...still(10)];
    const reps = findReps(d, 0.35);
    expect(reps).toHaveLength(2);
    expect(Math.abs(reps[0].bottom - 29.5)).toBeLessThanOrEqual(2);
    expect(Math.abs(reps[1].bottom - 79.5)).toBeLessThanOrEqual(2);
    expect(reps.every((r) => r.complete)).toBe(true);
  });

  it('ignores shallow movements below the minimum depth', () => {
    const d = [...still(10), ...rep(40, 0.2), ...still(10)];
    expect(findReps(d, 0.35)).toHaveLength(0);
  });

  it('does not split one rep with a wobble at the bottom', () => {
    const r = rep(40, 0.8);
    r[18] -= 0.05; // small bounce
    const d = [...still(10), ...r, ...still(10)];
    expect(findReps(d, 0.35)).toHaveLength(1);
  });

  it('does not split a rep where the pose was lost for a few frames', () => {
    const r: (number | null)[] = rep(40, 0.8);
    for (let i = 12; i < 16; i++) r[i] = null; // pose lost on the way down
    for (let i = 24; i < 30; i++) r[i] = null; // and on the way up
    const d = [...still(10), ...r, ...still(10)];
    expect(findReps(d, 0.35)).toHaveLength(1);
    expect(bridgeNulls([null, 1, null, 3, null])).toEqual([1, 1, 2, 3, 3]);
  });

  it('drops a "rep" that drops and rises far too fast to be real (tracking glitch)', () => {
    const glitch = [0, 0.1, 0.6, 0.8, 0.5, 0.3, 0.1, 0]; // 2-frame descent at 30 fps
    const d = [...still(10), ...rep(40, 0.8), ...still(10), ...glitch, ...still(10)];
    expect(findReps(d, 0.35, 8)).toHaveLength(1);
    expect(findReps(d, 0.35, 0)).toHaveLength(2);
  });

  it('merges two "bottoms" less than a second apart (a mid-rep tracking glitch)', () => {
    const r = rep(40, 0.9);
    for (let i = 14; i < 20; i++) r[i] = 0.2; // the hip "jumps up" for 6 frames on the way down
    const d = [...still(10), ...r, ...still(10)];
    expect(findReps(d, 0.35, 0, 0)).toHaveLength(2);
    expect(findReps(d, 0.35, 0, 30)).toHaveLength(1);
  });

  it('marks a rep cut off by the end of the video as incomplete', () => {
    const d = [...still(10), ...rep(40, 0.8).slice(0, 34)];
    const reps = findReps(d, 0.35);
    expect(reps).toHaveLength(1);
    expect(reps[0].complete).toBe(false);
    expect(reps[0].bottomConfirmed).toBe(true); // ends ~14 frames into the ascent: the bottom was seen
  });

  it('does not confirm a bottom when the video stops while the hips are still going down', () => {
    // A live recording stopped mid-descent: the last frames dip by noise, which must not count.
    const descent = rep(40, 0.9).slice(0, 19);
    const d = [...still(10), ...rep(40, 0.8), ...still(10), ...descent, 0.6, 0.58, 0.61];
    const reps = findReps(d, 0.35, 8, 30);
    expect(reps).toHaveLength(2);
    expect(reps[0].bottomConfirmed).toBe(true);
    expect(reps[1].bottomConfirmed).toBe(false);
  });

  it('does not confirm a bottom when the video starts just before the bottom of a rep', () => {
    const ascent = rep(40, 0.9).slice(17);
    const d = [...ascent, ...still(10), ...rep(40, 0.8), ...still(10)];
    const reps = findReps(d, 0.35, 8, 30);
    expect(reps[0].bottomConfirmed).toBe(false);
    expect(reps[reps.length - 1].bottomConfirmed).toBe(true);
  });

  it('splits two bottoms only if the knees are seen straight in between (a pose glitch is not a stand-up)', () => {
    // one long, slow squat at 30 fps: down over 3 s, 4 s near the bottom, up over 3 s. A pose glitch at 5 s makes the
    // hips "jump up" to standing height for 3 frames, which the hip track alone reads as two reps.
    const n = 330, glitch = [150, 151, 152];
    const d = Array.from({ length: n }, (_, i) => {
      const t = i / 30;
      const v = t < 1 ? 0 : t < 4 ? (t - 1) / 3 : t < 8 ? 1 + 0.05 * Math.sin(t) : t < 11 ? 1 - (t - 8) / 3 : 0;
      return glitch.includes(i) ? 0 : v;
    });
    const straight = (i: number) => d[i] < 0.1; // knees straight whenever the hips are up, as on a real stand-up
    expect(findReps(d, 0.35, 8, 30)).toHaveLength(2); // the hip track alone
    // the glitch frames: hips up, knees still bent (or estimated) → one rep
    const bentAtGlitch = d.map((_, i) => (glitch.includes(i) ? false : straight(i)));
    expect(findReps(d, 0.35, 8, 30, bentAtGlitch, 6)).toHaveLength(1);
    // even if the glitch reads as straight knees, 3 frames is not a stand-up
    expect(findReps(d, 0.35, 8, 30, d.map((_, i) => straight(i)), 6)).toHaveLength(1);
    // a real stand-up of 0.3 s between two reps still splits them
    const d2 = d.map((v, i) => (i >= 145 && i < 155 ? 0 : v));
    expect(findReps(d2, 0.35, 8, 30, d2.map((v) => v < 0.1), 6)).toHaveLength(2);
    // knees not measurable (e.g. feet out of shot): the hip-track rule applies as before
    expect(findReps(d, 0.35, 8, 30, d.map(() => null), 6)).toHaveLength(2);
  });
});
