// "Or paste a link": YouTube, Google Drive, Dropbox or a direct video-file link, with an optional From/To trim.
import { useState } from 'react';
import { parseLink, type HelperStatus } from '../analysis/links';
import { Arrow } from './chrome';

export function LinkForm(props: { onSubmit: (link: string, from: string, to: string) => void; helper: HelperStatus | null; maxSeconds: number }) {
  const [link, setLink] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // A YouTube link that carries a start time (?t=95) fills in From, unless the user already typed one.
  const onLinkChange = (v: string) => {
    setLink(v);
    try {
      const p = parseLink(v);
      if (p.startSeconds !== undefined && !from) setFrom(`${Math.floor(p.startSeconds / 60)}:${String(p.startSeconds % 60).padStart(2, '0')}`);
    } catch { /* not a link yet */ }
  };
  const h = props.helper;
  const chip = h === null ? ['checking…', 'bg-input text-ink-3'] : h.ok ? [`link helper connected${h.ytDlp ? ' · YouTube ok' : ''}`, 'bg-ok-bg text-ok'] : ['link helper not running', 'bg-input text-ink-3'];
  return (
    <form className="mt-7 max-w-[640px] border-t border-line-soft pt-5" data-testid="link-form"
      onSubmit={(e) => { e.preventDefault(); props.onSubmit(link, from, to); }}>
      <label className="mono-label block" htmlFor="link-input">Or paste a link — YouTube · Google Drive · Dropbox · a video file</label>
      <div className="mt-2 flex gap-2">
        <input id="link-input" className="field min-w-0 flex-1 font-mono text-[13px]" placeholder="https://youtube.com/shorts/…" value={link}
          onChange={(e) => onLinkChange(e.target.value)} autoComplete="off" spellCheck={false} data-testid="link-input" />
        <button className="btn btn-primary" type="submit" disabled={!link.trim()} data-testid="link-submit">Analyse link <Arrow /></button>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-ink-2">
        <span>Only part of it?</span>
        <label className="flex items-center gap-1.5">From
          <input className="field w-[76px] py-1 font-mono text-[12.5px]" placeholder="0:00" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Start time" data-testid="link-from" />
        </label>
        <label className="flex items-center gap-1.5">To
          <input className="field w-[92px] py-1 font-mono text-[12.5px]" placeholder={`max +${props.maxSeconds}s`} value={to} onChange={(e) => setTo(e.target.value)} aria-label="End time" data-testid="link-to" />
        </label>
        <span className={`badge ml-auto ${chip[1]}`} data-testid="link-helper-status">{chip[0]}</span>
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
        Dropbox and direct video links download straight into this page. YouTube and Drive links, and trimming, use the free link helper on your computer (see <a className="underline decoration-line underline-offset-2 hover:text-ink" href="#video-links">03 Video links</a>). Only analyse videos you have the right to download.
      </p>
    </form>
  );
}
