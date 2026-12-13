import { useState } from 'react';
import { DEFAULT_SKILL_YAML, SKILL_MD, describeThreshold, parseSkill, type Skill } from '../skill/skill';
import { SecHead } from './chrome';

export function SkillPage(props: { skill: Skill; yaml: string; onApply: (yaml: string) => string | null; canReassess: boolean }) {
  const [draft, setDraft] = useState(props.yaml);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const apply = () => {
    try {
      parseSkill(draft);
      const err = props.onApply(draft);
      setMsg(err ? { ok: false, text: err } : { ok: true, text: props.canReassess ? 'Skill applied and the last video re-assessed. Open 01 Analyse to see the changes.' : 'Skill applied. It will be used for the next video.' });
    } catch (e) {
      setMsg({ ok: false, text: String((e as Error).message) });
    }
  };
  const assessable = props.skill.criteria.filter((c) => c.assessable !== 'no').length;
  return (
    <div className="space-y-14">
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <p className="eyebrow">criteria.yaml · version {props.skill.version}</p>
          <h2 className="display mt-4 text-[clamp(48px,7vw,104px)] text-ink">The <span className="display-outline">standard.</span></h2>
        </div>
        <div className="self-end lg:col-span-5">
          <p className="text-[15px] leading-relaxed text-ink-2">Every check comes from <i>{props.skill.document.title}</i>. {props.skill.document.page_convention}. Thresholds marked <span className="text-warn">app tolerance</span> are the app's measurement allowances, not rules from the document.</p>
          <dl className="mt-4 grid grid-cols-3 border-y border-line">
            {[['Criteria', props.skill.criteria.length], ['Side view', assessable], ['Quotes', props.skill.criteria.reduce((n, c) => n + c.sources.length, 0)]].map(([k, v], i) => (
              <div key={k} className={`py-3 ${i ? 'pl-4 shadow-[inset_1px_0_0_var(--border)]' : ''}`}><dt className="mono-label">{k}</dt><dd className="display m-0 mt-1 text-[36px] text-ink">{String(v).padStart(2, '0')}</dd></div>
            ))}
          </dl>
        </div>
      </div>

      <section>
        <SecHead n="01" name="Criteria" sheet="what is checked, and from where" />
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[13.5px]">
            <thead><tr className="border-b border-line font-mono text-[11.5px] text-ink-3"><th className="py-2.5 pr-4 font-normal">Criterion</th><th className="pr-4 font-normal">Side view?</th><th className="pr-4 font-normal">Rule</th><th className="font-normal">Pages</th></tr></thead>
            <tbody className="divide-y divide-line-soft">
              {props.skill.criteria.map((c) => (
                <tr key={c.id} className="align-top">
                  <td className="py-2.5 pr-4 font-semibold text-ink">{c.title}</td>
                  <td className="py-2.5 pr-4">{c.assessable === 'no' ? <span className="text-ink-3">No: {c.reason}</span> : c.assessable === 'side_view_proxy' ? <span className="text-ink-2">Yes (indirect)</span> : <span className="text-ink-2">Yes</span>}</td>
                  <td className="py-2.5 pr-4 font-mono text-[12px] text-ink-2">{c.rule ? <>{c.rule.metric} {describeThreshold(c.rule)} <span className={c.rule.threshold_origin === 'document' ? 'text-ok' : 'text-warn'}>({c.rule.threshold_origin === 'document' ? 'document' : 'app tolerance'})</span></> : 'n/a'}</td>
                  <td className="py-2.5 font-mono text-[12px] text-accent-ink">{[...new Set(c.sources.map((s) => s.page))].join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <SecHead n="02" name="Edit the skill" sheet="re-assesses instantly" />
        <p className="mt-4 max-w-[90ch] text-[14px] leading-relaxed text-ink-2">Change a rule and apply it. The last video is re-assessed instantly from its saved measurements, with no re-processing. Changes to the <code className="font-mono text-[12.5px] text-accent-ink">measurement</code> block apply to the next video you analyse. Changes last for this browser session; edit <code className="font-mono text-[12.5px] text-accent-ink">skill/criteria.yaml</code> in the repository to make them permanent.</p>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} className="field scroll-thin mt-4 h-[28rem] w-full p-4 font-mono text-[12.5px] leading-relaxed" data-testid="skill-editor" />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button onClick={apply} className="btn btn-primary" data-testid="skill-apply">Apply and re-assess</button>
          <button onClick={() => setDraft(DEFAULT_SKILL_YAML)} className="btn btn-ghost">Reset to original</button>
          {msg && <span className={`text-[13.5px] ${msg.ok ? 'text-ok' : 'text-bad'}`} data-testid="skill-msg">{msg.text}</span>}
        </div>
      </section>

      <section>
        <SecHead n="03" name="Instructions for the AI coach" sheet="SKILL.md" />
        <pre className="scroll-thin mt-4 max-h-[32rem] overflow-auto whitespace-pre-wrap border border-line-soft bg-panel p-4 font-mono text-[12.5px] leading-relaxed text-ink-2">{SKILL_MD}</pre>
      </section>
    </div>
  );
}
