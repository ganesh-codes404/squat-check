// Loads the skill (criteria.yaml + SKILL.md) and applies its rules to measurements.
import { load } from 'js-yaml';
import criteriaYaml from '../../skill/criteria.yaml?raw';
import skillMd from '../../skill/SKILL.md?raw';
import type { MeasurementConfig } from '../analysis/process';
import type { AnalysisResult, Metric } from '../analysis/types';

export interface Source { page: number; quote: string }
export interface Rule {
  metric: string;
  unit: string;
  meets_when: { op: 'gt' | 'gte' | 'lt' | 'lte' | 'abs_lte' | 'between'; value: number | [number, number] };
  threshold_origin: 'document' | 'app_tolerance';
  threshold_note: string;
  allow_estimated_points: boolean;
  /** above this measurement uncertainty the value is too unsteady to judge → cannot assess */
  max_uncertainty?: number;
}
export interface Criterion {
  id: string;
  title: string;
  assessable: 'side_view' | 'side_view_proxy' | 'no';
  sources: Source[];
  rule?: Rule;
  reason?: string;
  feedback?: { meets: string; does_not_meet: string; cannot_assess: string; when_high?: string; when_low?: string };
  uncertainty_note?: string;
}
export interface Skill {
  version: number;
  document: { title: string; page_convention: string };
  measurement: MeasurementConfig;
  borderline_feedback?: string;
  criteria: Criterion[];
}

export const DEFAULT_SKILL_YAML: string = criteriaYaml;
export const SKILL_MD: string = skillMd;

/** Parse and sanity-check a skill file. Throws with a readable message if it is malformed. */
export function parseSkill(text: string): Skill {
  const s = load(text) as Skill;
  const errs: string[] = [];
  if (!s || !Array.isArray(s.criteria)) throw new Error('criteria.yaml must contain a "criteria" list.');
  if (!s.measurement) errs.push('missing "measurement" block');
  for (const c of s.criteria) {
    if (!c.id || !c.title) errs.push(`criterion without id/title`);
    if (!c.sources?.length) errs.push(`${c.id}: needs at least one source page`);
    if (c.assessable !== 'no') {
      if (!c.rule?.metric || !c.rule.meets_when) errs.push(`${c.id}: assessable criteria need a rule with metric and meets_when`);
      if (!c.feedback?.meets || !c.feedback.does_not_meet || !c.feedback.cannot_assess) errs.push(`${c.id}: needs meets / does_not_meet / cannot_assess feedback`);
    }
  }
  if (errs.length) throw new Error('Skill file problems: ' + errs.join('; '));
  return s;
}

export type Result = 'meets' | 'does_not_meet' | 'cannot_assess';

export interface Finding {
  id: string;
  rep: number;
  criterion: Criterion;
  result: Result;
  metric: Metric | null;
  /** distance to the threshold in metric units (+ = on the meets side) */
  margin: number | null;
  direction: 'high' | 'low' | null;
  thresholdText: string;
  explanation: string; // template text (always available)
  feedback: string; // template text from the skill
  uncertaintyNotes: string[];
}

export interface Assessment {
  findings: Finding[];
  notAssessable: Criterion[];
  skillVersion: number;
}

const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(2));

export function describeThreshold(r: Rule): string {
  const v = r.meets_when.value;
  switch (r.meets_when.op) {
    case 'gt': return `greater than ${v}`;
    case 'gte': return `at least ${v}`;
    case 'lt': return `less than ${v}`;
    case 'lte': return `at most ${v}`;
    case 'abs_lte': return `within ±${v}`;
    case 'between': return `between ${(v as number[])[0]} and ${(v as number[])[1]}`;
  }
}

/** Signed distance from the threshold: positive means the value is on the "meets" side. */
export function margin(r: Rule, x: number): { m: number; direction: 'high' | 'low' | null } {
  const v = r.meets_when.value;
  switch (r.meets_when.op) {
    case 'gt': case 'gte': return { m: x - (v as number), direction: x < (v as number) ? 'low' : null };
    case 'lt': case 'lte': return { m: (v as number) - x, direction: x > (v as number) ? 'high' : null };
    case 'abs_lte': return { m: (v as number) - Math.abs(x), direction: Math.abs(x) > (v as number) ? (x > 0 ? 'high' : 'low') : null };
    case 'between': {
      const [a, b] = v as [number, number];
      return { m: Math.min(x - a, b - x), direction: x < a ? 'low' : x > b ? 'high' : null };
    }
  }
}

