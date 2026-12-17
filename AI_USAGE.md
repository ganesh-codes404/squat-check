# How I used AI to build Squat Check

*My account for the submission's "how you used AI" item. Prompts are quoted as I typed them; "…" marks a cut.*

## Summary

- **Who did what.** I built Squat Check with an AI coding agent, Claude Code running Claude Opus 5.5, doing almost all of the writing: code, tests, the skill file, the evidence runs and the docs. I set the constraints and approved the plan. I decided what counted as evidence and reviewed the outputs.
- **The AI inside the product.** A small local model, Qwen3.5-9B, only rewrites explanations. If it isn't running, a free hosted model does the same job. Neither can change a result, and a validator discards the text if it invents a number or contradicts the rules.
- **Headline mistake.** The AI built a "heels down" check that measured the wrong thing. It reported heel lifts of 0.2–0.4 foot lengths, with document-backed feedback, on a lifter whose shoes were flat on the floor. Looking at the video frames caught it, not reading the code.
- **The other caught mistakes.** Twenty-five more entries are listed in section 5. The ones that mattered were caught by one of four things:
  - looking at real frames;
  - unit tests on synthetic data;
  - running the real app end to end on videos where the right answer was known;
  - using it myself (walking in front of the live camera, mistake 25).

---

## 1. Tools and their roles

| Tool | Role | What it was not trusted with |
|---|---|---|
| **Claude Code (Claude Opus 5.5)**, an agentic coding assistant in my terminal/IDE | Read the brief and the reference PDF. Proposed the plan and stack. Wrote the app, the skill file, the tests, the e2e runner and the docs. Ran the app headless on real and modified videos, read the output frames, debugged failures. | Deciding what counts as correct. Publishing: it asked before making the repo public and before pushing. My private email: it used a GitHub no-reply address for commits. |
| **Qwen3.5-9B Q4_K_M** (local, llama.cpp `llama-server`), inside the product | Optional "coach": rewrites each finding's explanation and feedback in plainer words, using only the document's quotes and cues. | Results. Numbers. Any advice not in the document. |
| **Free hosted models on OpenRouter** (GLM, Nemotron, Gemma), through a small Cloudflare Worker | The same rewriting job when no local model is running. | The same limits, and the same validator. They get measurements and text, never the video. |
| **MediaPipe Pose Landmarker** (a pretrained pose model, not generative) | Finds 33 body points per frame in the browser. | Its points are treated as estimates with uncertainty, and checked against themselves (the mirror check). |
| Classical tools: ffmpeg, pdf.js, Playwright/Chromium, Vitest | Making test videos, checking quotes against the PDF, driving the real app, unit tests. | — |

---

## 2. How the work went

All times are from the session clock (IST).

| When | My instruction (selected prompts, verbatim) | What the agent did |
|---|---|---|
| 11 Dec 12:56 | "Before starting anything give me a comprehensive report on what you are gonna do, what is the tech stack, why the tech stack over the available options and its use in the tech stack, how long this will take for you to build" | Read the brief and the 35-page reference. Proposed a plan and stack with alternatives and a time estimate. |
| 11 Dec 13:03 | "Here is my plan, Build a web app that can be hosted through github, Use the locally downloaded LLM for the purpose of this project, I think it is Qwen9B. Rest of the tech stack is fine. Give me a new report with these revised constraints" | Re-planned as a static, browser-only app (GitHub Pages), with the local Qwen model as an optional coach behind a deterministic rule engine. |
| 12 Dec 09:46 | "Approved, finish quickly, choose the fastest path to finish all the time…" | Built it. Milestones logged with `date`: skill extracted and 30/30 quotes verified at 09:54; pipeline end to end at 10:09; then rounds of fixes driven by evidence runs (10:18, 10:33, 10:39, 10:46); docs, tests and a local commit by about 11:15. |
| 12 Dec 10:49 | "keep going, finish the rest…" | Finished the evidence and docs. |
| 12 Dec 19:35 | "keep going, finish the rest" | Took this as approval to publish: created the public GitHub repo, enabled Pages, pushed. Then ran the e2e against the deployed site: the same 12 findings, and the coach answered once Chrome's local-network permission was granted. |
| 12 Dec 19:45 | "stop the server, I will get back to you" | Stopped the local model server it had started. It left alone a second model server on another port that belonged to a different project. |
| 13 Dec 13:48 | "Add in a feature that accepts live video feed, make the UI pop more more like this repo I have 3di-men on my git account, make the frontend look similar to that" | Built the live camera mode and restyled the app after my own design system (from my 3di-men repo). Tested live mode with Chromium's fake camera. The live runs found two real bugs (mistakes 8 and 9 below). |
| 13 Dec 15:02 | "remove … ai_usage files from git and all of their trace from the repo, rest push it" | Took this file out of the repo and its history. I put it back on 17 Dec for the submission. |
| 13 Dec 16:46 | "now test the accuracy of the whole thing on the sample video first and then more common yt videos, also add in a place to put links as well…" | Added video links and a local link helper. Checked the sample and nine YouTube videos against the frames. Confident results went from 90 to 23; 69 of the original 90 were wrong or unsupported (mistakes 13–23). |
| 13 Dec 18:28 | "fix the The rep count is wrong on the hand-held slow-motion clip (5 reps listed for 1 squat)." | Added the stand-up rule (mistake 19). |
| 13 Dec 22:36 | "We can have it running as an alternate to the current Qwen model just as a back up" | Built the hosted coach backup. On 14 Dec I approved the Cloudflare login and created the API key; the agent deployed it, found two failures on the first real runs (mistake 24) and fixed them. |
| 14 Dec 22:05 | "push it, make it submission ready" | Pushed, re-ran the sample on the live site, added the reviewer notes. |
| 17 Dec 20:57 | "Quick fix, me walking in the live camera feed is bumping up the reps so fix that small part" | Fixed the live counter (mistake 25). |
| 17 Dec 21:10 | "push it, and fix the unracking rep too" | Fixed the full analysis, re-ran 17 videos, pushed (mistake 26). |

