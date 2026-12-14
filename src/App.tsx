import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { analyzeVideo, LIMITS, UserFacingError, type Stage } from './analysis/pipeline';
import type { AnalysisResult } from './analysis/types';
import { assess, DEFAULT_SKILL_YAML, parseSkill, type Assessment, type Skill } from './skill/skill';
import { checkCoach, DEFAULT_COACH_URL, DEFAULT_HOSTED_COACH_URL, runCoach, type CoachWhere } from './coach/coach';
import { Results, type CoachState } from './ui/Results';
import { SkillPage } from './ui/SkillPage';
import { LiveCamera } from './ui/Live';
import { Hero } from './ui/Hero';
import { LinkForm } from './ui/LinkForm';
import { checkHelper, DEFAULT_HELPER_URL, fetchLinkedVideo, LinkError, normaliseRange, parseLink, parseTimeField, type HelperStatus, type LinkProgress } from './analysis/links';
import { SecHead, TopBar, type Tab } from './ui/chrome';

type Origin = 'upload' | 'live' | 'link';
type View =
  | { kind: 'idle' }
  | { kind: 'processing'; stage: Stage | 'assess' | 'download'; fraction: number; fileName: string; origin: Origin; detail?: string }
  | { kind: 'error'; message: string; title?: string }
  | { kind: 'done' };

const DOWNLOAD_STEP: { key: 'download'; label: string } = { key: 'download', label: 'Getting the video from the link' };
const STEPS: { key: Stage | 'assess' | 'download'; label: string }[] = [
  { key: 'load', label: 'Reading your video' },
  { key: 'model', label: 'Loading the body-tracking model (first time only, ~45 MB)' },
  { key: 'pose', label: 'Tracking your body and the barbell, frame by frame' },
  { key: 'analyse', label: 'Finding reps, measuring, mirror check' },
  { key: 'assess', label: 'Checking each rep against the standard' },
];

const pad = 'mx-auto max-w-[1440px] px-[clamp(20px,4vw,56px)]';

