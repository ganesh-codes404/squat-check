// App chrome in the Mitsuhub / 3di-men style: top bar, wordmark, numbered tabs, theme toggle.
import { useEffect, useState, type ReactNode } from 'react';

export type Tab = 'analyse' | 'live' | 'skill' | 'about';
const TABS: { key: Tab; n: string; label: string; short: string }[] = [
  { key: 'analyse', n: '01', label: 'Analyse', short: 'Analyse' },
  { key: 'live', n: '02', label: 'Live camera', short: 'Live' },
  { key: 'skill', n: '03', label: 'The standard', short: 'Standard' },
  { key: 'about', n: '04', label: 'How it works', short: 'About' },
];

/** The mark: a weight plate drawn as the Mitsuhub ring, with one violet quadrant. */
export function Mark({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="16" cy="16" r="2.6" fill="currentColor" />
      <path d="M16 4a12 12 0 0 1 12 12H16z" fill="var(--accent-1)" />
    </svg>
  );
}

export function Arrow() {
  return <svg viewBox="0 0 14 14" className="arrow" aria-hidden="true"><path d="M3 11 11 3M5 3h6v6" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>;
}

function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => document.documentElement.getAttribute('data-theme') ?? 'dark');
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('theme', theme); } catch { /* private mode */ }
  }, [theme]);
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    const doc = document as Document & { startViewTransition?: (cb: () => void) => void };
    if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) doc.startViewTransition(() => setTheme(next));
    else {
      document.documentElement.classList.add('theme-anim');
      setTheme(next);
      setTimeout(() => document.documentElement.classList.remove('theme-anim'), 450);
    }
  };
  return [theme, toggle];
}

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  return (
    <button className="theme-toggle" onClick={toggle} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} data-testid="theme-toggle">
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M10 2.5a7.5 7.5 0 0 1 0 15z" fill="var(--accent-1)" /></svg>
      <span className="hidden sm:inline">{theme === 'dark' ? 'Dark' : 'Light'}</span>
    </button>
  );
}

export function TopBar({ tab, setTab, crumb }: { tab: Tab; setTab: (t: Tab) => void; crumb: string }) {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-[color-mix(in_srgb,var(--bg-panel)_94%,transparent)] backdrop-blur-md">
      <div className="flex h-[52px] items-center gap-3 px-3.5">
        <button onClick={() => setTab('analyse')} className="wordmark flex shrink-0 items-center gap-2.5 text-[14px] text-ink" aria-label="Squat Check home">
          <Mark /> <span className="hidden min-[420px]:inline">Squat Check</span>
        </button>
        <div className="hidden min-w-0 items-baseline gap-2 overflow-hidden whitespace-nowrap font-mono text-[12px] text-ink-2 md:flex">
          <span className="text-ink-3">/</span><b className="font-sans text-[13.5px] font-semibold text-ink">{TABS.find((t) => t.key === tab)?.label}</b>
          <span className="text-accent-ink">{crumb}</span>
        </div>
        <nav className="ml-auto flex h-full items-stretch overflow-x-auto whitespace-nowrap [scrollbar-width:none]" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.key} className="navtab" aria-current={tab === t.key ? 'page' : undefined} onClick={() => setTab(t.key)} data-testid={`tab-${t.key}`}>
              <span className="n hidden sm:inline">{t.n}</span><span className="hidden lg:inline">{t.label}</span><span className="lg:hidden">{t.short}</span>
            </button>
          ))}
        </nav>
        <ThemeToggle />
      </div>
    </header>
  );
}

/** Section head: hairline, accent number, mono name, sheet reference. */
export function SecHead({ n, name, sheet, children }: { n: string; name: string; sheet?: string; children?: ReactNode }) {
  return (
    <div className="sec-head">
      <span className="n">{n}</span><span className="name">{name}</span>
      {children}
      {sheet && <span className="sheet">{sheet}</span>}
    </div>
  );
}