Total agent time: roughly 5½ hours up to 14 Dec (about 1.5 + 1¼ + 1¾ + 1), then about 40 minutes of rep-count fixes on 17 Dec, plus my review time. The brief's time box was 4–6 hours.

---

## 3. What I decided and what I delegated

**I decided:**
- **Platform:** a web app hostable on GitHub, not a backend or a mobile app.
- **Model:** the local Qwen model for the AI coach, not a hosted API. (Later I added a hosted backup, so reviewers see the coach without setup.)
- **The core principle:** code decides results and the model only phrases them; "cannot assess" is better than a guess.
- **What counts as evidence:** frames I can look at, known-answer test videos, and the PDF itself for quotes.
- **When to publish**, and what goes in the public repo.
- **The new features** (live camera) and the visual direction (my own design system).

**I delegated:**
- extracting the criteria, quotes and pages from the PDF into the skill file;
- all application code: pose capture, plate tracking, signal processing, rep detection, metrics, rule engine, coach prompt and validator, UI, live mode;
- unit tests, the end-to-end runner, evidence runs and the first reading of their outputs;
- first drafts of every doc.

---

## 4. What was delegated, and how it was checked

| Delegated | How it was checked |
|---|---|
| **The skill:** turning the 35-page reference into `skill/criteria.yaml` (15 criteria, 30 quotes with pages, rules, feedback) and `skill/SKILL.md` | `npm run verify-skill` extracts each PDF page with pdf.js and confirms every quote appears on its cited page: 30 of 30. The page convention (reference page = PDF page − 3) was checked by hand on the depth pages. A unit test fails if any criterion lacks a page, or if any number not from the document isn't labelled `app_tolerance`. |
| **Which criteria a side view can assess** | Reviewed one by one. Six are judged (one, hip drive, as a labelled proxy). Nine are listed as not assessable, each with a reason. "Heels down" moved to not assessable after looking at real output (mistake 1). |
| **Pose, plate tracking, signal processing, metrics** | Run on the real sample through the real app (production build, headless Chromium). Overlay frames at the start, bottom and ascent of every rep inspected by eye. Full-resolution crops at both bottoms for depth. The plate circle checked on every frame. |
| **Behaviour on bad input** | Seven copies of the sample made with ffmpeg, so the right answer is known: dark and noisy, feet cropped, rotated, mirrored, low-res, mirrored + low-res + 15 fps, no lifter. Later, a copy cut mid-rep. Each run checked for "never a confident wrong verdict". |
| **Rule engine, rep detection, coach validator, live rep counter** | 46 unit tests at first (91 now), including "editing the skill changes the assessment", "invented numbers are rejected", and the live counter replayed on the sample's recorded hip track at 30 fps and at 7.5 fps with dropped frames. |
| **Skill edits** | A test re-assesses the recorded sample under edited rules and checks each before/after flip (the table I use in the demo). |
| **The coach prompt** | Real runs against local Qwen, outputs read against the findings. Everything passes a validator: unknown ids, numbers not in the input, contradictions with the result, visibility excuses for a borderline value, and text over 900 characters are discarded. The skill's own wording is shown instead. |
| **Live camera mode** | Chromium's fake camera fed from the sample. Checked that the six framing checks show real measured values, that reps are counted, and that the recording's analysis agrees with the upload. A re-upload of the saved recording gives identical findings. |
| **The redesign** | Screenshots in dark and light themes and at phone width. A regression run: the sample still gives the same 12 findings, value for value. |
| **Docs** | Every number in the docs was taken from a report file or a run log. Two unverified claims were removed before they were committed (section 6). |

