# Build note

## What it does

A static web app. The user uploads a side-view squat video and gets, for each rep, every side-view criterion from the reference document. Each result is **meets**, **does not meet** or **cannot assess**, with the source page, timestamp, measured value ± uncertainty, the threshold and where it comes from, an explanation and feedback taken from the document. The video plays with an overlay showing pose points (observed vs estimated), the bar path, the midfoot line and the depth line at each bottom. Criteria a side view can't judge (knees out, stance width, grip, gaze…) are listed separately with the reason.

The video can also come from the **live camera** tab. There the app helps the user frame the shot and counts reps while recording, then analyses the recording exactly like an upload. It gives no verdicts live.

Or it can come from a **link**: YouTube, Google Drive, Dropbox or a direct video link, optionally with a From–To range. The linked file is fetched to the user's computer and analysed exactly like an upload.

## Architecture

```
video file ──► capture.ts ──────────────► process.ts ──────────────► skill.ts assess() ──► Results UI
               seek frame by frame (30 fps) gap-fill ≤6 frames,        rule per criterion:      overlay, findings,
               MediaPipe Pose (33 points)   Savitzky–Golay smoothing,  margin vs uncertainty    JSON download
               plate tracker (bar position) noise → uncertainty,       → meets / does not /         │
                                            reps, bottoms, metrics      cannot assess               ▼
                                                    ▲                        ▲               coach.ts (optional)
                                     skill/criteria.yaml (measurement block + rules + feedback)  local Qwen (else hosted
                                                                                             backup: Worker → OpenRouter)
                                                                                             rewrites text;
                                                                                             validator rejects invented
                                                                                             numbers / contradictions

camera ──► Live.tsx (rVFC loop) ──► live.ts readFrame / LiveAnalyser ──► framing checks + rep counter (no verdicts)
           same pose model,          side-on, size, level, plate:            │
           pickLifter, PlateTracker  limits from the skill's measurement block
           MediaRecorder (MP4/WebM) ── Stop ──► File ──► the upload path above (capture.ts … coach.ts)

link ──► links.ts parseLink ──► Dropbox / direct file, no range: fetch() in the browser (CORS) ─────┐
         YouTube, Drive,        YouTube, Drive, a range, or a site without CORS:                     ├─► File ──► the upload path above
         Dropbox, direct        link helper on 127.0.0.1:8765 (scripts/link-helper.mjs:             │
                                yt-dlp / Drive download / https GET, ffmpeg cut to H.264) ───────────┘
```

**Why a local helper for links.** A page on GitHub Pages can only download a file if the other site allows it (CORS). Dropbox's download host does; Google Drive doesn't, and YouTube serves no plain video file at all. A hosted proxy would break the "$0, nothing leaves your computer" design and would mean running a YouTube downloader as a service. So the browser fetches what it can, and the rest goes through a ~400-line Node script the user runs on their own machine. The script has no dependencies and uses yt-dlp and ffmpeg if installed. It is locked down:
- it binds to 127.0.0.1;
- it answers only allowlisted origins and refuses cross-site no-CORS requests;
- it fetches only over https;
- each connection is checked against private and loopback addresses at connect time, redirects included;
- it caps files at 200 MB and clips at 60 s;
- it reads a YouTube video's length before downloading and refuses a long one without a range.

Chrome asks for local-network access when the hosted page calls it, as it already does for the coach.

- **The skill is data, separate from the app.** [skill/criteria.yaml](skill/criteria.yaml) holds every criterion: page citations with short verbatim quotes, whether a side view can assess it, the metric, the rule, `threshold_origin` (`document` vs `app_tolerance`), and the feedback text. [skill/SKILL.md](skill/SKILL.md) tells the coach model how to explain results. The app imports both at build time. The **Standard** tab has a YAML editor with **Apply and re-assess**, which re-runs the rules on the saved measurements without re-processing the video.
- **Results are deterministic.** The rule engine decides every result. The language model only rewrites wording and can't change a result.
- **"Cannot assess" is the default when unsure.** A check comes back cannot assess when any of these hold:
  - a point it needs was estimated (pose visibility < 0.5, outside the picture, a one-frame glitch, or gap-filled) or interpolated;
  - the measurement's uncertainty is above the rule's `max_uncertainty` (too unsteady to judge);
  - the value is within its measurement uncertainty of the threshold;
  - the metric couldn't be computed (for example, the bar wasn't tracked in ≥ 80% of the rep).
