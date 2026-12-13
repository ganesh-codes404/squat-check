import { describe, expect, it } from 'vitest';
import { LinkError, normaliseRange, parseLink, parseTimeField, parseYouTubeTime } from '../src/analysis/links';
// @ts-expect-error plain JS module without types
import { describeSource, isPublicAddress, originAllowed } from '../scripts/link-helper.mjs';

describe('parseLink', () => {
  it('recognises the common YouTube link shapes, including Shorts and a start time', () => {
    const id = 'TRvg083BrXY';
    for (const u of [`https://youtube.com/shorts/${id}?si=qXAnreEaVGVgQ_LQ`, `https://www.youtube.com/watch?v=${id}&list=x`, `youtu.be/${id}`,
      `https://m.youtube.com/watch?v=${id}`, `https://www.youtube.com/embed/${id}`]) {
      const p = parseLink(u);
      expect(p.kind).toBe('youtube');
      expect(p.id).toBe(id);
      expect(p.url).toBe(`https://www.youtube.com/watch?v=${id}`);
    }
    expect(parseLink(`https://youtu.be/${id}?t=95`).startSeconds).toBe(95);
    expect(parseLink(`https://www.youtube.com/watch?v=${id}&t=1m5s`).startSeconds).toBe(65);
    expect(() => parseLink('https://www.youtube.com/@somechannel')).toThrow(LinkError);
  });

  it('extracts the Google Drive file id and refuses folders', () => {
    const id = '1aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';
    expect(parseLink(`https://drive.google.com/file/d/${id}/view?usp=sharing`)).toMatchObject({ kind: 'drive', id });
    expect(parseLink(`https://drive.google.com/open?id=${id}`)).toMatchObject({ kind: 'drive', id });
    expect(parseLink(`https://drive.google.com/uc?export=download&id=${id}`)).toMatchObject({ kind: 'drive', id });
    expect(() => parseLink('https://drive.google.com/drive/folders/1xyzxyzxyzxyz')).toThrow(/folder/);
  });

  it('rewrites Dropbox share links to the file host that allows browser downloads', () => {
    const p = parseLink('https://www.dropbox.com/scl/fi/abc123/squat.mp4?rlkey=k9&dl=0');
    expect(p.kind).toBe('dropbox');
    expect(p.url).toBe('https://dl.dropboxusercontent.com/scl/fi/abc123/squat.mp4?rlkey=k9&dl=1');
    expect(parseLink('https://www.dropbox.com/s/xyz/a.mov?dl=0').url).toBe('https://dl.dropboxusercontent.com/s/xyz/a.mov?dl=1');
  });

  it('accepts other https links as direct files and refuses non-web input', () => {
    expect(parseLink('https://example.com/videos/squat.mp4')).toMatchObject({ kind: 'direct', url: 'https://example.com/videos/squat.mp4' });
    expect(() => parseLink('http://example.com/squat.mp4')).toThrow(/https/);
    expect(() => parseLink('ftp://example.com/a.mp4')).toThrow(LinkError);
    expect(() => parseLink('')).toThrow(LinkError);
    expect(() => parseLink('not a link at all')).toThrow(LinkError);
  });
});

describe('times and ranges', () => {
  it('parses seconds and clock times', () => {
    expect(parseTimeField('')).toBeNull();
    expect(parseTimeField('75')).toBe(75);
    expect(parseTimeField('1:15')).toBe(75);
    expect(parseTimeField('1:02:03')).toBe(3723);
    expect(parseTimeField('4:50.5')).toBe(290.5);
    expect(() => parseTimeField('soon')).toThrow(LinkError);
    expect(parseYouTubeTime('1h2m3s')).toBe(3723);
    expect(parseYouTubeTime('abc')).toBeNull();
  });

  it('completes and checks a From/To range against the 2–60 s limits', () => {
    expect(normaliseRange({ from: null, to: null })).toEqual({ from: null, to: null });
    expect(normaliseRange({ from: 290, to: null })).toEqual({ from: 290, to: 350 });
    expect(normaliseRange({ from: null, to: 20 })).toEqual({ from: 0, to: 20 });
    expect(() => normaliseRange({ from: 10, to: 5 })).toThrow(/later/);
    expect(() => normaliseRange({ from: 0, to: 61 })).toThrow(/at most/);
    expect(() => normaliseRange({ from: 5, to: 6 })).toThrow(/at least/);
  });
});

describe('link helper safety', () => {
  it('only fetches public internet addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.9', '172.31.255.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
      '224.0.0.1', '::1', '::', 'fe80::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['8.8.8.8', '142.250.72.14', '172.32.0.1', '2607:f8b0:4005:80b::200e', '::ffff:8.8.8.8']) expect(isPublicAddress(ip), ip).toBe(true);
    expect(isPublicAddress('localhost')).toBe(false);
  });

  it("answers only the app's own pages and non-browser tools", () => {
    expect(originAllowed('http://localhost:5173', 'cross-site')).toBe(true);
    expect(originAllowed('http://127.0.0.1:4173', 'same-site')).toBe(true);
    expect(originAllowed('https://ganesh-codes404.github.io', 'cross-site')).toBe(true);
    expect(originAllowed('https://evil.example', 'cross-site')).toBe(false);
    expect(originAllowed('https://evil.example', 'cross-site', ['https://evil.example'])).toBe(true); // --origin= opt-in
    expect(originAllowed(undefined, 'cross-site')).toBe(false); // e.g. <video src> embedded by another site
    expect(originAllowed(undefined, undefined)).toBe(true); // curl
  });

  it('validates fetch requests and builds the source address itself', () => {
    const q = (s: string) => describeSource(new URLSearchParams(s));
    expect(q('kind=youtube&id=TRvg083BrXY').url).toBe('https://www.youtube.com/watch?v=TRvg083BrXY');
    expect(() => q('kind=youtube&id=--exec%20rm')).toThrow(/id/);
    expect(q('kind=drive&id=1aBcDeFgHiJkLmNo').url).toContain('drive.usercontent.google.com/download?id=1aBcDeFgHiJkLmNo');
    expect(() => q('kind=url&url=http://example.com/a.mp4')).toThrow(/https/);
    expect(() => q('kind=url&url=file:///etc/passwd')).toThrow(/https/);
    expect(q('kind=youtube&id=TRvg083BrXY&from=10').range).toEqual({ from: 10, to: 70 });
    expect(() => q('kind=youtube&id=TRvg083BrXY&from=0&to=90')).toThrow(/at most/);
    expect(() => q('kind=shell')).toThrow(/kind/);
  });
});
