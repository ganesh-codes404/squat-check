#!/usr/bin/env node
// Squat Check link helper: lets the app (running in your browser) analyse YouTube and Google Drive links, and
// trim a long video to the part you want checked.
//
// Why it exists: a web page is not allowed to download YouTube or Google Drive videos itself (YouTube serves no
// plain video file, and Drive sends no CORS header). This small server runs on your own computer, fetches the video
// with yt-dlp (YouTube) or directly (Drive, other https links), optionally trims it with ffmpeg, and hands the
// file to the app. Nothing goes through a third-party service. Dropbox and direct video links that allow browser
// downloads work without it.
//
//   npm run link-helper                 # listens on http://127.0.0.1:8765
//   npm run link-helper -- --port=9000 --origin=https://you.github.io
//
// Needs: yt-dlp for YouTube links, ffmpeg for trimming. Only analyse videos you have the right to download.
//
// API (GET only):
//   /health                                  -> { ok, version, ytDlp, ffmpeg }
//   /fetch?kind=youtube&id=<11-char id>[&from=s][&to=s]
//   /fetch?kind=drive&id=<file id>[&from=s][&to=s]
//   /fetch?kind=url&url=<https url>[&from=s][&to=s]
//   -> the video file (video/mp4 or video/webm), with X-File-Name and X-Source-Seconds headers; errors are JSON.
//
// Safety: only answers requests from the app's own origins (and from non-browser tools such as curl); only fetches
// https addresses on the public internet (every DNS answer and redirect is checked when connecting), so a link
// cannot reach this computer or your local network; caps sizes and durations; runs one download at a time.

import { createServer } from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { createReadStream, createWriteStream, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

export const VERSION = 1;
export const DEFAULT_PORT = 8765;
export const MAX_OUTPUT_BYTES = 200 * 1024 * 1024; // the app's own file-size limit
export const MAX_CLIP_SECONDS = 60; // the app's own duration limit
const MAX_SOURCE_BYTES = 1024 * 1024 * 1024; // a long source is downloaded whole, then trimmed
const MAX_SOURCE_SECONDS = 20 * 60;
const UA = 'Mozilla/5.0 (squat-check-link-helper)';

export class HelperError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------------------------------------------------------------------------------------------------------------
// Pure checks (unit-tested)

/** True for addresses on the public internet; false for loopback, private, link-local, CGNAT, multicast etc. */
export function isPublicAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return false;
    const mapped = s.match(/^::ffff:(.+)$/);
    if (mapped) {
      const rest = mapped[1];
      if (isIP(rest) === 4) return isPublicAddress(rest);
      const hex = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hex) {
        const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
        return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
      return false;
    }
    if (/^fe[89ab]/.test(s) || /^f[cd]/.test(s) || s.startsWith('ff')) return false;
    return true;
  }
  return false;
}

export const DEFAULT_ORIGINS = [/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/, /^https:\/\/ganesh-codes404\.github\.io$/];

/**
 * Decide whether to serve a request. Browsers send Origin on cross-origin fetches; it must be one of ours. Requests
 * without Origin are allowed only from non-browser tools (no Sec-Fetch-Site) or same-origin/direct navigation, so a
 * random web page cannot use the helper through <video src> or similar.
 */
export function originAllowed(origin, secFetchSite, extraOrigins = []) {
  if (origin) return DEFAULT_ORIGINS.some((r) => r.test(origin)) || extraOrigins.includes(origin);
  return !secFetchSite || secFetchSite === 'none' || secFetchSite === 'same-origin';
}

/** Parse a seconds value from the query ("12", "12.5"); null when absent. */
export function parseSeconds(v, name) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new HelperError(400, `"${name}" must be a number of seconds.`);
  return n;
}