- **Observed vs estimated points.** Every pose point is tagged observed or estimated per frame (visibility, in-frame, glitch filter, gap-fill). The overlay draws observed points as filled off-white dots and estimated points as hollow amber rings. A point inside the plate's circle counts as estimated even when the model is confident: the plate is between the camera and the body, so the model is guessing. Each finding lists its inputs with their source: observed, estimated, derived (for example, midfoot from heel and toe), detected or interpolated (bar), or proxy.
- **Video-level checks before any judgement.** These stop the analysis with a reason:
  - the pose is found in < 60% of frames;
  - the camera isn't side-on (left and right hips more than 0.45 thigh lengths apart);
  - no rep is found.

  These show a warning but the analysis continues:
  - lifter too small in the picture (thigh under 100 video pixels); body-position checks are then cannot assess, and bar checks are kept;
  - camera at an angle (hips 0.27–0.45 thigh lengths apart; square side views measured 0.05–0.17, and angled YouTube clips 0.29–0.31); all position and angle checks are then cannot assess, and only hip drive (a change of angle) is kept;
  - camera tilted more than 6° (from the heel→toe line while standing; checked on square views only); the same checks are then cannot assess;
  - feet not visible;
  - bar tracked in < 50% of frames;
  - a second person in > 30% of frames.

  These act on single reps or frames:
  - **Camera or feet moved during a rep:** the ankle moved up or down more than 0.3 thigh lengths, or the shin or plate changed size by more than 30%. On still-camera footage these measured at most 0.14 thigh lengths and 1.15×. That rep isn't judged.
    - Plate size is used only on square views. Seen at an angle, the plate is an ellipse and the circle fit swings between its axes (35% within a rep on a still camera).
    - If every rep moved, nothing is judged, but the reps are still listed and counted (each is a real knee bend, which camera movement can't fake).
  - **A stand-up between reps must be seen.** Two bottoms are separate reps only if the knees are seen straight (≥ 150°, with hip, knee and ankle all observed) for at least 0.2 s between them. A pose glitch can make the hip jump to standing height for a moment, but the knee is then estimated or stays bent. Real stand-ups in the evidence lasted at least 0.3 s, glitches at most 0.1 s. If the knee can't be measured over half the gap (feet out of shot), the hip track alone decides, as before.
  - **Straight-leg "reps"** (knee straighter than 150° at the bottom, as when walking the bar out of the rack) aren't counted.
  - **A tracked circle that isn't the lifter's plate is ignored.** Either it didn't move up and down with the hips, or it is more than one torso length from the shoulders (another lifter's bar).

## Models and algorithms

