// End-to-end run of the real app in headless Chromium: upload a video, wait for the
// analysis (and the AI coach if a local model is running), then save the report and
// screenshots of the overlay at each rep's bottom for manual verification.
// Usage: npm run build && node scripts/e2e-run.mjs <video> <outDir> [--chrome] [--cpu] [--no-coach]
//        E2E_URL=https://<user>.github.io/<repo>/ node scripts/e2e-run.mjs ...   (test the deployed site)
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const [video, outDir = 'evidence/run'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith('--')));
if (!video) { console.error('usage: e2e-run.mjs <video> <outDir>'); process.exit(2); }
mkdirSync(outDir, { recursive: true });
// Clear screenshots from an earlier run so a run with fewer reps leaves no stale images.
for (const f of readdirSync(outDir)) if (f.endsWith('.png') || f === 'report.json') rmSync(resolve(outDir, f));

// E2E_URL runs against a deployed copy (e.g. the GitHub Pages site) instead of a local preview of dist/.
const server = process.env.E2E_URL ? null : await preview({ preview: { port: 4173, strictPort: false }, logLevel: 'silent' });
const url = process.env.E2E_URL ?? server.resolvedUrls.local[0];
const browser = await chromium.launch({
  channel: flags.has('--chrome') ? 'chrome' : undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
// A public site needs the user's OK to call the local coach (Chrome's "local network access" prompt).
if (process.env.E2E_URL) await context.grantPermissions(['local-network-access'], { origin: new URL(url).origin });
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('[browser]', m.text().slice(0, 200)); });
await page.addInitScript((coach) => { localStorage.setItem('coachEnabled', coach ? 'true' : 'false'); }, !flags.has('--no-coach'));
await page.goto(url + (flags.has('--cpu') ? '?delegate=CPU' : ''));

const t0 = Date.now();
await page.setInputFiles('[data-testid=file-input]', resolve(video));
await page.waitForSelector('[data-testid=summary], [data-testid=error]', { timeout: 600_000 });
const analysisSeconds = (Date.now() - t0) / 1000;

const err = await page.$('[data-testid=error]');
if (err) {
  const text = await err.innerText();
  console.log('APP ERROR:', text);
  await page.screenshot({ path: `${outDir}/error.png`, fullPage: true });
  writeFileSync(`${outDir}/report.json`, JSON.stringify({ video, error: text, analysisSeconds }, null, 2));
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
data.analysisSeconds = analysisSeconds;
writeFileSync(`${outDir}/report.json`, JSON.stringify(data, null, 2));
await page.screenshot({ path: `${outDir}/results_page.png`, fullPage: true });

// Overlay screenshots: each rep's start, bottom and mid-ascent
const player = await page.$('[data-testid=player]');
const shots = [];
for (const r of data.reps) {
  for (const [tag, frame] of [['start', r.start], ['bottom', r.bottom], ['ascent', Math.round((r.bottom + r.end) / 2)]]) {
    const t = (frame + 0.5) / data.quality.analysisFps;
    await page.evaluate(async (t) => {
      const v = document.querySelector('[data-testid=player]');
      v.pause();
      await new Promise((res) => { v.addEventListener('seeked', res, { once: true }); v.currentTime = t; });
      window.__drawOverlay?.();
    }, t);
    await page.waitForTimeout(150);
    const path = `${outDir}/rep${r.index}_${tag}.png`;
    await (await player.evaluateHandle((v) => v.parentElement)).asElement().screenshot({ path });
    shots.push(path);
  }
}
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
