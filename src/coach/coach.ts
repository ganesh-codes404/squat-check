// AI coach: a local LLM (Qwen3.5-9B via llama.cpp's llama-server, OpenAI-compatible API)
// turns rule-engine findings into plain-language coaching using SKILL.md. When no local model is
// running, a hosted backup (worker/coach-proxy: a Cloudflare Worker in front of OpenRouter's free models)
// takes the same request. Either way the same checks below apply.
// The model never decides results. Every response is checked; anything that fails a check
// is discarded and the skill's own template text is shown instead.
import type { Assessment, Finding, Skill } from '../skill/skill';
import { SKILL_MD } from '../skill/skill';

export const DEFAULT_COACH_URL = 'http://127.0.0.1:8080';
// The deployed worker/coach-proxy address (public, not a secret: the API key stays on the Worker).
// Can be changed on the upload screen; empty there means no hosted backup.
export const DEFAULT_HOSTED_COACH_URL = 'https://squat-coach.ganesh-codes404.workers.dev';

export type CoachWhere = 'local' | 'hosted';

export interface CoachText { explanation: string; feedback: string }
export interface CoachOutput {
  model: string;
  where: CoachWhere;
  summary: string | null; // null = summary rejected, use template
  topPriority: string | null;
  perFinding: Record<string, CoachText>;
  rejected: { id: string; reason: string; text?: string }[]; // text = what the model wrote, kept for investigation
  seconds: number;
}

export async function checkCoach(url: string, timeoutMs = 2500): Promise<{ ok: boolean; model?: string; error?: string }> {
  if (!url.trim()) return { ok: false, error: 'no address' };
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const j = await res.json();
    const id: string = j.data?.[0]?.id ?? j.models?.[0]?.name ?? 'local model';
    return { ok: true, model: id.split('/').pop() };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

const SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    top_priority: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, explanation: { type: 'string' }, feedback: { type: 'string' } },
        required: ['id', 'explanation', 'feedback'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'top_priority', 'findings'],
  additionalProperties: false,
};

const RESULT_TEXT = { meets: 'meets standard', does_not_meet: 'does not meet standard', cannot_assess: 'cannot assess' } as const;

function findingForPrompt(f: Finding) {
  const m = f.metric;
  return {
    id: f.id,
    rep: f.rep,
    criterion: f.criterion.id,
    title: f.criterion.title,
    result: RESULT_TEXT[f.result],
    measured: m?.value != null ? `${m.value.toFixed(2)} ± ${m.uncertainty.toFixed(2)} ${m.unit}` : null,
    standard: f.thresholdText,
    at_seconds: m?.time != null ? Number(m.time.toFixed(2)) : null,
    why_cannot_assess: f.result === 'cannot_assess' ? f.explanation : undefined,
    engine_feedback: f.feedback,
    notes: f.uncertaintyNotes,
  };
}

export function buildPrompt(assessment: Assessment, skill: Skill) {
  const ids = new Set(assessment.findings.map((f) => f.criterion.id));
  const criteria = skill.criteria
    .filter((c) => ids.has(c.id))
    .map((c) => ({
      id: c.id,
      title: c.title,
      document_quotes: c.sources.map((s) => `"${s.quote}" (ref p.${s.page})`),
      // the per-finding engine feedback below covers "cannot assess"; leaving the generic
      // cannot-assess cue in made the model blame visibility for borderline values
      document_cues: c.feedback ? { ...c.feedback, cannot_assess: undefined } : undefined,
      threshold_note: c.rule?.threshold_note,
    }));
  const toExplain = assessment.findings.filter((f) => f.result !== 'meets');
  const met = assessment.findings.filter((f) => f.result === 'meets').map((f) => `rep ${f.rep}: ${f.criterion.title}`);
  const system = [
    SKILL_MD.replace(/^---[\s\S]*?---\s*/, ''),
    '## Criteria you may use (from criteria.yaml)',
    JSON.stringify(criteria, null, 1),
    '## Hard rules',
    '- Use ONLY the document quotes and cues above. No other squat advice.',
    '- Do not write any number that is not in the input. Do not restate results differently from the input.',
    '- One sentence for explanation, one or two sentences for feedback. Cite pages as (ref p.N).',
    '- top_priority must be the criterion id of a finding whose result is "does not meet standard", or "none" if there is none.',
    '- For a cannot-assess finding, give exactly the reason in why_cannot_assess. Never guess another reason (e.g. visibility) and never imply a pass or a fail.',
  ].join('\n');
  const user = JSON.stringify({ findings_to_explain: toExplain.map(findingForPrompt), checks_that_met_the_standard: met }, null, 1);
  return { system, user, toExplain };
}