export default function App() {
  const [tab, setTab] = useState<Tab>('analyse');
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [skillYaml, setSkillYaml] = useState(DEFAULT_SKILL_YAML);
  const [skill, setSkill] = useState<Skill>(() => parseSkill(DEFAULT_SKILL_YAML));
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [source, setSource] = useState<{ file: File; origin: Origin } | null>(null);
  const [helperUrl, setHelperUrl] = useState(() => localStorage.getItem('linkHelperUrl') ?? DEFAULT_HELPER_URL);
  const [helperStatus, setHelperStatus] = useState<HelperStatus | null>(null);
  const [coach, setCoach] = useState<CoachState>({ status: 'off', reason: 'not checked yet' });
  const [coachUrl, setCoachUrl] = useState(() => localStorage.getItem('coachUrl') ?? DEFAULT_COACH_URL);
  const [coachEnabled, setCoachEnabled] = useState(() => localStorage.getItem('coachEnabled') !== 'false');
  const [coachStatus, setCoachStatus] = useState<{ ok: boolean; model?: string } | null>(null);
  // Hosted backup: used only when the local model isn't reachable or fails.
  const [hostedUrl, setHostedUrl] = useState(() => localStorage.getItem('hostedCoachUrl') ?? DEFAULT_HOSTED_COACH_URL);
  const [hostedEnabled, setHostedEnabled] = useState(() => localStorage.getItem('hostedCoachEnabled') !== 'false');
  const [hostedStatus, setHostedStatus] = useState<{ ok: boolean; model?: string } | null>(null);
  const [drag, setDrag] = useState(false);
  const runId = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    localStorage.setItem('coachUrl', coachUrl);
    localStorage.setItem('coachEnabled', String(coachEnabled));
    if (!coachEnabled) { setCoachStatus(null); return; }
    checkCoach(coachUrl).then(setCoachStatus);
  }, [coachUrl, coachEnabled]);

  useEffect(() => {
    localStorage.setItem('hostedCoachUrl', hostedUrl);
    localStorage.setItem('hostedCoachEnabled', String(hostedEnabled));
    if (!coachEnabled || !hostedEnabled || !hostedUrl.trim()) { setHostedStatus(null); return; }
    let alive = true;
    const t = setTimeout(() => checkCoach(hostedUrl, 8000).then((st) => { if (alive) setHostedStatus(st); }), 400);
    return () => { alive = false; clearTimeout(t); };
  }, [hostedUrl, hostedEnabled, coachEnabled]);

  // The link helper is optional: check it on load, when its address changes and when the window regains focus.
  useEffect(() => {
    localStorage.setItem('linkHelperUrl', helperUrl);
    let alive = true;
    const check = () => checkHelper(helperUrl).then((st) => { if (alive) setHelperStatus(st); });
    check();
    window.addEventListener('focus', check);
    return () => { alive = false; window.removeEventListener('focus', check); };
  }, [helperUrl]);

  // Expose state for automated end-to-end checks (Playwright) and debugging.
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__squat = { view, result, assessment, coach, skill };
  }, [view, result, assessment, coach, skill]);

  const startCoach = useCallback(async (a: Assessment, s: Skill, id: number) => {
    if (!coachEnabled) { setCoach({ status: 'off', reason: 'turned off in settings' }); return; }
    // Local model first; the hosted backup only when the local one isn't running or fails.
    const tries: { url: string; where: CoachWhere; timeout: number }[] = [{ url: coachUrl, where: 'local', timeout: 2500 }];
    if (hostedEnabled && hostedUrl.trim()) tries.push({ url: hostedUrl, where: 'hosted', timeout: 8000 });
    const failed: string[] = [];
    for (const t of tries) {
      const st = await checkCoach(t.url, t.timeout);
      if (runId.current !== id) return;
      if (!st.ok) { failed.push(t.where === 'local' ? `no local model at ${coachUrl}` : 'hosted backup not reachable'); continue; }
      setCoach({ status: 'running', where: t.where });
      try {
        const out = await runCoach(t.url, a, s, t.where);
        if (runId.current === id) setCoach({ status: 'done', output: out });
        return;
      } catch (e) {
        failed.push(`${t.where === 'local' ? 'local model' : 'hosted backup'} failed: ${String((e as Error).message)}`);
      }
    }
    if (runId.current !== id) return;
    const ranAny = failed.some((f) => f.includes('failed:'));
    setCoach(ranAny ? { status: 'error', message: failed.join('; ') } : { status: 'off', reason: failed.join('; ') || 'no coach configured' });
  }, [coachEnabled, coachUrl, hostedEnabled, hostedUrl]);

  const onFile = async (file: File, origin: Origin = 'upload') => {
    const id = ++runId.current;
    setTab('analyse');
    window.scrollTo({ top: 0 });
    setResult(null); setAssessment(null); setSource({ file, origin });
    setView({ kind: 'processing', stage: 'load', fraction: 0, fileName: file.name, origin });
    try {
      const r = await analyzeVideo(file, skill, (stage, fraction = 0) => setView({ kind: 'processing', stage, fraction, fileName: file.name, origin }));
      if (r.quality.fatal) throw new UserFacingError(r.quality.fatal);
      setView({ kind: 'processing', stage: 'assess', fraction: 0.5, fileName: file.name, origin });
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

  // A pasted link: download it (directly or through the link helper), then analyse it like an upload.
  const onLink = async (text: string, fromText: string, toText: string) => {
    let link, range;
    try {
      link = parseLink(text);
      range = normaliseRange({ from: parseTimeField(fromText), to: parseTimeField(toText) });
    } catch (e) {
      setView({ kind: 'error', title: "WE COULDN'T USE THAT LINK", message: (e as Error).message });
      return;
    }
    const id = ++runId.current;
    setTab('analyse');
    window.scrollTo({ top: 0 });
    setResult(null); setAssessment(null);
    const label = `${link.label} link${range.from !== null ? ` · ${fmtClock(range.from)}–${fmtClock(range.to!)}` : ''}`;
    const show = (p: LinkProgress) => {
      if (runId.current !== id) return;
      const detail = p.phase === 'helper'
        ? `${link.kind === 'youtube' ? 'yt-dlp is downloading it' : 'downloading'}${range.from !== null ? ' and trimming' : ''} · ${Math.round(p.seconds)} s`
        : `${(p.received / 1048576).toFixed(1)}${p.total ? ` of ${(p.total / 1048576).toFixed(1)}` : ''} MB`;
      setView({ kind: 'processing', stage: 'download', fraction: p.phase === 'download' && p.total ? p.received / p.total : 0, fileName: label, origin: 'link', detail });
    };
    setView({ kind: 'processing', stage: 'download', fraction: 0, fileName: label, origin: 'link', detail: 'starting' });
    try {
      const file = await fetchLinkedVideo(link, range, helperUrl, show);
      if (runId.current !== id) return;
      await onFile(file, 'link');
    } catch (e) {
      if (runId.current !== id) return;
      setView({ kind: 'error', title: "WE COULDN'T GET THAT VIDEO", message: e instanceof LinkError ? e.message : `Downloading failed: ${String((e as Error).message ?? e)}` });
      checkHelper(helperUrl).then(setHelperStatus);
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

  const saveRecording = () => {
    if (!source) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(source.file);
    a.download = source.file.name;
    a.click();
  };

  const crumb = tab === 'analyse'
    ? view.kind === 'done' ? 'result' : view.kind === 'processing' ? 'analysing' : 'upload or record'
    : tab === 'live' ? 'real-time setup' : tab === 'skill' ? 'criteria.yaml' : 'pipeline & limits';

  return (
    <div className="min-h-screen bg-bg text-ink"
      onDragOver={(e) => { if (tab === 'analyse' && view.kind !== 'processing') { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f && view.kind !== 'processing') onFile(f); }}>
      <TopBar tab={tab} setTab={setTab} crumb={crumb} />
      <input ref={fileInput} type="file" accept="video/*,.mp4,.mov,.webm,.m4v" className="hidden" data-testid="file-input"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} />

      {drag && (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-[color-mix(in_srgb,var(--bg)_80%,transparent)]">
          <div className="border border-dashed border-accent px-12 py-10 text-center">
            <p className="display text-[56px] text-ink">Drop to analyse</p>
            <p className="mono-label mt-2">MP4 · MOV · WebM — up to {LIMITS.maxSeconds} s</p>
          </div>
        </div>
      )}

      <main>
        {tab === 'skill' && <div className={`${pad} py-8`}><SkillPage skill={skill} yaml={skillYaml} onApply={applySkill} canReassess={!!result} /></div>}
        {tab === 'about' && <div className={`${pad} py-8`}><About /></div>}
        {tab === 'live' && <LiveCamera skill={skill} maxSeconds={LIMITS.maxSeconds} onRecorded={(f) => onFile(f, 'live')} />}
        {tab === 'analyse' && (
          view.kind === 'done' && result && assessment && videoUrl ? (
            <Results videoUrl={videoUrl} result={result} assessment={assessment} coach={coach}
              onReset={() => setView({ kind: 'idle' })}
              actions={source?.origin === 'live' ? <>
                <button className="btn btn-sm btn-ghost" onClick={saveRecording} data-testid="save-recording">Save the recording</button>
                <button className="btn btn-sm btn-ghost" onClick={() => setTab('live')}><span className="live-dot" /> Record again</button>
              </> : source?.origin === 'link' ? (
                <button className="btn btn-sm btn-ghost" onClick={saveRecording} data-testid="save-recording">Save the video</button>
              ) : undefined} />
          ) : view.kind === 'processing' ? (
            <Processing view={view} />
          ) : (
            <>
              <Hero skill={skill} maxSeconds={LIMITS.maxSeconds} onUpload={() => fileInput.current?.click()} onLive={() => setTab('live')}
                link={<LinkForm onSubmit={onLink} helper={helperStatus} maxSeconds={LIMITS.maxSeconds} />}
                notice={view.kind === 'error' && (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 bg-bad-bg px-4 py-3 text-[14px] text-bad shadow-[inset_3px_0_0_var(--bad)]" data-testid="error">
                    <b className="font-mono text-[12px]">{view.title ?? "WE COULDN'T ANALYSE THAT VIDEO"}</b><span>{view.message}</span>
                  </div>
                )} />
              <Requirements coach={{ url: coachUrl, setUrl: setCoachUrl, enabled: coachEnabled, setEnabled: setCoachEnabled, status: coachStatus }}
                hosted={{ url: hostedUrl, setUrl: setHostedUrl, enabled: hostedEnabled, setEnabled: setHostedEnabled, status: hostedStatus }}
                helper={{ url: helperUrl, setUrl: setHelperUrl, status: helperStatus }} />
            </>
          )
        )}
      </main>

      {tab !== 'live' && (
        <footer className="border-t border-line">
          <div className={`${pad} flex flex-wrap items-center gap-x-6 gap-y-1 py-4 font-mono text-[11.5px] text-ink-3`}>
            <span>Squat Check</span>
            <span>Your video is analysed in this browser and never uploaded.</span>
            <span>Not medical advice.</span>
            <span className="ml-auto">Results are only as good as the video · see 04 How it works</span>
          </div>
        </footer>
      )}
    </div>
  );
}

function Requirements(props: {
  coach: { url: string; setUrl: (s: string) => void; enabled: boolean; setEnabled: (b: boolean) => void; status: { ok: boolean; model?: string } | null };
  hosted: { url: string; setUrl: (s: string) => void; enabled: boolean; setEnabled: (b: boolean) => void; status: { ok: boolean; model?: string } | null };
  helper: { url: string; setUrl: (s: string) => void; status: HelperStatus | null };
}) {
  const { coach, hosted, helper } = props;
  const hChip = helper.status === null ? ['checking…', 'bg-input text-ink-2'] : helper.status.ok ? [`connected${helper.status.ytDlp ? ` · yt-dlp ${helper.status.ytDlp}` : ' · no yt-dlp'}`, 'bg-ok-bg text-ok'] : ['not running', 'bg-input text-ink-3'];
  const reqs: [string, ReactNode][] = [
    ['Film from the side', 'Camera square to you (90°), at about hip height.'],
    ['Whole body in frame', 'The entire time, including your feet and the weight plates.'],
    ['Still and level', 'A tripod, or prop the phone up; no moving or zooming during the set. Record at 720p or higher, unedited.'],
    ['One lifter', 'Good light, clothing that shows your hips and knees.'],
    [`Up to ${LIMITS.maxSeconds} seconds`, 'Trim to the set you want checked. Multiple reps are fine.'],
  ];
  const chip = !coach.enabled ? ['off', 'bg-input text-ink-3'] : coach.status === null ? ['checking…', 'bg-input text-ink-2'] : coach.status.ok ? [`connected · ${coach.status.model}`, 'bg-ok-bg text-ok'] : ['not found', 'bg-warn-bg text-warn'];
  const hostedChip = !coach.enabled || !hosted.enabled ? ['off', 'bg-input text-ink-3'] : !hosted.url.trim() ? ['no address', 'bg-input text-ink-3'] : hosted.status === null ? ['checking…', 'bg-input text-ink-2'] : hosted.status.ok ? [`ready · ${hosted.status.model}`, 'bg-ok-bg text-ok'] : ['not reachable', 'bg-warn-bg text-warn'];
  return (
    <div className={`${pad} space-y-14 py-[clamp(48px,7vw,96px)]`}>
      <section>
        <SecHead n="01" name="Recording requirements" sheet="for a reliable result" />
        <ol className="mt-6 grid gap-x-6 gap-y-6 sm:grid-cols-2 lg:grid-cols-5">
          {reqs.map(([title, text], i) => (
            <li key={i} className="border-t border-line-soft pt-3">
              <span className="font-mono text-[12px] text-accent-ink">{String(i + 1).padStart(2, '0')}</span>
              <p className="mt-1 text-[15px] font-semibold text-ink">{title}</p>
              <p className="mt-1 text-[13.5px] leading-relaxed text-ink-2">{text}</p>
            </li>
          ))}
        </ol>
        <p className="mt-6 max-w-[90ch] text-[13px] text-ink-3">From a side view the app checks depth, bar over midfoot, bar path, back angle, knee position and hip drive. Stance width, knees-out, eye gaze and grip need a front view, and heel contact can't be read reliably from the pose points; these are listed as "couldn't check".</p>
      </section>

      <section className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <SecHead n="02" name="AI coach" sheet="optional" />
          <p className="mt-5 max-w-[46ch] text-[15px] leading-relaxed text-ink-2">Writes friendlier feedback with a local model (e.g. Qwen3.5-9B in llama.cpp) running on your own computer. If none is running, a hosted backup model is used instead. It can only rephrase; results never depend on it. Without either you get the same results in the standard's own words.</p>
        </div>
        <div className="card p-4 lg:col-span-7 lg:mt-[37px]" data-testid="coach-settings">
          <div className="flex items-center gap-2">
            <h3 className="mono-label">Local model server</h3>
            <span className={`badge ml-auto ${chip[1]}`}>{chip[0]}</span>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <label className="flex items-center gap-2 text-[13px] text-ink-2"><input type="checkbox" checked={coach.enabled} onChange={(e) => coach.setEnabled(e.target.checked)} /> Use</label>
            <input value={coach.url} onChange={(e) => coach.setUrl(e.target.value)} className="field flex-1 font-mono text-[12.5px]" aria-label="Coach server address" />
          </div>
          {coach.enabled && coach.status && !coach.status.ok && (
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2" data-testid="coach-help">
              To turn it on, start a model server on this computer, e.g.{' '}
              <code className="bg-input px-1.5 py-0.5 font-mono text-[12px] text-accent-ink">llama-server -m Qwen3.5-9B-Q4_K_M.gguf --port 8080 --reasoning off</code>.
              If this page is opened from the web, your browser may ask to allow access to devices on your local network; allow it.
            </p>
          )}
          <div className="mt-4 border-t border-line-soft pt-4" data-testid="hosted-coach-settings">
            <div className="flex items-center gap-2">
              <h3 className="mono-label">Hosted backup</h3>
              <span className={`badge ml-auto ${hostedChip[1]}`}>{hostedChip[0]}</span>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <label className="flex items-center gap-2 text-[13px] text-ink-2"><input type="checkbox" checked={hosted.enabled} onChange={(e) => hosted.setEnabled(e.target.checked)} disabled={!coach.enabled} /> Use</label>
              <input value={hosted.url} onChange={(e) => hosted.setUrl(e.target.value)} placeholder="https://…workers.dev" className="field flex-1 font-mono text-[12.5px]" aria-label="Hosted coach address" />
            </div>
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">
              Used only when the local model isn't running. It sends the measurements and the standard's text to a free hosted model (OpenRouter, through this app's own proxy); your video never leaves this page.
            </p>
          </div>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-12" id="video-links">
        <div className="lg:col-span-5">
          <SecHead n="03" name="Video links" sheet="optional helper" />
          <p className="mt-5 max-w-[46ch] text-[15px] leading-relaxed text-ink-2">Paste a link instead of uploading. Dropbox and direct video-file links download straight into this page. YouTube and Google Drive don't let web pages download their videos, so those go through a small helper that runs on your own computer; it also trims a long video to the part you want checked. Nothing passes through anyone else's server.</p>
        </div>
        <div className="card p-4 lg:col-span-7 lg:mt-[37px]" data-testid="helper-settings">
          <div className="flex items-center gap-2">
            <h3 className="mono-label">Link helper</h3>
            <span className={`badge ml-auto ${hChip[1]}`}>{hChip[0]}</span>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <input value={helper.url} onChange={(e) => helper.setUrl(e.target.value)} className="field flex-1 font-mono text-[12.5px]" aria-label="Link helper address" />
          </div>
          <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">
            Start it from the project folder with{' '}
            <code className="bg-input px-1.5 py-0.5 font-mono text-[12px] text-accent-ink">npm run link-helper</code>{' '}
            (Node.js; YouTube also needs <code className="font-mono text-[12px]">yt-dlp</code>, trimming needs <code className="font-mono text-[12px]">ffmpeg</code>). Then come back to this tab.
            If this page is opened from the web, your browser may ask to allow access to devices on your local network; allow it.
            Only analyse videos you have the right to download.
          </p>
        </div>
      </section>
    </div>
  );
}

function Processing({ view }: { view: Extract<View, { kind: 'processing' }> }) {
  const steps = view.origin === 'link' ? [DOWNLOAD_STEP, ...STEPS] : STEPS;
  const idx = steps.findIndex((s) => s.key === view.stage);
  const overall = (idx + (view.stage === 'pose' || view.stage === 'download' ? view.fraction : 0.5)) / steps.length;
  return (
    <section className="relative isolate min-h-[calc(100svh-52px)]">
      <div className="blueprint blueprint-fade absolute inset-0 -z-10" />
      <div className="mx-auto max-w-2xl px-6 py-[clamp(40px,10vh,120px)]" data-testid="processing">
        <p className="eyebrow">{view.origin === 'live' ? 'Live recording' : view.origin === 'link' ? 'Link' : 'Upload'} · {view.fileName}</p>
        <h2 className="display mt-4 text-[clamp(56px,9vw,120px)] text-ink">Analysing<span className="text-accent">.</span></h2>
        <p className="mt-3 text-[15px] text-ink-2">This runs on your device and usually takes under a minute. Keep this tab open.</p>
        <div className="relative mt-8 h-0.5 bg-line"><span className="absolute inset-y-0 left-0 bg-accent transition-[width] duration-300" style={{ width: `${Math.round(overall * 100)}%` }} /></div>
        <ol className="mt-6 divide-y divide-line-soft border-y border-line-soft">
          {steps.map((s, i) => {
            const state = i < idx ? 'done' : i === idx ? 'active' : 'todo';
            return (
              <li key={s.key} className="flex items-center gap-4 py-3 text-[14px]">
                <span className={`font-mono text-[12px] ${state === 'todo' ? 'text-ink-3' : 'text-accent-ink'}`}>{String(i + 1).padStart(2, '0')}</span>
                <span className={state === 'todo' ? 'text-ink-3' : 'text-ink'}>{s.label}</span>
                <span className="ml-auto font-mono text-[12px] tabular-nums">
                  {state === 'done' ? <span className="text-ok">done</span> : state === 'active' ? <span className="flex items-center gap-2 text-ink-2"><span className="h-3 w-3 animate-spin rounded-full border-2 border-line border-t-accent" />{s.key === 'pose' ? `${Math.round(view.fraction * 100)}%` : s.key === 'download' ? view.detail ?? 'working' : 'working'}</span> : <span className="text-ink-3">—</span>}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

function About() {
  const steps: [string, ReactNode][] = [
    ['Body tracking', <>Each frame (30 per second) goes through Google's MediaPipe pose model in your browser. Points the model is unsure about are drawn hollow and are never used for a pass/fail decision.</>],
    ['Bar tracking', <>From the side, the bar points at the camera, so the centre of the nearest plate is the bar position. The app finds the plate as a circle near your shoulders and follows it. Short gaps (≤ 6 frames) are filled and drawn dashed.</>],
    ['Reps', <>A rep is a clear drop and rise of the hips; its bottom is the lowest hip position.</>],
    ['Measurements', <>Depth, bar-to-midfoot distance, bar drift, back angle, knee-vs-toe and torso rise early in the ascent. Each comes with an uncertainty band estimated from how much the points jitter.</>],
    ['The standard', <>Rules live in a separate skill file (<code className="font-mono text-[12.5px] text-accent-ink">skill/criteria.yaml</code>) extracted from <i>The Squat</i>, each citing its page. A script checks every quote against the PDF.</>],
    ['Decision', <>Code applies the rules: <i>meets</i>, <i>does not meet</i>, or <i>cannot assess</i> when points were estimated or the value is within the uncertainty band.</>],
    ['AI coach (optional)', <>A local Qwen model (or, when none is running, a hosted backup model) rewrites the explanation using only the skill's quotes. It cannot change results; any text with numbers not in the measurements, unknown ids or contradictions is discarded.</>],
    ['Live camera', <>The live view runs the same pose model and plate tracker on each camera frame to show framing checks and count reps while you set up. It gives no verdicts: when you stop, the recording is analysed exactly like an uploaded video.</>],
  ];
  const limits = [
    'The pose model finds joint centres, not the hip crease or top of the kneecap; the kneecap top is estimated (15% of thigh length above the knee centre). Depth therefore carries a ±8% (of thigh length) minimum uncertainty.',
    "The pose model's heel point slides up the ankle as the shin tilts, so heel contact is not judged.",
    'GPU and CPU processing can place points slightly differently (on the sample: about 14% of thigh length in depth). Borderline results are reported as "cannot assess".',
    'Horizontal measurements assume the camera is square to the lifter and level; an angled camera or a plate much closer to the lens than the feet adds error. If the floor line under the feet is more than 6° off level, position and angle checks are not judged.',
    'Points that jump away from their neighbours for a frame or two (glitches) are treated as estimated, and each rep\'s uncertainty includes the jitter seen during that rep.',
    'The pose model does not always give the same answer for a picture and its mirror image. At each bottom the app checks both, and the difference is added to the uncertainty, so some checks will say "cannot assess" even on a good video.',
    'Plates that are hidden, unusually coloured or blend into the background may not be tracked; bar checks then report "cannot assess".',
    'Load is unknown: the document allows the bar slightly forward of the midfoot at light weights.',
    'Live camera: the rep count and framing checks on screen use raw, unsmoothed points and can be a frame or two behind on a slow device; they are guidance only. A recording made in the browser is usually lower quality than the phone\'s own camera app.',
    'No part of the analysis is mocked. The AI coach uses a local model server started by the user, or the hosted backup when none is running.',
  ];
  return (
    <div className="space-y-14">
      <div>
        <p className="eyebrow">Pipeline & limits</p>
        <h2 className="display mt-4 text-[clamp(48px,7vw,104px)] text-ink">How it <span className="display-outline">works.</span></h2>
      </div>
      <section>
        <SecHead n="01" name="Pipeline" sheet="video → frames → points → reps → rules" />
        <ol className="mt-6 grid gap-x-6 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map(([t, body], i) => (
            <li key={t} className="border-t border-line-soft pt-3">
              <span className="font-mono text-[12px] text-accent-ink">{String(i + 1).padStart(2, '0')}</span>
              <p className="mt-1 text-[15px] font-semibold text-ink">{t}</p>
              <p className="mt-1 text-[13.5px] leading-relaxed text-ink-2">{body}</p>
            </li>
          ))}
        </ol>
      </section>
      <section>
        <SecHead n="02" name="Known limitations" sheet="disclosed, not hidden" />
        <ul className="mt-4 divide-y divide-line-soft border-b border-line-soft">
          {limits.map((l, i) => (
            <li key={i} className="grid grid-cols-[3rem_1fr] py-3 text-[14px] leading-relaxed text-ink-2"><span className="font-mono text-[12px] text-ink-3">L{String(i + 1).padStart(2, '0')}</span>{l}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function fmtClock(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}
