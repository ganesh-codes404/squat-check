// End-to-end run of the real app in headless Chromium: upload a video, wait for the
// analysis (and the AI coach if a local model is running), then save the report and
// screenshots of the overlay at each rep's bottom for manual verification.
// Usage: npm run build && node scripts/e2e-run.mjs <video> <outDir> [--chrome] [--cpu] [--no-coach]
//        [--coach-url=<local model address>] [--hosted-coach=<backup proxy address> | --no-hosted]
//        node scripts/e2e-run.mjs <camera.y4m> <outDir> --live=16 [--cpu]   (live camera mode: the file is fed
//        in as Chromium's fake camera; the run starts the camera, waits for a warm-up rep, records 16 s, stops)
//        E2E_URL=https://<user>.github.io/<repo>/ node scripts/e2e-run.mjs ...   (test the deployed site)
//        node scripts/e2e-run.mjs '<link>' <outDir> --link [--from=290 --to=305]   (paste a link into the app; YouTube
//        and Drive links need the link helper running; the downloaded video is saved into outDir)
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const [video, outDir = 'evidence/run'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith('--')));
const liveSecs = Number([...flags].find((f) => f.startsWith('--live='))?.split('=')[1] ?? 0);
if (!video) { console.error('usage: e2e-run.mjs <video> <outDir>'); process.exit(2); }
mkdirSync(outDir, { recursive: true });
// Clear screenshots from an earlier run so a run with fewer reps leaves no stale images.
for (const f of readdirSync(outDir)) if (f.endsWith('.png') || f === 'report.json' || f === 'keypoints.json' || f === 'coach_reply.json' || f === 'coach_request.json') rmSync(resolve(outDir, f));
const linkMode = flags.has('--link');
const flagValue = (name) => [...flags].find((f) => f.startsWith(`--${name}=`))?.split('=')[1] ?? '';