| Part | What | Why |
|---|---|---|
| Pose | MediaPipe Pose Landmarker **heavy** (33 landmarks, Tasks Vision 1.4, WASM + WebGL, CPU fallback) | Best-accuracy browser pose model with per-point visibility; runs fully client-side. |
| Bar | Classical CV. A gradient Hough circle finds the nearest plate; candidates are ranked by rim coverage of one polarity × interior uniformity; frame-to-frame tracking uses a small search window. A second, small circle search at full resolution finds the end of the bar sleeve. | The plate centre is on the bar's axis. No suitable browser barbell model exists, and training one wasn't feasible in the time. |
| Bar perspective | The plate is about 0.6 m nearer the camera than the feet, so unless the camera looks exactly along the bar, the plate appears sideways of where the bar is above the feet. The sleeve end and the plate centre both lie on the bar's axis, so their offset measures the camera's angle. The bar's position in the plane of the feet = plate − k × (sleeve end − plate), per frame. k = 1.0–1.9 comes from Olympic-bar geometry; its range goes into the uncertainty. If the sleeve end isn't found, or the plate is under 60 px in radius (the sleeve end would be a few pixels across), ±0.25 foot lengths is added instead. A sleeve end more than 40% (at least 3 px) away from the rep's usual offset is ignored: while the plate sits still at a bottom, the search sometimes lands on a ring near the plate centre for many frames in a row. Bar-path drift uses the same corrected positions. | On the common sample the sleeve end sat 20–28 px from the plate centre. That put the plate about 0.25 foot lengths ahead of the bar's true position: enough to turn "too close to call" into "does not meet". |
| Hip point at the bottom | If the thigh (hip to knee) measures shorter at the bottom than its usual length, the hip point may have slipped forward toward the hip crease. The hip is moved back along the thigh to the full length. The change in back angle that gives is added to the back-angle uncertainty. For hip drive, only the difference between its two frames is added. | Checked by hand, the model put the hip about 100 px in front of the joint on the sample (rep 2) and about 70 px in front on a YouTube clip. Both times the back read 10–15° more upright than it was. |
| Mirror check | At each bottom, the same pose model is run on the mirrored picture and the measurements are recomputed. The disagreement becomes a floor on the uncertainty. | On a mirrored copy of the sample, the model moved the hip about 40% of thigh length relative to the knee, flipping depth from "does not meet" to "meets". A model that disagrees with itself can't support a call. |
| Signal | Glitch filter (Hampel, ±3 frames), gap fill ≤ 6 frames, 7-point Savitzky–Golay smoothing; noise σ from residuals over the whole video and over each rep; uncertainty = max(propagated σ, floor from YAML) | Jitter becomes an explicit ± instead of a hidden error. |
| Reps | Peaks in normalised hip depth ≥ 0.35 thigh lengths; frames without a pose are bridged, never read as standing; descents or ascents under 0.25 s discarded as glitches; bottoms under 1 s apart merged; nearby peaks merged; a movement whose legs never fold (thigh under 40° from vertical and knee over 110° throughout, with the hip and knee seen at the bottom) is an unrack or a fragment, not a rep; bottom = deepest hip position, so depth is judged where it's most favourable to the lifter. A bottom only counts if the hips are seen going down to it and back up (standing, or ≥ 0.2 thigh lengths each side); otherwise the rep is cannot assess. | Works for any number of reps; ignores walk-outs and small bounces; a clip that starts or stops mid-rep can't have a false bottom judged. |
| Live counter | Hip drop in thigh lengths with a 0.1 s exponential average (frame-rate independent); standing = 5th percentile of the last 20 s; counts a rep at ≥ 0.35, ends it below 0.12. The legs must also fold (thigh ≥ 40° from vertical or knee ≤ 110°, in two frames), and if the feet move (0.3 thigh lengths, or the shin changes size 1.3×) the movement is dropped and standing height is learned again | Live frames arrive at an uneven rate (about 7–9 fps on a laptop CPU, uneven from frame to frame), so it can't use the fixed-rate smoothing of the analysis. |
| Recording | `MediaRecorder` at 8 Mbps, MP4 (H.264) if the browser supports it, else WebM. WebM files report no duration, so the app seeks to the end once to read it. | MP4 plays and uploads almost everywhere; WebM is the fallback for browsers that can only record WebM. |
| Coach | Qwen3.5-9B Q4_K_M via `llama-server` on the user's machine, OpenAI-compatible API with a JSON schema | It's the model the user asked for. It runs locally, so it's free and the video data stays private. |
| Coach backup | OpenRouter free models (`z-ai/glm-5.3:free` at low reasoning, then `nvidia/nemotron-3.5-super-vl:free` with reasoning off, then `google/gemma-4-31b-it:free`), through a Cloudflare Worker ([worker/coach-proxy](worker/coach-proxy/src/index.ts)) that holds the key, fixes the models, caps the reply length and accepts only the app's origins | Most reviewers won't run a 9B model locally, so without a backup the hosted link would show no coach. OpenRouter and Cloudflare are free at this volume, and the Worker keeps the key out of the static site. These were the strongest free models on 14 Dec 2026 that accept a JSON schema. Reasoning is set per model because hidden reasoning used up the token allowance before any answer (see evidence section 5); the Worker moves to the next model when a reply is refused, empty or cut off. OpenRouter is asked to route only to providers that honour the schema, the Worker retries once without strict if a provider rejects its own output, and the app's validator still checks every reply. Groq was the first choice, but its sign-in failed for this account; the Worker works with any OpenAI-compatible API, so switching back is a settings change. Only measurements and text are sent, never the video. |

## Time

