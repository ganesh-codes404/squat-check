# Build note

## What it does

A static web app. The user uploads a side-view squat video and gets, for each rep, every side-view criterion from the reference document. Each result is **meets**, **does not meet** or **cannot assess**, with the source page, timestamp, measured value ± uncertainty, the threshold and where it comes from, an explanation and feedback taken from the document. The video plays with an overlay showing pose points (observed vs estimated), the bar path, the midfoot line and the depth line at each bottom. Criteria a side view can't judge (knees out, stance width, grip, gaze…) are listed separately with the reason.

The video can also come from the **live camera** tab. There the app helps the user frame the shot and counts reps while recording, then analyses the recording exactly like an upload. It gives no verdicts live.

## Architecture

```
video file ──► capture.ts ──────────────► process.ts ──────────────► skill.ts assess() ──► Results UI
               seek frame by frame (30 fps) gap-fill ≤6 frames,        rule per criterion:      overlay, findings,
               MediaPipe Pose (33 points)   Savitzky–Golay smoothing,  margin vs uncertainty    JSON download
               plate tracker (bar position) noise → uncertainty,       → meets / does not /         │
                                            reps, bottoms, metrics      cannot assess               ▼
                                                    ▲                        ▲               coach.ts (optional)
                                     skill/criteria.yaml (measurement block + rules + feedback)  local Qwen rewrites text;
                                                                                             validator rejects invented
                                                                                             numbers / contradictions

camera ──► Live.tsx (rVFC loop) ──► live.ts readFrame / LiveAnalyser ──► framing checks + rep counter (no verdicts)
           same pose model,          side-on, size, level, plate:            │
           pickLifter, PlateTracker  limits from the skill's measurement block
           MediaRecorder (MP4/WebM) ── Stop ──► File ──► the upload path above (capture.ts … coach.ts)
```

- **The skill is data, separate from the app.** [skill/criteria.yaml](skill/criteria.yaml) holds every criterion: page citations with short verbatim quotes, whether a side view can assess it, the metric, the rule, `threshold_origin` (`document` vs `app_tolerance`), and the feedback text. [skill/SKILL.md](skill/SKILL.md) tells the coach model how to explain results. The app imports both at build time. The **Standard** tab has a YAML editor with **Apply and re-assess**, which re-runs the rules on the saved measurements without re-processing the video.
- **Results are deterministic.** The rule engine decides every result. The language model only rewrites wording and can't change a result.
- **"Cannot assess" is the default when unsure.** A check comes back cannot assess when any of these hold:
  - a point it needs was estimated (pose visibility < 0.5, outside the picture, a one-frame glitch, or gap-filled) or interpolated;
  - the measurement's uncertainty is above the rule's `max_uncertainty` (too unsteady to judge);
  - the value is within its measurement uncertainty of the threshold;
  - the metric couldn't be computed (for example, the bar wasn't tracked in ≥ 80% of the rep).
- **Observed vs estimated points.** Every pose point is tagged observed or estimated per frame (visibility, in-frame, glitch filter, gap-fill). The overlay draws observed points as filled cyan and estimated points as hollow amber. Each finding lists its inputs with their source: observed, estimated, derived (for example, midfoot from heel and toe), detected or interpolated (bar), or proxy.
- **Video-level checks before any judgement.** These stop the analysis with a reason:
  - the pose is found in < 60% of frames;
  - the camera isn't side-on (left and right hips more than 0.45 thigh lengths apart);
  - no rep is found.

  These show a warning but the analysis continues:
  - lifter too small in the picture (thigh under 100 video pixels); body-position checks are then cannot assess, and bar checks are kept;
  - camera tilted more than 6° (from the heel→toe line while standing); all position and angle checks are then cannot assess, and only hip drive (a change of angle) is kept;
  - angled camera;
  - feet not visible;
  - bar tracked in < 50% of frames;
  - a second person in > 30% of frames.

## Models and algorithms