// E2E_URL runs against a deployed copy (e.g. the GitHub Pages site) instead of a local preview of dist/.
const server = process.env.E2E_URL ? null : await preview({ preview: { port: 4173, strictPort: false }, logLevel: 'silent' });
const url = process.env.E2E_URL ?? server.resolvedUrls.local[0];
const browser = await chromium.launch({
  channel: flags.has('--chrome') ? 'chrome' : undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required',
    ...(liveSecs ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${resolve(video)}`] : [])],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
// A public site needs the user's OK to call the local coach (Chrome's "local network access" prompt).
if (process.env.E2E_URL) await context.grantPermissions(['local-network-access'], { origin: new URL(url).origin });
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('[browser]', m.text().slice(0, 200)); });
// Keep the coach's raw reply (local or hosted) next to the report, for checking what the model actually wrote.
page.on('response', async (r) => {
  if (!r.url().endsWith('/v1/chat/completions') || r.request().method() !== 'POST') return;
  try { writeFileSync(resolve(outDir, 'coach_request.json'), r.request().postData() ?? ''); writeFileSync(resolve(outDir, 'coach_reply.json'), await r.text()); } catch { /* body unavailable */ }
});
await page.addInitScript(({ coach, coachUrl, hosted, hostedUrl }) => {
  localStorage.setItem('coachEnabled', coach ? 'true' : 'false');
  if (coachUrl) localStorage.setItem('coachUrl', coachUrl);
  localStorage.setItem('hostedCoachEnabled', hosted ? 'true' : 'false');
  if (hostedUrl) localStorage.setItem('hostedCoachUrl', hostedUrl);
}, { coach: !flags.has('--no-coach'), coachUrl: flagValue('coach-url'), hosted: !flags.has('--no-hosted'), hostedUrl: flagValue('hosted-coach') });
await page.goto(url + (flags.has('--cpu') ? '?delegate=CPU' : ''));

let live = null;
if (liveSecs) {
  // Live camera: start it, wait for one warm-up rep to finish (so recording starts while standing), record, stop.
  const snap = () => page.evaluate(() => window.__live && { reps: window.__live.reps, phase: window.__live.phase, fps: window.__live.fps, size: window.__live.size, delegate: window.__live.delegate, checks: window.__live.checks.map((c) => `${c.id}:${c.state}:${c.detail}`) });
  await page.click('[data-testid=tab-live]');
  await page.click('[data-testid=camera-start]');
  await page.waitForFunction(() => window.__live?.status === 'on', null, { timeout: 180_000 });
  await page.waitForTimeout(2500);
  const r0 = (await snap()).reps;
  await page.waitForFunction((r) => window.__live.reps > r, r0, { timeout: 60_000 }).catch(() => console.log('no warm-up rep counted; recording anyway'));
  const setup = await snap();
  await page.screenshot({ path: `${outDir}/live_setup.png` });
  await page.selectOption('[data-testid=delay]', '0');
  await page.click('[data-testid=record]');
  await page.waitForTimeout(liveSecs * 600);
  await page.screenshot({ path: `${outDir}/live_recording.png` });
  await page.waitForTimeout(liveSecs * 400);
  const atStop = await snap();
  await page.click('[data-testid=stop]');
  live = { recordSeconds: liveSecs, setup, atStop };
  console.log('live:', JSON.stringify(live));
}

const t0 = Date.now();
if (linkMode) {
  await page.fill('[data-testid=link-input]', video);
  await page.fill('[data-testid=link-from]', flagValue('from'));
  await page.fill('[data-testid=link-to]', flagValue('to'));
  await page.click('[data-testid=link-submit]');
} else if (!liveSecs) await page.setInputFiles('[data-testid=file-input]', resolve(video));
await page.waitForSelector('[data-testid=summary], [data-testid=error]', { timeout: 600_000 });
const analysisSeconds = (Date.now() - t0) / 1000;

const err = await page.$('[data-testid=error]');
if (err) {
  const text = await err.innerText();
  console.log('APP ERROR:', text);
  await page.screenshot({ path: `${outDir}/error.png`, fullPage: true });
  writeFileSync(`${outDir}/report.json`, JSON.stringify({ video, error: text, analysisSeconds, live }, null, 2));
  await browser.close(); server?.httpServer.close();
  process.exit(0);
}

// Wait for the AI coach to finish (or be unavailable)
await page.waitForFunction(() => window.__squat?.coach?.status !== 'running' && window.__squat?.coach?.reason !== 'not checked yet', null, { timeout: 300_000 }).catch(() => {});

const data = await page.evaluate(() => {
  const s = window.__squat;
  return {
    quality: s.result.quality,
    timings: s.result.timings,
    reps: s.result.reps.map((r) => ({ ...r, bottomTime: s.result.frames[r.bottom].t })),
    metrics: s.result.metrics,
    findings: s.assessment.findings.map((f) => ({
      id: f.id, rep: f.rep, criterion: f.criterion.id, result: f.result,
      value: f.metric?.value ?? null, uncertainty: f.metric?.uncertainty ?? null, unit: f.metric?.unit ?? null,
      time: f.metric?.time ?? null, frame: f.metric?.frame ?? null, inputs: f.metric?.inputs ?? [],
      standard: f.thresholdText, explanation: f.explanation, feedback: f.feedback, notes: f.uncertaintyNotes,
      pages: f.criterion.sources.map((x) => x.page),
    })),
    coach: s.coach,
    bar: s.result.frames.map((fr) => (fr.bar ? [fr.i, +fr.bar.x.toFixed(1), +fr.bar.y.toFixed(1), fr.bar.source] : [fr.i, null])),
    // per frame: [i, hip y, then source letter (o = observed, e = estimated, - = none) for hip, knee, shoulder, heel, toe]
    track: s.result.frames.map((fr) => [fr.i, fr.points.hip ? +fr.points.hip.y.toFixed(1) : null,
      ['hip', 'knee', 'shoulder', 'heel', 'toe'].map((j) => (fr.points[j] ? fr.points[j].source[0] : '-')).join('')]),
  };
});
// Per-frame landmark positions as the analysis used them (for comparing with hand labels); raw evidence only.
const keypoints = await page.evaluate(() => {
  const r = window.__squat.result;
  return {
    video: r.video,
    joints: ['shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe', 'ear'],
    // per frame: [i, t, then for each joint [x, y, source letter] or null], plus the bar [x, y, source] or null
    frames: r.frames.map((fr) => [fr.i, +fr.t.toFixed(4),
      ...['shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe', 'ear'].map((j) => (fr.points[j] ? [+fr.points[j].x.toFixed(1), +fr.points[j].y.toFixed(1), fr.points[j].source[0]] : null)),
      fr.bar ? [+fr.bar.x.toFixed(1), +fr.bar.y.toFixed(1), fr.bar.source[0], +fr.bar.r.toFixed(1), fr.bar.hub ? [+fr.bar.hub.x.toFixed(1), +fr.bar.hub.y.toFixed(1)] : null] : null]),
  };
});
writeFileSync(`${outDir}/keypoints.json`, JSON.stringify(keypoints));
data.video = keypoints.video;
// Link mode: keep the video the app downloaded, so the exact analysed file can be inspected and re-run.
if (linkMode) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=save-recording]')]);
  data.link = { link: video, from: flagValue('from'), to: flagValue('to'), savedAs: `${outDir}/${dl.suggestedFilename()}` };
  await dl.saveAs(data.link.savedAs);
  console.log('linked video saved:', data.link.savedAs);
}
// Live mode: keep the recording the browser made (via the "Save the recording" button) so it can be inspected and re-run.
if (live) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=save-recording]')]);
  live.savedAs = `${outDir}/${dl.suggestedFilename()}`;
  await dl.saveAs(live.savedAs);
  console.log('recording saved:', live.savedAs);
}

data.analysisSeconds = analysisSeconds;
if (live) data.live = live;
writeFileSync(`${outDir}/report.json`, JSON.stringify(data, null, 2));

// Overlay screenshots: each rep's start, bottom and mid-ascent
const player = await page.$('[data-testid=player]');
const shots = [];
for (const r of data.reps) {
  for (const [tag, frame] of [['start', r.start], ['bottom', r.bottom], ['ascent', Math.round((r.bottom + r.end) / 2)]]) {
    const t = (frame + 0.5) / data.quality.analysisFps;
    const seek = await page.evaluate(async (t) => {
      const v = document.querySelector('[data-testid=player]');
      v.pause();
      const ok = await Promise.race([
        new Promise((res) => { v.addEventListener('seeked', () => res(true), { once: true }); v.currentTime = t; }),
        new Promise((res) => setTimeout(() => res(false), 5000)),
      ]);
      window.__drawOverlay?.();
      return { ok, t, currentTime: v.currentTime, readyState: v.readyState, networkState: v.networkState, seeking: v.seeking, duration: v.duration, error: v.error?.message ?? null };
    }, t);
    if (!seek.ok) console.log('seek did not finish:', JSON.stringify(seek));
    await page.waitForTimeout(150);
    const path = `${outDir}/rep${r.index}_${tag}.png`;
    await (await player.evaluateHandle((v) => v.parentElement)).asElement().screenshot({ path });
    shots.push(path);
  }
}
// Full results page last: on a very tall page (many reps) headless Chromium can fail to capture it in one
// shot, and that failure also breaks video decoding in the page, so the overlay shots above come first.
const pageH = await page.evaluate(() => document.documentElement.scrollHeight);
if (pageH <= 12000) await page.screenshot({ path: `${outDir}/results_page.png`, fullPage: true }).catch(() => page.screenshot({ path: `${outDir}/results_page.png` }));
else await page.screenshot({ path: `${outDir}/results_page.png` });
console.log(JSON.stringify({
  analysisSeconds,
  delegate: data.quality.delegate,
  reps: data.reps.length,
  warnings: data.quality.warnings,
  barCoverage: data.quality.barCoverage,
  results: data.findings.map((f) => `${f.id}: ${f.result} ${f.value?.toFixed?.(2) ?? ''}`),
  coach: data.coach.status === 'done' ? { seconds: data.coach.output.seconds, rejected: data.coach.output.rejected } : data.coach,
}, null, 1));
await browser.close();
server?.httpServer.close();
