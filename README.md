# Squat Check

Upload a side-view video of your back squat, film one with your camera, or paste a link to one (YouTube, Google Drive, Dropbox or a direct video link), and get a rep-by-rep check against a written coaching standard. For each rep you get: the criterion and its source page, the result (**meets / does not meet / cannot assess**), when it happened, what was measured (± uncertainty), why, and what to fix.

The analysis runs in your browser. The video never leaves your computer (a linked video is downloaded to it, by the browser or by a small helper you run yourself, and analysed there like an upload). There are no accounts and no API keys for users. The only server-side part is the optional hosted backup for the AI coach, which receives measurements and text, never the video. The fonts are bundled with the app, so the page itself makes no third-party requests.

- **Live app:** https://ganesh-codes404.github.io/squat-check/
- **Repository:** https://github.com/ganesh-codes404/squat-check
- **The skill (the coaching standard as data):** [skill/criteria.yaml](skill/criteria.yaml) + [skill/SKILL.md](skill/SKILL.md)
- **How it was built, costs, limits:** [BUILD_NOTE.md](BUILD_NOTE.md) · **Evidence and accuracy testing:** [evidence/](evidence/README.md)

## For reviewers

- **Open the live app in Chrome or Edge on a desktop** and upload a side-view squat video. Analysis takes about a minute on a laptop; the results page shows each rep, each criterion with its page, the measurement ± uncertainty, and what to fix.
- **The AI coach works without any setup.** With no local model running, the hosted backup (free models via OpenRouter) rewrites the feedback in a few seconds; the card says **HOSTED BACKUP**. It can only rephrase: every result comes from the rule engine and the skill file. Chrome may ask to allow access to devices on your local network, because the page first looks for a local model; either answer works.
- **Pasting a YouTube or Google Drive link needs the local link helper** (`npm run link-helper`, with yt-dlp and ffmpeg). Dropbox and direct video links work without it. Uploading a file always works.
- **To change a rule:** open **The standard** tab, edit the YAML and press **Apply and re-assess**. The results update without re-processing the video.
- **Nothing is mocked.** Manual steps: starting the optional local model or link helper.
- **Where things are:** what was verified and how is in [evidence/](evidence/README.md); architecture, costs, time and known limits are in [BUILD_NOTE.md](BUILD_NOTE.md).

## Run it locally

Needs Node 22.12+ and a desktop Chromium browser (Chrome or Edge). Safari and Firefox are untested.

```bash
npm install
npm run dev        # http://localhost:5173
```

The first `dev` or `build` copies the MediaPipe WASM files into `public/mediapipe/` and downloads the pose model (about 31 MB) into `public/models/`. Both folders are gitignored.

No environment variables are needed for the app. The optional hosted coach backup has its own settings on the Worker (below).

## Optional: the AI coach (local Qwen, with a hosted backup)

Results come from a deterministic rule engine. The optional coach only rewrites the explanations and feedback in plainer words, using the skill's quotes, and it can't change any result. Without it, you get the same results with wording taken from the skill file.

```bash
brew install llama.cpp      # or build llama.cpp from source
llama-server -m /path/to/Qwen3.5-9B-Q4_K_M.gguf -c 16384 -ngl 99 --parallel 1 \
  --host 127.0.0.1 --port 8080 --reasoning off
```

The app looks for it at `http://127.0.0.1:8080`; you can change this under **AI coach** on the upload screen. If you open the app from GitHub Pages, Chrome may ask to allow access to devices on your local network. Allow it, or run the app locally instead.

### Hosted backup (OpenRouter, free models)

When no local model answers, the app sends the same request to a hosted backup: [worker/coach-proxy](worker/coach-proxy/src/index.ts), a small Cloudflare Worker that forwards it to OpenRouter's free models. The OpenRouter key is a Worker secret, so it never reaches the browser or this repo. The Worker fixes the models, caps the reply length, accepts calls only from the app's own pages, asks OpenRouter to route only to providers that honour the JSON schema, and retries once without strict JSON if a provider rejects its own schema output. Free models come and go, and they differ in whether their hidden reasoning can be turned down, so the Worker lists three, each with its own reasoning setting, and moves to the next when a reply is refused, empty or cut off. The same validator checks the reply, and the results card says **HOSTED BACKUP** when this path was used. Only the measurements and the skill's text are sent; the video stays in the browser. You can turn the backup off, or change its address, under **AI coach** on the upload screen.

