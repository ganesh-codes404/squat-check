// Orchestrates one analysis run in the browser: validate → load → pose + bar → process.
import { captureFrames, getLandmarker, mirroredPoses } from './capture';
import { applyMirrorCheck, processFrames } from './process';
import type { AnalysisResult } from './types';
import type { Skill } from '../skill/skill';

export const LIMITS = {
  maxBytes: 200 * 1024 * 1024,
  maxSeconds: 60,
  minSeconds: 2,
  extensions: ['mp4', 'mov', 'webm', 'm4v'],
  analysisFps: 30,
};

export type Stage = 'load' | 'model' | 'pose' | 'analyse';
export type Progress = (stage: Stage, fraction?: number) => void;

export class UserFacingError extends Error {}

function waitFor(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = () => { cleanup(); resolve(); };
    const bad = () => { cleanup(); reject(new UserFacingError('Your browser could not decode this video. Try exporting it as an H.264 MP4, or use Chrome.')); };
    const cleanup = () => { video.removeEventListener(event, ok); video.removeEventListener('error', bad); };
    video.addEventListener(event, ok);
    video.addEventListener('error', bad);
  });
}

/**
 * Browser recordings in WebM (MediaRecorder) carry no duration: the element reports Infinity until
 * it has seen the end. Seeking far past the end makes it scan the file and fill the duration in.
 */
async function ensureDuration(video: HTMLVideoElement): Promise<void> {
  if (Number.isFinite(video.duration) && video.duration > 0) return;
  await new Promise<void>((resolve) => {
    const done = () => { video.removeEventListener('durationchange', check); clearTimeout(timer); resolve(); };
    const check = () => { if (Number.isFinite(video.duration)) done(); };
    const timer = setTimeout(done, 8000);
    video.addEventListener('durationchange', check);
    video.currentTime = 1e101;
  });
  await new Promise<void>((resolve) => { video.addEventListener('seeked', () => resolve(), { once: true }); video.currentTime = 0; });
  if (!Number.isFinite(video.duration)) throw new UserFacingError('Your browser could not read the length of this recording. Try again, or record with your phone\'s camera app and upload the file.');
}

export async function analyzeVideo(file: File, skill: Skill, onProgress: Progress): Promise<AnalysisResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!file.type.startsWith('video/') && !LIMITS.extensions.includes(ext))
    throw new UserFacingError(`"${file.name}" is not a supported video. Use MP4, MOV or WebM.`);
  if (file.size > LIMITS.maxBytes) throw new UserFacingError('This file is larger than 200 MB. Trim it to the squat set and try again.');

  onProgress('load', 0);
  const t0 = performance.now();
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = URL.createObjectURL(file);
  const src = video.src;
  try {
    await waitFor(video, 'loadeddata');
    if (!video.videoWidth) throw new UserFacingError('This file has no video track we can read.');
    await ensureDuration(video);
    if (video.duration > LIMITS.maxSeconds) throw new UserFacingError(`This video is ${Math.round(video.duration)} s long. Please trim it to ${LIMITS.maxSeconds} s or less (just the set you want checked).`);
    if (video.duration < LIMITS.minSeconds) throw new UserFacingError('This video is too short to contain a full squat.');
    onProgress('load', 1);

    onProgress('model', 0);
    const { lm, delegate } = await getLandmarker();
    // VIDEO mode tracks the person from frame to frame, and that state outlives a video: without a reset, the
    // first frames of this analysis would be tracked from the previous video or the live camera, so the same
    // file analysed twice gave slightly different results. setOptions rebuilds the graph (the model stays loaded).
    await lm.setOptions({ runningMode: 'VIDEO' });
    onProgress('model', 1);
    const t1 = performance.now();

    const cap = await captureFrames(video, lm, LIMITS.analysisFps, (done, total) => onProgress('pose', done / total));
    const t2 = performance.now();
    onProgress('analyse', 0);
    const result = processFrames(
      cap.frames,
      { name: file.name, width: video.videoWidth, height: video.videoHeight, duration: video.duration },
      skill.measurement,
      { fps: LIMITS.analysisFps, delegate, secondPersonFrames: cap.secondPersonFrames },
    );
    // Mirror check on the frames around each bottom (see applyMirrorCheck).
    const t3 = performance.now();
    if (result.reps.length) {
      const idx = [...new Set(result.reps.flatMap((r) => [r.bottom - 1, r.bottom, r.bottom + 1]))].filter((i) => cap.frames[i]);
      try {
        const poses = await mirroredPoses(video, idx.map((i) => cap.frames[i].t), delegate);
        applyMirrorCheck(result, cap.frames, new Map(idx.map((i, k) => [i, poses[k]])), skill.measurement);
      } catch (e) {
        result.quality.warnings.push(`The mirror check could not run in this browser (${String((e as Error).message ?? e)}); uncertainties do not include it.`);
      }
    }
    result.timings = { load_model_s: (t1 - t0) / 1000, pose_and_bar_s: (t2 - t1) / 1000, process_s: (t3 - t2) / 1000, mirror_check_s: (performance.now() - t3) / 1000 };
    onProgress('analyse', 1);
    return result;
  } finally {
    // Release the decoder and the file now rather than at garbage collection, also when the analysis fails.
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(src);
  }
}
