# Squat Check

Upload a side-view video of your back squat, or film one with your camera, and get a rep-by-rep check against a written coaching standard. For each rep you get: the criterion and its source page, the result (**meets / does not meet / cannot assess**), when it happened, what was measured (± uncertainty), why, and what to fix.

Everything runs in your browser. The video never leaves your computer. There are no accounts, no API keys and no server costs. The fonts are bundled with the app, so the page makes no third-party requests.

- **Live app:** https://ganesh-codes404.github.io/squat-check/
- **Repository:** https://github.com/ganesh-codes404/squat-check
- **The skill (the coaching standard as data):** [skill/criteria.yaml](skill/criteria.yaml) + [skill/SKILL.md](skill/SKILL.md)
- **How it was built, costs, limits:** [BUILD_NOTE.md](BUILD_NOTE.md) · **Evidence:** [evidence/](evidence/README.md)

## Run it locally

Needs Node 22.12+ and a desktop Chromium browser (Chrome or Edge). Safari and Firefox are untested.

```bash
npm install
npm run dev        # http://localhost:5173
```

The first `dev` or `build` copies the MediaPipe WASM files into `public/mediapipe/` and downloads the pose model (about 31 MB) into `public/models/`. Both folders are gitignored.

No environment variables are needed.

## Optional: the AI coach (local Qwen)

Results come from a deterministic rule engine. The optional coach only rewrites the explanations and feedback in plainer words, using the skill's quotes, and it can't change any result. Without it, you get the same results with wording taken from the skill file.

```bash
brew install llama.cpp      # or build llama.cpp from source
llama-server -m /path/to/Qwen3.5-9B-Q4_K_M.gguf -c 16384 -ngl 99 --parallel 1 \
  --host 127.0.0.1 --port 8080 --reasoning off
```

The app looks for it at `http://127.0.0.1:8080`; you can change this under **AI coach** on the upload screen. If you open the app from GitHub Pages, Chrome may ask to allow access to devices on your local network. Allow it, or run the app locally instead.

## Live camera

The **Live camera** tab uses your webcam or phone camera (Chrome asks for permission; it needs `https://` or `localhost`).

- **While you set up**, it draws the skeleton and the plate on the picture and runs six framing checks: lifter found, whole body in frame, side-on, large enough, plate found, camera level. Each check uses the same limits as the analysis (from `skill/criteria.yaml`). All green means the recording will pass the analysis's video checks. Single checks can still come back cannot assess, for example when the pose model isn't sure where the hip is.
- **While you record** (optionally after a 5 or 10 s countdown), it counts reps and shows the hip-height trace. Recording stops on its own at 60 s.
- **When you press Stop**, the recording goes through exactly the same analysis as an uploaded video, mirror check and coach included, and you can save the file.

The live view never says "meets" or "does not meet". Live pose runs at about 8 frames a second while recording on a laptop CPU (20–45 while only previewing), which is fine for framing and counting but not for judging. Verdicts come only from the full analysis of the recording.

## Recording a video that works

- Film from the **side**, roughly square-on, at hip height, with the camera still and level (a tripod or something to lean it on).
- Record at **720p or higher**, with the body filling most of the frame height. If the lifter is too small in the picture, body-position checks show cannot assess.
- Keep the **whole body and the plates** in frame for the whole set, feet included.
- 2–60 seconds; MP4, MOV, WebM or M4V; up to 200 MB. Multiple reps are fine.
- Keep one person in frame if you can. The app tracks the largest person.

If the video isn't usable (no person, wrong angle, no reps found), the app says why instead of guessing. If one measurement isn't reliable, that check shows **cannot assess** and says what was missing.

## Tests and checks

```bash
npm test                 # unit tests: signal processing, rep detection, rule engine, coach validator, plate detector, live counter
npm run verify-skill     # checks that every quote in the skill appears on its cited page (needs the PDF, see below)
npm run e2e -- <video> <outDir> --cpu   # runs the real app headless on a video; writes report.json + screenshots
npm run e2e -- <camera.y4m> <outDir> --cpu --live=16   # live mode: the file is played as a fake camera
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
                     live.ts: per-frame readings, framing checks and the live rep counter
src/skill/skill.ts   loads the skill and runs the rule engine (meets / does not meet / cannot assess)
src/coach/coach.ts   optional local LLM rewrite + validator
src/ui/              home (Hero), live camera, results page, video overlay, skill editor; index.css holds the design tokens
scripts/             asset fetch, skill quote verifier, headless end-to-end runner
tests/               unit tests
evidence/            curated outputs from the common sample and difficult videos
```
