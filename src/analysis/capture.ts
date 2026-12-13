// Browser-only: steps through the video frame by frame, runs MediaPipe pose and the plate tracker.
import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { detectHub, PlateTracker, toGray, type PoseHint } from './bar';
import type { RawFrame } from './types';

let cached: Promise<{ lm: PoseLandmarker; delegate: string }> | null = null;
let cachedImage: Promise<PoseLandmarker> | null = null;
// VIDEO mode needs timestamps that only ever increase, across every video and live session in this tab.
let lastTs = 0;
/** A timestamp (ms) for the pose model that is never earlier than the previous one. */
export function monotonicTs(ms: number): number {
  lastTs = Math.max(lastTs + 1, Math.round(ms));
  return lastTs;
}
/** Where a new video or live session should start its timestamps: a clear gap after the last one. */
export function timestampBase(): number {
  return lastTs + 1000;
}

/** Loads the pose model once. Tries the GPU first, falls back to CPU (e.g. headless browsers). */
export function getLandmarker(): Promise<{ lm: PoseLandmarker; delegate: string }> {
  if (cached) return cached;
  cached = (async () => {
    const base = import.meta.env.BASE_URL;
    const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe/wasm`);
    const forced = new URLSearchParams(location.search).get('delegate');
    const order: ('GPU' | 'CPU')[] = forced === 'CPU' ? ['CPU'] : ['GPU', 'CPU'];
    let lastErr: unknown;
    for (const delegate of order) {
      try {
        const lm = await PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${base}models/pose_landmarker_heavy.task`, delegate },
          runningMode: 'VIDEO',
          numPoses: 2,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        return { lm, delegate };
      } catch (e) {
        lastErr = e;
      }
    }
    cached = null;
    throw new Error(`The pose model could not start in this browser (${String(lastErr)}).`);
  })();
  return cached;
}

function seek(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, 3000);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

/** Pick the person with the largest vertical extent (the lifter, usually nearest the camera). */
export const hipMid = (p: NormalizedLandmark[]) => ({ x: (p[23].x + p[24].x) / 2, y: (p[23].y + p[24].y) / 2 });

/**
 * The lifter: the largest person in frame, but once tracking, prefer the person whose hips
 * are nearest last frame's (unless much smaller), so a second detection can't steal the track.
 */
export function pickLifter(poses: NormalizedLandmark[][], prev: { x: number; y: number } | null): NormalizedLandmark[] | null {
  if (!poses.length) return null;
  const height = (p: NormalizedLandmark[]) => { const ys = p.map((l) => l.y); return Math.max(...ys) - Math.min(...ys); };
  const largest = poses.reduce((a, b) => (height(b) > height(a) ? b : a));
  if (!prev || poses.length === 1) return largest;
  const dist = (p: NormalizedLandmark[]) => Math.hypot(hipMid(p).x - prev.x, hipMid(p).y - prev.y);
  const nearest = poses.reduce((a, b) => (dist(b) < dist(a) ? b : a));
  return height(nearest) >= 0.6 * height(largest) ? nearest : largest;
}

/** Where to look for the plate (canvas px): the bar sits on the upper back, so around the shoulders. */
export function plateHint(pose: NormalizedLandmark[], cw: number, ch: number): PoseHint {
  const P = (k: number) => ({ x: pose[k].x * cw, y: pose[k].y * ch });
  const mid = (a: number, b: number) => ({ x: (P(a).x + P(b).x) / 2, y: (P(a).y + P(b).y) / 2 });
  const sh = mid(11, 12), hip = mid(23, 24), ank = mid(27, 28);
  const legLen = Math.hypot(hip.x - ank.x, hip.y - ank.y);
  return { legLen, upper: { x0: sh.x - 0.45 * legLen, x1: sh.x + 0.45 * legLen, y0: sh.y - 0.4 * legLen, y1: sh.y + 0.35 * legLen } };
}

export interface CaptureOutput {
  frames: RawFrame[];
  secondPersonFrames: number;
}