export function assess(result: AnalysisResult, skill: Skill): Assessment {
  const findings: Finding[] = [];
  const assessable = skill.criteria.filter((c) => c.assessable !== 'no' && c.rule);
  for (const rep of result.reps) {
    for (const c of assessable) {
      const rule = c.rule!;
      const metric = result.metrics[rep.index]?.[rule.metric] ?? null;
      const notes: string[] = [];
      if (c.uncertainty_note) notes.push(c.uncertainty_note);
      if (c.assessable === 'side_view_proxy') notes.push('Indirect (proxy) measurement.');
      if (!rep.complete) notes.push('This rep was cut off by the start or end of the video.');
      metric?.inputs.filter((i) => i.source === 'proxy').forEach((i) => notes.push(`Used the ${i.name} as a stand-in (proxy) point.`));
      if (metric?.note) notes.push(metric.note);
      const thresholdText = `${describeThreshold(rule)} ${rule.unit} (${rule.threshold_origin === 'document' ? 'from the document' : 'app tolerance, not a document rule'})`;
      const base = { id: `r${rep.index}-${c.id}`, rep: rep.index, criterion: c, metric, thresholdText, uncertaintyNotes: notes };

      if (!metric) {
        findings.push({ ...base, result: 'cannot_assess', margin: null, direction: null, explanation: `The app does not compute "${rule.metric}" (check the metric name in criteria.yaml).`, feedback: c.feedback!.cannot_assess });
        continue;
      }
      if (metric.value === null) {
        findings.push({ ...base, result: 'cannot_assess', margin: null, direction: null, explanation: metric.reason ?? 'Not measurable in this rep.', feedback: c.feedback!.cannot_assess });
        continue;
      }
      const estimated = metric.inputs.filter((i) => i.source === 'estimated' || i.source === 'interpolated');
      if (estimated.length && !rule.allow_estimated_points) {
        findings.push({
          ...base, result: 'cannot_assess', margin: null, direction: null,
          explanation: `Measured ${fmt(metric.value)} ${rule.unit}, but the ${estimated.map((e) => e.name).join(' and ')} ${estimated.length > 1 ? 'were' : 'was'} estimated rather than clearly seen, so the app will not rely on it.`,
          feedback: c.feedback!.cannot_assess,
        });
        continue;
      }
      const u = metric.uncertainty;
      if (rule.max_uncertainty != null && u > rule.max_uncertainty) {
        findings.push({
          ...base, result: 'cannot_assess', margin: null, direction: null,
          explanation: `Measured ${fmt(metric.value)} ± ${fmt(u)} ${rule.unit}; that is too uncertain (more than ±${fmt(rule.max_uncertainty)}) to support a call.${metric.note ? '' : ' The points jittered too much during this rep.'}`,
          feedback: c.feedback!.cannot_assess,
        });
        continue;
      }
      const { m, direction } = margin(rule, metric.value);
      const res: Result = m > u ? 'meets' : m < -u ? 'does_not_meet' : 'cannot_assess';
      const measured = `Measured ${fmt(metric.value)} ± ${fmt(u)} ${rule.unit} at ${metric.time?.toFixed(2)} s; the standard is ${thresholdText}.`;
      let explanation = measured;
      if (res === 'cannot_assess') explanation += ' The value is within measurement uncertainty of the threshold, so it is too close to call.';
      let feedback = res === 'meets' ? c.feedback!.meets : res === 'does_not_meet' ? c.feedback!.does_not_meet : skill.borderline_feedback ?? c.feedback!.cannot_assess;
      if (res === 'does_not_meet' && direction === 'high' && c.feedback!.when_high) feedback += ' ' + c.feedback!.when_high;
      if (res === 'does_not_meet' && direction === 'low' && c.feedback!.when_low) feedback += ' ' + c.feedback!.when_low;
      findings.push({ ...base, result: res, margin: m, direction, explanation, feedback });
    }
  }
  return { findings, notAssessable: skill.criteria.filter((c) => c.assessable === 'no'), skillVersion: skill.version };
}