---

## 5. Mistakes the AI made that were caught

Each one lists the symptom, how it was caught, the cause and the fix.

### 1. A plausible but wrong check: heel lift (the main example)
- **Symptom.** "Heels down" was measured from the pose model's heel point. On the common sample it reported the heels lifting 0.2–0.4 foot lengths at every bottom. The numbers looked reasonable, and the check would have shown "does not meet" with confident, document-cited feedback.
- **How it was caught.** Looking at the overlay frames: the lifter's shoes are flat on the floor the whole time.
- **Cause.** The heel *landmark* slides up the back of the ankle as the shin tilts forward. That's a model artefact, not a lift.
- **Fix.** `heels_down` is `assessable: no` in the skill, with the reason recorded there and shown in the app. The metric is still computed for debugging; nothing is judged from it.
- **Lesson.** A number with an uncertainty and a citation can still measure the wrong thing. Only looking at frames caught it.

### 2. The plate tracker locked onto gym clutter
- **Symptom.** At the bottom of the squat, the bar position jumped into the rack above the plate.
- **How it was caught.** Watching the circle on the overlay frame by frame.
- **Cause and false fixes.** The first detector took the strongest circle-vote peak. Each partial fix created a new failure:
  - ranking candidates by how complete their rim is let small background rings win;
  - ranking by completeness × radius made the first search lock onto the rack.
- **Fix.** The rim's edges must share one polarity (a dark plate on a lighter background, or the reverse), the inside of the circle must be uniform, the first search starts at the shoulders (where the bar sits), and tracking uses a tight window. Verified by checking the circle on every frame of the sample.

### 3. An off-centre plate estimate
- **How it was caught.** A unit test with a synthetic plate: the detected centre was 3–4 px off on a sharp-edged disc.
- **Cause.** With coarse gradient directions, the votes form a ring rather than a peak.
- **Fix.** Each candidate is refined by a small local search for the most complete rim. The test now passes, with clutter added.

### 4. Difficult videos broke rep counting
- **Symptom.** On the feet-cropped copy, the app found 5 reps instead of 2 and judged a mid-descent frame as a "bottom". It also called a physically impossible back angle (−66° ± 94°) "does not meet".
- **How it was caught.** The difficult-video evidence runs.
- **Three causes, three fixes:**
  - Frames with no pose were treated as "standing" in rep detection. They're now bridged as unknown.
  - The pose model places cropped-off feet outside the picture with high confidence. Points outside the picture now count as estimated.
  - A value far enough outside the range beat even a huge uncertainty. Each rule now has a `max_uncertainty` in the skill; above it, the result is cannot assess.
- **The dark copy.** The pose jumped for about 10 frames and made a fake rep with a 2-frame descent. Reps whose descent or ascent takes under 0.25 s are now discarded, and the person tracker prefers the detection nearest the previous frame.
- **The rotated copy.** An 8° camera tilt plus darkness gave a false depth "meets". The app now measures tilt from the floor line under the feet and doesn't judge positions or angles past 6°.
- **Tests.** All of these have unit tests except the tilt check, which is covered by the rotated-video evidence run.

### 5. The pose model disagreed with itself (the mirrored video)
- **Symptom.** On a mirrored copy of the sample (lifter facing right), depth read **"meets" (+18 %)** where the original reads **"does not meet" (−25 %)**. Same squat, opposite verdict.
- **How it was caught and isolated.** I asked for separate mirrored-only and low-res-only copies. Low-res-only gave the right answer; mirrored-only gave the wrong one. The per-metric detail in the report showed the model putting the hip almost level with the knee in the mirrored picture.
- **Fix: a mirror check.** At each bottom, the model is re-run on the mirrored frame. The disagreement becomes a floor on the uncertainty.
- **Result.**
  - The mirrored copy's depth is now cannot assess.
  - On the original, rep 1 stays "does not meet": the check moved it by 6.6 %, inside its ±12 % uncertainty.
  - Rep 2 becomes cannot assess (±31 %).
- **Follow-up.** On a 240×426 copy the model was consistently wrong in both orientations, so the app now also requires the lifter to be at least 100 pixels of thigh tall.

