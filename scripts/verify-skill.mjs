// Verifies that every quote in skill/criteria.yaml appears on the reference page it cites.
// Usage: npm run verify-skill [-- path/to/assignment.pdf] [--dump]
// Reference page N = combined PDF page N + 3 (the brief's convention).
// Exit code 1 if any quote is missing, so a changed source document is caught immediately.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { load } from 'js-yaml';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const args = process.argv.slice(2);
const pdfPath = args.find((a) => a.endsWith('.pdf')) ?? 'source/AI_Engineer_Hiring_Assignment.pdf';
const dump = args.includes('--dump');
const PAGE_OFFSET = 3;

const normalize = (s) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/-\s+(?=[a-z])/g, '') // join words hyphenated across line breaks
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const doc = await getDocument({ data: new Uint8Array(readFileSync(pdfPath)), verbosity: 0 }).promise;
const pages = {};
for (let p = 1; p <= doc.numPages; p++) {
  const content = await (await doc.getPage(p)).getTextContent();
  const text = content.items.map((i) => i.str + (i.hasEOL ? '\n' : '')).join('');
  if (p > PAGE_OFFSET) pages[p - PAGE_OFFSET] = text;
}
if (dump) {
  mkdirSync('source/pages', { recursive: true });
  for (const [n, t] of Object.entries(pages)) writeFileSync(`source/pages/ref-${String(n).padStart(2, '0')}.txt`, t);
  console.log(`Dumped ${Object.keys(pages).length} reference pages to source/pages/`);
}

const skill = load(readFileSync('skill/criteria.yaml', 'utf8'));
let ok = 0;
const failures = [];
for (const c of skill.criteria) {
  for (const s of c.sources ?? []) {
    const hay = normalize(pages[s.page] ?? '');
    if (hay.includes(normalize(s.quote))) ok++;
    else failures.push(`${c.id}: ref p.${s.page} does not contain "${s.quote}"`);
  }
}
console.log(`Quotes verified: ${ok}/${ok + failures.length}`);
for (const f of failures) console.log('  MISSING  ' + f);
process.exit(failures.length ? 1 : 0);