From the shell clock logged during the build (`date` at each milestone):

| Clock | Milestone |
|---|---|
| 09:47 | Start |
| 09:54 | Skill extracted; 30 of 30 quotes verified against the PDF |
| 10:09 | Core pipeline working end to end on the sample |
| 10:18 | Depth fixes (plate detector, heel point, kneecap offset) |
| 10:33 | Difficult-video fixes (rep gaps, out-of-frame points, `max_uncertainty`); docs drafted |
| 10:39 | Glitch filter, per-rep noise, tilt check |
| 10:46 | Rep plausibility, person continuity, mirror check, small-lifter check; final evidence batch |
| about 11:15 | Evidence curated, tests, docs, local commit |

Total: about 1.5 hours of agent wall-clock time, plus the user's review time. Most of that was verification on the sample and difficult videos, not writing code.

**Second session: live camera and restyle** (session clock, 13 Dec): requested at 13:48; live mode, restyle, the cut-rep fix, evidence runs and docs done at about 15:00, so a little over an hour. As before, most of the time went on end-to-end runs (each live run takes about 3 minutes) and checking screenshots.

**Third session: video links and the accuracy round** (session clock, 13 Dec): requested at 16:46. Done at about 18:30, so about 1¾ hours:
- the link input and the local link helper;
- hand-labelled checks of the common sample and nine YouTube videos;
- ten analysis fixes, each with a unit test, and a fix to the live view's frame-rate display;
- then, on request, a fix to the rep count on hand-held slow motion (18:25–18:45), with a unit test.
- three full re-runs of every evidence video, docs.

**Hosted coach backup** (session clock, 13 Dec, finished at about 22:50): the Cloudflare Worker (first for Groq, switched to OpenRouter on 14 Dec when Groq's sign-in failed), the local-first fallback in the app, nine proxy unit tests, and an end-to-end run of the sample with no local model and a stand-in upstream behind the Worker (run locally with `wrangler dev`). That run checked the plumbing (model, key, strict JSON and reply length reach the upstream; the reply is shown as **HOSTED BACKUP**), not the quality of the hosted model's text. Then, on 14 Dec (finished at about 22:05), live runs of the sample through OpenRouter: two failures from hidden reasoning using up the token allowance, fixed with per-model reasoning settings and moving on to the next model; the final run is in evidence section 5.

Most of the time went on looking at frames and re-running videos, not on code.

**Rep-count fixes** (17 Dec, after real webcam use): walking no longer adds live reps, and unracking the bar is no longer listed as a rep. Both checked on real clips and re-runs of the evidence videos. Not included in the total below.

**Total:** roughly 5½ hours of agent working time across the four sessions (about 1.5 + 1¼ + 1¾ + 1 for the hosted backup), plus the user's review time and the wait while accounts were set up. Within the brief's 4–6 hour time box.

## Costs

| Item | Cost |
|---|---|
| Per analysed video | **$0.** Pose and bar tracking run in the user's browser. |
| AI coach | **$0.** A local model on the user's machine (about 20 s per video on an Apple-silicon laptop). |
| AI coach backup | **$0** within free limits: OpenRouter's free models (about 50 requests a day on an account without credits; one per video) behind a Cloudflare Worker on the free plan. Over the limit, the app falls back to the skill's wording rather than paying. |
| Hosting | **$0.** Static files on GitHub Pages. The 31 MB pose model is served as a static file. |
| Development | Claude Code session (AI pair programmer). *[Fill in from your Claude usage page.]* |

At scale, the marginal cost stays near zero because computation happens on the client. The trade-off is that analysis speed depends on the user's device.

## Measured performance (MacBook, headless Chromium, CPU delegate)

The common sample is 7.9 s long, 1080×1920, 237 frames analysed. Timings are from `report.json` in each evidence folder. The sample was re-run on its own for this table. The other runs in the accuracy round ran three to five at a time, so their timings are inflated and aren't used here.

| Step | Common sample | Low-res copy (240×426) |
|---|---|---|
| Load the pose model | 2 s | 2 s |
| Pose + bar, every frame | 49 s (45 s before the sleeve-end search was added) | 23 s (previous build) |
| Mirror check (6 frames) | 1.6 s | 1.2 s (previous build) |
| Signal processing + rules | under 5 ms | under 5 ms |
| AI coach (local Qwen 3.5 9B, optional) | about 20 s | about 22 s |

- The results page shows before the coach finishes; the coach text replaces the standard wording when it arrives.
- **WebGL delegate:** slower in headless Chromium, which only has a software GPU (178 s). It should be faster in a normal Chrome window with a real GPU; this wasn't measured.
- Re-assessing after a skill edit takes under 5 ms, because only the rule engine runs again.

## Trade-offs

- **In-browser instead of a server.** Gains: privacy, $0 cost, GitHub-hostable. Losses: speed depends on the device, and only browser-sized models can be used.
- **Seek-based frame stepping instead of real-time playback.** Every frame is sampled at its centre timestamp, so results are deterministic and independent of playback speed. It's slower than playback. The pose tracker is reset before each analysis, so a video gives the same result whether it's the first one analysed in the page or comes after others or after the live camera.
- **Rule engine plus an optional language model instead of a language model deciding.** Gains: reproducible, auditable, and editing the skill changes results predictably. Loss: the coach's wording is limited to what the validator accepts.
- **Live camera records, then analyses, instead of judging live.** Gains: one answer per rep, from the full pipeline with the mirror check. Loss: the user waits about a minute after stopping. Live pose at about 7–9 fps is enough to frame the shot and count reps.
- **Strict "cannot assess".** On a real video some checks won't be called (the sample's back angle, for example). That's preferred over a confident wrong call.

