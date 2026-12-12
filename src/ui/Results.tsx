import { useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisResult } from '../analysis/types';
import type { Assessment, Finding, Result } from '../skill/skill';
import type { CoachOutput } from '../coach/coach';
import { drawOverlay, frameAt, type OverlayToggles } from './overlay';

export type CoachState =
  | { status: 'off'; reason: string }
  | { status: 'running' }
  | { status: 'done'; output: CoachOutput }
  | { status: 'error'; message: string };

const PRIORITY = ['depth', 'bar_over_midfoot', 'back_angle', 'hip_drive', 'bar_path_vertical', 'knee_position', 'heels_down'];

export const RESULT_STYLE: Record<Result, { label: string; cls: string; dot: string }> = {
  meets: { label: 'Meets standard', cls: 'bg-emerald-100 text-emerald-800 ring-emerald-200', dot: 'bg-emerald-500' },
  does_not_meet: { label: 'Does not meet', cls: 'bg-rose-100 text-rose-800 ring-rose-200', dot: 'bg-rose-500' },
  cannot_assess: { label: 'Cannot assess', cls: 'bg-stone-200 text-stone-700 ring-stone-300', dot: 'bg-stone-400' },
};

function Badge({ r }: { r: Result }) {
  const s = RESULT_STYLE[r];
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${s.cls}`}><span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />{s.label}</span>;
}

export function Results(props: {
  videoUrl: string;
  result: AnalysisResult;
  assessment: Assessment;
  coach: CoachState;
  onReset: () => void;
}) {
  const { videoUrl, result, assessment, coach } = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [toggles, setToggles] = useState<OverlayToggles>({ skeleton: true, bar: true, guides: true });
  const [openRep, setOpenRep] = useState<number | 'all'>('all');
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
      drawOverlay(ctx, result, assessment, frameAt(result, v.currentTime), toggles);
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
    if (coachOut?.topPriority) return coachOut.topPriority;
    const failing = new Set(assessment.findings.filter((f) => f.result === 'does_not_meet').map((f) => f.criterion.id));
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

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      {/* ── Player ── */}
      <section className="space-y-3">
        <div className="mx-auto overflow-hidden rounded-2xl bg-black shadow-lg" style={{ aspectRatio: `${W} / ${H}`, maxHeight: '74vh', maxWidth: `calc(74vh * ${W / H})` }}>
          <div className="relative h-full w-full">
            <video ref={videoRef} src={videoUrl} className="absolute inset-0 h-full w-full" controls playsInline muted data-testid="player" />
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          </div>
        </div>
        <RepTimeline result={result} assessment={assessment} duration={duration} onSeek={seek} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-white p-3 text-xs text-stone-600 ring-1 ring-stone-200">
          {(['skeleton', 'bar', 'guides'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5 font-medium">
              <input type="checkbox" checked={toggles[k]} onChange={(e) => setToggles({ ...toggles, [k]: e.target.checked })} />
              {k === 'skeleton' ? 'Body points' : k === 'bar' ? 'Bar path' : 'Midfoot & depth guides'}
            </label>
          ))}
          <span className="ml-auto" />
          <Legend />
        </div>
      </section>

      {/* ── Feedback ── */}
      <section className="space-y-5">
        <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-stone-200" data-testid="summary">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-stone-900">Your squat, checked against the standard</h2>
              <p className="text-sm text-stone-500">{result.reps.length} rep{result.reps.length === 1 ? '' : 's'} found · {result.video.name}</p>
            </div>
            <button onClick={props.onReset} className="shrink-0 rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-stone-700">New video</button>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            {(['meets', 'does_not_meet', 'cannot_assess'] as Result[]).map((r) => (
              <div key={r} className={`rounded-xl px-2 py-3 ring-1 ${RESULT_STYLE[r].cls}`}>
                <div className="text-2xl font-bold">{counts[r]}</div>
                <div className="text-xs font-semibold">{RESULT_STYLE[r].label}</div>
              </div>
            ))}
          </div>
          {topTitle && <p className="mt-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-900"><span className="font-semibold">Fix first:</span> {topTitle}</p>}
          <CoachSummary coach={coach} />
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-stone-900">Findings</h3>
            <div className="ml-auto flex gap-1 text-xs">
              {(['all', ...result.reps.map((r) => r.index)] as const).map((k) => (
                <button key={k} onClick={() => setOpenRep(k)} className={`rounded-full px-2.5 py-1 font-semibold ${openRep === k ? 'bg-stone-900 text-white' : 'bg-white text-stone-600 ring-1 ring-stone-200'}`}>{k === 'all' ? 'All reps' : `Rep ${k}`}</button>
              ))}
            </div>
          </div>
          {assessment.findings.filter((f) => openRep === 'all' || f.rep === openRep).map((f) => (
            <FindingCard key={f.id} f={f} coach={coachOut?.perFinding[f.id]} rejected={coachOut?.rejected.find((r) => r.id === f.id)} onSeek={seek} />
          ))}
        </div>

        <details className="rounded-2xl bg-white p-5 ring-1 ring-stone-200" open>
          <summary className="cursor-pointer font-bold text-stone-900">Couldn't check from a side view ({assessment.notAssessable.length})</summary>
          <p className="mt-1 text-sm text-stone-500">The standard also covers these, but a side-view video cannot show them. Ask a coach or film from the front to check them.</p>
          <ul className="mt-3 space-y-2">
            {assessment.notAssessable.map((c) => (
              <li key={c.id} className="text-sm"><span className="font-semibold text-stone-800">{c.title}</span> <span className="text-stone-400">· ref p.{c.sources.map((s) => s.page).join(', ')}</span><div className="text-stone-600">{c.reason}</div></li>
            ))}
          </ul>
        </details>

        <details className="rounded-2xl bg-white p-5 ring-1 ring-stone-200">
          <summary className="cursor-pointer font-bold text-stone-900">Data quality & how this was measured</summary>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-stone-500">Body found in</dt><dd>{Math.round(result.quality.poseCoverage * 100)}% of frames</dd>
            <dt className="text-stone-500">Barbell plate tracked in</dt><dd>{Math.round(result.quality.barCoverage * 100)}% of frames</dd>
            <dt className="text-stone-500">Side facing camera</dt><dd>{result.quality.side ?? 'unknown'}</dd>
            <dt className="text-stone-500">Side-view check</dt><dd>{result.quality.sideViewRatio?.toFixed(2) ?? 'n/a'} (hip overlap; lower is more side-on)</dd>
            <dt className="text-stone-500">Camera level</dt><dd>{result.quality.floorTiltDeg != null ? `${result.quality.floorTiltDeg.toFixed(1)}° (floor line under the feet while standing)` : 'n/a'}</dd>
            <dt className="text-stone-500">Frames analysed</dt><dd>{result.frames.length} at {result.quality.analysisFps} fps</dd>
            <dt className="text-stone-500">Processing</dt><dd>{(result.timings.pose_and_bar_s ?? 0).toFixed(1)} s on this device ({result.quality.delegate})</dd>
          </dl>
          {result.quality.warnings.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-amber-800">{result.quality.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          <p className="mt-3 text-xs text-stone-500">Body points come from Google's MediaPipe pose model; the bar is the centre of the nearest weight plate, found as a circle. Results are decided by fixed rules from the skill file, never by the AI. Each measurement has an uncertainty band from landmark jitter; values inside that band of a threshold are reported as "cannot assess".</p>
        </details>

        <div className="flex gap-2">
          <button onClick={download} className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50" data-testid="download">Download report (JSON)</button>
        </div>
      </section>
    </div>
  );
}

function Legend() {
  const item = (el: React.ReactNode, t: string) => <span className="flex items-center gap-1">{el}{t}</span>;
  return (
    <span className="flex flex-wrap gap-3">
      {item(<span className="h-2.5 w-2.5 rounded-full bg-cyan-400" />, 'seen clearly')}
      {item(<span className="h-2.5 w-2.5 rounded-full border-2 border-amber-400" />, 'estimated')}
      {item(<span className="h-2.5 w-2.5 rotate-45 bg-fuchsia-400" />, 'midfoot (calculated)')}
      {item(<span className="h-0.5 w-4 bg-green-400" />, 'bar path (dashed = filled gap)')}
    </span>
  );
}

function RepTimeline({ result, assessment, duration, onSeek }: { result: AnalysisResult; assessment: Assessment; duration: number; onSeek: (t: number) => void }) {
  const pct = (i: number) => `${(result.frames[i].t / duration) * 100}%`;
  return (
    <div className="relative h-9 rounded-lg bg-stone-200" data-testid="timeline">
      {result.reps.map((r) => {
        const fs = assessment.findings.filter((f) => f.rep === r.index);
        const worst: Result = fs.some((f) => f.result === 'does_not_meet') ? 'does_not_meet' : fs.every((f) => f.result === 'meets') ? 'meets' : 'cannot_assess';
        return (
          <button key={r.index} title={`Rep ${r.index}: jump to the bottom`} onClick={() => onSeek(result.frames[r.bottom].t)}
            className="absolute top-1 bottom-1 rounded-md bg-white/70 text-[11px] font-bold text-stone-700 ring-1 ring-stone-300 hover:bg-white"
            style={{ left: pct(r.start), width: `calc(${pct(r.end)} - ${pct(r.start)})` }}>
            <span className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white ${RESULT_STYLE[worst].dot}`} style={{ left: `${((r.bottom - r.start) / Math.max(1, r.end - r.start)) * 100}%` }} />
            <span className="relative">Rep {r.index}</span>
          </button>
        );
      })}
    </div>
  );
}

