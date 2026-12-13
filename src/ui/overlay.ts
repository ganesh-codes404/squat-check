// Draws the synchronized overlay for one video frame onto a canvas laid over the <video>.
import type { AnalysisResult, FrameOut, JointName, TrackedPoint } from '../analysis/types';
import type { Assessment } from '../skill/skill';

export interface OverlayToggles { skeleton: boolean; bar: boolean; guides: boolean }

// Drawn over video, so always the dark-theme palette (Mitsuhub tokens): ink points, violet bar.
export const C = {
  observed: '#EEEBE4',
  estimated: '#f2b84b',
  derived: '#A68CFF',
  bar: '#A68CFF',
  barFill: '#7650F5',
  line: 'rgba(238,235,228,0.92)',
  meets: '#3ddc84',
  fails: '#f2566e',
  unsure: '#B4B6B9',
};
const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  result: AnalysisResult,
  assessment: Assessment | null,
  frameIdx: number,
  toggles: OverlayToggles,
) {
  const { width: cw, height: ch } = ctx.canvas;
  ctx.clearRect(0, 0, cw, ch);
  const f = result.frames[frameIdx];
  if (!f) return;
  const s = cw / result.video.width; // video px → canvas px
  const S = (p: { x: number; y: number }) => ({ x: p.x * s, y: p.y * s });
  const lw = Math.max(2, cw / 300);
  const rep = result.reps.find((r) => frameIdx >= r.start && frameIdx <= r.end);
  const nearBottom = rep && Math.abs(frameIdx - rep.bottom) <= 4;

  // Bar path for the current rep (or whole clip so far when between reps)
  if (toggles.bar) {
    const from = rep ? rep.start : 0;
    for (let i = from + 1; i <= frameIdx; i++) {
      const a = result.frames[i - 1].bar, b = result.frames[i].bar;
      if (!a || !b) continue;
      ctx.beginPath();
      ctx.setLineDash(b.source === 'detected' ? [] : [4, 4]);
      ctx.strokeStyle = C.bar;
      ctx.lineWidth = lw;
      ctx.moveTo(a.x * s, a.y * s);
      ctx.lineTo(b.x * s, b.y * s);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (f.bar) {
      ctx.beginPath();
      ctx.setLineDash(f.bar.source === 'detected' ? [] : [6, 6]);
      ctx.strokeStyle = C.bar;
      ctx.lineWidth = lw;
      ctx.arc(f.bar.x * s, f.bar.y * s, f.bar.r * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      dot(ctx, S(f.bar), lw * 2.2, C.barFill, true);
    }
  }

  // Midfoot balance line (the document's vertical line over the middle of the foot)
  if (toggles.guides && f.midfoot) {
    const m = S(f.midfoot);
    ctx.beginPath();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = 'rgba(166,140,255,0.75)';
    ctx.lineWidth = lw * 0.8;
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(m.x, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    diamond(ctx, m, lw * 3, f.midfoot.source === 'derived' ? C.derived : C.estimated);
  }

  if (toggles.skeleton) {
    const chain: JointName[] = ['ear', 'shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe', 'ankle'];
    for (let k = 1; k < chain.length; k++) {
      const a = f.points[chain[k - 1]], b = f.points[chain[k]];
      if (!a || !b) continue;
      const est = a.source !== 'observed' || b.source !== 'observed';
      ctx.beginPath();
      ctx.setLineDash(est ? [5, 5] : []);
      ctx.strokeStyle = est ? 'rgba(242,184,75,0.85)' : C.line;
      ctx.lineWidth = lw;
      ctx.moveTo(a.x * s, a.y * s);
      ctx.lineTo(b.x * s, b.y * s);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const [, p] of Object.entries(f.points) as [JointName, TrackedPoint][]) {
      dot(ctx, S(p), lw * 2.4, p.source === 'observed' ? C.observed : C.estimated, p.source === 'observed');
    }
  }

  // Depth and back-angle guides around the bottom of each rep
  if (toggles.guides && rep && nearBottom) {
    const bf = result.frames[rep.bottom];
    const m = result.metrics[rep.index]?.hip_below_patella_top_pct;
    const finding = assessment?.findings.find((x) => x.rep === rep.index && x.criterion.id === 'depth');
    const color = finding ? (finding.result === 'meets' ? C.meets : finding.result === 'does_not_meet' ? C.fails : C.unsure) : C.unsure;
    const hip = bf.points.hip, knee = bf.points.knee;
    if (m?.extra && hip && knee) {
      const y = Number(m.extra.knee_top_y) * s;
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.moveTo(Math.min(hip.x, knee.x) * s - 30 * lw, y);
      ctx.lineTo(Math.max(hip.x, knee.x) * s + 30 * lw, y);
      ctx.stroke();
      dot(ctx, S(hip), lw * 3.5, color, true);
      // A metric with no value (e.g. a rep cut off by the start or end of the video) is not judged: say so, don't print 0 %.
      const text = m.value === null || m.value === undefined
        ? `Rep ${rep.index} bottom: depth not judged${rep.bottomConfirmed === false ? ' (rep cut off)' : ''}`
        : `Rep ${rep.index} bottom: hip ${m.value >= 0 ? 'below' : 'above'} kneecap line (${Math.abs(m.value).toFixed(0)}% thigh)`;
      label(ctx, text, 12 * lw / 2, ch - 16 * lw, color, lw);
    }
    const ba = result.metrics[rep.index]?.back_angle_bottom_deg;
    if (ba?.value != null && hip) label(ctx, `Back angle ${ba.value.toFixed(0)}°`, 12 * lw / 2, ch - 30 * lw, C.observed, lw);
  }
  if (rep) {
    const phase = frameIdx < rep.bottom - 4 ? 'going down' : frameIdx > rep.bottom + 4 ? 'coming up' : 'bottom';
    label(ctx, `REP ${rep.index} · ${phase.toUpperCase()}`, 12 * lw / 2, 22 * lw / 2 + 8, C.observed, lw);
  }
}

export function dot(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, r: number, color: string, filled: boolean) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.5, r / 2.5);
  if (filled) {
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(14,15,16,0.75)';
    ctx.stroke();
  } else {
    ctx.strokeStyle = color;
    ctx.stroke();
  }
}

function diamond(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, r: number, color: string) {
  ctx.beginPath();
  ctx.moveTo(p.x, p.y - r);
  ctx.lineTo(p.x + r, p.y);
  ctx.lineTo(p.x, p.y + r);
  ctx.lineTo(p.x - r, p.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** A mono annotation on a dark plate with an accent tick, like the drawings' callouts. */
export function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, lw: number) {
  const size = Math.max(12, lw * 5.5);
  ctx.font = `500 ${size}px ${MONO}`;
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(22,23,25,0.8)';
  ctx.fillRect(x - 6, y - size, w + 12, size * 1.45);
  ctx.fillStyle = '#7650F5';
  ctx.fillRect(x - 6, y - size, Math.max(2, lw * 0.8), size * 1.45);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/**
 * Live camera frame: the lifter's near-side chain from raw pose points (normalised), hollow where
 * the model isn't sure, plus the plate circle. `s` maps video px → canvas px.
 */
export function drawLivePose(
  ctx: CanvasRenderingContext2D,
  pose: { x: number; y: number; visibility?: number }[] | null,
  side: 0 | 1,
  plate: { x: number; y: number; r: number } | null,
  video: { width: number; height: number },
  minVis: number,
  show: { skeleton: boolean; plate: boolean },
) {
  const { width: cw, height: ch } = ctx.canvas;
  ctx.clearRect(0, 0, cw, ch);
  const s = cw / video.width;
  const lw = Math.max(2, cw / 300);
  if (show.plate && plate) {
    ctx.beginPath();
    ctx.strokeStyle = C.bar;
    ctx.lineWidth = lw;
    ctx.arc(plate.x * s, plate.y * s, plate.r * s, 0, Math.PI * 2);
    ctx.stroke();
    dot(ctx, { x: plate.x * s, y: plate.y * s }, lw * 2.2, C.barFill, true);
  }
  if (!show.skeleton || !pose) return;
  const IDX: Record<string, [number, number]> = { ear: [7, 8], shoulder: [11, 12], hip: [23, 24], knee: [25, 26], ankle: [27, 28], heel: [29, 30], toe: [31, 32] };
  const chain = ['ear', 'shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe', 'ankle'];
  const P = (j: string) => { const l = pose[IDX[j][side]]; return { x: l.x * video.width * s, y: l.y * video.height * s, ok: (l.visibility ?? 0) >= minVis && l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1 }; };
  for (let k = 1; k < chain.length; k++) {
    const a = P(chain[k - 1]), b = P(chain[k]);
    ctx.beginPath();
    ctx.setLineDash(a.ok && b.ok ? [] : [5, 5]);
    ctx.strokeStyle = a.ok && b.ok ? C.line : 'rgba(242,184,75,0.85)';
    ctx.lineWidth = lw;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const j of Object.keys(IDX)) { const p = P(j); dot(ctx, p, lw * 2.4, p.ok ? C.observed : C.estimated, p.ok); }
}

export function frameAt(result: AnalysisResult, t: number): number {
  const fps = result.quality.analysisFps;
  return Math.max(0, Math.min(result.frames.length - 1, Math.round(t * fps - 0.5)));
}

export type { FrameOut };