/** Numbers the model is allowed to write: anything that appears in its input. */
function allowedNumbers(text: string): number[] {
  const nums = (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  // Rounding a number from the input (69.15 → 69 or 69.2) is fine; inventing one is not.
  return nums.flatMap((n) => [n, Math.round(n), Math.round(n * 10) / 10]);
}

export function validateCoach(
  raw: { summary: string; top_priority: string; findings: { id: string; explanation: string; feedback: string }[] },
  toExplain: Finding[],
  promptText: string,
): Omit<CoachOutput, 'model' | 'seconds' | 'where'> {
  const allowed = allowedNumbers(promptText);
  const byId = new Map(toExplain.map((f) => [f.id, f]));
  const rejected: { id: string; reason: string; text?: string }[] = [];
  const badNumber = (s: string) =>
    (s.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).find((x) => !allowed.some((a) => Math.abs(a - x) < 0.051 || Math.abs(Math.abs(a) - Math.abs(x)) < 0.051));
  const contradicts = (s: string, f: Finding) => {
    const t = s.toLowerCase();
    if (f.result === 'does_not_meet') return /\b(meets|met|reached|achieved) (the )?(standard|full depth)\b/.test(t) && !/\b(not|n't|never)\b/.test(t);
    if (f.result === 'cannot_assess') {
      if (/\b(you (did|do) not meet|fails?|failed)\b/.test(t)) return true;
      // borderline (a margin exists, so every point was seen): must not blame visibility
      if (f.margin !== null && /\b((was|were|is|are)( not|n't) (clearly |fully )?(visible|seen|tracked)|not visible enough|occlu|hidden|obscur|could ?n['o]?t (see|track))/.test(t)) return true;
    }
    return false;
  };
  const perFinding: Record<string, CoachText> = {};
  for (const item of raw.findings ?? []) {
    const f = byId.get(item.id);
    if (!f) { rejected.push({ id: item.id, reason: 'unknown finding id' }); continue; }
    const text = `${item.explanation} ${item.feedback}`;
    const bad = badNumber(text);
    if (bad !== undefined) { rejected.push({ id: item.id, reason: `number ${bad} is not in the measurements or the skill`, text }); continue; }
    if (contradicts(text, f)) { rejected.push({ id: item.id, reason: 'text contradicts the rule-engine result', text }); continue; }
    if (text.length > 900) { rejected.push({ id: item.id, reason: 'too long', text }); continue; }
    perFinding[item.id] = { explanation: item.explanation.trim(), feedback: item.feedback.trim() };
  }
  let summary: string | null = raw.summary?.trim() || null;
  if (summary) {
    const bad = badNumber(summary);
    if (bad !== undefined) { rejected.push({ id: 'summary', reason: `number ${bad} is not in the input`, text: summary }); summary = null; }
  }
  // only a check that failed can be the thing to fix first; a cannot-assess one is not a fault
  const validIds = new Set(toExplain.filter((f) => f.result === 'does_not_meet').map((f) => f.criterion.id));
  const topPriority = validIds.has(raw.top_priority) ? raw.top_priority : null;
  return { summary, topPriority, perFinding, rejected };
}

export async function runCoach(url: string, assessment: Assessment, skill: Skill, where: CoachWhere = 'local'): Promise<CoachOutput> {
  const t0 = performance.now();
  const { system, user, toExplain } = buildPrompt(assessment, skill);
  url = url.replace(/\/$/, '');
  const status = await checkCoach(url, where === 'hosted' ? 8000 : 2500);
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.2,
      max_tokens: 2000,
      response_format: { type: 'json_schema', json_schema: { name: 'coach', strict: true, schema: SCHEMA } },
    }),
  });
  if (!res.ok) throw new Error(`Coach request failed: HTTP ${res.status}`);
  const j = await res.json();
  const content: string = j.choices?.[0]?.message?.content ?? '';
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('The coach returned malformed JSON.');
  }
  const v = validateCoach(parsed, toExplain, system + user);
  // The reply names the model that actually answered (the hosted backup may fall through to its second choice).
  const replied: string | undefined = typeof j.model === 'string' && j.model ? j.model.split('/').pop() : undefined;
  return { ...v, model: replied ?? status.model ?? (where === 'local' ? 'local model' : 'hosted model'), where, seconds: (performance.now() - t0) / 1000 };
}