/** Validate a /fetch request and describe the source to download. */
export function describeSource(params) {
  const kind = params.get('kind');
  const from = parseSeconds(params.get('from'), 'from');
  let to = parseSeconds(params.get('to'), 'to');
  if (from !== null && to === null) to = from + MAX_CLIP_SECONDS;
  if (from !== null && to !== null && to <= from) throw new HelperError(400, '"To" must be later than "From".');
  if (from !== null && to !== null && to - from > MAX_CLIP_SECONDS + 1e-6) throw new HelperError(400, `Pick at most ${MAX_CLIP_SECONDS} seconds (From to To).`);
  const range = from === null && to === null ? null : { from: from ?? 0, to };
  if (kind === 'youtube') {
    const id = params.get('id') ?? '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new HelperError(400, 'That is not a YouTube video id.');
    return { kind, id, url: `https://www.youtube.com/watch?v=${id}`, range, key: `yt:${id}` };
  }
  if (kind === 'drive') {
    const id = params.get('id') ?? '';
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new HelperError(400, 'That is not a Google Drive file id.');
    return { kind, id, url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`, range, key: `drive:${id}` };
  }
  if (kind === 'url') {
    let u;
    try { u = new URL(params.get('url') ?? ''); } catch { throw new HelperError(400, 'That is not a web address.'); }
    if (u.protocol !== 'https:') throw new HelperError(400, 'Only https:// links can be fetched.');
    if (u.username || u.password) throw new HelperError(400, 'Links with a user name or password are not supported.');
    return { kind, url: u.toString(), range, key: `url:${u.toString()}` };
  }
  throw new HelperError(400, 'Unknown link kind.');
}

// ---------------------------------------------------------------------------------------------------------------
// Downloading

const PRIVATE_MSG = 'That link points to this computer or a private network address, which the helper does not fetch.';

/** DNS lookup that refuses non-public answers; used at connect time so redirects and DNS tricks are covered too. */
function guardedLookup(hostname, options, cb) {
  dnsLookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => !isPublicAddress(a.address))) return cb(new HelperError(400, PRIVATE_MSG));
    if (options.all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  });
}

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': UA, accept: '*/*' }, lookup: guardedLookup, timeout: 30_000 }, resolve);
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new HelperError(504, 'The link took too long to respond.')));
  });
}

/** Download an https URL to a file, following up to 8 redirects, each checked again. */
async function download(url, dest, maxBytes) {
  let u = new URL(url);
  for (let hop = 0; hop < 8; hop++) {
    if (u.protocol !== 'https:') throw new HelperError(400, 'The link redirected to a non-https address.');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicAddress(host)) throw new HelperError(400, PRIVATE_MSG); // IP literals skip DNS
    const res = await httpsGet(u);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) { res.resume(); u = new URL(res.headers.location, u); continue; }
    if (status !== 200) { res.resume(); throw new HelperError(502, `The link answered with HTTP ${status}.`); }
    const len = Number(res.headers['content-length'] ?? 0);
    if (len > maxBytes) { res.destroy(); throw new HelperError(413, `The file is ${(len / 1048576).toFixed(0)} MB; the limit is ${(maxBytes / 1048576).toFixed(0)} MB.`); }
    let n = 0;
    res.on('data', (c) => { n += c.length; if (n > maxBytes) res.destroy(new HelperError(413, `The file is larger than ${(maxBytes / 1048576).toFixed(0)} MB.`)); });
    await pipeline(res, createWriteStream(dest));
    return { type: String(res.headers['content-type'] ?? ''), disposition: String(res.headers['content-disposition'] ?? ''), finalUrl: u };
  }
  throw new HelperError(502, 'The link redirected too many times.');
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '';
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: -1, stdout, stderr: String(e) }); return; }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(e) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

const tools = { ytDlp: null, ffmpeg: false, ffprobe: false };
async function detectTools() {
  const y = await run('yt-dlp', ['--version'], 15_000);
  tools.ytDlp = y.code === 0 ? y.stdout.trim() : null;
  tools.ffmpeg = (await run('ffmpeg', ['-version'], 15_000)).code === 0;
  tools.ffprobe = (await run('ffprobe', ['-version'], 15_000)).code === 0;
}

async function probe(file) {
  if (!tools.ffprobe) return null;
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height:format=duration,format_name', '-of', 'json', file], 30_000);
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout);
    const s = j.streams?.[0];
    return s ? { codec: s.codec_name, width: s.width, height: s.height, duration: Number(j.format?.duration), container: j.format?.format_name ?? '' } : { codec: null };
  } catch { return null; }
}

async function fetchYouTube(src, dir) {
  if (!tools.ytDlp) throw new HelperError(501, 'YouTube links need yt-dlp on this computer (https://github.com/yt-dlp/yt-dlp, e.g. "brew install yt-dlp" or "pip install yt-dlp"), then restart the helper.');
  const ytError = (stderr) => (stderr.match(/ERROR: (.*)/g) ?? []).pop()?.replace(/^ERROR:\s*(\[youtube\]\s*[\w-]+:\s*)?/, '');
  // 1. Metadata only (a few seconds), so a too-long video is refused before anything is downloaded
  const j = await run('yt-dlp', ['-J', '--no-playlist', '--no-warnings', '--', src.url], 2 * 60_000);
  if (j.code !== 0) throw new HelperError(502, `YouTube refused the video${ytError(j.stderr) ? `: ${ytError(j.stderr)}` : '.'}`);
  let info;
  try { info = JSON.parse(j.stdout); } catch { throw new HelperError(502, 'Could not read the YouTube video details.'); }
  if (info.duration > MAX_SOURCE_SECONDS) throw new HelperError(413, `The video is ${fmtTime(info.duration)} long; the helper only downloads videos up to ${MAX_SOURCE_SECONDS / 60} minutes.`);
  if (!src.range) tooLong(info.duration);
  writeFileSync(join(dir, 'info.json'), j.stdout);
  // 2. Download from those details (no second lookup)
  const r = await run('yt-dlp', [
    '--load-info-json', join(dir, 'info.json'), '--no-warnings', '--no-progress',
    // a video-only H.264 MP4 up to 1080p decodes everywhere and needs no merging; fall back to anything playable
    '-f', 'bv*[vcodec^=avc1][height<=1080][ext=mp4]/bv*[height<=1080][ext=mp4]/b[height<=1080]/bv*/b',
    '--max-filesize', String(MAX_SOURCE_BYTES),
    '-o', join(dir, 'src.%(ext)s'),
  ], 15 * 60_000);
  const file = readdirSync(dir).find((f) => f.startsWith('src.') && !f.endsWith('.part'));
  if (!file) throw new HelperError(502, `YouTube download failed${ytError(r.stderr) ? `: ${ytError(r.stderr)}` : '.'}`);
  return { file: join(dir, file), title: info.title ?? src.id, duration: info.duration ?? null };
}

function tooLong(duration) {
  if (duration && duration > MAX_CLIP_SECONDS + 0.5) {
    throw new HelperError(413, `This video is ${fmtTime(duration)} long. Squat Check analyses up to ${MAX_CLIP_SECONDS} s: enter From and To around the set you want checked.`);
  }
}

async function fetchHttp(src, dir) {
  const dest = join(dir, 'src.bin');
  const max = src.range ? MAX_SOURCE_BYTES : MAX_OUTPUT_BYTES;
  const meta = await download(src.url, dest, max);
  if (/text\/html/i.test(meta.type)) {
    throw new HelperError(422, src.kind === 'drive'
      ? 'Google Drive did not hand over a video. Check that the file is shared as "Anyone with the link" and that it is a video file.'
      : 'The link opened a web page, not a video file. Use a link to the video file itself.');
  }
  const rawName = meta.disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ?? meta.disposition.match(/filename="?([^";]+)"?/i)?.[1]
    ?? meta.finalUrl.pathname.split('/').pop() ?? '';
  let title = rawName;
  try { title = decodeURIComponent(rawName); } catch { /* keep the raw name */ }
  return { file: dest, title: title.replace(/\.[a-z0-9]{2,4}$/i, '') || (src.kind === 'drive' ? `drive-${src.id}` : 'linked-video'), duration: null };
}

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const safeName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video';

/** Produce the file to hand to the app: trimmed to the range and re-encoded when needed, otherwise the source as is. */
async function prepare(src, got, dir) {
  const p = await probe(got.file);
  if (p && !p.codec) throw new HelperError(422, 'The file has no video track.');
  const duration = p?.duration || got.duration || null;
  const browserCodec = !p || ['h264', 'vp8', 'vp9', 'av1'].includes(p.codec);
  const browserContainer = !p || /mp4|mov|webm|matroska/.test(p.container);
  if (!src.range) {
    tooLong(duration);
    if (browserCodec && browserContainer) {
      const ext = p && /webm|matroska/.test(p.container) && !/mp4/.test(p.container) ? 'webm' : 'mp4';
      return { file: got.file, type: ext === 'webm' ? 'video/webm' : 'video/mp4', name: `${safeName(got.title)}.${ext}`, seconds: duration };
    }
  }
  if (!tools.ffmpeg) throw new HelperError(501, src.range ? 'Trimming needs ffmpeg on this computer (e.g. "brew install ffmpeg"), then restart the helper.' : 'This video needs converting for the browser, which needs ffmpeg on this computer.');
  const from = src.range?.from ?? 0;
  let to = src.range?.to ?? duration ?? MAX_CLIP_SECONDS;
  if (duration) {
    if (from >= duration) throw new HelperError(400, `"From" (${fmtTime(from)}) is after the end of the video (${fmtTime(duration)}).`);
    to = Math.min(to, duration);
  }
  const out = join(dir, 'clip.mp4');
  // -ss before -i with re-encoding cuts on the exact frame; H.264 + faststart plays in every browser
  const r = await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(from), '-i', got.file, '-t', String(to - from), '-map', '0:v:0', '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], 10 * 60_000);
  if (r.code !== 0 || !existsSync(out)) throw new HelperError(500, `Trimming failed: ${r.stderr.trim().split('\n').pop() ?? 'ffmpeg error'}`);
  if (statSync(out).size > MAX_OUTPUT_BYTES) throw new HelperError(413, 'The trimmed clip is larger than 200 MB; pick a shorter range.');
  const tag = src.range ? `_${fmtTime(from).replace(':', 'm')}s-${fmtTime(to).replace(':', 'm')}s` : '';
  return { file: out, type: 'video/mp4', name: `${safeName(got.title)}${tag}.mp4`, seconds: to - from };
}

// ---------------------------------------------------------------------------------------------------------------
// Server

function startServer({ port, extraOrigins }) {
  const root = mkdtempSync(join(tmpdir(), 'squat-check-links-'));
  const cache = new Map(); // key -> Promise<{file,type,name,seconds}>
  let queue = Promise.resolve();
  const cleanup = () => { try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ } };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

  const job = (src) => {
    const key = `${src.key}|${src.range ? `${src.range.from}-${src.range.to}` : 'whole'}`;
    if (cache.has(key)) return cache.get(key);
    const p = (queue = queue.catch(() => {}).then(async () => {
      const dir = mkdtempSync(join(root, 'job-'));
      const t0 = Date.now();
      console.log(`fetching ${src.kind} ${src.id ?? src.url}${src.range ? ` [${src.range.from}-${src.range.to} s]` : ''}`);
      try {
        const got = src.kind === 'youtube' ? await fetchYouTube(src, dir) : await fetchHttp(src, dir);
        const out = await prepare(src, got, dir);
        console.log(`  ready in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${out.name} (${(statSync(out.file).size / 1048576).toFixed(1)} MB)`);
        return { ...out, dir };
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw e;
      }
    }));
    cache.set(key, p);
    p.catch((e) => { cache.delete(key); console.log(`  failed: ${e.message}`); });
    while (cache.size > 8) {
      const oldest = cache.keys().next().value;
      cache.get(oldest).then((o) => rmSync(o.dir, { recursive: true, force: true }), () => {});
      cache.delete(oldest);
    }
    return p;
  };

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const cors = origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors, ...headers });
      res.end(JSON.stringify(body));
    };
    if (!originAllowed(origin, req.headers['sec-fetch-site'], extraOrigins)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Requests from ${origin ?? 'this page'} are not allowed. Start the helper with --origin=<that origin> to allow it.` }));
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' });
      res.end();
      return;
    }
    if (req.method !== 'GET') return send(405, { error: 'GET only.' });
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/health') return send(200, { ok: true, app: 'squat-check-link-helper', version: VERSION, ytDlp: tools.ytDlp, ffmpeg: tools.ffmpeg });
    if (url.pathname !== '/fetch') return send(404, { error: 'Not found.' });
    try {
      const src = describeSource(url.searchParams);
      const out = await job(src);
      res.writeHead(200, {
        ...cors,
        'Content-Type': out.type,
        'Content-Length': String(statSync(out.file).size),
        'Cache-Control': 'no-store',
        'X-File-Name': encodeURIComponent(out.name),
        'X-Source-Seconds': out.seconds ? out.seconds.toFixed(3) : '',
        'Access-Control-Expose-Headers': 'X-File-Name, X-Source-Seconds, Content-Length',
      });
      await pipeline(createReadStream(out.file), res);
    } catch (e) {
      const status = e instanceof HelperError ? e.status : 500;
      if (!(e instanceof HelperError)) console.error(e);
      if (!res.headersSent) send(status, { error: e instanceof HelperError ? e.message : `Unexpected error: ${e?.message ?? e}` });
      else res.destroy();
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Squat Check link helper on http://127.0.0.1:${port}`);
    console.log(`  YouTube: ${tools.ytDlp ? `yt-dlp ${tools.ytDlp}` : 'unavailable (install yt-dlp)'} · trimming: ${tools.ffmpeg ? 'ffmpeg found' : 'unavailable (install ffmpeg)'}`);
    console.log('  Leave this running while you use the app; press Ctrl+C to stop. Downloads are deleted when it stops.');
  });
  server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use; try --port=<another>.` : e); process.exit(1); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => process.argv.slice(2).filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
  const port = Number(arg('port')[0] ?? DEFAULT_PORT);
  await detectTools();
  startServer({ port, extraOrigins: arg('origin') });
}