### 6. Depth uncertainty was too narrow
- **Symptom.** The uncertainty floor was 3 % of thigh length.
- **How it was caught.** The pose model gives joint centres, not the hip crease or the top of the kneecap. A GPU run and a CPU run of the same video disagreed by about 14 % of thigh length.
- **Fix.**
  - The floor was raised to 8 %.
  - The kneecap-top offset was recalibrated from 10 % to 15 % of thigh length, on full-resolution crops where the kneecap is visible (`evidence/common_sample_checks/`).
  - The limitation was documented.
- **Result.** The sample's rep 1 still reads "does not meet", which the crops support: the hip crease is well above the kneecap top. Borderline squats now come back as cannot assess.
- **A wrong reading of the crop.** The agent first said the pose hip sat "high on the shorts", which would have overstated the depth miss. A second look showed it level with the visible crease.

### 7. The coach gave the wrong reason
- **Symptom.** For the borderline back angle (65° ± 9° against a 60° limit), Qwen said the hip or shoulder "was not visible enough".
- **How it was caught.** Reading the coach's output against the findings. The points were observed; the value was simply too close to call.
- **Cause.** The prompt included the skill's generic cannot-assess cue, which mentions visibility.
- **Fix.**
  - The prompt now carries the engine's own reason.
  - The validator rejects visibility excuses whenever a margin exists, because a margin can only be computed when every point was seen.
  - There's a unit test for it.

### 8. A cut-off rep was judged at a frame that wasn't its bottom (found by the live camera)
- **Symptom.** The first end-to-end run of the live camera stopped recording while the lifter was on the way down. The analysis found a fifth "rep" whose deepest point was the last frame of the video, and judged its depth "does not meet" (−22.5 ± 8.5 % of thigh length) at a frame that was still mid-descent. An uploaded clip that starts or ends mid-rep would do the same.
- **How it was caught.** Reading the live run's report: rep 5's bottom was frame 502 of 513.
- **Fix.** A bottom only counts if the hips are seen going down to it and back up: back to standing, or a rise of at least 0.2 thigh lengths on each side. Otherwise every check on that rep is cannot assess, with the reason "the video starts or ends partway through this rep". The timeline marks the rep "cut".
- **Checked by:**
  - two unit tests (a clip that stops mid-descent; one that starts just before the bottom);
  - a copy of the sample cut at 5.5 s, partway down rep 2: all six rep 2 checks are cannot assess, while rep 1 is still judged;
  - a live recording that started near a bottom: that rep is cannot assess;
  - a re-run of the common sample: the same 12 findings as before.

### 9. The same video could give slightly different numbers (found by comparing live and re-upload)
- **Symptom.** Uploading the saved live recording gave values about 0.2 % different from the live flow's analysis of the same file. In one run it also flipped whether a half-seen first rep was judged.
- **How it was caught and isolated.** A probe that analysed one clip twice in the same page: the hip positions differed from the second frame on.
- **Cause.** MediaPipe's video mode tracks the person from frame to frame, and that state carried over from the live camera, or from a previous video, into the next analysis. This also affected two uploads in a row, not just live mode.
- **Fix.** The tracker is reset at the start of every analysis. The probe now gives identical tracks and metrics on both runs, and the live flow and the re-upload give identical findings (24 of 24).

### 10. A test-harness failure that looked like an app bug
- **Symptom.** After a live recording, the results player in the headless test browser couldn't decode the video ("video decode error"), and the test runner hung on its first seek. It looked like a problem with browser-recorded MP4s, and the agent made two speculative app changes to fix it.
- **How it was narrowed down:**
  - the recording decoded cleanly with ffmpeg and played in a plain page;
  - an ordinary 16 s ffmpeg-made upload failed the same way;
  - the full analysis followed by playback worked fine outside the runner.
- **Cause.** The runner's full-page screenshot. On a tall results page (4–5 reps), headless Chromium can't capture it in one shot, and the failed capture also broke video decoding in the page.
- **Fix.** The runner takes the per-rep overlay screenshots first, and a viewport screenshot when the page is very tall. The two speculative app changes were reverted.
- **Lesson.** Prove where a failure is before changing the product.

### 11. A misleading overlay label on a cut-off rep
- **Symptom.** For a rep that wasn't judged (depth value deliberately removed), the overlay still read "Rep 1 bottom: hip below kneecap line (0% thigh)", which implies a passing depth.
- **How it was caught.** Looking at the evidence screenshot.
- **Fix.** It now reads "depth not judged (rep cut off)".

### 12. Smaller ones
- A "middle of the bottom pause" rule, meant to steady the bottom frame, picked a frame 0.5 s away on the sample's paused second rep. Reverted to the deepest point.
- The agent first described the lifter as facing right; they face left. The code infers facing from heel vs toe, so results were unaffected.
- On the live hip-height chart, the two axis labels overlapped (found in a screenshot; fixed).
- A shell command waited on input and hung; Node's TypeScript stripping rejected a TypeScript feature (parameter properties). Both found and fixed immediately.

