// The Analyse landing: display headline, calls to action and an annotated drawing of the six checks.
import { useState, type ReactNode } from 'react';
import type { Skill } from '../skill/skill';
import { Arrow } from './chrome';

export const CHECKS: { id: string; short: string }[] = [
  { id: 'depth', short: 'Depth' },
  { id: 'bar_over_midfoot', short: 'Bar over midfoot' },
  { id: 'bar_path_vertical', short: 'Bar path' },
  { id: 'back_angle', short: 'Back angle' },
  { id: 'knee_position', short: 'Knee vs toe' },
  { id: 'hip_drive', short: 'Hip drive' },
];

export function Hero(props: { skill: Skill; onUpload: () => void; onLive: () => void; maxSeconds: number; notice?: ReactNode; link: ReactNode }) {
  const [hl, setHl] = useState<number | null>(null);
  const pages = (id: string) => [...new Set(props.skill.criteria.find((c) => c.id === id)?.sources.map((s) => s.page) ?? [])].sort((a, b) => a - b);
  const allPages = props.skill.criteria.flatMap((c) => c.sources.map((s) => s.page));
  const quotes = props.skill.criteria.reduce((n, c) => n + c.sources.length, 0);
  return (
    <section className="relative isolate">
      <div className="blueprint blueprint-fade absolute inset-0 -z-10" />
      <div className="mx-auto grid max-w-[1440px] grid-cols-12 gap-x-6 px-[clamp(20px,4vw,56px)] pt-[clamp(28px,5vh,64px)]">
        <p className="eyebrow col-span-12 mb-[clamp(18px,3vh,36px)]">Side-view squat analysis / runs in your browser</p>
        {props.notice && <div className="col-span-12 mb-6">{props.notice}</div>}

        <div className="col-span-12 lg:col-span-7">
          <h1 className="display relative border-l border-line pl-6 text-[clamp(52px,7.2vw,124px)] text-ink">
            <span className="block overflow-hidden pb-[.02em]"><span className="rise inline-block">Every rep,</span></span>
            <span className="block overflow-hidden pb-[.02em] pl-[.9em]"><span className="rise rise-2 inline-block">measured</span></span>
            <span className="block overflow-hidden pb-[.02em]"><span className="rise rise-3 display-outline inline-block">against the</span></span>
            <span className="block overflow-hidden pb-[.02em] pl-[.9em]"><span className="rise rise-4 inline-block">standard.</span></span>
            <span className="absolute -bottom-7 left-6 flex w-[min(78%,560px)] items-center gap-2 font-mono text-[11px] tracking-[.02em] text-accent-ink normal-case" aria-hidden="true">
              <span className="h-px flex-1 bg-accent" /> {CHECKS.length} checks · {quotes} cited quotes <span className="h-px flex-1 bg-accent" />
            </span>
          </h1>

          <div className="fade-in mt-16 pl-6">
            <p className="max-w-[46ch] text-[clamp(16px,1.2vw,18.5px)] leading-[1.55] text-ink-2">
              Film your squat from the side, or point your camera at the rack. Squat Check tracks your body and the bar, finds every rep, and checks it against <i>The Squat</i> with the page it came from. When the video can't show something, it says so instead of guessing.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <button className="btn btn-lg btn-primary" onClick={props.onUpload} data-testid="upload-cta">Upload a video <Arrow /></button>
              <button className="btn btn-lg btn-ghost" onClick={props.onLive} data-testid="live-cta">
                <span className="live-dot" /> Use live camera
              </button>
            </div>
            <p className="mono-label mt-4">MP4 · MOV · WebM — up to {props.maxSeconds} s and 200 MB — or drop a file anywhere on this page. Your video never leaves this device.</p>
            {props.link}
          </div>
        </div>

        <figure className="fade-in relative col-span-12 m-0 mt-12 lg:col-span-5 lg:mt-0" aria-label="The six checks, drawn on a squat">
          <SquatFigure hl={hl} setHl={setHl} />
          <ol className="bom mt-2 grid grid-cols-1 gap-x-4 min-[480px]:grid-cols-2 sm:absolute sm:left-0 sm:top-0 sm:mt-0 sm:block">
            {CHECKS.map((c, i) => (
              <li key={c.id} className={hl === i + 1 ? 'hl' : ''} onMouseEnter={() => setHl(i + 1)} onMouseLeave={() => setHl(null)} tabIndex={0} onFocus={() => setHl(i + 1)} onBlur={() => setHl(null)}>
                <b>{i + 1}</b><span>{c.short} <span className="text-ink-3">p.{pages(c.id).join(', ')}</span></span>
              </li>
            ))}
          </ol>
          <dl className="mt-3 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 font-mono text-[12px] text-ink-3 sm:absolute sm:bottom-[2%] sm:right-0 sm:mt-0">
            <dt>Fig. 1</dt><dd className="m-0 text-right text-ink-2">Side view, bottom</dd>
            <dt>Checks per rep</dt><dd className="m-0 text-right text-accent-ink">{CHECKS.length}</dd>
            <dt>Source pages</dt><dd className="m-0 text-right text-ink-2">p.{Math.min(...allPages)}–{Math.max(...allPages)}</dd>
          </dl>
        </figure>
      </div>

      <div className="fade-in mt-[clamp(28px,5vh,56px)] border-t border-line">
        <div className="mx-auto grid max-w-[1440px] grid-cols-2 px-[clamp(20px,4vw,56px)] md:grid-cols-4">
          {[
            ['Checks', `${CHECKS.length} per rep, side view`],
            ['Standard', `The Squat · ${quotes} quotes verified`],
            ['Processing', 'In this browser · $0 per video'],
            ['AI coach', 'Local Qwen · optional'],
          ].map(([k, v], i) => (
            <div key={k} className={`flex flex-col gap-0.5 py-3.5 pb-4 ${i % 2 === 1 || i > 0 ? 'pl-5 shadow-[inset_1px_0_0_var(--border)]' : ''} ${i === 2 ? 'max-md:pl-0 max-md:shadow-none' : ''}`}>
              <span className="font-mono text-[12px] text-ink-3">{k}</span>
              <span className="text-[14px] font-medium text-ink">{i === 2 && <span className="live-dot mr-2 align-[1px]" />}{v}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * A lifter at the bottom of a squat, facing left, drawn as the app measures it: the near-side
 * joint chain, the plate on the bar, the midfoot centre line, the kneecap line and the back angle.
 */
function SquatFigure({ hl, setHl }: { hl: number | null; setHl: (n: number | null) => void }) {
  const on = (n: number) => (hl === n ? 'hl' : '');
  const acc = (n: number, base: string) => (hl === n ? 'ln-accent' : base);
  const J = { ear: [208, 240], sh: [252, 284], hip: [348, 392], knee: [214, 372], ank: [292, 470], heel: [306, 492], toe: [212, 494], elb: [290, 312], hand: [262, 274] };
  const bar = [260, 268];
  const midX = (J.heel[0] + J.toe[0]) / 2;
  const kneeTopY = J.knee[1] - 22;
  const torso = Math.atan2(J.sh[1] - J.hip[1], J.sh[0] - J.hip[0]);
  const Balloon = ({ n, x, y, to }: { n: number; x: number; y: number; to: [number, number] }) => (
    <g className={`balloon ${on(n)}`} onMouseEnter={() => setHl(n)} onMouseLeave={() => setHl(null)} style={{ cursor: 'default' }}>
      <line x1={x} y1={y} x2={to[0]} y2={to[1]} className="ln-thin" />
      <circle cx={x} cy={y} r="10" /><text x={x} y={y}>{n}</text>
    </g>
  );
  const hot = 'ln-strong [stroke:var(--accent-1)]';
  const seg = (a: number[], b: number[], cls = 'ln-strong') => <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className={cls} />;
  const joint = ([x, y]: number[], k: string) => <circle key={k} cx={x} cy={y} r="4" className="ln-body fill-bg" />;
  return (
    <svg viewBox="40 52 480 494" className="h-auto w-full max-h-[calc(100svh-180px)] overflow-visible" role="img" aria-label="Annotated squat: depth, bar over midfoot, bar path, back angle, knee position and hip drive">
      {/* floor */}
      <line x1="70" y1="500" x2="490" y2="500" className="ln-body" />
      {Array.from({ length: 21 }, (_, i) => <line key={i} x1={74 + i * 20} y1="500" x2={64 + i * 20} y2="510" className="ln-thin" />)}

      {/* 2 · midfoot centre line; 3 · bar path */}
      <line x1={midX} y1="118" x2={midX} y2="500" className={acc(2, 'ln-chain')} />
      <path d={`M${bar[0] + 3} 126 C ${bar[0] - 4} 170, ${bar[0] + 5} 220, ${bar[0]} ${bar[1]}`} className={hl === 3 ? 'ln-accent' : 'ln-hidden'} style={{ stroke: 'var(--accent-ink)' }} />

      {/* 5 · toe line */}
      <line x1={J.toe[0]} y1="494" x2={J.toe[0]} y2="338" className={acc(5, 'ln-hidden')} />

      {/* 1 · kneecap line and the hip's depth below it */}
      <line x1="176" y1={kneeTopY} x2="418" y2={kneeTopY} className={acc(1, 'ln-hidden')} />
      <text x="424" y={kneeTopY + 4} className={hl === 1 ? 't-accent' : 't-anno-dim'}>kneecap top</text>
      <line x1={J.hip[0] + 8} y1={J.hip[1]} x2="412" y2={J.hip[1]} className="ln-thin" />
      <line x1="404" y1={kneeTopY} x2="404" y2={J.hip[1] - 2} className="ln-accent" />
      <path d={`M404 ${J.hip[1]} l-3.5 -8 h7z`} className="fill-accent" />
      <text x="412" y={(kneeTopY + J.hip[1]) / 2 + 6} className="t-accent">hip below</text>

      {/* 4 · back angle: horizontal reference and the arc at the hip */}
      <line x1={J.hip[0]} y1={J.hip[1]} x2={J.hip[0] - 84} y2={J.hip[1]} className="ln-thin" />
      <path d={`M${J.hip[0] - 52} ${J.hip[1]} A 52 52 0 0 1 ${J.hip[0] + 52 * Math.cos(torso)} ${J.hip[1] + 52 * Math.sin(torso)}`} className="ln-accent" />
      <text x="304" y="334" className={hl === 4 ? 't-accent' : 't-anno'}>30–60°</text>

      {/* 6 · hip drive: the hips lead out of the bottom */}
      <path d={`M${J.hip[0] + 16} ${J.hip[1] + 62} q 14 -26 -6 -50`} className={acc(6, 'ln-thin')} />
      <path d={`M${J.hip[0] + 10} ${J.hip[1] + 8} l-4.5 9 h9 z`} className={hl === 6 ? 'fill-accent' : 'fill-ink'} style={{ opacity: hl === 6 ? 1 : 0.55 }} />

      {/* the lifter, near side: arm and shoulder sit behind the plate */}
      <circle cx="198" cy="230" r="16" className="ln-body fill-bg" />
      {seg(J.ear, J.sh)}{seg(J.sh, J.elb, 'ln-body')}{seg(J.elb, J.hand, 'ln-body')}
      {[J.sh, J.elb, J.hand].map((p, i) => joint(p, `b${i}`))}
      {seg(J.sh, J.hip, hl === 4 || hl === 6 ? hot : 'ln-strong')}
      {seg(J.hip, J.knee, hl === 1 ? hot : 'ln-strong')}{seg(J.knee, J.ank, hl === 5 ? hot : 'ln-strong')}
      {seg(J.ank, J.heel)}{seg(J.heel, J.toe)}{seg(J.toe, J.ank)}

      {/* the plate on the bar, in front of the body */}
      <g className={hl === 2 || hl === 3 ? '[&_circle]:stroke-[var(--accent-1)]' : ''}>
        <circle cx={bar[0]} cy={bar[1]} r="46" className="ln-body fill-surface" style={{ fillOpacity: 0.9 }} />
        <circle cx={bar[0]} cy={bar[1]} r="35" className="ln-thin" />
        <circle cx={bar[0]} cy={bar[1]} r="8" className="ln-body fill-bg" />
        <circle cx={bar[0]} cy={bar[1]} r="3" className="fill-accent" />
      </g>
      {[J.hip, J.knee, J.ank, J.heel, J.toe].map((p, i) => joint(p, `f${i}`))}
      <path d={`M${midX} 494 l6 6 l-6 6 l-6 -6z`} className="fill-accent" />

      {/* balloons */}
      <Balloon n={1} x={150} y={318} to={[178, kneeTopY]} />
      <Balloon n={2} x={318} y={532} to={[midX + 4, 503]} />
      <Balloon n={3} x={318} y={140} to={[bar[0] + 5, 156]} />
      <Balloon n={4} x={236} y={428} to={[J.hip[0] - 54, J.hip[1] + 2]} />
      <Balloon n={5} x={164} y={440} to={[J.toe[0], 448]} />
      <Balloon n={6} x={440} y={470} to={[J.hip[0] + 24, J.hip[1] + 50]} />
    </svg>
  );
}
