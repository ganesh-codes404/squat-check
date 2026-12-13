// Video links: YouTube, Google Drive, Dropbox and direct video-file links.
//
// A web page can download a file from another site only if that site allows it (CORS). Dropbox's file host and
// many direct links do; YouTube (no plain video file) and Google Drive (no CORS header) do not. Those go through
// the optional link helper (scripts/link-helper.mjs), a small server on the user's own computer that downloads
// the video, trims it to a From/To range with ffmpeg, and hands the file to this page. Either way the result is
// an ordinary File, analysed exactly like an upload.
import { LIMITS } from './limits';

export type LinkKind = 'youtube' | 'drive' | 'dropbox' | 'direct';

export interface ParsedLink {
  kind: LinkKind;
  /** YouTube video id or Google Drive file id */
  id?: string;
  /** the address fetched (Dropbox: rewritten to its direct file host) */
  url: string;
  /** shown to the user, e.g. "YouTube" */
  label: string;
  /** a start time carried in the link itself (YouTube ?t=) */
  startSeconds?: number;
}

export interface LinkRange { from: number | null; to: number | null }

export const DEFAULT_HELPER_URL = 'http://127.0.0.1:8765';

export class LinkError extends Error {}

/** "83", "83.5", "1:23", "01:02:03" → seconds; '' → null. */
export function parseTimeField(text: string): number | null {
  const s = text.trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  if (!m) throw new LinkError(`"${s}" is not a time. Use seconds (75) or minutes:seconds (1:15).`);
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** YouTube's t= / start= value: "83", "83s", "1m23s", "1h2m3s". */
export function parseYouTubeTime(v: string | null): number | null {
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v);
  const m = v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export function parseLink(input: string): ParsedLink {
  const raw = input.trim();
  if (!raw) throw new LinkError('Paste a link first.');
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new LinkError("That doesn't look like a web link.");
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LinkError('Only web links (https://…) are supported.');
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');

  if (['youtube.com', 'youtu.be', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) {
    let id: string | null = null;
    if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? null;
    else if (u.pathname === '/watch') id = u.searchParams.get('v');
    else id = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/)?.[1] ?? null;
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) throw new LinkError("That YouTube link doesn't point to a single video. Open the video and copy its link (Share → Copy link).");
    const t = parseYouTubeTime(u.searchParams.get('t') ?? u.searchParams.get('start'));
    return { kind: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}`, label: 'YouTube', ...(t !== null ? { startSeconds: t } : {}) };
  }

  if (['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com'].includes(host)) {
    if (/\/folders\//.test(u.pathname)) throw new LinkError('That is a Google Drive folder. Open the video file itself and use Share → Copy link.');
    const id = u.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/)?.[1] ?? u.searchParams.get('id');
    if (!id || !/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new LinkError("That Google Drive link isn't a link to a single file. Open the video file and use Share → Copy link.");
    return { kind: 'drive', id, url: `https://drive.google.com/file/d/${id}/view`, label: 'Google Drive' };
  }

  if (['dropbox.com', 'dl.dropbox.com', 'dl.dropboxusercontent.com'].includes(host)) {
    if (/^\/(home|work)\b/.test(u.pathname) || /\/scl\/fo\//.test(u.pathname)) throw new LinkError('That is a Dropbox folder or page. Use the share link of the video file itself.');
    const d = new URL(u.toString());
    d.protocol = 'https:';
    d.hostname = 'dl.dropboxusercontent.com'; // the file host; it allows browser downloads (CORS)
    d.searchParams.delete('raw');
    d.searchParams.set('dl', '1');
    return { kind: 'dropbox', url: d.toString(), label: 'Dropbox' };
  }

  if (u.protocol !== 'https:') throw new LinkError('Use an https:// link (browsers block downloads from http:// addresses on secure pages).');
  return { kind: 'direct', url: u.toString(), label: u.hostname };
}

/** Check and complete a From/To range against the app's duration limits. */
export function normaliseRange(r: LinkRange): LinkRange {
  let { from, to } = r;
  if (from === null && to === null) return r;
  if (from === null) from = 0;
  if (to === null) to = from + LIMITS.maxSeconds;
  if (to <= from) throw new LinkError('"To" must be later than "From".');
  if (to - from > LIMITS.maxSeconds) throw new LinkError(`Pick at most ${LIMITS.maxSeconds} seconds between From and To.`);
  if (to - from < LIMITS.minSeconds) throw new LinkError(`Pick at least ${LIMITS.minSeconds} seconds between From and To.`);
  return { from, to };
}

export interface HelperStatus { ok: boolean; ytDlp?: string | null; ffmpeg?: boolean }

export async function checkHelper(base: string, timeoutMs = 2500): Promise<HelperStatus> {
  try {
    const r = await fetch(`${base.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json();
    return j?.app === 'squat-check-link-helper' ? { ok: true, ytDlp: j.ytDlp, ffmpeg: j.ffmpeg } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export type LinkProgress = { phase: 'helper'; seconds: number } | { phase: 'download'; received: number; total: number | null };

const HELPER_HINT = 'Start the link helper on this computer with "npm run link-helper" (see 03 Video links below), or download the video and upload the file.';

/** Download the linked video (directly, or through the link helper) and return it as a File. */
export async function fetchLinkedVideo(
  link: ParsedLink,
  rangeIn: LinkRange,
  helperUrl: string,
  onProgress: (p: LinkProgress) => void,
  signal?: AbortSignal,
): Promise<File> {
  const range = normaliseRange(rangeIn);
  const trimmed = range.from !== null;
  const needsHelper = link.kind === 'youtube' || link.kind === 'drive' || trimmed;
  const base = helperUrl.replace(/\/$/, '');

  if (!needsHelper) {
    try {
      const res = await fetch(link.url, { signal });
      return await readVideo(res, link, onProgress);
    } catch (e) {
      if (e instanceof LinkError || signal?.aborted) throw e;
      // A TypeError here is a CORS refusal or a network failure: the helper can fetch it instead.
      if (!(await checkHelper(base)).ok) {
        throw new LinkError(`${link.label} doesn't let web pages download its files directly. ${HELPER_HINT}`);
      }
    }
  } else if (!(await checkHelper(base)).ok) {
    const why = link.kind === 'youtube' ? 'YouTube links' : link.kind === 'drive' ? 'Google Drive links' : 'Trimming (From/To)';
    throw new LinkError(`${why} need the link helper, and it isn't running at ${base}. ${HELPER_HINT}`);
  }

  const q = new URLSearchParams();
  if (link.kind === 'youtube' || link.kind === 'drive') { q.set('kind', link.kind); q.set('id', link.id!); } else { q.set('kind', 'url'); q.set('url', link.url); }
  if (trimmed) { q.set('from', String(range.from)); q.set('to', String(range.to)); }
  const t0 = performance.now();
  const timer = setInterval(() => onProgress({ phase: 'helper', seconds: (performance.now() - t0) / 1000 }), 500);
  onProgress({ phase: 'helper', seconds: 0 });
  let res: Response;
  try {
    res = await fetch(`${base}/fetch?${q}`, { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new LinkError(`Lost contact with the link helper at ${base}. Is it still running?`);
  } finally {
    clearInterval(timer);
  }
  if (!res.ok) {
    let msg = `The link helper answered with HTTP ${res.status}.`;
    try { msg = (await res.json()).error ?? msg; } catch { /* keep */ }
    throw new LinkError(msg);
  }
  return readVideo(res, link, onProgress);
}

async function readVideo(res: Response, link: ParsedLink, onProgress: (p: LinkProgress) => void): Promise<File> {
  if (!res.ok) throw new LinkError(`${link.label} answered with HTTP ${res.status}. Check that the link is public and still works.`);
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('text/') || type.includes('html') || type.includes('json')) {
    throw new LinkError('The link opened a web page, not a video file. Use a link to the video file itself.');
  }
  const total = Number(res.headers.get('content-length')) || null;
  if (total && total > LIMITS.maxBytes) throw new LinkError(`The video is ${(total / 1048576).toFixed(0)} MB; the limit is ${LIMITS.maxBytes / 1048576} MB. Trim it or pick a shorter range.`);
  const reader = res.body?.getReader();
  if (!reader) throw new LinkError('Could not read the video from the link.');
  const chunks: BlobPart[] = [];
  let received = 0;
  onProgress({ phase: 'download', received, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > LIMITS.maxBytes) { await reader.cancel(); throw new LinkError(`The video is larger than ${LIMITS.maxBytes / 1048576} MB. Trim it or pick a shorter range.`); }
    chunks.push(value as BlobPart);
    onProgress({ phase: 'download', received, total });
  }
  const name = fileName(res, link);
  const ext = name.split('.').pop()!.toLowerCase();
  const mime = type.startsWith('video/') ? type : ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
  return new File(chunks, name, { type: mime });
}

function fileName(res: Response, link: ParsedLink): string {
  const fromHelper = res.headers.get('x-file-name');
  let name = '';
  if (fromHelper) { try { name = decodeURIComponent(fromHelper); } catch { name = fromHelper; } }
  if (!name) {
    const cd = res.headers.get('content-disposition') ?? '';
    name = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ?? cd.match(/filename="?([^";]+)"?/i)?.[1] ?? '';
    if (!name) { try { name = decodeURIComponent(new URL(link.url).pathname.split('/').pop() ?? ''); } catch { name = ''; } }
  }
  name = name.replace(/[\\/:*?"<>|]+/g, ' ').trim();
  if (!name) name = 'linked-video';
  if (!/\.(mp4|mov|webm|m4v)$/i.test(name)) name += '.mp4';
  return name;
}
