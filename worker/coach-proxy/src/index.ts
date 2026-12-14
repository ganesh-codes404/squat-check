// Backup AI coach: a small Cloudflare Worker that forwards the app's coach request to a hosted
// OpenAI-compatible API (OpenRouter's free models by default). The API key is a Worker secret
// (COACH_API_KEY) and never reaches the browser or the repo.
//
// It speaks the same two OpenAI-compatible routes the app already uses for the local model:
//   GET  /v1/models            → { data: [{ id: <model> }] } once the upstream confirms the key and a model
//   POST /v1/chat/completions  → the first usable reply, passed through
// Only the fields the coach sends are forwarded; the models are fixed here, the reply length is capped,
// and calls are accepted only from the origins in ALLOWED_ORIGINS.

export interface Env {
  COACH_API_KEY: string;
  // Comma-separated, in order of preference, each optionally with its reasoning setting after '@'
  // (off | low | medium | high), e.g. "z-ai/glm-5.3:free@low,nvidia/nemotron-3.5-super-vl:free@off".
  // Free models differ: some can't turn reasoning off, some ignore 'low'. The Worker tries each in
  // turn until one gives a complete reply.
  COACH_MODEL?: string;
  ALLOWED_ORIGINS?: string; // comma-separated, e.g. https://you.github.io,http://localhost:5173
  REASONING_EFFORT?: string; // default for models listed without '@'
  UPSTREAM?: string; // default https://openrouter.ai/api
  KEY_CHECK_PATH?: string; // a GET route that fails on a bad key; default /v1/key (OpenRouter), '' to skip
}

const MAX_BODY = 64 * 1024;
// Reasoning models spend part of the allowance on hidden reasoning before any answer appears
// (Nemotron used all of 2,000 on the sample and returned nothing), so every request gets this
// fixed allowance whatever the app asks for. It is also the cap.
const MAX_TOKENS = 8000;
const DEFAULT_MODELS = 'z-ai/glm-5.3:free@low,nvidia/nemotron-3.5-super-vl:free@off,google/gemma-4-31b-it:free@off';

interface ModelChoice { id: string; effort: string }

export function parseModels(spec: string | undefined, defaultEffort: string): ModelChoice[] {
  return (spec || DEFAULT_MODELS).split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const at = s.lastIndexOf('@');
    return at > 0 ? { id: s.slice(0, at), effort: s.slice(at + 1) } : { id: s, effort: defaultEffort };
  });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const origin = req.headers.get('Origin') ?? '';
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(origin)) return new Response('Origin not allowed', { status: 403 });
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!env.COACH_API_KEY) return json({ error: 'COACH_API_KEY is not set on the Worker' }, 503);

    const models = parseModels(env.COACH_MODEL, env.REASONING_EFFORT ?? 'low');
    const upstream = (env.UPSTREAM || 'https://openrouter.ai/api').replace(/\/$/, '');
    const isOpenRouter = upstream.includes('openrouter.ai');
    const headers = {
      Authorization: `Bearer ${env.COACH_API_KEY}`,
      ...(isOpenRouter ? { 'X-Title': 'Squat Check coach' } : {}),
    };
    const path = new URL(req.url).pathname;

    if (req.method === 'GET' && path === '/v1/models') {
      const keyPath = env.KEY_CHECK_PATH ?? (isOpenRouter ? '/v1/key' : '');
      if (keyPath) {
        const k = await fetch(`${upstream}${keyPath}`, { headers });
        if (!k.ok) return json({ error: `The upstream rejected the key (HTTP ${k.status})` }, 503);
      }
      const r = await fetch(`${upstream}/v1/models`, { headers });
      if (!r.ok) return json({ error: `The upstream answered HTTP ${r.status}` }, 503);
      const list = (await r.json()) as { data?: { id: string }[] };
      const offered = new Set((list.data ?? []).map((m) => m.id));
      const first = models.find((m) => offered.has(m.id));
      if (!first) return json({ error: `None of ${models.map((m) => m.id).join(', ')} is offered any more` }, 503);
      return json({ data: [{ id: first.id }] });
    }

    if (req.method === 'POST' && path === '/v1/chat/completions') {
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: 'Request too large' }, 413);
      let inBody: Record<string, unknown>;
      try { inBody = JSON.parse(text); } catch { return json({ error: 'Body is not JSON' }, 400); }
      if (!Array.isArray(inBody.messages)) return json({ error: 'messages missing' }, 400);
      const base: Record<string, unknown> = { messages: inBody.messages, max_tokens: MAX_TOKENS };
      if (typeof inBody.temperature === 'number') base.temperature = inBody.temperature;
      if (inBody.response_format) base.response_format = inBody.response_format;
      // Route only to providers that honour response_format, so the JSON schema isn't silently dropped.
      if (isOpenRouter) base.provider = { require_parameters: true };

      const send = (b: Record<string, unknown>) =>
        fetch(`${upstream}/v1/chat/completions`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      const tried: string[] = [];
      for (const m of models) {
        const body: Record<string, unknown> = { ...base, model: m.id, ...reasoningFields(m.effort, isOpenRouter) };
        let r = await send(body);
        let out = await r.text();
        // Some providers reject a reply that breaks the strict schema; retry once without strict.
        // The app parses and checks every reply itself, so a looser retry can't let bad text through.
        if (r.status === 400 && isSchemaFailure(out)) {
          const rf = body.response_format as { json_schema?: Record<string, unknown> } | undefined;
          if (rf?.json_schema) {
            r = await send({ ...body, response_format: { ...rf, json_schema: { ...rf.json_schema, strict: false } } });
            out = await r.text();
          }
        }
        const problem = r.ok ? incomplete(out) : `HTTP ${r.status}`;
        if (!problem) return new Response(out, { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } });
        tried.push(`${m.id}: ${problem}`);
      }
      return json({ error: `No hosted model gave a complete reply (${tried.join('; ')})` }, 502);
    }

    return json({ error: 'Not found' }, 404);
  },
};

function reasoningFields(effort: string, isOpenRouter: boolean): Record<string, unknown> {
  if (isOpenRouter) {
    // 'off': no hidden reasoning; the coach only rephrases findings that are already checked.
    if (effort === 'off') return { reasoning: { enabled: false, exclude: true } };
    return effort ? { reasoning: { effort, exclude: true } } : {};
  }
  return effort && effort !== 'off' ? { reasoning_effort: effort } : {};
}

// A 200 can still be useless: an empty answer, or one cut off at the token limit.
function incomplete(text: string): string | null {
  try {
    const j = JSON.parse(text) as { choices?: { finish_reason?: string; message?: { content?: string } }[] };
    const c = j.choices?.[0];
    if (!c?.message?.content?.trim()) return 'empty reply';
    if (c.finish_reason === 'length') return 'reply cut off at the token limit';
    return null;
  } catch {
    return 'reply is not JSON';
  }
}

function isSchemaFailure(text: string): boolean {
  return /json_validate_failed|does not match the expected schema|Failed to generate JSON/i.test(text);
}
