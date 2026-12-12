// Re-assesses the measurements recorded from the common sample (evidence/common_sample/report.json)
// under edited skills: the same check as the in-app "Apply and re-assess" button.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dump, load } from 'js-yaml';
import { DEFAULT_SKILL_YAML, assess, parseSkill } from '../src/skill/skill';
import type { AnalysisResult } from '../src/analysis/types';

const report = JSON.parse(readFileSync(new URL('../evidence/common_sample/report.json', import.meta.url), 'utf8'));
const result = { reps: report.reps, metrics: report.metrics } as unknown as AnalysisResult;

type Doc = { criteria: { id: string; assessable?: string; reason?: string; rule?: Record<string, unknown> & { meets_when: { value: unknown } } }[] };
function withEdit(edit: (d: Doc) => void) {
  const d = load(DEFAULT_SKILL_YAML) as Doc;
  edit(d);
  return parseSkill(dump(d));
}
const resultOf = (skill: ReturnType<typeof parseSkill>, id: string) => assess(result, skill).findings.find((f) => f.id === id)?.result;
const crit = (d: Doc, id: string) => d.criteria.find((c) => c.id === id)!;

describe('skill edits change the assessment of the recorded sample', () => {
  const base = parseSkill(DEFAULT_SKILL_YAML);

  it('baseline matches the evidence report', () => {
    for (const f of report.findings) expect(resultOf(base, f.id)).toBe(f.result);
  });

  it.each([
    ['depth threshold -40', (d: Doc) => { crit(d, 'depth').rule!.meets_when.value = -40; }, 'r1-depth', 'meets'],
    ['depth threshold -30', (d: Doc) => { crit(d, 'depth').rule!.meets_when.value = -30; }, 'r1-depth', 'cannot_assess'],
    ['bar tolerance 0.5', (d: Doc) => { crit(d, 'bar_over_midfoot').rule!.meets_when.value = 0.5; }, 'r1-bar_over_midfoot', 'meets'],
    ['back angle 30-80 (r1)', (d: Doc) => { crit(d, 'back_angle').rule!.meets_when.value = [30, 80]; }, 'r1-back_angle', 'meets'],
    ['back angle 30-80 (r2)', (d: Doc) => { crit(d, 'back_angle').rule!.meets_when.value = [30, 80]; }, 'r2-back_angle', 'meets'],
    ['knee window ±0.05', (d: Doc) => { crit(d, 'knee_position').rule!.meets_when.value = [-0.05, 0.05]; }, 'r2-knee_position', 'does_not_meet'],
    ['back angle max_uncertainty 5', (d: Doc) => { crit(d, 'back_angle').rule!.max_uncertainty = 5; }, 'r2-back_angle', 'cannot_assess'],
  ])('%s', (_name, edit, id, expected) => {
    expect(resultOf(withEdit(edit), id)).toBe(expected);
  });

  it('marking a criterion not assessable removes it from the findings', () => {
    const s = withEdit((d) => { const c = crit(d, 'depth'); c.assessable = 'no'; c.reason = 'test'; delete c.rule; });
    expect(resultOf(s, 'r1-depth')).toBeUndefined();
    expect(assess(result, s).notAssessable.map((c) => c.id)).toContain('depth');
  });
});
