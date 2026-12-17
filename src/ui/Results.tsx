import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AnalysisResult } from '../analysis/types';
import type { Assessment, Finding, Result, Rule } from '../skill/skill';
import type { CoachOutput } from '../coach/coach';
import { C, drawOverlay, frameAt, type OverlayToggles } from './overlay';
import { SecHead } from './chrome';

export type CoachState =
  | { status: 'off'; reason: string }
  | { status: 'running'; where?: 'local' | 'hosted' }
  | { status: 'done'; output: CoachOutput }
  | { status: 'error'; message: string };

const PRIORITY = ['depth', 'bar_over_midfoot', 'back_angle', 'hip_drive', 'bar_path_vertical', 'knee_position', 'heels_down'];

export const RESULT_STYLE: Record<Result, { label: string; tone: string }> = {
  meets: { label: 'Meets standard', tone: 'text-ok' },
  does_not_meet: { label: 'Does not meet', tone: 'text-bad' },
  cannot_assess: { label: 'Cannot assess', tone: 'text-ink-2' },
};

function Badge({ r }: { r: Result }) {
  return <span className={`badge badge-${r}`}><span className="dot" />{RESULT_STYLE[r].label}</span>;
}

const num = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

export function Results(props: {
  videoUrl: string;
  result: AnalysisResult;
  assessment: Assessment;
  coach: CoachState;
  onReset: () => void;
  actions?: ReactNode;
}) {
  const { videoUrl, result, assessment, coach } = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [toggles, setToggles] = useState<OverlayToggles>({ skeleton: true, bar: true, guides: true });
  const [openRep, setOpenRep] = useState<number | 'all'>('all');
  const [now, setNow] = useState({ t: 0, frame: 0 });
  const coachOut = coach.status === 'done' ? coach.output : null;

  // Keep the overlay in sync with the exact frame the video is showing.
  useEffect(() => {
    const v = videoRef.current, c = canvasRef.current;
    if (!v || !c) return;
    const ctx = c.getContext('2d')!;
    let handle = 0;
    const draw = () => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(r.width * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
      const fi = frameAt(result, v.currentTime);
      drawOverlay(ctx, result, assessment, fi, toggles);
      setNow((p) => (p.frame === fi ? p : { t: v.currentTime, frame: fi }));
    };
    const hasRVFC = 'requestVideoFrameCallback' in v;
    const loop = () => { draw(); handle = hasRVFC ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop); };
    loop();
    const onSeek = () => draw();
    v.addEventListener('seeked', onSeek);
    window.addEventListener('resize', onSeek);
    (window as unknown as { __drawOverlay: () => void }).__drawOverlay = draw;
    return () => {
      if (hasRVFC) v.cancelVideoFrameCallback(handle); else cancelAnimationFrame(handle);
      v.removeEventListener('seeked', onSeek);
      window.removeEventListener('resize', onSeek);
    };
  }, [result, assessment, toggles]);

  const seek = (t: number | null | undefined) => {
    const v = videoRef.current;
    if (!v || t == null) return;
    v.pause();
    v.currentTime = t;
    v.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const counts = useMemo(() => {
    const c = { meets: 0, does_not_meet: 0, cannot_assess: 0 } as Record<Result, number>;
    assessment.findings.forEach((f) => c[f.result]++);
    return c;
  }, [assessment]);
  const topIssue = useMemo(() => {
    const failing = new Set(assessment.findings.filter((f) => f.result === 'does_not_meet').map((f) => f.criterion.id));
    if (coachOut?.topPriority && failing.has(coachOut.topPriority)) return coachOut.topPriority;
    return PRIORITY.find((p) => failing.has(p)) ?? null;
  }, [assessment, coachOut]);
  const topTitle = topIssue ? assessment.findings.find((f) => f.criterion.id === topIssue)?.criterion.title : null;
  const { width: W, height: H, duration } = result.video;

  const download = () => {
    const report = {
      generated: new Date().toISOString(),
      video: result.video,
      quality: result.quality,
      reps: result.reps,
      findings: assessment.findings.map((f) => ({
        id: f.id, rep: f.rep, criterion: f.criterion.id, title: f.criterion.title, result: f.result,
        value: f.metric?.value ?? null, uncertainty: f.metric?.uncertainty ?? null, unit: f.metric?.unit,
        time_s: f.metric?.time ?? null, frame: f.metric?.frame ?? null, standard: f.thresholdText,
        sources: f.criterion.sources, inputs: f.metric?.inputs, explanation: f.explanation, feedback: f.feedback,
        coach: coachOut?.perFinding[f.id] ?? null, notes: f.uncertaintyNotes,
      })),
      not_assessable: assessment.notAssessable.map((c) => ({ id: c.id, title: c.title, reason: c.reason, sources: c.sources })),
      coach: coachOut ? { model: coachOut.model, summary: coachOut.summary, top_priority: coachOut.topPriority, rejected: coachOut.rejected, seconds: coachOut.seconds } : coach,
      metrics: result.metrics,
      timings: result.timings,
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    a.download = `squat-report-${result.video.name.replace(/\.[^.]+$/, '')}.json`;
    a.click();
  };

  const q = result.quality;
  return (
    <div className="mx-auto max-w-[1440px] px-[clamp(16px,3vw,40px)] py-6">
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Result · {result.reps.length} rep{result.reps.length === 1 ? '' : 's'} · {result.video.name}</p>
          <h2 className="display mt-3 text-[clamp(40px,5vw,76px)] text-ink">Your squat, <span className="display-outline">checked.</span></h2>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {props.actions}
          <button onClick={download} className="btn btn-sm btn-ghost" data-testid="download">Download report (JSON)</button>
          <button onClick={props.onReset} className="btn btn-sm btn-primary">New video</button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)]">
        {/* ── Viewer ── */}
        <section className="space-y-3 lg:sticky lg:top-[68px] lg:self-start">
          <div className="card blueprint relative overflow-hidden p-3">
            <div className="mx-auto" style={{ aspectRatio: `${W} / ${H}`, maxHeight: '70vh', maxWidth: `calc(70vh * ${W / H})` }}>
              <div className="relative h-full w-full bg-[var(--video-bg)]">
                <video ref={videoRef} src={videoUrl} className="absolute inset-0 h-full w-full" controls playsInline muted data-testid="player" />
                <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
              </div>
            </div>
            <div className="absolute left-3 top-3 flex flex-col gap-1.5">
              {(['skeleton', 'bar', 'guides'] as const).map((k) => (
                <button key={k} className="tool" aria-pressed={toggles[k]} onClick={() => setToggles({ ...toggles, [k]: !toggles[k] })}>
                  {k === 'skeleton' ? 'Body points' : k === 'bar' ? 'Bar path' : 'Guides'}
                </button>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between font-mono text-[11.5px] text-ink-3">
              <span>Fig. 1 — {W}×{H}, {q.analysisFps} fps analysed</span>
              <span className="tabular-nums">t {now.t.toFixed(2)} s · frame {now.frame}</span>
            </div>
          </div>
          <RepTimeline result={result} assessment={assessment} duration={duration} onSeek={seek} t={now.t} />
          <Legend />
        </section>

        {/* ── Feedback ── */}
        <section className="space-y-6">
          <div className="card overflow-hidden" data-testid="summary">
            <dl className="grid grid-cols-4">
              {([['Reps', result.reps.length, 'text-ink'], ['Meets', counts.meets, 'text-ok'], ['Does not meet', counts.does_not_meet, 'text-bad'], ['Cannot assess', counts.cannot_assess, 'text-ink-2']] as const).map(([k, v, tone], i) => (
                <div key={k} className={`px-4 pb-4 pt-3.5 ${i ? 'shadow-[inset_1px_0_0_var(--border-soft)]' : ''}`}>
                  <dt className="mono-label">{k}</dt>
                  <dd className={`display m-0 mt-1 text-[44px] tabular-nums ${tone}`}>{String(v).padStart(2, '0')}</dd>
                </div>
              ))}
            </dl>
            {topTitle && (
              <p className="flex items-baseline gap-3 border-t border-line-soft px-4 py-3 text-[14px] shadow-[inset_3px_0_0_var(--bad)]">
                <span className="font-mono text-[11.5px] text-bad">FIX FIRST</span><span className="font-semibold text-ink">{topTitle}</span>
              </p>
            )}
            <CoachSummary coach={coach} />
          </div>

          <div className="space-y-3">
            <SecHead n="01" name="Findings" sheet={`${assessment.findings.length} checks`} />
            <div className="flex flex-wrap gap-1.5">
              {(['all', ...result.reps.map((r) => r.index)] as const).map((k) => (
                <button key={k} className="tool" aria-pressed={openRep === k} onClick={() => setOpenRep(k)}>{k === 'all' ? 'All reps' : `Rep ${k}`}</button>
              ))}
            </div>
            {assessment.findings.filter((f) => openRep === 'all' || f.rep === openRep).map((f) => (
              <FindingCard key={f.id} f={f} coach={coachOut?.perFinding[f.id]} rejected={coachOut?.rejected.find((r) => r.id === f.id)} onSeek={seek} />
            ))}
          </div>

          <div className="space-y-3">
            <SecHead n="02" name="Couldn't check from a side view" sheet={`${assessment.notAssessable.length} criteria`} />
            <p className="text-[13.5px] text-ink-2">The standard also covers these, but a side-view video cannot show them. Ask a coach or film from the front.</p>
            <ul className="divide-y divide-line-soft border-y border-line-soft">
              {assessment.notAssessable.map((c) => (
                <li key={c.id} className="grid gap-1 py-2.5 text-[13.5px] sm:grid-cols-[minmax(0,14rem)_1fr]">
                  <span className="font-semibold text-ink">{c.title} <span className="font-mono text-[11.5px] font-normal text-ink-3">p.{c.sources.map((s) => s.page).join(', ')}</span></span>
                  <span className="text-ink-2">{c.reason}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3">
            <SecHead n="03" name="Data quality & how this was measured" sheet={`${q.delegate}`} />
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13.5px]">
              {[
                ['Body found in', `${Math.round(q.poseCoverage * 100)}% of frames`],
                ['Barbell plate tracked in', `${Math.round(q.barCoverage * 100)}% of frames`],
                ['Side facing camera', q.side ?? 'unknown'],
                ['Side-view check', `${q.sideViewRatio?.toFixed(2) ?? 'n/a'} (hip overlap; lower is more side-on)`],
                ['Camera level', q.floorTiltDeg != null ? `${q.floorTiltDeg.toFixed(1)}° (floor line under the feet while standing)` : 'n/a'],
                ['Frames analysed', `${result.frames.length} at ${q.analysisFps} fps`],
                ['Processing', `${(result.timings.pose_and_bar_s ?? 0).toFixed(1)} s on this device (${q.delegate})`],
              ].map(([k, v]) => <div key={k} className="contents"><dt className="font-mono text-[12px] text-ink-3">{k}</dt><dd className="m-0 text-ink">{v}</dd></div>)}
            </dl>
            {q.warnings.length > 0 && <ul className="space-y-1.5">{q.warnings.map((w) => <li key={w} className="bg-warn-bg px-3 py-2 text-[13px] text-warn">{w}</li>)}</ul>}
            <p className="text-[12.5px] text-ink-3">Body points come from Google's MediaPipe pose model; the bar is the centre of the nearest weight plate, found as a circle. Results are decided by fixed rules from the skill file, never by the AI. Each measurement has an uncertainty band from landmark jitter; values inside that band of a threshold are reported as "cannot assess".</p>
          </div>
        </section>
      </div>
    </div>
  );
}

function Legend() {
  const item = (el: ReactNode, t: string) => <span className="flex items-center gap-1.5">{el}{t}</span>;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 font-mono text-[11.5px] text-ink-3">
      {item(<span className="h-2.5 w-2.5 rounded-full" style={{ background: C.observed, boxShadow: '0 0 0 1px var(--border)' }} />, 'seen clearly')}
      {item(<span className="h-2.5 w-2.5 rounded-full border-2" style={{ borderColor: C.estimated }} />, 'estimated')}
      {item(<span className="h-2.5 w-2.5 rotate-45" style={{ background: C.derived }} />, 'midfoot (calculated)')}
      {item(<span className="h-0.5 w-4" style={{ background: C.bar }} />, 'bar path (dashed = filled gap)')}
    </div>
  );
}

function RepTimeline({ result, assessment, duration, onSeek, t }: { result: AnalysisResult; assessment: Assessment; duration: number; onSeek: (t: number) => void; t: number }) {
  const pct = (i: number) => `${(result.frames[i].t / duration) * 100}%`;
  const ticks = Math.floor(duration);
  return (
    <div className="relative">
      <div className="relative h-10 border border-line bg-panel" data-testid="timeline">
        {Array.from({ length: ticks + 1 }, (_, s) => (
          <span key={s} className="absolute bottom-0 h-1.5 w-px bg-line" style={{ left: `${(s / duration) * 100}%` }} />
        ))}
        {result.reps.map((r) => {
          const fs = assessment.findings.filter((f) => f.rep === r.index);
          const worst: Result = fs.some((f) => f.result === 'does_not_meet') ? 'does_not_meet' : fs.every((f) => f.result === 'meets') ? 'meets' : 'cannot_assess';
          const tone = worst === 'meets' ? 'var(--ok)' : worst === 'does_not_meet' ? 'var(--bad)' : 'var(--text-dim)';
          const cut = r.bottomConfirmed === false;
          return (
            <button key={r.index} title={cut ? `Rep ${r.index}: cut off by the start or end of the video, so not judged` : `Rep ${r.index}: jump to the bottom`} onClick={() => onSeek(result.frames[r.bottom].t)}
              className={`absolute bottom-1.5 top-1 border-x border-t border-line bg-raised text-left font-mono text-[11px] text-ink-2 transition-colors hover:border-accent hover:text-ink ${cut ? 'border-dashed opacity-70' : ''}`}
              style={{ left: pct(r.start), width: `calc(${pct(r.end)} - ${pct(r.start)})` }}>
              <span className="absolute inset-x-0 top-0 h-0.5" style={{ background: tone }} />
              <span className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45" style={{ left: `${((r.bottom - r.start) / Math.max(1, r.end - r.start)) * 100}%`, background: tone }} />
              <span className="relative pl-1.5">R{r.index}{cut ? ' cut' : ''}</span>
            </button>
          );
        })}
        <span className="pointer-events-none absolute inset-y-0 w-px bg-accent" style={{ left: `${Math.min(100, (t / duration) * 100)}%` }} />
      </div>
      <div className="mt-1 flex justify-between font-mono text-[11px] text-ink-3"><span>0 s</span><span>reps · ◆ bottom · click to jump</span><span>{duration.toFixed(1)} s</span></div>
    </div>
  );
}

function CoachSummary({ coach }: { coach: CoachState }) {
  const wrap = (body: ReactNode, cls = '') => <div className={`border-t border-line-soft px-4 py-3 text-[13px] ${cls}`}>{body}</div>;
  if (coach.status === 'running') return wrap(<p className="flex items-center gap-2 text-ink-2"><span className="h-3 w-3 animate-spin rounded-full border-2 border-line border-t-accent" />{coach.where === 'hosted' ? 'No local model found; the hosted backup coach is writing your feedback (a few seconds)…' : 'AI coach is writing your feedback (about a minute on a laptop)…'}</p>);
  if (coach.status === 'off') return wrap(<p className="text-ink-3"><span className="font-mono text-[11.5px]">AI COACH OFF</span> · {coach.reason}. Feedback below uses the standard's own wording.</p>);
  if (coach.status === 'error') return wrap(<p className="text-warn">AI coach failed ({coach.message}). Feedback below uses the standard's own wording.</p>);
  const o = coach.output;
  return wrap(
    <>
      <p className="font-mono text-[11.5px] text-accent-ink">AI COACH · {o.model}{o.where === 'hosted' ? ' · HOSTED BACKUP' : ''}</p>
      {o.summary ? <p className="mt-1 text-[14px] leading-relaxed text-ink">{o.summary}</p> : <p className="mt-1 text-ink-2">The coach's summary failed a check and was hidden.</p>}
      <p className="mt-1.5 text-[12px] text-ink-3">{o.where === 'hosted' ? 'Written by the hosted backup model' : 'Written on your computer'} in {o.seconds.toFixed(0)} s, using only the skill's quotes. {o.rejected.length > 0 && `${o.rejected.length} item(s) failed a check and fell back to the standard's wording.`}</p>
    </>,
    'shadow-[inset_3px_0_0_var(--accent-1)]',
  );
}

/**
 * The standard as a scale: the passing range shaded, the threshold(s) marked, and the measurement
 * with its ± uncertainty. When the band crosses a threshold the call is "too close": cannot assess.
 */
function MarginGauge({ rule, value, u, result }: { rule: Rule; value: number | null; u: number; result: Result }) {
  const mw = rule.meets_when;
  const th: number[] = mw.op === 'between' ? (mw.value as number[]) : mw.op === 'abs_lte' ? [-(mw.value as number), mw.value as number] : [mw.value as number];
  const pts = [...th, ...(value !== null ? [value - u, value + u] : [])];
  let lo = Math.min(...pts), hi = Math.max(...pts);
  const span = Math.max(hi - lo, Math.abs(th[0]) * 0.5, 1e-6);
  lo -= span * 0.22; hi += span * 0.22;
  const X = (v: number) => `${((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 100}%`;
  const W = (a: number, b: number) => `calc(${X(b)} - ${X(a)})`;
  const [pa, pb] = mw.op === 'gt' || mw.op === 'gte' ? [th[0], hi] : mw.op === 'lt' || mw.op === 'lte' ? [lo, th[0]] : [th[0], th[1]];
  const tone = result === 'meets' ? 'var(--ok)' : result === 'does_not_meet' ? 'var(--bad)' : 'var(--text-dim)';
  return (
    <div className="mt-3" aria-hidden="true">
      <div className="relative h-7">
        <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
        <span className="absolute top-[7px] h-[13px] bg-ok-bg" style={{ left: X(pa), width: W(pa, pb), boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--ok) 35%, transparent)' }} />
        {th.map((v, i) => <span key={i} className="absolute top-[3px] h-[21px] w-px bg-ink-3" style={{ left: X(v) }} />)}
        {value !== null && (
          <>
            <span className="absolute top-[10px] h-[7px]" style={{ left: X(value - u), width: W(value - u, value + u), background: 'var(--accent-soft)', boxShadow: 'inset 1px 0 0 var(--accent-1), inset -1px 0 0 var(--accent-1)' }} />
            <span className="absolute top-[6px] h-[15px] w-[15px] -translate-x-1/2 rotate-45 border-2 border-[var(--bg-raised)]" style={{ left: X(value), background: tone }} />
          </>
        )}
      </div>
      <div className="relative h-4 font-mono text-[10.5px] text-ink-3">
        {th.map((v, i) => <span key={i} className="absolute -translate-x-1/2 tabular-nums" style={{ left: X(v) }}>{v}</span>)}
      </div>
    </div>
  );
}

function FindingCard({ f, coach, rejected, onSeek }: { f: Finding; coach?: { explanation: string; feedback: string }; rejected?: { reason: string; text?: string }; onSeek: (t: number | null | undefined) => void }) {
  const m = f.metric;
  const rule = f.criterion.rule!;
  const edge = f.result === 'meets' ? 'var(--ok)' : f.result === 'does_not_meet' ? 'var(--bad)' : 'var(--border)';
  return (
    <article className="card px-4 py-3.5" style={{ boxShadow: `inset 3px 0 0 ${edge}` }} data-testid="finding" data-result={f.result} data-criterion={f.criterion.id} data-rep={f.rep}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-mono text-[11.5px] text-accent-ink">R{f.rep}</span>
        <h4 className="text-[15px] font-semibold text-ink">{f.criterion.title}</h4>
        <span className="ml-auto"><Badge r={f.result} /></span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-1">
        {m?.value != null
          ? <span className="font-mono text-[13px] text-ink-2"><b className="text-[17px] font-medium text-ink tabular-nums">{num(m.value)}</b> ± {num(m.uncertainty)} <span className="text-ink-3">{m.unit}</span></span>
          : <span className="font-mono text-[13px] text-ink-3">no measurement</span>}
        {m?.time != null && <button onClick={() => onSeek(m.time)} className="font-mono text-[12px] text-accent-ink hover:underline">▶ {m.time.toFixed(2)} s · frame {m.frame}</button>}
        <span className="font-mono text-[11.5px] text-ink-3">standard: {f.thresholdText}</span>
      </div>
      <MarginGauge rule={rule} value={m?.value ?? null} u={m?.uncertainty ?? 0} result={f.result} />
      <div className="mt-2 space-y-1 text-[14px] leading-relaxed">
        <p className="text-ink-2">{coach?.explanation ?? f.explanation}</p>
        <p className="font-medium text-ink">{coach?.feedback ?? f.feedback}</p>
        <p className="font-mono text-[11px] text-ink-3">{coach ? 'Wording by the AI coach' : rejected ? `AI text hidden (${rejected.reason}); wording from the standard` : 'Wording from the standard (skill file)'}</p>
        {rejected?.text && <details className="text-[12px] text-ink-3"><summary className="cursor-pointer font-mono text-[11px]"><span className="chev">›</span> Show the hidden AI text</summary><p className="mt-1 italic">{rejected.text}</p></details>}
      </div>
      {m?.inputs && m.inputs.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {m.inputs.map((i) => (
            <span key={i.name} className={`badge ${i.source === 'observed' ? 'badge-cannot_assess' : i.source === 'estimated' ? 'bg-warn-bg text-warn' : 'bg-accent-soft text-accent-ink'}`}>{i.name} · {i.source}</span>
          ))}
        </div>
      )}
      {f.uncertaintyNotes.length > 0 && <p className="mt-2 text-[12.5px] text-warn">Note: {f.uncertaintyNotes.join(' ')}</p>}
      <details className="mt-2 text-[12.5px] text-ink-2">
        <summary className="cursor-pointer font-mono text-[11.5px] text-ink-3 hover:text-ink"><span className="chev">›</span> Source in the document · ref p.{[...new Set(f.criterion.sources.map((s) => s.page))].join(', ')}</summary>
        <ul className="mt-1.5 space-y-1 border-l border-line pl-3">{f.criterion.sources.map((s, i) => <li key={i}>“{s.quote}” <span className="font-mono text-[11px] text-ink-3">p.{s.page}</span></li>)}</ul>
        <p className="mt-1.5 text-ink-3">{rule.threshold_note}</p>
      </details>
    </article>
  );
}