### 13. The bar was judged at the plate, not above the feet (found in the accuracy round)
- **Symptom.** On the common sample, "bar over midfoot" said does not meet on both reps (+0.40 / +0.38 foot lengths toward the toes), with a ±0.04 uncertainty.
- **How it was caught.** I asked for accuracy testing against hand-labelled frames. On full-resolution grids of the two bottoms, the end of the bar sleeve (a red cap) sat about 20–30 px from the plate centre. The bar points slightly toward the camera, and the plate is at its end, about 0.6 m nearer the camera than the feet.
- **Cause.** The plate centre was treated as "the bar" with no perspective term, so the uncertainty was far too small.
- **Fix.**
  - A second, small circle search finds the sleeve end.
  - The bar's position above the feet = plate − k × (sleeve end − plate), with k 1.0–1.9 from bar geometry and its range in the uncertainty. If the sleeve end isn't found, ±0.25 foot lengths is added instead.
  - Result on the sample: too close to call on both reps (−0.17 ± 0.07 and −0.19 ± 0.07).
- **The fix itself had two bugs, both caught by tracing frame-by-frame values:**
  - The first version applied one median offset to the whole rep, which pushed the standing frames to −0.24 ("does not meet" the other way). The offset depends on where the plate is in the picture, so it's now taken per frame.
  - The sleeve-end search window (±0.35 plate radii) missed every standing frame, where the sleeve end sat ~0.42 radii away. Widened to 0.55; the sleeve end is now found in 233 of 237 frames, up from about 165.
- **Follow-on.** Bar-path drift is now measured in the plane of the feet too: 0.32 / 0.34 instead of the plate's 0.40 / 0.44. Still does not meet, but now for the right reason.

### 14. A shoulder behind the plate counted as observed
- **Symptom.** The back angle on the sample used a shoulder point marked "observed" at every bottom.
- **How it was caught.** On the bottom frames, the shoulder is behind the plate. The model was guessing, and its visibility score still said it was sure.
- **Fix.** Any body point inside the plate's circle (< 0.96 radius) counts as estimated. The back angle then uses the bar as the upper-back point. That proxy carries the plate's perspective error, ±10–13° on the sample, so back angle is now cannot assess on both reps (it said does not meet for rep 2 before).
- **Also found while checking it.** At the rep-2 bottom, the model's hip point is about 100 px in front of where the thigh and buttock outline put the hip joint. The mirror check can't catch that, because the model is consistently wrong in both orientations. It is recorded as a limitation.

### 15. A walk-out counted as a rep, with five confident wrong results (YouTube video)
- **Symptom.** On a YouTube clip, the step back out of the rack was counted as rep 2 and judged at a frame where the thigh was vertical: five "does not meet" results.
- **Fix.** A "bottom" where the knee is straighter than 150° (hip, knee and ankle all seen) isn't a rep, and a warning says one was ignored. A unit test covers it.