## Known limitations (verified on real output)

1. **The pose model gives joint centres, not the hip crease or the kneecap top.** Depth compares the hip joint estimate with an estimated kneecap top (15% of thigh length above the knee centre, calibrated by eye on full-resolution crops of the sample). On the sample, the hip point sits level with the visible crease and well above the kneecap top (`evidence/common_sample_checks/`). Uncertainty has a floor of ±8% of thigh length, so a borderline squat comes back as cannot assess. The offset hasn't been checked on other bodies or clothing.
2. **GPU and CPU inference give different landmarks.** On the sample, the WebGL and CPU runs differed by about 14% of thigh length in depth and 9° in back angle, and picked bottoms 0.2–0.7 s apart. Both runs gave "does not meet" for depth, but the magnitude isn't precise to better than about ±10%. The evidence runs all use the CPU delegate, so they're comparable.
2b. **The pose model isn't consistent with itself.** The same frame mirrored, or tracked rather than detected fresh, can move the hip by 20–50% of thigh length relative to the knee. The mirror check turns that into uncertainty. On the sample it makes rep 2's depth and rep 1's knee position cannot assess. It can't catch a model that's consistently wrong in both orientations; on a 240×426 copy it was. Hence the minimum body size.
3. **Dark or noisy video shifts landmarks without lowering visibility.** On a darkened, noisy copy of the sample, the hip came out about 35% of thigh length lower than on the original, still marked observed. The per-rep noise estimate made both reps cannot assess instead of a false "meets", but only just. There's no brightness or noise check yet.
4. **The heel point slides up the ankle as the shin tilts.** So **heels down** is marked not assessable. The app measured a 0.2–0.4 foot-length "lift" in flat shoes on the sample.
5. **The bar is the plate centre.** It needs a visible round plate side-on. Bumper plates with logos work; partly hidden plates or very small plates may fail, in which case the bar checks show cannot assess.
6. **One lifter, side view only.** The front-view criteria (knees out, stance) aren't assessed.
7. **Thresholds marked `app_tolerance`** are the app's readings of qualitative phrases ("about 45°", "just a little in front"). They're labelled as such in the UI, the JSON and the skill.
8. **Browser support.** Tested in Chromium. Safari and Firefox are untested. The coach from the GitHub Pages site needs the browser to allow local-network access (Chrome asks once). Checked on the deployed site: with that permission granted, the sample gave the same 12 findings as locally and the coach answered in 18 s; without it, the app says the coach isn't connected and uses the skill's wording.
9. **A rep can be missed when the lifter is badly framed.** With the feet cropped out, the model's hip jumped above standing height through the whole first rep, so only 1 of 2 reps was found. The app shows fewer reps; it doesn't give a wrong verdict for the missing one.
10. **The coach's wording varies from run to run.** The findings don't. In one run of the rotated video the validator hid the coach's hip-drive text for both reps; on the rerun nothing was hidden. Hidden text is kept (`coach.rejected[].text`, and "Show the hidden AI text" on the card) so it can be inspected.
11. **Live camera.** Live pose runs at about 7–9 frames a second on a laptop CPU in headless Chromium (while recording it shares the CPU with the video encoder). Earlier figures of 20–45 fps while previewing came from a display bug that averaged 1/Δt; it now averages the time between frames. That's enough for the framing checks and the rep count, not for judging. The recording is whatever the browser's encoder produces (H.264 Constrained Baseline in Chrome), usually lower quality than a phone's camera app, so filming on a phone and uploading is still the better route. Walking in front of the camera used to count as reps, because it moves the hips up and down in the picture (reported from real webcam use on 17 Dec); the counter now also checks the legs and feet. On a looped YouTube clip with an unrack and a walk-out, the old counter showed 8 reps for 6 squats; the new one counted no walking and found 6 and 5 of the 6 in two runs (angled view, the plate hides the hips at the bottom). Automated runs use Chromium's fake camera, not a real webcam and lifter.
12. **A rep cut off by the start or end of the video isn't judged.** Its bottom isn't trusted unless the hips are seen going down to it and back up, so a recording that starts or stops mid-rep gives cannot assess for that rep.
13. **The pose model can be wrong while saying it's sure, especially where the plate covers the body.** At the sample's rep-2 bottom, the hip point sits about 100 px (0.4 thigh lengths) in front of where the thigh and buttock outline put the hip joint, and it's marked observed. The mirror check doesn't catch it, because the model is wrong the same way in both orientations. The app now checks the thigh's length at the bottom instead. On the bodyweight YouTube video, where the hip point is right, the thigh measured 98–100% of its usual length at every bottom. Where the hip was found to be wrong by hand, it measured 63–84%: on the sample, the live recording and the split-screen clip. The gap goes into the back-angle uncertainty (see "Hip point at the bottom"). The angle's value isn't corrected, only its range, because a thigh also looks shorter when the knees point out toward the camera.
14. **The bar's perspective correction rests on bar geometry.** The bar's position above the feet comes from the plate centre and the end of the sleeve, with k between 1.0 and 1.9. The range is in the uncertainty, but a bar with unusual plates, very short sleeves or collars hiding the sleeve end falls back to a fixed ±0.25 foot-length allowance, which leaves most bar-over-midfoot results too close to call.
15. **Angled cameras.** The hip-gap ratio separates square side views (0.05–0.17 on every evidence video) from views 30–45° off the side (0.29–0.31), and between 0.27 and 0.45 only hip drive is judged. A view in front of the side and from above can still read as square: on one YouTube video (ratio 0.14) only the camera-tilt check stopped it, and its message says "tilted" when the real cause is the angle.
16. **Hand-held, slow-motion and edited videos.** A rep where the camera or the feet moved isn't judged; if every rep moved, nothing is judged but the reps are still counted. On a hand-held slow-motion clip of one squat, pose glitches during the 35 s ascent split it into five reps. A rep now needs the knees seen straight in between, and the clip gives one rep. That rep's window still ends at a glitch (27 s) rather than at the real stand-up (59 s). Nothing in it is judged, so only the timeline is off. Speed isn't detected: hip drive is a change of angle, so slow motion doesn't change it, and no check uses time.
17. **Video links depend on outside services.** YouTube and Google Drive need the local link helper, plus yt-dlp for YouTube. YouTube changes break yt-dlp from time to time (update it with `brew upgrade yt-dlp`). Private Drive files and Drive's download quota come back as a clear error, not a video.
18. **The hosted coach backup runs on free models that change.** It's deployed and checked on the sample (evidence section 5: 12 of 12 texts accepted, numbers and pages correct, one explanation blames visibility when the real reason was the mirror check). OpenRouter's free models and limits change (about 50 requests a day without credits), and on these runs the first choice (GLM-5.3) never gave a complete reply, so the second (Nemotron) answered. When every model fails, the app shows "AI coach failed" and uses the skill's wording. Its replies come from a different model than the local Qwen, so wording and how often the validator hides text may differ.
