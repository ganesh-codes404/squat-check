import { useState } from 'react';
import { DEFAULT_SKILL_YAML, SKILL_MD, describeThreshold, parseSkill, type Skill } from '../skill/skill';

export function SkillPage(props: { skill: Skill; yaml: string; onApply: (yaml: string) => string | null; canReassess: boolean }) {
  const [draft, setDraft] = useState(props.yaml);
  const [msg, setMsg] = useState<string | null>(null);
  const apply = () => {
    try {
      parseSkill(draft);
      const err = props.onApply(draft);
      setMsg(err ?? (props.canReassess ? 'Skill applied and the last video re-assessed. Open the Analyse tab to see the changes.' : 'Skill applied. It will be used for the next video.'));
    } catch (e) {
      setMsg(String((e as Error).message));
    }
  };
  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white p-5 ring-1 ring-stone-200">
        <h2 className="text-lg font-bold">The standard this app checks against</h2>
        <p className="mt-1 text-sm text-stone-600">Every check comes from <i>{props.skill.document.title}</i>. {props.skill.document.page_convention}. Thresholds marked <b>app tolerance</b> are the app's measurement allowances, not rules from the document.</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-stone-500"><tr><th className="py-2 pr-3">Criterion</th><th className="pr-3">Side view?</th><th className="pr-3">Rule</th><th>Pages</th></tr></thead>
            <tbody className="divide-y divide-stone-100">
              {props.skill.criteria.map((c) => (
                <tr key={c.id} className="align-top">
                  <td className="py-2 pr-3 font-medium">{c.title}</td>
                  <td className="pr-3">{c.assessable === 'no' ? <span className="text-stone-500">No: {c.reason}</span> : c.assessable === 'side_view_proxy' ? 'Yes (indirect)' : 'Yes'}</td>
                  <td className="pr-3 text-stone-600">{c.rule ? <>{c.rule.metric} {describeThreshold(c.rule)} <span className={c.rule.threshold_origin === 'document' ? 'text-emerald-700' : 'text-amber-700'}>({c.rule.threshold_origin === 'document' ? 'document' : 'app tolerance'})</span></> : 'n/a'}</td>
                  <td className="text-stone-600">{[...new Set(c.sources.map((s) => s.page))].join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="rounded-2xl bg-white p-5 ring-1 ring-stone-200">
        <h3 className="font-bold">Edit the skill (criteria.yaml)</h3>
        <p className="mt-1 text-sm text-stone-600">Change a rule and apply it. The last video is re-assessed instantly from its saved measurements, with no re-processing. Changes to the <code>measurement</code> block apply to the next video you analyse. Changes last for this browser session; edit <code>skill/criteria.yaml</code> in the repository to make them permanent.</p>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} className="mt-3 h-96 w-full rounded-lg border border-stone-300 bg-stone-50 p-3 font-mono text-xs" data-testid="skill-editor" />
        <div className="mt-2 flex items-center gap-2">
          <button onClick={apply} className="rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-semibold text-white" data-testid="skill-apply">Apply and re-assess</button>
          <button onClick={() => { setDraft(DEFAULT_SKILL_YAML); }} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-stone-700 ring-1 ring-stone-300">Reset to original</button>
          {msg && <span className="text-sm text-stone-600" data-testid="skill-msg">{msg}</span>}
        </div>
      </section>
      <section className="rounded-2xl bg-white p-5 ring-1 ring-stone-200">
        <h3 className="font-bold">Instructions for the AI coach (SKILL.md)</h3>
        <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-stone-50 p-3 text-xs text-stone-700">{SKILL_MD}</pre>
      </section>
    </div>
  );
}