To deploy your own (free OpenRouter and Cloudflare accounts):

```bash
cd worker/coach-proxy
npx wrangler login
npx wrangler secret put COACH_API_KEY  # paste the key from openrouter.ai/settings/keys when asked
npx wrangler deploy                    # prints https://squat-coach.<your-subdomain>.workers.dev
```

Then put that address in `DEFAULT_HOSTED_COACH_URL` in [src/coach/coach.ts](src/coach/coach.ts), or paste it into the app's **Hosted backup** field. This project's own backup runs at `https://squat-coach.ganesh-codes404.workers.dev` and is the app's default.

Worker settings (names only; values in [wrangler.toml](worker/coach-proxy/wrangler.toml), except the secret):

| Name | Kind | Default |
|---|---|---|
| `COACH_API_KEY` | secret (`wrangler secret put`) | none: required |
| `COACH_MODEL` | variable: comma-separated, in order of preference, each with an optional `@off`/`@low`/`@medium`/`@high` reasoning setting | `z-ai/glm-5.3:free@low`, `nvidia/nemotron-3.5-super-vl:free@off`, `google/gemma-4-31b-it:free@off` |
| `REASONING_EFFORT` | variable: reasoning setting for models listed without `@` | `low` |
| `ALLOWED_ORIGINS` | variable | the GitHub Pages origin and localhost ports 5173/4173 |
| `UPSTREAM` | variable | `https://openrouter.ai/api` (any OpenAI-compatible API works, e.g. Groq's `https://api.groq.com/openai`) |
| `KEY_CHECK_PATH` | variable | `/v1/key` on OpenRouter, none elsewhere |

OpenRouter's free models are limited to about 20 requests a minute and 50 a day on an account that hasn't bought credits (each video uses one). When the limit is reached or the models are unavailable, the app falls back to the skill's own wording, as it does with no coach at all.

## Live camera

The **Live camera** tab uses your webcam or phone camera (Chrome asks for permission; it needs `https://` or `localhost`).

- **While you set up**, it draws the skeleton and the plate on the picture and runs six framing checks: lifter found, whole body in frame, side-on, large enough, plate found, camera level. Each check uses the same limits as the analysis (from `skill/criteria.yaml`). All green means the recording will pass the analysis's video checks. Single checks can still come back cannot assess, for example when the pose model isn't sure where the hip is.
- **While you record** (optionally after a 5 or 10 s countdown), it counts reps and shows the hip-height trace. Recording stops on its own at 60 s.
- **When you press Stop**, the recording goes through exactly the same analysis as an uploaded video, mirror check and coach included, and you can save the file.

The live view never says "meets" or "does not meet". Live pose runs at about 7–9 frames a second on a laptop CPU (measured in headless Chromium), which is fine for framing and counting but not for judging. Verdicts come only from the full analysis of the recording.

## Video links

Paste a link under the upload box and press **Analyse link**. **From** and **To** (for example `1:15` and `1:30`) pick out part of a longer video. Squat Check analyses up to 60 s, so a longer video needs them. A YouTube link with `t=` fills in From.

| Link | How it's fetched |
|---|---|
| A direct link to a video file (`https://…/squat.mp4`) | By the browser if the site allows it; otherwise by the link helper |
| Dropbox share link | By the browser (the link is rewritten to Dropbox's download address) |
| YouTube: watch, youtu.be, Shorts, live | By the link helper (with yt-dlp) |
| Google Drive file shared as "Anyone with the link" | By the link helper (Drive doesn't let other websites download its files) |
| A clip of any of these (From/To) | By the link helper (cut with ffmpeg) |

The **link helper** is a small Node script with no dependencies that runs on your own computer:

```bash
brew install yt-dlp ffmpeg     # yt-dlp for YouTube; ffmpeg to cut a clip and convert it to H.264
npm run link-helper            # leave it running; the app shows "link helper connected"
```

- It listens on `127.0.0.1:8765` only and answers only this app (localhost on any port, and the GitHub Pages site). `--origin=https://…` adds another site, `--port=` changes the port; the address is set under **03 Video links** on the upload screen.
- It downloads only over https from public addresses (never your local network), stops at 200 MB and 60 s of video, and refuses a long YouTube video without From/To before downloading it. It keeps the last 8 clips in a temporary folder, which it deletes when it stops.
- From the GitHub Pages site, Chrome asks to allow access to devices on your local network (as for the coach). Allow it, or run the app locally.
- **Only analyse videos you have the right to download and use.** The app and the helper say so too.

Linked videos get a **Save the video** button on the results page.

## Recording a video that works

- Film from the **side**, square-on, at hip height, with the camera still and level (a tripod or something to lean it on). From an angle (roughly 30° or more off the side), only hip drive is judged. Don't move or zoom the camera during a set: a rep where the camera or your feet moved isn't judged. Edited videos that cut between views fail the same way.
- Record at **720p or higher**, with the body filling most of the frame height. If the lifter is too small in the picture, body-position checks show cannot assess.
- Keep the **whole body and the plates** in frame for the whole set, feet included.
- 2–60 seconds; MP4, MOV, WebM or M4V; up to 200 MB. Multiple reps are fine.
- Keep one person in frame if you can. The app tracks the largest person, and uses a plate only if it's on that person's shoulders.

If the video isn't usable (no person, wrong angle, no reps found), the app says why instead of guessing. If one measurement isn't reliable, that check shows **cannot assess** and says what was missing.

## Tests and checks

```bash
npm test                 # unit tests: signal processing, rep detection, rule engine, coach validator, coach proxy, plate detector, live counter
npm run verify-skill     # checks that every quote in the skill appears on its cited page (needs the PDF, see below)
npm run e2e -- <video> <outDir> --cpu   # runs the real app headless on a video; writes report.json + screenshots
                         #   coach options: --no-coach, --coach-url=<local>, --hosted-coach=<proxy>, --no-hosted
npm run e2e -- <camera.y4m> <outDir> --cpu --live=16   # live mode: the file is played as a fake camera
npm run e2e -- '<link>' <outDir> --cpu --link [--from=6:00 --to=6:15]   # link mode: pastes the link (needs the helper for YouTube/Drive)
```

For the live run, make the fake camera file with ffmpeg, for example `ffmpeg -i samples/common_sample.mp4 -vf scale=540:960 -pix_fmt yuv420p sample_540.y4m`. Chromium loops it, and the common sample starts and ends standing, so it loops cleanly. The run starts the camera, waits for a warm-up rep, records for 16 s, stops and analyses the recording.

`verify-skill` and the evidence runs use files that aren't in the repo because they're third-party content:

- `source/AI_Engineer_Hiring_Assignment.pdf` (the reference document)
- `samples/common_sample.mp4` (the common sample video)

Put your own copies at those paths.

## Deploy (GitHub Pages)

1. Push to a GitHub repo, on the `main` branch.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. The workflow in [.github/workflows/deploy.yml](.github/workflows/deploy.yml) runs the tests, builds with the right base path, and publishes `dist/`.

## Layout

```
skill/               the coaching standard: criteria.yaml (rules, pages, quotes) + SKILL.md (coach instructions)
src/analysis/        capture (MediaPipe pose + plate tracking), signal processing, reps, metrics;
                     live.ts: per-frame readings, framing checks and the live rep counter;
                     links.ts: link parsing (YouTube, Drive, Dropbox, direct) and fetching
src/skill/skill.ts   loads the skill and runs the rule engine (meets / does not meet / cannot assess)
src/coach/coach.ts   optional AI coach (local model first, hosted backup second) + validator
worker/coach-proxy/  hosted backup: Cloudflare Worker in front of OpenRouter's free models (key held as a Worker secret)
src/ui/              home (Hero), live camera, results page, video overlay, skill editor; index.css holds the design tokens
scripts/             asset fetch, skill quote verifier, headless end-to-end runner, link helper
tests/               unit tests
evidence/            curated outputs from the common sample, difficult copies, live camera, and YouTube videos (reports only)
```
