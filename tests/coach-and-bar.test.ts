import { describe, expect, it } from 'vitest';
import { validateCoach } from '../src/coach/coach';
import { detectCircle, detectHub } from '../src/analysis/bar';
import type { Finding } from '../src/skill/skill';

const finding = (id: string, result: Finding['result'], criterionId = 'depth') =>
  ({ id, result, criterion: { id: criterionId } }) as unknown as Finding;

describe('coach output validation', () => {
  const findings = [finding('r1-depth', 'does_not_meet'), finding('r1-back_angle', 'cannot_assess', 'back_angle')];
  const prompt = 'r1-depth measured -25.4 ± 11.3 % ; back angle 65.2 ± 9.1 degrees; thresholds 0, 30, 60; quote (ref p.33)';

  it('keeps grounded text', () => {
    const out = validateCoach(
      { summary: 'Depth is the priority.', top_priority: 'depth', findings: [{ id: 'r1-depth', explanation: 'Hips stayed 25.4 % above the line.', feedback: 'Squat deeper (ref p.33).' }] },
      findings, prompt,
    );
    expect(out.rejected).toEqual([]);
    expect(out.perFinding['r1-depth']).toBeDefined();
    expect(out.topPriority).toBe('depth');
  });

  it('accepts a measured number rounded to a whole or one decimal', () => {
    const out = validateCoach(
      { summary: '', top_priority: 'none', findings: [{ id: 'r1-depth', explanation: 'About 25 % above the line (25.4 measured).', feedback: 'Go lower.' }] },
      findings, prompt,
    );
    expect(out.rejected).toEqual([]);
  });

  it('rejects invented numbers, unknown ids and contradictions', () => {
    const out = validateCoach(
      {
        summary: 'You lost 7 degrees.',
        top_priority: 'grip',
        findings: [
          { id: 'r1-depth', explanation: 'You were 42 % too high.', feedback: 'Go lower.' },
          { id: 'r9-made_up', explanation: 'x', feedback: 'y' },
          { id: 'r1-back_angle', explanation: 'You failed the back angle.', feedback: 'Lean more.' },
        ],
      },
      findings, prompt,
    );
    expect(out.rejected.map((r) => r.id).sort()).toEqual(['r1-back_angle', 'r1-depth', 'r9-made_up', 'summary']);
    expect(out.summary).toBeNull();
    expect(out.topPriority).toBeNull();
  });

  it('never makes a check that could not be assessed the top priority', () => {
    const out = validateCoach({ summary: '', top_priority: 'back_angle', findings: [] }, findings, prompt);
    expect(out.topPriority).toBeNull();
  });
});

describe('coach explanation of a borderline result', () => {
  const borderline = { ...finding('r1-back_angle', 'cannot_assess', 'back_angle'), margin: -5 } as Finding;
  const prompt = 'back angle 65.2 ± 9.1 degrees; thresholds 30, 60';
  const run = (explanation: string) => validateCoach({ summary: '', top_priority: 'none', findings: [{ id: 'r1-back_angle', explanation, feedback: 'Film square-on.' }] }, [borderline], prompt);

  it('rejects text that blames visibility when every point was seen', () => {
    const out = run('The hip point was not visible enough at the bottom.');
    expect(out.rejected).toHaveLength(1);
    // the hidden text is kept so a reviewer can see what the model wrote
    expect(out.rejected[0].text).toContain('not visible enough');
  });
  it('keeps text that gives the real reason', () => {
    expect(run('Your back angle was too close to the limit to call either way.').rejected).toHaveLength(0);
  });
});

describe('plate detection', () => {
  it('finds a synthetic plate among clutter', () => {
    const W = 200, H = 160;
    const g = new Float32Array(W * H).fill(170);
    const disc = (cx: number, cy: number, r: number, v: number) => {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) g[y * W + x] = v;
    };
    disc(110, 85, 34, 30); // the plate: big, dark, uniform
    disc(30, 30, 8, 60); // small background ring
    for (let x = 0; x < W; x += 9) for (let y = 0; y < 20; y++) g[y * W + x] = 20; // rack bars
    const c = detectCircle(g, W, H, { x0: 50, y0: 30, x1: 170, y1: 140 }, 20, 50);
    expect(c).not.toBeNull();
    expect(Math.hypot(c!.x - 110, c!.y - 85)).toBeLessThan(4);
    expect(Math.abs(c!.r - 34)).toBeLessThan(4);
  });

  it('finds the end of the bar inside the plate, off centre when the camera is not square to the bar', () => {
    const W = 400, H = 400;
    const g = new Float32Array(W * H).fill(170);
    const disc = (cx: number, cy: number, r: number, v: number) => {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) g[y * W + x] = v;
    };
    disc(200, 200, 150, 25); // black bumper plate
    for (let x = 120; x < 280; x++) for (let y = 150; y < 156; y++) g[y * W + x] = 60; // a stripe of lettering
    disc(170, 214, 16, 210); // shiny sleeve end, 30 px toward one side
    const hub = detectHub(g, W, H, { x: 200, y: 200, r: 150 });
    expect(hub).not.toBeNull();
    expect(Math.abs(hub!.x - 170)).toBeLessThan(3);
    expect(Math.abs(hub!.y - 214)).toBeLessThan(3);
    // a plain plate with no sleeve end visible: nothing found
    const plain = new Float32Array(W * H).fill(170);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - 200) ** 2 + (y - 200) ** 2 <= 150 * 150) plain[y * W + x] = 25;
    expect(detectHub(plain, W, H, { x: 200, y: 200, r: 150 })).toBeNull();
  });
});
