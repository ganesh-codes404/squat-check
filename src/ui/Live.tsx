// Live camera: real-time tracking and framing checks while you set up, then a recording that is
// analysed exactly like an uploaded video. Verdicts never come from the live view.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getLandmarker, hipMid, monotonicTs, pickLifter, plateHint, timestampBase } from '../analysis/capture';
import { PlateTracker, toGray } from '../analysis/bar';
import { LiveAnalyser, readFrame, type LiveCheck } from '../analysis/live';
import type { Skill } from '../skill/skill';
import { drawLivePose } from './overlay';
import { Arrow, Mark } from './chrome';

type CamStatus = 'off' | 'starting' | 'on' | 'error';
type RecState = 'idle' | 'countdown' | 'recording' | 'finishing';
interface Snap {
  checks: LiveCheck[]; reps: number; phase: string; drop: number | null; fps: number;
  delegate: string; size: string; countdown: number; elapsed: number;
}

const MIMES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
const pickMime = () => (typeof MediaRecorder !== 'undefined' ? MIMES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '' : '');

function cameraError(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera access was blocked. Allow the camera for this site (the camera icon in the address bar) and try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found. Plug one in, or record with your phone and upload the video instead.';
  if (name === 'NotReadableError') return 'The camera is being used by another app. Close that app and try again.';
  return `The camera could not start (${String((e as Error)?.message ?? e)}).`;
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function LiveCamera(props: { skill: Skill; maxSeconds: number; onRecorded: (file: File) => void }) {
  const cfg = props.skill.measurement;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const traceRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const runningRef = useRef(false);
  const analyserRef = useRef<LiveAnalyser | null>(null);
  const recRef = useRef<{ rec: MediaRecorder; chunks: Blob[]; start: number; mime: string } | null>(null);
  const timersRef = useRef<number[]>([]);
  const metaRef = useRef({ fps: 0, dt: 0, delegate: '', size: '', countdown: 0 });
  const togglesRef = useRef({ skeleton: true, plate: true });

  const [status, setStatus] = useState<CamStatus>('off');
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>('');
  const [delay, setDelay] = useState(5);
  const [recState, setRecState] = useState<RecState>('idle');
  const [toggles, setToggles] = useState(togglesRef.current);
  const [snap, setSnap] = useState<Snap | null>(null);
  const [aspect, setAspect] = useState(16 / 9);
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  togglesRef.current = toggles;

  // Fit the video box to the space available at the camera's exact aspect ratio, so the overlay
  // canvas covers the picture exactly (no letterboxing inside the <video>).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const fit = () => {
      const W = el.clientWidth - 32, H = el.clientHeight - 24;
      if (W <= 0 || H <= 0) return;
      const w = Math.min(W, H * aspect);
      setBox({ w: Math.floor(w), h: Math.floor(w / aspect) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect, status]);

  const clearTimers = () => { timersRef.current.forEach((t) => clearTimeout(t)); timersRef.current = []; };

  const stopCamera = useCallback(() => {
    runningRef.current = false;
    clearTimers();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => () => {
    const r = recRef.current;
    if (r && r.rec.state !== 'inactive') { r.rec.onstop = null; r.rec.stop(); }
    stopCamera();
  }, [stopCamera]);

  // 5 times a second: copy the live numbers into React state for the panel and HUD.
  useEffect(() => {
    if (status !== 'on') return;
    const id = window.setInterval(() => {
      const a = analyserRef.current;
      if (!a) return;
      const r = recRef.current;
      const s: Snap = {
        checks: a.checks(), reps: a.reps.reps, phase: a.reps.displayPhase(a.lastDrop), drop: a.lastDrop,
        fps: metaRef.current.fps, delegate: metaRef.current.delegate, size: metaRef.current.size,
        countdown: metaRef.current.countdown, elapsed: r ? (performance.now() - r.start) / 1000 : 0,
      };
      setSnap(s);
      (window as unknown as Record<string, unknown>).__live = { status: 'on', recState: recStateRef.current, ...s };
    }, 200);
    return () => clearInterval(id);
  }, [status]);
  const recStateRef = useRef<RecState>('idle');
  recStateRef.current = recState;

  const startCamera = async (id = deviceId) => {
    setError(null);
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStatus('error'); setError('The live camera needs a secure page (https:// or localhost). Open the app from its https address.'); return;
    }
    stopCamera();
    setStatus('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: id ? { deviceId: { exact: id }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
          : { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      });
      streamRef.current = stream;
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === 'videoinput'));
      setDeviceId(stream.getVideoTracks()[0]?.getSettings().deviceId ?? id);
      const { lm, delegate } = await getLandmarker();
      const v = videoRef.current!;
      v.srcObject = stream;
      v.muted = true;
      await v.play();
      setAspect(v.videoWidth / v.videoHeight || 16 / 9);
      metaRef.current = { fps: 0, dt: 0, delegate, size: `${v.videoWidth}×${v.videoHeight}`, countdown: 0 };
      analyserRef.current = new LiveAnalyser(cfg);
      runLoop(lm, v);
      setStatus('on');
    } catch (e) {
      stopCamera();
      setStatus('error');
      setError(cameraError(e));
    }
  };

  /** One pass per camera frame: pose, plate, live checks, overlay. Frames that arrive while busy are skipped. */
  const runLoop = (lm: Awaited<ReturnType<typeof getLandmarker>>['lm'], v: HTMLVideoElement) => {
    runningRef.current = true;
    const t0 = performance.now(), base = timestampBase();
    const tracker = new PlateTracker();
    const small = document.createElement('canvas');
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    let prevHip: { x: number; y: number } | null = null, last = t0;
    const step = () => {
      if (!runningRef.current) return;
      const vw = v.videoWidth, vh = v.videoHeight;
      if (vw && v.readyState >= 2) {
        const now = performance.now();
        const res = lm.detectForVideo(v, monotonicTs(base + (now - t0)));
        const pose = pickLifter(res.landmarks, prevHip);
        if (pose) prevHip = hipMid(pose);
        const scale = Math.min(1, 640 / Math.max(vw, vh));
        small.width = Math.round(vw * scale); small.height = Math.round(vh * scale);
        sctx.drawImage(v, 0, 0, small.width, small.height);
        const c = tracker.update(toGray(sctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height), small.width, small.height, pose ? plateHint(pose, small.width, small.height) : null);
        const reading = readFrame((now - t0) / 1000, pose, vw, vh, cfg, !!c);
        analyserRef.current?.push(reading);
        const canvas = canvasRef.current;
        if (canvas) {
          const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
          if (canvas.width !== Math.round(r.width * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
          drawLivePose(canvas.getContext('2d')!, pose, reading.side, c ? { x: c.x / scale, y: c.y / scale, r: c.r / scale } : null, { width: vw, height: vh }, cfg.landmark_min_visibility, togglesRef.current);
        }
        drawTrace();
        const dt = (now - last) / 1000; last = now;
        // average the time between frames, not 1/dt: two callbacks close together would read as hundreds of fps
        if (dt > 0) { const m = metaRef.current; m.dt = m.dt ? m.dt * 0.9 + 0.1 * dt : dt; m.fps = 1 / m.dt; }
      }
      if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback(step); else requestAnimationFrame(step);
    };
    step();
  };

  /** The hip's drop below standing over the last 15 s, with the rep threshold and counted bottoms. */
  const drawTrace = () => {
    const c = traceRef.current, a = analyserRef.current;
    if (!c || !a) return;
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(r.width * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    const ctx = c.getContext('2d')!, W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const tr = a.trace;
    if (!tr.length) return;
    const tEnd = tr[tr.length - 1].t, span = 15, maxD = 1.3, pad = 6 * dpr;
    const X = (t: number) => W - ((tEnd - t) / span) * W;
    const Y = (d: number) => pad + (Math.max(0, Math.min(maxD, d)) / maxD) * (H - 2 * pad);
    const css = getComputedStyle(document.documentElement);
    const ink3 = css.getPropertyValue('--text-faint').trim(), accent = css.getPropertyValue('--accent-1').trim(), ink = css.getPropertyValue('--text').trim();
    ctx.font = `${10.5 * dpr}px "IBM Plex Mono", monospace`;
    ctx.strokeStyle = ink3; ctx.globalAlpha = 0.5; ctx.lineWidth = dpr;
    ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(W, Y(0)); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.setLineDash([4 * dpr, 3 * dpr]); ctx.strokeStyle = accent;
    ctx.beginPath(); ctx.moveTo(0, Y(cfg.min_rep_depth_thigh_lengths)); ctx.lineTo(W, Y(cfg.min_rep_depth_thigh_lengths)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = ink; ctx.lineWidth = 1.6 * dpr; ctx.beginPath();
    let pen = false;
    for (const p of tr) { if (p.drop === null) { pen = false; continue; } if (pen) ctx.lineTo(X(p.t), Y(p.drop)); else ctx.moveTo(X(p.t), Y(p.drop)); pen = true; }
    ctx.stroke();
    ctx.fillStyle = accent;
    for (const b of a.reps.bottoms) {
      if (b < tEnd - span) continue;
      const pt = tr.reduce((m, p) => (Math.abs(p.t - b) < Math.abs(m.t - b) ? p : m));
      if (pt.drop === null) continue;
      const x = X(b), y = Y(pt.drop), s = 5 * dpr;
      ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); ctx.fill();
    }
    // Labels last, on a backing box so the curve can't run through them; each sits just under its own line.
    const bg = css.getPropertyValue('--bg').trim();
    const tag = (text: string, color: string, y: number) => {
      const w = ctx.measureText(text).width;
      ctx.fillStyle = bg; ctx.globalAlpha = 0.85; ctx.fillRect(4 * dpr, y - 9.5 * dpr, w + 4 * dpr, 12.5 * dpr); ctx.globalAlpha = 1;
      ctx.fillStyle = color; ctx.fillText(text, 6 * dpr, y);
    };
    tag('standing', ink3, Y(0) + 11 * dpr);
    tag(`rep threshold ${cfg.min_rep_depth_thigh_lengths} thigh`, accent, Y(cfg.min_rep_depth_thigh_lengths) + 12 * dpr);
  };

  const beginRecording = () => {
    const stream = streamRef.current;
    if (!stream) return;
    const mime = pickMime();
    let rec: MediaRecorder;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 } : undefined); }
    catch (e) { setError(`This browser cannot record the camera (${String((e as Error).message)}). Record with your phone and upload the video instead.`); setRecState('idle'); return; }
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => finishRecording();
    rec.start(1000);
    recRef.current = { rec, chunks, start: performance.now(), mime: rec.mimeType || mime };
    analyserRef.current?.reps.reset();
    setRecState('recording');
    timersRef.current.push(window.setTimeout(() => stopRecording(), props.maxSeconds * 1000));
  };

  const record = () => {
    setError(null);
    if (delay <= 0) { beginRecording(); return; }
    setRecState('countdown');
    metaRef.current.countdown = delay;
    for (let i = 1; i <= delay; i++) timersRef.current.push(window.setTimeout(() => { metaRef.current.countdown = delay - i; if (i === delay) beginRecording(); }, i * 1000));
  };

  const cancelCountdown = () => { clearTimers(); metaRef.current.countdown = 0; setRecState('idle'); };

  const stopRecording = () => {
    const r = recRef.current;
    if (!r || r.rec.state === 'inactive') return;
    setRecState('finishing');
    r.rec.stop();
  };

  const finishRecording = () => {
    const r = recRef.current;
    recRef.current = null;
    if (!r) return;
    const secs = (performance.now() - r.start) / 1000;
    const type = (r.mime || 'video/webm').split(';')[0];
    if (secs < 2.5) { setRecState('idle'); setError('That recording was too short to contain a squat. Record the whole set (at least a few seconds).'); return; }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2');
    const file = new File(r.chunks, `live-${stamp}.${type.includes('mp4') ? 'mp4' : 'webm'}`, { type });
    stopCamera();
    setStatus('off');
    setRecState('idle');
    props.onRecorded(file);
  };

  const recording = recState === 'recording' || recState === 'finishing';
  const okCount = snap?.checks.filter((c) => c.state === 'ok').length ?? 0;

  return (
    <div className="flex min-h-[calc(100svh-52px)] flex-col lg:h-[calc(100svh-52px)] lg:flex-row">
      {/* ── Panel ── */}
      <aside className="scroll-thin flex w-full shrink-0 flex-col gap-3.5 overflow-y-auto border-b border-line bg-panel p-5 lg:w-[390px] lg:border-b-0 lg:border-r">
        <div className="flex items-center gap-3">
          <Mark className="h-6 w-6 text-ink" />
          <div>
            <h2 className="display text-[26px] leading-none text-ink" style={{ fontStretch: '75%' }}>Live camera</h2>
            <p className="font-mono text-[11px] text-ink-3">real-time tracking · records for the full check</p>
          </div>
        </div>
        <p className="text-[13px] leading-relaxed text-ink-2">
          Set your phone or laptop camera to your side, get the checklist green, then record your set. When you stop, the clip is analysed exactly like an upload: same checks, same mirror check, same AI coach. The live view only helps you set up and count reps; it never gives a verdict.
        </p>

        {error && <div className="bg-bad-bg px-3 py-2.5 text-[13px] text-bad" data-testid="live-error">{error}</div>}

        <section className="card flex flex-col gap-2.5 p-3.5">
          <h3 className="mono-label">Camera</h3>
          {devices.length > 1 && (
            <select className="field" value={deviceId} onChange={(e) => { setDeviceId(e.target.value); if (status === 'on') startCamera(e.target.value); }} disabled={recording}>
              {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
            </select>
          )}
          {status === 'on'
            ? <button className="btn btn-sm btn-ghost" onClick={() => { stopCamera(); setStatus('off'); setSnap(null); }} disabled={recState !== 'idle'}>Stop camera</button>
            : <button className="btn btn-primary" onClick={() => startCamera()} disabled={status === 'starting'} data-testid="camera-start">{status === 'starting' ? 'Starting camera…' : 'Start camera'} <Arrow /></button>}
          <p className="font-mono text-[11px] text-ink-3">{status === 'on' && snap ? `pose ${snap.fps.toFixed(0)} fps · ${snap.delegate} · ${snap.size}` : status === 'starting' ? 'loading the body-tracking model (first time only)…' : 'Frames are processed on this device. Nothing is uploaded.'}</p>
        </section>

        <section className="card flex flex-col gap-1 p-3.5" data-testid="live-checks">
          <div className="flex items-baseline"><h3 className="mono-label">Framing checks</h3><span className="ml-auto font-mono text-[11px] text-ink-3">{snap ? `${okCount}/${snap.checks.length} ok` : '—'}</span></div>
          {(snap?.checks ?? PENDING).map((c) => (
            <div key={c.id} className="grid grid-cols-[18px_1fr] items-start gap-x-2 border-b border-line-soft py-1.5 last:border-0" data-check={c.id} data-state={c.state}>
              <span className={`mt-[3px] grid h-[14px] w-[14px] place-items-center font-mono text-[10px] leading-none ${c.state === 'ok' ? 'bg-ok-bg text-ok' : c.state === 'bad' ? 'bg-bad-bg text-bad' : c.state === 'warn' ? 'bg-warn-bg text-warn' : 'text-ink-3 shadow-[inset_0_0_0_1px_var(--border)]'}`}>{c.state === 'ok' ? '✓' : c.state === 'bad' ? '×' : c.state === 'warn' ? '!' : ''}</span>
              <span className="min-w-0"><span className="block text-[13px] text-ink">{c.label}</span><span className="block font-mono text-[11px] text-ink-3">{c.detail}</span></span>
            </div>
          ))}
        </section>

        <section className="card flex flex-col gap-2.5 p-3.5">
          <div className="flex items-center"><h3 className="mono-label">Record</h3>
            {recording && <span className="ml-auto flex items-center gap-2 font-mono text-[12px] text-bad"><span className="rec-dot" />REC {mmss(snap?.elapsed ?? 0)} / {mmss(props.maxSeconds)}</span>}
          </div>
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">Start after
            <select className="field ml-auto w-32" data-testid="delay" value={delay} onChange={(e) => setDelay(Number(e.target.value))} disabled={recState !== 'idle'}>
              <option value={0}>no delay</option><option value={5}>5 seconds</option><option value={10}>10 seconds</option>
            </select>
          </label>
          {recState === 'idle' && <button className="btn btn-lg btn-primary" disabled={status !== 'on'} onClick={record} data-testid="record"><span className="h-2.5 w-2.5 rounded-full bg-[var(--bad)] shadow-[0_0_0_3px_rgba(255,255,255,.25)]" /> Record set</button>}
          {recState === 'countdown' && <button className="btn btn-lg btn-ghost" onClick={cancelCountdown}>Cancel ({snap?.countdown ?? delay})</button>}
          {recording && <button className="btn btn-lg btn-danger" onClick={stopRecording} disabled={recState === 'finishing'} data-testid="stop">{recState === 'finishing' ? 'Saving…' : 'Stop & analyse'} <Arrow /></button>}
          <p className="text-[12px] leading-relaxed text-ink-3">Up to {props.maxSeconds} s; recording stops by itself. {status === 'on' && snap && okCount < snap.checks.length ? 'Not every check is green: you can still record, but some results may come back "cannot assess".' : ''}</p>
        </section>

        <section className="card p-3.5 text-[12.5px] leading-relaxed text-ink-2">
          <h3 className="mono-label mb-1.5">Placement</h3>
          <ol className="list-none space-y-1 [counter-reset:tip]">
            {['Camera at hip height, 2–4 m directly to your side, square to you.', 'Whole body and the plate in view, top to toe, the whole time.', 'Keep it still and level: a tripod, or prop the phone on something.', 'One lifter in the picture, good light.'].map((t, i) => (
              <li key={i} className="flex gap-2"><span className="font-mono text-[11px] text-accent-ink">{String(i + 1).padStart(2, '0')}</span>{t}</li>
            ))}
          </ol>
        </section>
      </aside>

      {/* ── Viewer ── */}
      <section className="blueprint relative flex min-h-[60svh] min-w-0 flex-1 flex-col overflow-hidden bg-bg">
        <div ref={stageRef} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-4 pb-2">
          <div className={status === 'on' ? 'relative' : 'invisible absolute left-0 top-0'} style={{ width: box.w || undefined, height: box.h || undefined }}>
            <video ref={videoRef} className="absolute inset-0 h-full w-full bg-[var(--video-bg)]" playsInline muted data-testid="live-video" />
            <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
            {recState === 'countdown' && (
              <div className="absolute inset-0 grid place-items-center bg-[rgba(14,15,16,.45)]">
                <span className="display display-outline text-[clamp(96px,16vw,220px)] [-webkit-text-stroke-color:#EEEBE4]">{snap?.countdown ?? delay}</span>
              </div>
            )}
            {recording && <div className="pointer-events-none absolute inset-0 shadow-[inset_0_0_0_3px_var(--bad)]" />}
          </div>
          {status !== 'on' && (
            <div className="max-w-md text-center">
              <Mark className="mx-auto h-14 w-14 text-ink-3" />
              <p className="display mt-5 text-[44px] text-ink">{status === 'starting' ? 'Starting…' : 'Camera off'}</p>
              <p className="mt-2 text-[14px] text-ink-2">Your camera feed is processed in this browser, frame by frame. Nothing is uploaded.</p>
              {status !== 'starting' && <button className="btn btn-primary mt-6" onClick={() => startCamera()}>Start camera <Arrow /></button>}
            </div>
          )}
        </div>

        {status === 'on' && (
          <>
            <div className="absolute left-4 top-4 flex flex-col gap-1.5">
              <button className="tool" aria-pressed={toggles.skeleton} onClick={() => setToggles({ ...toggles, skeleton: !toggles.skeleton })}>Body points</button>
              <button className="tool" aria-pressed={toggles.plate} onClick={() => setToggles({ ...toggles, plate: !toggles.plate })}>Plate</button>
            </div>
            <div className="absolute right-4 top-4 min-w-[150px] border border-line bg-[color-mix(in_srgb,var(--bg-panel)_92%,transparent)] px-3.5 py-2.5" data-testid="rep-hud">
              <p className="mono-label">{recording ? 'Reps this recording' : 'Reps (warm-up)'}</p>
              <p className="display text-[56px] leading-[.95] tabular-nums text-ink" data-testid="rep-count">{String(snap?.reps ?? 0).padStart(2, '0')}</p>
              <p className="font-mono text-[11.5px] uppercase tracking-[.06em] text-accent-ink">{snap?.phase ?? '—'}{snap?.drop != null ? ` · ${snap.drop.toFixed(2)} thigh` : ''}</p>
            </div>
            <div className="border-t border-line bg-[color-mix(in_srgb,var(--bg-panel)_88%,transparent)] px-4 pb-3 pt-2">
              <div className="flex font-mono text-[11px] text-ink-3"><span>Hip drop below standing, in thigh lengths · last 15 s</span><span className="ml-auto">◆ counted rep bottom</span></div>
              <canvas ref={traceRef} className="mt-1 block h-[96px] w-full" />
            </div>
          </>
        )}
      </section>
    </div>
  );
}

const PENDING: LiveCheck[] = [
  { id: 'lifter', label: 'Lifter in view', state: 'pending', detail: 'start the camera' },
  { id: 'body', label: 'Whole body in frame', state: 'pending', detail: '—' },
  { id: 'side', label: 'Side-on to the camera', state: 'pending', detail: '—' },
  { id: 'size', label: 'Big enough in the picture', state: 'pending', detail: '—' },
  { id: 'plate', label: 'Barbell plate found', state: 'pending', detail: '—' },
  { id: 'level', label: 'Camera level', state: 'pending', detail: '—' },
];
