import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzeVideo, LIMITS, UserFacingError, type Stage } from './analysis/pipeline';
import type { AnalysisResult } from './analysis/types';
import { assess, DEFAULT_SKILL_YAML, parseSkill, type Assessment, type Skill } from './skill/skill';
import { checkCoach, DEFAULT_COACH_URL, runCoach } from './coach/coach';
import { Results, type CoachState } from './ui/Results';
import { SkillPage } from './ui/SkillPage';

type View =
  | { kind: 'idle' }
  | { kind: 'processing'; stage: Stage | 'assess'; fraction: number; fileName: string }
  | { kind: 'error'; message: string }
  | { kind: 'done' };

const STEPS: { key: Stage | 'assess'; label: string }[] = [
  { key: 'load', label: 'Reading your video' },
  { key: 'model', label: 'Loading the body-tracking model (first time only, ~45 MB)' },
  { key: 'pose', label: 'Tracking your body and the barbell, frame by frame' },
  { key: 'analyse', label: 'Finding reps and measuring' },
  { key: 'assess', label: 'Checking each rep against the standard' },
];

export default function App() {
  const [tab, setTab] = useState<'analyse' | 'skill' | 'about'>('analyse');
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [skillYaml, setSkillYaml] = useState(DEFAULT_SKILL_YAML);
  const [skill, setSkill] = useState<Skill>(() => parseSkill(DEFAULT_SKILL_YAML));
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [coach, setCoach] = useState<CoachState>({ status: 'off', reason: 'not checked yet' });
  const [coachUrl, setCoachUrl] = useState(() => localStorage.getItem('coachUrl') ?? DEFAULT_COACH_URL);
  const [coachEnabled, setCoachEnabled] = useState(() => localStorage.getItem('coachEnabled') !== 'false');
  const [coachStatus, setCoachStatus] = useState<{ ok: boolean; model?: string } | null>(null);
  const runId = useRef(0);

  useEffect(() => {
    localStorage.setItem('coachUrl', coachUrl);
    localStorage.setItem('coachEnabled', String(coachEnabled));
    if (!coachEnabled) { setCoachStatus(null); return; }
    checkCoach(coachUrl).then(setCoachStatus);
  }, [coachUrl, coachEnabled]);

  // Expose state for automated end-to-end checks (Playwright) and debugging.
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__squat = { view, result, assessment, coach, skill };
  }, [view, result, assessment, coach, skill]);

  const startCoach = useCallback(async (a: Assessment, s: Skill, id: number) => {
    if (!coachEnabled) { setCoach({ status: 'off', reason: 'turned off in settings' }); return; }
    const st = await checkCoach(coachUrl);
    if (!st.ok) { setCoach({ status: 'off', reason: `no local model at ${coachUrl}` }); return; }
    setCoach({ status: 'running' });
    try {
      const out = await runCoach(coachUrl, a, s);
      if (runId.current === id) setCoach({ status: 'done', output: out });
    } catch (e) {
      if (runId.current === id) setCoach({ status: 'error', message: String((e as Error).message) });
    }
  }, [coachEnabled, coachUrl]);

  const onFile = async (file: File) => {
    const id = ++runId.current;
    setResult(null); setAssessment(null);
    setView({ kind: 'processing', stage: 'load', fraction: 0, fileName: file.name });
    try {
      const r = await analyzeVideo(file, skill, (stage, fraction = 0) => setView({ kind: 'processing', stage, fraction, fileName: file.name }));
      if (r.quality.fatal) throw new UserFacingError(r.quality.fatal);
      setView({ kind: 'processing', stage: 'assess', fraction: 0.5, fileName: file.name });
      const a = assess(r, skill);
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      setVideoUrl(URL.createObjectURL(file));
      setResult(r); setAssessment(a);
      setView({ kind: 'done' });
      startCoach(a, skill, id);
    } catch (e) {
      setView({ kind: 'error', message: e instanceof UserFacingError ? e.message : `Something went wrong while analysing: ${String((e as Error).message ?? e)}` });
    }
  };

  const applySkill = (yaml: string): string | null => {
    try {
      const s = parseSkill(yaml);
      setSkill(s); setSkillYaml(yaml);
      if (result) {
        const a = assess(result, s);
        setAssessment(a);
        startCoach(a, s, ++runId.current);
      }
      return null;
    } catch (e) {
      return String((e as Error).message);
    }
  };

  return (
    <div className="min-h-screen text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-4 py-3">
          <div>
            <h1 className="text-xl font-black tracking-tight">Squat Check</h1>
            <p className="text-xs text-stone-500">Side-view barbell squat feedback, grounded in <i>The Squat</i> standard</p>
          </div>
          <nav className="ml-auto flex gap-1 text-sm font-semibold">
            {(['analyse', 'skill', 'about'] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={`rounded-lg px-3 py-1.5 ${tab === t ? 'bg-stone-900 text-white' : 'text-stone-600 hover:bg-stone-100'}`}>
                {t === 'analyse' ? 'Analyse' : t === 'skill' ? 'The standard' : 'How it works'}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6">
        {tab === 'skill' && <SkillPage skill={skill} yaml={skillYaml} onApply={applySkill} canReassess={!!result} />}
        {tab === 'about' && <About />}
        {tab === 'analyse' && (
          <>
            {view.kind === 'done' && result && assessment && videoUrl ? (
              <Results videoUrl={videoUrl} result={result} assessment={assessment} coach={coach} onReset={() => setView({ kind: 'idle' })} />
            ) : view.kind === 'processing' ? (
              <Processing view={view} />
            ) : (
              <Upload onFile={onFile} error={view.kind === 'error' ? view.message : null}
                coach={{ url: coachUrl, setUrl: setCoachUrl, enabled: coachEnabled, setEnabled: setCoachEnabled, status: coachStatus }} />
            )}
          </>
        )}
      </main>
      <footer className="mx-auto max-w-7xl px-4 pb-8 text-xs text-stone-400">
        Your video is analysed in this browser and never uploaded. Not medical advice. Results are only as good as the video; see "How it works" for limitations.
      </footer>
    </div>
  );
}

function Upload(props: {
  onFile: (f: File) => void;
  error: string | null;
  coach: { url: string; setUrl: (s: string) => void; enabled: boolean; setEnabled: (b: boolean) => void; status: { ok: boolean; model?: string } | null };
}) {
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { coach } = props;
  return (
    <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
      <div className="space-y-4">
        {props.error && <div className="rounded-xl bg-rose-50 p-4 text-sm text-rose-900 ring-1 ring-rose-200" data-testid="error"><b>We couldn't analyse that video.</b> {props.error}</div>}
        <label
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) props.onFile(f); }}
          className={`flex h-72 cursor-pointer flex-col items-center justify-center rounded-3xl border-2 border-dashed text-center transition ${drag ? 'border-sky-500 bg-sky-50' : 'border-stone-300 bg-white hover:border-stone-400'}`}>
          <span className="text-4xl">🏋️</span>
          <span className="mt-3 text-lg font-bold">Drop a side-view squat video</span>
          <span className="text-sm text-stone-500">or click to choose a file · MP4, MOV or WebM · up to {LIMITS.maxSeconds} s and 200 MB</span>
          <input ref={input} type="file" accept="video/*,.mp4,.mov,.webm,.m4v" className="hidden" data-testid="file-input"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onFile(f); e.target.value = ''; }} />
        </label>
        <p className="text-xs text-stone-500">🔒 Your video stays on this device: all analysis runs in your browser, nothing is uploaded.</p>
      </div>
      <div className="space-y-4">
        <div className="rounded-2xl bg-white p-5 ring-1 ring-stone-200">
          <h2 className="font-bold">For a reliable result</h2>
          <ul className="mt-3 space-y-2 text-sm text-stone-700">
            <li>📐 <b>Film from the side</b>: camera square to you (90°), at about hip height.</li>
            <li>🧍 <b>Whole body in frame</b> the entire time, including your feet and the weight plates.</li>
            <li>📱 <b>Keep the camera still and level</b>: use a tripod or prop it up. Record at 720p or higher.</li>
            <li>👤 <b>One lifter in frame</b>, good light, clothing that shows your hips and knees.</li>
            <li>⏱️ <b>Up to {LIMITS.maxSeconds} seconds</b>: trim to the set you want checked. Multiple reps are fine.</li>
          </ul>
          <p className="mt-3 text-xs text-stone-500">From a side view the app checks depth, bar over midfoot, bar path, back angle, knee position and hip drive. Stance width, knees-out, eye gaze and grip need a front view, and heel contact can't be read reliably from the pose points; these are listed as "couldn't check".</p>
        </div>
        <div className="rounded-2xl bg-white p-5 text-sm ring-1 ring-stone-200" data-testid="coach-settings">
          <div className="flex items-center gap-2">
            <h3 className="font-bold">AI coach (optional)</h3>
            <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${!coach.enabled ? 'bg-stone-100 text-stone-500' : coach.status?.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
              {!coach.enabled ? 'off' : coach.status === null ? 'checking…' : coach.status.ok ? `connected · ${coach.status.model}` : 'not found'}
            </span>
          </div>
          <p className="mt-1 text-xs text-stone-500">Writes friendlier feedback with a local model (e.g. Qwen3.5-9B in llama.cpp) running on your own computer. Without it, you get the same results with wording taken from the standard.</p>
          <div className="mt-2 flex items-center gap-2">
            <input type="checkbox" checked={coach.enabled} onChange={(e) => coach.setEnabled(e.target.checked)} />
            <input value={coach.url} onChange={(e) => coach.setUrl(e.target.value)} className="flex-1 rounded-md border border-stone-300 px-2 py-1 font-mono text-xs" />
          </div>
          {coach.enabled && coach.status && !coach.status.ok && (
            <p className="mt-2 text-xs text-stone-600" data-testid="coach-help">
              To turn it on, start a model server on this computer, e.g.{' '}
              <code className="rounded bg-stone-100 px-1">llama-server -m Qwen3.5-9B-Q4_K_M.gguf --port 8080 --reasoning off</code>.
              If this page is opened from the web, your browser may ask to allow access to devices on your local network; allow it.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Processing({ view }: { view: Extract<View, { kind: 'processing' }> }) {
  const idx = STEPS.findIndex((s) => s.key === view.stage);
  return (
    <div className="mx-auto max-w-xl rounded-3xl bg-white p-6 shadow-sm ring-1 ring-stone-200" data-testid="processing">
      <h2 className="text-lg font-bold">Analysing {view.fileName}</h2>
      <p className="text-sm text-stone-500">This runs on your device and usually takes under a minute. Keep this tab open.</p>
      <ol className="mt-5 space-y-3">
        {STEPS.map((s, i) => {
          const state = i < idx ? 'done' : i === idx ? 'active' : 'todo';
          return (
            <li key={s.key} className="flex items-center gap-3 text-sm">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${state === 'done' ? 'bg-emerald-500 text-white' : state === 'active' ? 'bg-sky-500 text-white' : 'bg-stone-200 text-stone-500'}`}>{state === 'done' ? '✓' : i + 1}</span>
              <span className={state === 'todo' ? 'text-stone-400' : 'text-stone-800'}>{s.label}</span>
              {state === 'active' && s.key === 'pose' && <span className="ml-auto font-mono text-xs text-stone-500">{Math.round(view.fraction * 100)}%</span>}
            </li>
          );
        })}
      </ol>
      {view.stage === 'pose' && <div className="mt-4 h-2 overflow-hidden rounded-full bg-stone-100"><div className="h-full bg-sky-500 transition-all" style={{ width: `${view.fraction * 100}%` }} /></div>}
    </div>
  );
}

function About() {
  return (
    <div className="prose prose-sm max-w-3xl space-y-4 rounded-2xl bg-white p-6 text-sm text-stone-700 ring-1 ring-stone-200">
      <h2 className="text-lg font-bold text-stone-900">How it works</h2>
      <ol className="list-decimal space-y-1 pl-5">
        <li><b>Body tracking.</b> Each frame (30 per second) goes through Google's MediaPipe pose model in your browser. Points the model is unsure about are drawn hollow and are never used for a pass/fail decision.</li>
        <li><b>Bar tracking.</b> From the side, the bar points at the camera, so the centre of the nearest plate is the bar position. The app finds the plate as a circle near your shoulders and follows it. Short gaps (≤ 6 frames) are filled and drawn dashed.</li>
        <li><b>Reps.</b> A rep is a clear drop and rise of the hips; its bottom is the lowest hip position.</li>
        <li><b>Measurements.</b> Depth, bar-to-midfoot distance, bar drift, back angle, knee-vs-toe and torso rise early in the ascent. Each comes with an uncertainty band estimated from how much the points jitter.</li>
        <li><b>The standard.</b> Rules live in a separate skill file (<code>skill/criteria.yaml</code>) extracted from <i>The Squat</i>, each citing its page. A script checks every quote against the PDF.</li>
        <li><b>Decision.</b> Code applies the rules: <i>meets</i>, <i>does not meet</i>, or <i>cannot assess</i> when points were estimated or the value is within the uncertainty band.</li>
        <li><b>AI coach (optional).</b> A local Qwen model rewrites the explanation using only the skill's quotes. It cannot change results; any text with numbers not in the measurements, unknown ids or contradictions is discarded.</li>
      </ol>
      <h3 className="font-bold text-stone-900">Known limitations</h3>
      <ul className="list-disc space-y-1 pl-5">
        <li>The pose model finds joint centres, not the hip crease or top of the kneecap; the kneecap top is estimated (15% of thigh length above the knee centre). Depth therefore carries a ±8% (of thigh length) minimum uncertainty.</li>
        <li>The pose model's heel point slides up the ankle as the shin tilts, so heel contact is not judged.</li>
        <li>GPU and CPU processing can place points slightly differently (on the sample: about 14% of thigh length in depth). Borderline results are reported as "cannot assess".</li>
        <li>Horizontal measurements assume the camera is square to the lifter and level; an angled camera or a plate much closer to the lens than the feet adds error. If the floor line under the feet is more than 6° off level, position and angle checks are not judged.</li>
        <li>Points that jump away from their neighbours for a frame or two (glitches) are treated as estimated, and each rep's uncertainty includes the jitter seen during that rep.</li>
        <li>The pose model does not always give the same answer for a picture and its mirror image. At each bottom the app checks both, and the difference is added to the uncertainty, so some checks will say "cannot assess" even on a good video.</li>
        <li>Plates that are hidden, unusually coloured or blend into the background may not be tracked; bar checks then report "cannot assess".</li>
        <li>Load is unknown: the document allows the bar slightly forward of the midfoot at light weights.</li>
        <li>No part of the analysis is mocked. Manual step: the AI coach needs a local model server started by the user.</li>
      </ul>
    </div>
  );
}