export async function captureFrames(
  video: HTMLVideoElement,
  lm: PoseLandmarker,
  fps: number,
  onProgress: (done: number, total: number) => void,
): Promise<CaptureOutput> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.min(1, 640 / Math.max(vw, vh)); // plate tracking runs on a ≤640px copy
  const cw = Math.round(vw * scale);
  const ch = Math.round(vh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const tracker = new PlateTracker();
  // The sleeve end is small (about a tenth of the plate's radius), so it is looked for in a full-resolution crop.
  const hubCanvas = document.createElement('canvas');
  const hubCtx = hubCanvas.getContext('2d', { willReadFrequently: true })!;
  const total = Math.max(1, Math.floor(video.duration * fps));
  const frames: RawFrame[] = [];
  let secondPersonFrames = 0;
  let prevHip: { x: number; y: number } | null = null;
  const base = timestampBase();

  for (let i = 0; i < total; i++) {
    const t = Math.min(video.duration - 0.001, (i + 0.5) / fps);
    await seek(video, t);
    ctx.drawImage(video, 0, 0, cw, ch);
    const res = lm.detectForVideo(video, monotonicTs(base + t * 1000));
    if (res.landmarks.length > 1) secondPersonFrames++;
    const pose = pickLifter(res.landmarks, prevHip);
    if (pose) prevHip = hipMid(pose);
    let packed: Float32Array | null = null;
    let hint: PoseHint | null = null;
    if (pose) {
      packed = new Float32Array(33 * 4);
      pose.forEach((l, k) => packed!.set([l.x, l.y, l.z, l.visibility ?? 0], k * 4));
      hint = plateHint(pose, cw, ch);
    }
    const gray = toGray(ctx.getImageData(0, 0, cw, ch).data, cw, ch);
    const c = tracker.update(gray, cw, ch, hint);
    let hub: { x: number; y: number } | null = null;
    if (c) {
      const px = c.x / scale, py = c.y / scale, pr = c.r / scale;
      const half = Math.ceil(0.6 * pr);
      const sx = Math.max(0, Math.round(px - half)), sy = Math.max(0, Math.round(py - half));
      const sw = Math.min(vw - sx, 2 * half), sh = Math.min(vh - sy, 2 * half);
      if (sw > 20 && sh > 20) {
        hubCanvas.width = sw; hubCanvas.height = sh;
        hubCtx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
        const h = detectHub(toGray(hubCtx.getImageData(0, 0, sw, sh).data, sw, sh), sw, sh, { x: px - sx, y: py - sy, r: pr });
        if (h) hub = { x: h.x + sx, y: h.y + sy };
      }
    }
    frames.push({
      t,
      lm: packed,
      bar: c ? { x: c.x / scale, y: c.y / scale, r: c.r / scale, coverage: c.coverage, hub } : null,
    });
    if (i % 3 === 0 || i === total - 1) onProgress(i + 1, total);
  }
  return { frames, secondPersonFrames };
}

/** Same model in IMAGE mode (no tracking between calls), for one-off checks on single frames. */
function getImageLandmarker(delegate: string): Promise<PoseLandmarker> {
  if (cachedImage) return cachedImage;
  cachedImage = (async () => {
    const base = import.meta.env.BASE_URL;
    const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe/wasm`);
    return PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${base}models/pose_landmarker_heavy.task`, delegate: delegate as 'GPU' | 'CPU' },
      runningMode: 'IMAGE',
      numPoses: 2,
    });
  })();
  cachedImage.catch(() => { cachedImage = null; });
  return cachedImage;
}

// Left/right landmark index pairs (MediaPipe pose, 33 points).
const LR_PAIRS = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];

/**
 * Runs the pose model on the MIRRORED picture at each time, then maps the points back to the
 * original picture (x → 1 − x, left/right labels swapped). A model that is consistent gives the
 * same points either way; the difference is a direct measure of its uncertainty on this video.
 * (Caught on a mirrored copy of the sample: the hip moved ~40% of thigh length relative to the knee.)
 */
export async function mirroredPoses(video: HTMLVideoElement, times: number[], delegate: string): Promise<(Float32Array | null)[]> {
  const lm = await getImageLandmarker(delegate);
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.min(1, 640 / Math.max(vw, vh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vw * scale);
  canvas.height = Math.round(vh * scale);
  const ctx = canvas.getContext('2d')!;
  const out: (Float32Array | null)[] = [];
  for (const t of times) {
    await seek(video, t);
    ctx.setTransform(-1, 0, 0, 1, canvas.width, 0);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const pose = pickLifter(lm.detect(canvas).landmarks, null);
    if (!pose) { out.push(null); continue; }
    const packed = new Float32Array(33 * 4);
    pose.forEach((l, k) => packed.set([1 - l.x, l.y, l.z, l.visibility ?? 0], k * 4));
    for (const [a, b] of LR_PAIRS) {
      const A = packed.slice(a * 4, a * 4 + 4), B = packed.slice(b * 4, b * 4 + 4);
      packed.set(B, a * 4); packed.set(A, b * 4);
    }
    out.push(packed);
  }
  return out;
}
