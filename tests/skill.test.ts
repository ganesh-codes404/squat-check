import { describe, expect, it } from 'vitest';
import { dump, load } from 'js-yaml';
import { DEFAULT_SKILL_YAML, assess, margin, parseSkill, type Rule } from '../src/skill/skill';
import type { AnalysisResult, Metric } from '../src/analysis/types';

const rule = (op: Rule['meets_when']['op'], value: number | [number, number]) => ({ metric: 'x', unit: 'u', meets_when: { op, value } }) as Rule;

describe('margin (distance from the threshold, positive = meets)', () => {
  it('handles each operator', () => {
    expect(margin(rule('gt', 0), 5).m).toBe(5);
    expect(margin(rule('lte', 12), 15)).toEqual({ m: -3, direction: 'high' });
    expect(margin(rule('abs_lte', 0.15), -0.4).direction).toBe('low');
    expect(margin(rule('between', [30, 60]), 50).m).toBe(10);
    expect(margin(rule('between', [30, 60]), 25)).toEqual({ m: -5, direction: 'low' });
  });
});

function fakeResult(metrics: Record<string, Partial<Metric>>): AnalysisResult {
  const full: Record<string, Metric> = {};
  for (const [k, v] of Object.entries(metrics)) {
    full[k] = { value: null, unit: '', frame: 10, time: 1, uncertainty: 0, inputs: [{ name: 'hip', source: 'observed' }], ...v };
  }
  return {
    video: { name: 't', width: 1, height: 1, duration: 1 },
    frames: [],
    reps: [{ index: 1, start: 0, bottom: 10, end: 20, complete: true, bottomConfirmed: true, depthThighLengths: 1 }],
    metrics: { 1: full },
    quality: {} as AnalysisResult['quality'],
    timings: {},
  };
}

describe('the skill file', () => {
  const skill = parseSkill(DEFAULT_SKILL_YAML);

  it('cites a page for every criterion and marks side-view assessability', () => {
    for (const c of skill.criteria) {
      expect(c.sources.length).toBeGreaterThan(0);
      expect(['side_view', 'no', 'side_view_proxy']).toContain(c.assessable);
    }
    expect(skill.criteria.filter((c) => c.assessable === 'no').length).toBeGreaterThan(0);
  });

  it('labels every non-document number as an app tolerance', () => {
    for (const c of skill.criteria.filter((x) => x.rule)) expect(['document', 'app_tolerance']).toContain(c.rule!.threshold_origin);
  });

  const depth = (value: number, uncertainty: number, source: 'observed' | 'estimated' = 'observed') =>
    fakeResult({ hip_below_patella_top_pct: { value, uncertainty, inputs: [{ name: 'hip', source }] } });
  const depthResult = (r: AnalysisResult, s = skill) => assess(r, s).findings.find((f) => f.criterion.id === 'depth')!.result;

  it('meets / does not meet / cannot assess follow margin vs uncertainty', () => {
    expect(depthResult(depth(20, 8))).toBe('meets');
    expect(depthResult(depth(-20, 8))).toBe('does_not_meet');
    expect(depthResult(depth(4, 8))).toBe('cannot_assess');
  });

  it('refuses to judge a measurement that is too unsteady, however far off it is', () => {
    expect(depthResult(depth(-90, 30))).toBe('cannot_assess'); // depth max_uncertainty is 20
  });

  it('refuses to judge from estimated points', () => {
    expect(depthResult(depth(20, 8, 'estimated'))).toBe('cannot_assess');
  });

  it('reports cannot assess when the metric is missing', () => {
    const f = assess(fakeResult({}), skill).findings.find((x) => x.criterion.id === 'depth')!;
    expect(f.result).toBe('cannot_assess');
  });

  it('editing the skill changes the assessment', () => {
    const doc = load(DEFAULT_SKILL_YAML) as { criteria: { id: string; rule?: { meets_when: { value: unknown } } }[] };
    doc.criteria.find((c) => c.id === 'depth')!.rule!.meets_when.value = -40; // a much looser (made-up) standard
    const loose = parseSkill(dump(doc));
    expect(depthResult(depth(-20, 8))).toBe('does_not_meet');
    expect(depthResult(depth(-20, 8), loose)).toBe('meets');
  });

  it('rejects a broken skill file with a readable error', () => {
    expect(() => parseSkill('criteria: 5')).toThrow();
  });
});