### 16. A medicine ball on a shelf was tracked as the barbell (YouTube video)
- **Symptom.** On a bodyweight-squat video, bar over midfoot said does not meet. There is no barbell.
- **Fix.** A tracked circle must move up and down with the hips (at least 30% of the hip's travel), or it's dropped with a warning.

### 17. Another lifter's plate was used (YouTube split-screen video)
- **Symptom.** A split screen showing the same lifter twice, a "wrong" squat on the left and a "right" one on the right, facing each other. For most reps the pose was the left figure while the plate was the right figure's, so bar over midfoot said does not meet by 8 foot lengths on 11 reps. (I first described this as two lifters squatting in step; the frames show one lifter shown twice.)
- **Fix.** A plate more than one torso length from the analysed lifter's shoulders is ignored, with a warning.

### 18. Angled camera views gave impossible values (YouTube videos)
- **Symptom.** Clips filmed 30–45° off the side gave results like the bar 2.2 foot lengths from the midfoot, judged confidently. The app warned "the camera may be at an angle" and judged anyway.
- **Fix.** The hip-gap ratio separated the views cleanly: square views measured 0.05–0.17, angled ones 0.29–0.31. Above 0.27, only hip drive is judged.

### 19. A moving camera and edited videos (YouTube videos)
- **Symptom.** On a hand-held slow-motion clip of one squat, the app counted six reps and judged two of them confidently. On an edited instructional video that cut between front and side views, it judged reps across the cuts.
- **Fix.** Per rep: if the ankle moves up or down more than 0.3 thigh lengths in the picture, or the shin or the plate changes size by more than 30%, the camera (or the feet) moved, and the rep isn't judged. Still-camera reps measured at most 0.14 thigh lengths and 1.15×. At first a video where every rep moved was refused. Now the reps are still listed but nothing is judged, because refusing hid the rep count.
- **Rep count (fixed after the round, on request).** Pose glitches during the slow-motion clip's 35 s ascent made the hip jump to standing height for 1–3 frames, and each jump split the squat. The knee angle showed one squat (179° → 66° → 179°), and camera movement doesn't change it. Two bottoms are now separate reps only if the knees are seen straight (≥ 150°, all points observed) for 0.2 s between them. Real stand-ups in every evidence video lasted ≥ 9 frames, glitches ≤ 3. The clip now gives 1 rep, and the sample and the 14-rep split screen are unchanged. A rule for rep start and end points was tried and dropped: it moved good boundaries on five videos.

### 20. Unit conversions in the skill's notes were wrong
- The skill's notes turned foot lengths into centimetres as if the pose model's heel-to-toe distance were the whole shoe. Measured on the evidence videos, it's 0.71–0.77 of the shoe, so 0.15 foot lengths is about 3 cm, not 4, and 0.25 is about 5 cm, not 7. Corrected in `criteria.yaml`.

### 21. Stray sleeve-end detections undid the bar correction (found by the live camera run)
- **Symptom.** On the live recording of the sample, rep 4 said bar over midfoot +0.33, does not meet. Rep 2 is the same footage (the fake camera loops the sample) and said −0.20, cannot assess.
- **Cause.** At each bottom, while the plate sits still, the sleeve-end search sometimes found a ring 2–4 px from the plate centre instead of the sleeve end 13 px away, for up to a dozen frames in a row. The per-frame median over ±8 frames then picked the wrong value and the correction almost vanished. The same thing happened in 3–5 frames per rep on the full-resolution sample.
- **Fix.** A sleeve end more than 40% (at least 3 px) from the rep's median offset is ignored. The spread used for the uncertainty still counts every detection. A unit test puts a stray ring at every bottom: before the fix the result moved by 0.145 foot lengths, after it by under 0.01.

### 22. The hip point slid toward the hip crease at deep bottoms
- **Symptom.** On the split-screen clip, the right-hand ("correct") rep 13 said back angle 72° ± 9°, does not meet. On the live run, rep 1 said 71° ± 10°, does not meet. The upload of the same footage said 64° ± 11°, cannot assess.
- **Cause.** Checked on full-resolution frames: the model's hip point sat about 70 px in front of the hip joint on the clip (about 100 px on the sample), at the hip crease. That makes the back look 10–15° more upright. The model marks the point observed, and the mirror check doesn't see it, because the model makes the same mistake both ways round.
- **How it was found to be measurable.** At those bottoms the hip-to-knee distance was only 63–84% of the lifter's usual thigh length. On the bodyweight video, where the hip point is right, it was 98–100% at every bottom.
- **Fix.** The hip is moved back along the thigh to the full length, and the change in back angle goes into the uncertainty. The value isn't changed, because knees pointing out also shorten the thigh in the picture. Hip drive gets only the difference between its two frames.

### 23. Smaller ones (accuracy round)
- The camera-tilt check fired on angled views (6–20°). In an angled view the heel→toe line isn't level even with a level camera. The check is now made on square views only; angled views get the angled-view rule.
- In one test helper the synthetic zoom grew linearly, so the size change within a rep was under the limit and the test failed. Switched to a steady (exponential) zoom.
- The e2e runner was extended to save per-frame keypoints, plate radius and sleeve end, so results can be checked frame by frame. That is how bugs 13 and 14 were found.
- The live view's "pose N fps" averaged 1/Δt, so two frame callbacks close together pushed it to 46–270 fps in headless runs, and the docs quoted "20–45 fps while previewing". It now averages the time between frames: 8.6 fps previewing, 7.3 recording. Only the display was wrong; the live counter uses timestamps.
- I first described the split-screen YouTube video as two lifters squatting in step. Frames showed one lifter shown twice ("wrong" and "right" versions); docs and the evidence folder name were corrected.

### 24. The hosted coach backup returned nothing, twice (found by running it on the sample)
- **What happened:** the backup (a Cloudflare Worker in front of OpenRouter's free models, added so reviewers see the coach without running a local model) passed its unit tests and a run against a stand-in server. On the first real run the app said "AI coach failed: malformed JSON".
- **How it was found:** the e2e runner was changed to save the raw request and reply. The reply was empty with `finish_reason: "length"`: the model (Nemotron) had spent all 2,000 tokens on hidden reasoning. Raising the allowance to 8,000 wasn't enough: 7,352 tokens still went on reasoning, because Nemotron ignores "low" effort, and the answer was cut off mid-way.
- **Fix:** OpenRouter's model list showed that the free models differ (GLM-5.3 can't turn reasoning off but accepts "low"; Nemotron can turn it off). The Worker now sets reasoning per model and moves to the next model when a reply is refused, empty or cut off. With reasoning off, Nemotron answered in about 10 s using 967 tokens, and all 12 texts passed the validator.
- **Also caught:** the card named the model that passed the availability check (GLM-5.3), not the one that answered (Nemotron). It now uses the model named in the reply.
- **Lesson:** a stand-in server tests the plumbing, not the model. The safety net worked: both bad replies fell back to the standard's wording, with no invented text shown.

### 25. Walking in front of the live camera counted as reps (found by me, on my own webcam)
- **What happened:** I walked into the live camera view and the rep count went up. The counter only watched how far the hips drop in the picture. Walking away from the camera and back moves them the same way.
- **Why testing missed it:** every live test played the sample squat through a fake camera. Nobody walks in that video.
- **Reproduced first:** a simulated person walking away and back three times gave 2 reps with the old code. On a looped YouTube clip with an unrack and a walk-out, the old live counter showed 8 reps for 6 squats.
- **The AI's first fix was wrong too.** It judged the knees only at the bottom of the movement. The unit tests and the recorded tracks passed, but in the real live mode it found 1 of about 6 squats, because the plate hides the hip and knee at the bottom. The raw live readings showed why.
- **Final fix:** the legs must fold somewhere in the movement (thigh 40° from vertical, or knee at 110°). If the feet move, the movement is dropped and standing height is learned again. Result: no walking counted, 6 of 6 and 5 of 6 squats in two runs, 12 of 12 on the looped sample.
- **Still open:** it can miss a squat at an angled view when the plate hides the hips. The fix was tested with recorded clips as a fake camera, not yet on my webcam.

### 26. Unracking the bar was listed as a rep (found while fixing 25)
- **What happened:** dipping under the bar to take it out of the rack passes the hip-drop limit, so the full analysis listed it as a rep on two YouTube clips. It was never judged, but the rep count was wrong. The evidence table had described this as correct behaviour.
- **Measured before choosing a limit:** the unracks tip the thigh 24–30° from vertical; every real squat that could be measured reached 45° or more.
- **A trap avoided:** one real squat reads only about 37° at its bottom, where the plate hides the hip, but 53° on the way up. A rule that looked only at the bottom would have deleted it, so the rule looks at the whole movement.
- **Checked:** 17 videos re-run through the real app. Three entries went (two unracks and the last 0.2 s of a squat cut off by an edit). No verdict and no measurement changed.
- **Still open:** if the hip or knee is hidden at the bottom, the app can't tell, so it keeps the rep.

---

## 6. Claims the AI made that had to be corrected

Separate from code bugs: statements the agent made, to me or in drafts, that weren't right.

- **A mismatch between its description and its code.** When it proposed the cut-off-rep fix, the agent told me the rule needed a 0.1 thigh-length rise. The code it wrote used 0.2. The docs use the code's value (0.2), and the tests are written against 0.2.
- **"7 %".** A draft said the mirror check moved rep 1's depth by "7 %". The report says 6.6 %. Restored from the report.
- **An unverified browser-version claim.** A draft of the build note said a specific Chrome version added MP4 recording. It wasn't checked, so it was removed before committing.
- **An overclaim about the live checks.** A README draft said "all green means the recording will be assessable". It doesn't: a single check can still come back cannot assess. Reworded to "all green means the recording will pass the analysis's video checks".
- **A stale description.** The build note said observed points are drawn "filled cyan". Since the redesign they're filled off-white; estimated points are still hollow amber. Fixed in the accuracy round.
- **"About 4 cm" and "about 7 cm"** in the skill's threshold notes: wrong foot-length conversion (mistake 20).
- **Confident numbers stated as accuracy.** Before the accuracy round, the evidence presented "bar over midfoot 0.40 ± 0.04, does not meet" as verified, because the circle sat on the plate. What it measured was the plate, not the bar above the feet (mistake 13).
- **The crop reading** in mistake 6 ("high on the shorts").

---

## 7. The AI inside the product: the local Qwen coach and its hosted backup

- **What it gets:**
  - the skill's coaching instructions (SKILL.md);
  - the quotes, pages and feedback cues of the criteria involved;
  - every finding that isn't "meets": its result, value ± uncertainty, the standard, the time and the engine's own reason.

  It never sees the video. It must reply in a strict JSON format.
- **What can't get through:**
  - unknown finding ids;
  - any number not in its input (rounding to a whole number or one decimal is allowed);
  - claiming a pass for a fail, or a pass or fail for a cannot-assess;
  - blaming visibility when every point was seen;
  - text over 900 characters.

  Anything rejected is replaced with the skill's own text. The rejected text is kept in the report and behind "Show the hidden AI text", so it can be inspected.
- **Observed behaviour:**
  - About 16–24 s per video on an Apple-silicon laptop.
  - On the common sample nothing was rejected.
  - In one earlier run on the rotated copy, its hip-drive text was rejected for both reps as contradicting the result. The rerun had no rejections, and that text hadn't been saved, which is why rejected text is now kept.
  - From the hosted site, Chrome asks permission for the page to reach the local server; with it, the coach answered in 18 s.
  - **Hosted backup** (when no local model answers): a Cloudflare Worker holds the OpenRouter key and forwards the same request to free models, with the same validator on the reply. On the common sample: Nemotron, about 10 s, 12 of 12 texts accepted. Every number and page matched; one explanation blamed visibility for the knee-position call when the real reason was the mirror check, which the validator doesn't catch because that finding has no margin (evidence section 5).
- **Why this design.** A 9B text model can't measure angles, and a vision model would give fluent, unverifiable verdicts. So the model only does what it's good at, plain-language rewording, inside rules it can't break. With the coach off, the results are identical.

---

## 8. What I did not verify

- **Accuracy against ground truth.** No hand-labelled frames, so landmark error is estimated (GPU vs CPU, mirror disagreement, crops), not measured.
- **Other bodies, clothing and gyms.** The kneecap offset was calibrated on one lifter.
- **A real webcam and a real lifter** for live mode. The automated runs use Chromium's fake camera. My own webcam use found mistake 25; the fix hasn't been re-checked on it yet.
- **Browsers other than Chromium, and phones.**
- **Coach quality across many videos.** No evaluation set; only reading its outputs on the evidence runs.
- **The GPU path on a real GPU.** Evidence runs use the CPU so they're comparable.

---

## 9. Privacy, copyright and repo hygiene

- **The user's video never leaves the device.** Pose runs in the browser, and fonts and the model are served from the site itself. The local coach runs on localhost. The hosted backup receives measurements and the skill's text, never the video, and can be switched off.
- **Third-party content stays out of the repo.** The brief/reference PDF and the YouTube sample aren't committed. The agent read them locally and used them for verification only.
- **Personal data.** My private email was never put in commits or sent to outside services. Commits use my GitHub no-reply address.
- **Process note:** the agent stopped the local model server it had started when I asked, and didn't touch a second model server belonging to another project.

---

## 10. Lessons

1. **Look at frames.** Mistakes 1, 2, 6, 8 and 11 were invisible in the code and in the numbers' plausibility.
2. **Make test inputs whose answer you know.** Mirroring, cropping, darkening, rotating, shrinking and cutting the same video turned "seems fine" into specific failures: mistakes 4, 5 and 8.
3. **Make the model check itself.** The mirror check came from noticing that a verdict flipped on a mirrored copy.
4. **Compare two paths that should agree.** Live vs re-upload exposed hidden state (mistake 9).
5. **Find where a failure is before fixing it.** Mistake 10 was the test harness, not the app.
6. **Keep the language model out of the decision.** Its wording varies between runs; the findings don't.
7. **Use the product the way a person would.** Scripted tests only replay what you thought of. Walking into the frame took seconds and found mistake 25.
8. **Passing tests aren't the real thing.** The first walking fix and the hosted coach both passed their tests and failed on the first real run (24, 25).

---

## 11. Short answers for the review

- **"What did you delegate?"** Nearly all the code, the skill extraction, the tests and the evidence runs. I set the constraints and the principle that code decides and the model only phrases. I decided what counts as evidence, and I reviewed the outputs.
- **"What did you inspect?"**
  - overlay frames at every rep's start, bottom and ascent;
  - full-resolution depth crops;
  - the plate circle on every frame;
  - 30/30 quotes against the PDF;
  - the coach's text against the findings;
  - known-answer difficult videos;
  - live vs re-upload agreement.
- **"One meaningful mistake you caught?"** The heel-lift check: plausible numbers, document citations, completely wrong. The frames showed flat shoes; the landmark was sliding up the ankle. It's now "not assessable" with that reason in the skill.
- **"One the AI's own testing found?"** The live camera recording that stopped mid-descent got its half-rep judged at a non-bottom frame. That's why every rep now needs its bottom to be seen from both sides.
- **"One you found yourself?"** I walked into my own live camera and the rep count went up. The counter only watched hip height. It now also needs the legs to fold and the feet to stay planted. The AI's first fix for it passed the tests but missed most real squats in live mode, so it was redone from the raw live readings.
