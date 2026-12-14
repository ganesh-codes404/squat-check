import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { parseModels, type Env } from '../worker/coach-proxy/src/index';

const ORIGIN = 'https://example.github.io';
const env: Env = { COACH_API_KEY: 'test-key', ALLOWED_ORIGINS: `${ORIGIN},http://localhost:5173`, COACH_MODEL: 'a/first:free@low,b/second:free@off' };
const req = (path: string, init: RequestInit & { origin?: string } = {}) =>
  new Request(`https://proxy.test${path}`, { ...init, headers: { Origin: init.origin ?? ORIGIN, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const coachBody = {
  messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
  temperature: 0.2, max_tokens: 99999, model: 'something-else', tools: [{ x: 1 }],
  response_format: { type: 'json_schema', json_schema: { name: 'coach', strict: true, schema: { type: 'object' } } },
};

afterEach(() => vi.unstubAllGlobals());

describe('backup coach proxy', () => {
  it('refuses calls from other sites', async () => {
    const r = await worker.fetch(req('/v1/models', { origin: 'https://evil.example' }), env);
    expect(r.status).toBe(403);
  });

  it('answers the CORS preflight for an allowed site', async () => {
    const r = await worker.fetch(req('/v1/chat/completions', { method: 'OPTIONS' }), env);
    expect(r.status).toBe(204);
    expect(r.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it('reports a model only once OpenRouter accepts the key and still offers one of the models', async () => {
    const f = vi.fn(async (u: string) => u.endsWith('/v1/key') ? ok({ data: { label: 'k' } }) : ok({ data: [{ id: 'b/second:free' }, { id: 'other' }] }));
    vi.stubGlobal('fetch', f);
    const r = await worker.fetch(req('/v1/models'), env);
    expect(await r.json()).toEqual({ data: [{ id: 'b/second:free' }] }); // first one gone: falls to the next
    expect((f.mock.calls[0] as unknown[])[0]).toBe('https://openrouter.ai/api/v1/key');
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ headers: { Authorization: 'Bearer test-key' } });

    vi.stubGlobal('fetch', vi.fn(async (u: string) => u.endsWith('/v1/key') ? ok({}) : ok({ data: [{ id: 'other' }] })));
    expect((await worker.fetch(req('/v1/models'), env)).status).toBe(503);
    vi.stubGlobal('fetch', vi.fn(async () => ok({ error: 'bad key' }, 401)));
    expect((await worker.fetch(req('/v1/models'), env)).status).toBe(503);
  });

  it('forwards only the coach fields, fixes the model and caps the reply length', async () => {
    const f = vi.fn(async () => ok({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }));
    vi.stubGlobal('fetch', f);
    const r = await worker.fetch(req('/v1/chat/completions', { method: 'POST', body: JSON.stringify(coachBody) }), env);
    expect(r.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.model).toBe('a/first:free');
    expect(sent.provider).toEqual({ require_parameters: true });
    expect(sent.max_tokens).toBe(8000); // fixed: reasoning models need room before the answer
    expect(sent.tools).toBeUndefined();
    expect(sent.reasoning).toEqual({ effort: 'low', exclude: true });
    expect(sent.response_format.json_schema.strict).toBe(true);
  });

  it('retries once without strict when the provider rejects the schema', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(ok({ error: { code: 'json_validate_failed' } }, 400))
      .mockResolvedValueOnce(ok({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }));
    vi.stubGlobal('fetch', f);
    const r = await worker.fetch(req('/v1/chat/completions', { method: 'POST', body: JSON.stringify(coachBody) }), env);
    expect(r.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(2);
    expect(JSON.parse((f.mock.calls[1] as [string, RequestInit])[1].body as string).response_format.json_schema.strict).toBe(false);
  });

  it('moves to the next model when one is busy, cut off or empty, with that model\'s reasoning setting', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(ok({ choices: [{ finish_reason: 'length', message: { content: '{"summ' } }] }))
      .mockResolvedValueOnce(ok({ choices: [{ finish_reason: 'stop', message: { content: '{"summary":"ok"}' } }] }));
    vi.stubGlobal('fetch', f);
    const r = await worker.fetch(req('/v1/chat/completions', { method: 'POST', body: JSON.stringify(coachBody) }), env);
    expect(r.status).toBe(200);
    expect((await r.json()).choices[0].message.content).toBe('{"summary":"ok"}');
    const bodies = f.mock.calls.map((c) => JSON.parse((c as [string, RequestInit])[1].body as string));
    expect(bodies.map((b) => b.model)).toEqual(['a/first:free', 'b/second:free']);
    expect(bodies[1].reasoning).toEqual({ enabled: false, exclude: true });

    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(ok({ error: 'rate limited' }, 429))
      .mockResolvedValueOnce(ok({ choices: [{ finish_reason: 'stop', message: { content: '' } }] })));
    const r2 = await worker.fetch(req('/v1/chat/completions', { method: 'POST', body: JSON.stringify(coachBody) }), env);
    expect(r2.status).toBe(502);
    expect((await r2.json()).error).toMatch(/a\/first:free: HTTP 429; b\/second:free: empty reply/);
  });

  it('reads per-model reasoning settings', () => {
    expect(parseModels('x/a:free@low, y/b , z/c@off', 'medium')).toEqual([{ id: 'x/a:free', effort: 'low' }, { id: 'y/b', effort: 'medium' }, { id: 'z/c', effort: 'off' }]);
  });

  it('refuses oversized bodies and runs without a key', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const big = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(70_000) }] });
    expect((await worker.fetch(req('/v1/chat/completions', { method: 'POST', body: big }), env)).status).toBe(413);
    expect((await worker.fetch(req('/v1/models'), { ...env, COACH_API_KEY: '' })).status).toBe(503);
  });
});

describe('backup coach proxy, other OpenAI-compatible upstreams', () => {
  it('uses reasoning_effort, no OpenRouter fields, and skips the key route', async () => {
    const f = vi.fn(async () => ok({ data: [{ id: 'x/model' }], choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }));
    vi.stubGlobal('fetch', f);
    const e2: Env = { ...env, UPSTREAM: 'https://api.example.com/openai', COACH_MODEL: 'x/model', REASONING_EFFORT: 'low' };
    expect(await (await worker.fetch(req('/v1/models'), e2)).json()).toEqual({ data: [{ id: 'x/model' }] });
    expect(f).toHaveBeenCalledTimes(1);
    await worker.fetch(req('/v1/chat/completions', { method: 'POST', body: JSON.stringify(coachBody) }), e2);
    const sent = JSON.parse((f.mock.calls[1] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.reasoning_effort).toBe('low');
    expect(sent.reasoning).toBeUndefined();
    expect(sent.provider).toBeUndefined();
  });
});