| Part | What | Why |
|---|---|---|
| Pose | MediaPipe Pose Landmarker **heavy** (33 landmarks, Tasks Vision 1.4, WASM + WebGL, CPU fallback) | Best-accuracy browser pose model with per-point visibility; runs fully client-side. |
| Bar | Classical CV. A gradient Hough circle finds the nearest plate; candidates are ranked by rim coverage of one polarity × interior uniformity; frame-to-frame tracking uses a small search window. | The plate centre *is* the bar in a side view. No suitable browser barbell model exists, and training one wasn't feasible in the time. |
| Mirror check | At each bottom, the same pose model is run on the mirrored picture and the measurements are recomputed. The disagreement becomes a floor on the uncertainty. | On a mirrored copy of the sample, the model moved the hip about 40% of thigh length relative to the knee, flipping depth from "does not meet" to "meets". A model that disagrees with itself can't support a call. |
| Signal | Glitch filter (Hampel, ±3 frames), gap fill ≤ 6 frames, 7-point Savitzky–Golay smoothing; noise σ from residuals over the whole video and over each rep; uncertainty = max(propagated σ, floor from YAML) | Jitter becomes an explicit ± instead of a hidden error. |
| Reps | Peaks in normalised hip depth ≥ 0.35 thigh lengths; frames without a pose are bridged, never read as standing; descents or ascents under 0.25 s discarded as glitches; bottoms under 1 s apart merged; nearby peaks merged; bottom = deepest hip position, so depth is judged where it's most favourable to the lifter. A bottom only counts if the hips are seen going down to it and back up (standing, or ≥ 0.2 thigh lengths each side); otherwise the rep is cannot assess. | Works for any number of reps; ignores walk-outs and small bounces; a clip that starts or stops mid-rep can't have a false bottom judged. |
| Live counter | Hip drop in thigh lengths with a 0.1 s exponential average (frame-rate independent); standing = 5th percentile of the last 20 s; counts a rep at ≥ 0.35, ends it below 0.12 | Live frames arrive at an uneven rate (about 8 fps while recording, 20–45 while previewing), so it can't use the fixed-rate smoothing of the analysis. |
| Recording | `MediaRecorder` at 8 Mbps, MP4 (H.264) if the browser supports it, else WebM. WebM files report no duration, so the app seeks to the end once to read it. | MP4 plays and uploads almost everywhere; WebM is the fallback for browsers that can only record WebM. |
| Coach | Qwen3.5-9B Q4_K_M via `llama-server` on the user's machine, OpenAI-compatible API with a JSON schema | It's the model the user asked for. It runs locally, so it's free and the video data stays private. |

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

## Costs

| Item | Cost |
|---|---|
| Per analysed video | **$0.** Pose and bar tracking run in the user's browser. |
| AI coach | **$0.** A local model on the user's machine (about 20 s per video on an Apple-silicon laptop). |
| Hosting | **$0.** Static files on GitHub Pages. The 31 MB pose model is served as a static file. |
| Development | Claude Code session (AI pair programmer). *[Fill in from your Claude usage page.]* |

At scale, the marginal cost stays near zero because computation happens on the client. The trade-off is that analysis speed depends on the user's device.

## Measured performance (MacBook, headless Chromium, CPU delegate)

The common sample is 7.9 s long, 1080×1920, 236 frames. Timings are from `report.json` in each evidence folder.

| Step | Common sample | Low-res copy (240×426) |
|---|---|---|
| Load the pose model | 2 s | 2 s |
| Pose + bar, every frame | 45 s | 23 s |
| Mirror check (6 frames) | 1.5 s | 1.2 s |
| Signal processing + rules | under 5 ms | under 5 ms |
| AI coach (local Qwen 3.5 9B, optional) | about 20 s | about 22 s |

- The results page shows before the coach finishes; the coach text replaces the standard wording when it arrives.
- **WebGL delegate:** slower in headless Chromium, which only has a software GPU (178 s). It should be faster in a normal Chrome window with a real GPU; this wasn't measured.
- Re-assessing after a skill edit takes under 5 ms, because only the rule engine runs again.

## Trade-offs

- **In-browser instead of a server.** Gains: privacy, $0 cost, GitHub-hostable. Losses: speed depends on the device, and only browser-sized models can be used.
- **Seek-based frame stepping instead of real-time playback.** Every frame is sampled at its centre timestamp, so results are deterministic and independent of playback speed. It's slower than playback. The pose tracker is reset before each analysis, so a video gives the same result whether it's the first one analysed in the page or comes after others or after the live camera.
- **Rule engine plus an optional language model instead of a language model deciding.** Gains: reproducible, auditable, and editing the skill changes results predictably. Loss: the coach's wording is limited to what the validator accepts.
- **Live camera records, then analyses, instead of judging live.** Gains: one answer per rep, from the full pipeline with the mirror check. Loss: the user waits about a minute after stopping. Live pose at about 8 fps while recording is enough to frame the shot and count reps.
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
11. **Live camera.** Live pose runs at about 8 frames a second while recording on a laptop CPU (20–45 while only previewing; while recording it shares the CPU with the video encoder). That's enough for the framing checks and the rep count, not for judging. The recording is whatever the browser's encoder produces (H.264 Constrained Baseline in Chrome), usually lower quality than a phone's camera app, so filming on a phone and uploading is still the better route. Tested with Chromium's fake camera fed from the sample, not with a real webcam and a real lifter.
12. **A rep cut off by the start or end of the video isn't judged.** Its bottom isn't trusted unless the hips are seen going down to it and back up, so a recording that starts or stops mid-rep gives cannot assess for that rep.