function CoachSummary({ coach }: { coach: CoachState }) {
  if (coach.status === 'running') return <p className="mt-3 flex items-center gap-2 text-sm text-stone-500"><span className="h-3 w-3 animate-spin rounded-full border-2 border-stone-300 border-t-stone-700" />AI coach is writing your feedback (about a minute on a laptop)…</p>;
  if (coach.status === 'off') return <p className="mt-3 text-xs text-stone-500">AI coach not connected ({coach.reason}). Feedback below uses the standard's own wording.</p>;
  if (coach.status === 'error') return <p className="mt-3 text-xs text-amber-700">AI coach failed ({coach.message}). Feedback below uses the standard's own wording.</p>;
  const o = coach.output;
  return (
    <div className="mt-3 rounded-lg bg-sky-50 p-3 text-sm text-sky-950">
      {o.summary ? <p>{o.summary}</p> : <p className="text-sky-800">The coach's summary failed a check and was hidden.</p>}
      <p className="mt-1 text-xs text-sky-700">Written by {o.model} running on your computer in {o.seconds.toFixed(0)} s, using only the skill's quotes. {o.rejected.length > 0 && `${o.rejected.length} item(s) failed a check and fell back to the standard's wording.`}</p>
    </div>
  );
}

function FindingCard({ f, coach, rejected, onSeek }: { f: Finding; coach?: { explanation: string; feedback: string }; rejected?: { reason: string; text?: string }; onSeek: (t: number | null | undefined) => void }) {
  const m = f.metric;
  const rule = f.criterion.rule!;
  return (
    <article className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-stone-200" data-testid="finding" data-result={f.result} data-criterion={f.criterion.id} data-rep={f.rep}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-stone-100 px-2 py-0.5 text-xs font-bold text-stone-600">Rep {f.rep}</span>
        <h4 className="font-semibold text-stone-900">{f.criterion.title}</h4>
        <span className="ml-auto"><Badge r={f.result} /></span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {m?.time != null && <button onClick={() => onSeek(m.time)} className="font-semibold text-sky-700 hover:underline">▶ {m.time.toFixed(2)} s (frame {m.frame})</button>}
        {m?.value != null && <span className="text-stone-700">Measured <b>{m.value.toFixed(2)}</b> ± {m.uncertainty.toFixed(2)} {m.unit}</span>}
      </div>
      <p className="mt-1 text-xs text-stone-500">Standard: {f.thresholdText}</p>
      <div className="mt-2 space-y-1 text-sm text-stone-800">
        <p>{coach?.explanation ?? f.explanation}</p>
        <p className="font-medium">{coach?.feedback ?? f.feedback}</p>
        <p className="text-[11px] text-stone-400">{coach ? 'Wording by the AI coach' : rejected ? `AI text hidden (${rejected.reason}); wording from the standard` : 'Wording from the standard (skill file)'}</p>
        {rejected?.text && <details className="text-[11px] text-stone-400"><summary className="cursor-pointer">Show the hidden AI text</summary><p className="mt-1 italic">{rejected.text}</p></details>}
      </div>
      {m?.inputs && m.inputs.length > 0 && <p className="mt-2 text-xs text-stone-500">Points used: {m.inputs.map((i) => `${i.name} (${i.source})`).join(', ')}</p>}
      {f.uncertaintyNotes.length > 0 && <p className="mt-1 text-xs text-amber-700">Note: {f.uncertaintyNotes.join(' ')}</p>}
      <details className="mt-2 text-xs text-stone-600">
        <summary className="cursor-pointer font-semibold">Source in the document · ref p.{[...new Set(f.criterion.sources.map((s) => s.page))].join(', ')}</summary>
        <ul className="mt-1 space-y-1">{f.criterion.sources.map((s, i) => <li key={i}>“{s.quote}” <span className="text-stone-400">(ref p.{s.page})</span></li>)}</ul>
        <p className="mt-1 text-stone-500">{rule.threshold_note}</p>
      </details>
    </article>
  );
}
