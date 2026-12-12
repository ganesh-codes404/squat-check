// Draws the synchronized overlay for one video frame onto a canvas laid over the <video>.
import type { AnalysisResult, FrameOut, JointName, TrackedPoint } from '../analysis/types';
import type { Assessment } from '../skill/skill';

export interface OverlayToggles { skeleton: boolean; bar: boolean; guides: boolean }

const C = {
  observed: '#22d3ee',
  estimated: '#fbbf24',
  derived: '#e879f9',
  bar: '#4ade80',
  line: 'rgba(255,255,255,0.9)',
  meets: '#22c55e',
  fails: '#ef4444',
  unsure: '#a8a29e',
};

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
      dot(ctx, S(f.bar), lw * 2.2, C.bar, true);
    }
  }

  // Midfoot balance line (the document's vertical line over the middle of the foot)
  if (toggles.guides && f.midfoot) {
    const m = S(f.midfoot);
    ctx.beginPath();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = 'rgba(232,121,249,0.8)';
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
      ctx.strokeStyle = est ? 'rgba(251,191,36,0.85)' : C.line;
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
      label(ctx, `Rep ${rep.index} bottom: hip ${m.value! >= 0 ? 'below' : 'above'} kneecap line (${Math.abs(m.value!).toFixed(0)}% thigh)`, 12 * lw / 2, ch - 16 * lw, color, lw);
    }
    const ba = result.metrics[rep.index]?.back_angle_bottom_deg;
    if (ba?.value != null && hip) label(ctx, `Back angle ${ba.value.toFixed(0)}°`, 12 * lw / 2, ch - 30 * lw, '#fff', lw);
  }
  if (rep) {
    const phase = frameIdx < rep.bottom - 4 ? 'going down' : frameIdx > rep.bottom + 4 ? 'coming up' : 'bottom';
    label(ctx, `Rep ${rep.index} · ${phase}`, 12 * lw / 2, 22 * lw / 2 + 8, '#fff', lw);
  }
}

function dot(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, r: number, color: string, filled: boolean) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.5, r / 2.5);
  if (filled) {
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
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

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, lw: number) {
  const size = Math.max(12, lw * 6);
  ctx.font = `600 ${size}px ui-sans-serif, system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(x - 6, y - size, w + 12, size * 1.4);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export function frameAt(result: AnalysisResult, t: number): number {
  const fps = result.quality.analysisFps;
  return Math.max(0, Math.min(result.frames.length - 1, Math.round(t * fps - 0.5)));
}

export type { FrameOut };
