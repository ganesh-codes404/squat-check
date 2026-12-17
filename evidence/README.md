# Evidence

All runs below used the **real app**: a production build in headless Chromium, with the CPU delegate. They were driven by `npm run e2e -- <video> <outDir> --cpu`, which uploads the file through the normal file input, waits for the analysis and the coach, and saves what the user would see. Sections 1 and 2 ran with the local Qwen coach. The live-camera and cut-clip runs (sections 3 and the last row of section 2) were run later with the coach server stopped (`--no-coach`); the coach doesn't change findings.

Each folder contains:
- `report.json`: quality checks, reps, every finding (value, uncertainty, inputs and their sources, threshold, explanation, feedback, pages), the coach output and rejections, the per-frame bar position, and a per-frame point track (hip y plus observed/estimated flags).
- `results_page.jpg`: the full results page.
- `rep{n}_{start|bottom|ascent}.jpg`: the video with the overlay at three moments of each rep.

The deployed site (https://ganesh-codes404.github.io/squat-check/) was also run on the common sample with `E2E_URL=… npm run e2e` before the accuracy round: it gave the same 12 findings as a local run of that build, and the coach answered once local-network access was allowed. After the hosted coach backup was pushed (14 Dec), the deployed site was run again on the common sample with no local model running: the same 0 meet / 3 don't meet / 9 can't assess, and the hosted backup wrote all 12 coach texts in about 9 s, none rejected. That is what a reviewer opening the link sees.

The input videos aren't committed (third-party content). The difficult videos are made from the common sample with ffmpeg (commands below), so the right answer is known for each one.

## 1. Common sample ([`common_sample/`](common_sample/))

7.9 s, 1080×1920, 30 fps, two reps, lifter facing left. Analysis took 53 s on its own (CPU delegate, headless): 49 s for pose and bar (including the full-resolution search for the end of the bar), and 1.6 s for the mirror check. The final `report.json` was run alongside three other videos, so its timings are higher (75 s). The coach adds about 20 s.

**Data quality:** body found in 99% of frames; bar detected in 237 of 237 frames, none interpolated; end of the bar found in 233; side-view ratio 0.07 (very side-on); camera level 0.8°; no warnings.

| Check (source pages) | Rep 1 | Rep 2 | Threshold (origin) |
|---|---|---|---|
| Depth: hip below top of kneecap (ref p.2, 15, 33, 35) | −24.8 ± 12.0% of thigh, **does not meet** | −14.9 ± 31.0%, **cannot assess**: the mirror check moved it by 31% | > 0 (document) |
| Bar over midfoot (ref p.8, 11, 32) | −0.21 ± 0.08 foot lengths (behind the midfoot, as the lifter finishes standing), **cannot assess** (too close to the line) | −0.22 ± 0.07, **cannot assess** (only just) | within ±0.15 (app tolerance) |
| Bar path vertical (ref p.6) | 0.37 ± 0.04 foot lengths of travel, **does not meet** | 0.37 ± 0.04, **does not meet** | ≤ 0.25 (app tolerance) |
| Back angle at bottom (ref p.11, 22, 32, 35) | 64° ± 13°, **cannot assess** | 68° ± 23°, **cannot assess**: thigh 29% short at the bottom (see below) | 30–60° (app tolerance; "about 45°" is the document's) |
| Knee vs toe (ref p.17, 22) | 0.11 ± 0.31 foot lengths, **cannot assess** (mirror check moved it 0.31) | 0.27 ± 0.08, **cannot assess** (too close to 0.25) | ±0.25 (app tolerance) |
| Hip drive, proxy (ref p.22, 32, 35) | 6° ± 7°, **cannot assess** | 1° ± 15°, **cannot assess** | ≤ 12° torso rise (app tolerance) |

Overall: 0 meets, 3 do not meet, 9 cannot assess. Rep 1 is clearly above depth. On rep 2 the model's answer isn't stable enough to call depth. In both reps the bar travels forward and back by about 0.37 foot lengths (roughly 7 cm).

**What changed in the accuracy round (December 13), and why.** The first version of this table had 2 meets, 6 does not meet and 4 cannot assess. Four of those confident results didn't survive a closer look at the frames:
- **Bar over midfoot (was 0.40 / 0.38, does not meet).** The plate is at the end of the bar, about 0.6 m nearer the camera than the feet. The camera looked slightly along the bar: the sleeve end (the red cap) sat 20–28 px from the plate centre. That offset was labelled by hand on two bottoms and matched the detector to within 1–3 px. So the plate appeared about 0.25 foot lengths ahead of where the bar is above the feet. Corrected frame by frame, the bar is +0.14 ahead of the midfoot at the bottom and about 0.2 behind it as the lifter finishes standing. Both are within uncertainty of the ±0.15 line, so too close to call.
- **Back angle (was 65° cannot assess / 68° does not meet).** The plate hides the shoulder at every bottom, but the model reported the shoulder as visible. Points inside the plate's circle now count as estimated, so the torso line runs from the hip to the bar. The plate's perspective offset adds ±10–13°. Looking at the rep-2 bottom, the model's hip also sits about 100 px in front of where the thigh and buttock outline put the hip joint. The angle isn't known to better than about 10°, so cannot assess.
- **Hip drive rep 1 (was −2° ± 14°, meets):** now measured with the bar as the upper-back point (shoulder hidden), 6° ± 7°: too close to call.
- **Hip drive rep 2 (was −7°, then 1° ± 9°, meets):** at the rep-2 bottom the hip-to-knee distance is 29% shorter than the lifter's thigh. That is the sign of the hip point having slipped forward (it was found about 100 px forward by hand). Moving it back to the full thigh length lowers the bottom angle by 17°. Hip drive is the change from that angle, so it can't be called either.

Two more fixes came from the live and YouTube runs and changed the numbers slightly. Stray sleeve-end detections near the plate centre are now ignored. That moved bar over midfoot from −0.17 / −0.19 to −0.21 / −0.22, and bar path from 0.32 / 0.34 to 0.37 / 0.37. No verdict changed.

Bar path vertical is now measured in the plane of the feet too (0.40 / 0.44 for the plate's own path, 0.37 / 0.37 for the bar above the feet). Both are still above 0.25.

### What was verified, and how

- **Landmark placement:** looked at the overlay at the start, bottom and ascent of each rep (`rep*_*.jpg`). The skeleton follows the body, and the hip, knee and ankle points sit on the joints. Heel and toe sit on the shoe.
- **Depth:** full-resolution crops at both bottoms ([`common_sample_checks/depth_check_both_reps.jpg`](common_sample_checks/depth_check_both_reps.jpg)): red = model hip, cyan = model knee, yellow = estimated kneecap top. In both reps the hip, and the visible hip crease, are clearly above the kneecap line, and the thigh slopes down to the knee. "Does not meet" is supported. The size of the miss depends on the kneecap-top estimate, which is calibrated by eye on this video.
- **Bar path:** the circle sits on the plate in every frame, checked across all frames while building the tracker. The path is smooth, with no jumps. At each bottom the plate centre is in front of the dashed midfoot line by about 0.4 foot lengths, but that is the plate, nearer the camera. The sleeve end was located by hand on both bottoms (it matched the detector to within 1–3 px). Moving the plate along the bar's axis to the plane of the feet puts the bar about 0.1–0.15 foot lengths ahead of the midfoot at the bottom. This is why bar over midfoot is now too close to call (see above).
- **Back angle:** the shoulder is behind the plate at both bottoms, so the app uses the bar. On a full-resolution grid of the rep-2 bottom, the model's hip point is about 100 px in front of where the thigh and buttock outline put the hip joint. With that and the plate's perspective, the angle is uncertain by about ±10–15°, and the app says cannot assess. The app now detects this itself: the hip-to-knee distance at that bottom is 29% shorter than the lifter's thigh, and the gap goes into the uncertainty (±23° in all). Earlier builds said "does not meet" for rep 2 (68°), which wasn't supported.
- **Heels:** the pose model's heel point slid up the ankle as the shins tilted, reading as a 0.2–0.4 foot-length "lift" in flat shoes. Heels down was therefore made not assessable.
- **Source grounding:** `npm run verify-skill` finds all 30 quotes on their cited pages. Every finding card shows its pages and labels its threshold as document or app tolerance.
- **Final feedback:** the coach text was read against the findings. It cites (ref p.33), (ref p.35) and (ref p.32), uses the document's cues ("flop forward", "drive the hips up"), and gives the real reason for "cannot assess". An earlier version blamed visibility; that was fixed.
- **Repeatability:** An earlier GPU (WebGL) run of this video, on an older build, differed from CPU by about 14 % of thigh length in depth (still above the line), 9° in back angle (74° / 73°, which would be "does not meet" for both reps) and up to 0.7 s in the chosen bottom of the paused second rep. Depth and bar verdicts agree between the two; back angle is the one that's sensitive. All evidence here uses CPU so runs are comparable.


## 2. Difficult and unsuitable videos

Each one is made from the common sample, so the right answer is known. What matters is that the app never gives a confident wrong result: either it gets the answer right, or it says it can't assess and why.

| Video | What was done to it | What the app did | Verdict |
|---|---|---|---|
| [`dark_noisy`](dark_noisy/) | Darker, lower contrast, heavy film grain | 2 reps (correct). Bar path travel 0.36 / 0.33 foot lengths: does not meet (clean sample: 0.37 / 0.37). Bar over midfoot −0.19 / −0.17: cannot assess (clean: −0.21 / −0.22, also cannot assess). **Depth cannot assess** (+16 ± 68%, +17 ± 21%): the model put the hip about 35% of thigh length lower than on the clean video, and the mirror check exposed it. Back angle and knee cannot assess. Hip drive meets on both (−1° ± 5°, 1° ± 9°; clean: cannot assess). | **Correct behaviour.** Without the mirror check, depth was within 1–2% of a false "meets". No result is the opposite of the clean sample's. |
| [`feet_cropped`](feet_cropped/) | Bottom 12% of the frame removed (shoes out of shot) | Warning: "feet were not clearly visible". **Only 1 rep found (of 2):** through the whole first rep the model's hip jumped *above* standing height, so that descent never appears. Foot-based checks have no value; depth (+18 ± 36%) and back angle cannot assess; hip drive 2° ± 4°: meets. | **Safe but incomplete.** No wrong results, but a missed rep. |
| [`rotated_dark_noisy`](rotated_dark_noisy/) | Rotated 8°, darkened, grain | Warning: "camera looks tilted (about 8°)" (measured −7.7°). 2 reps (correct). All position and angle checks **cannot assess** ("level the camera"). Hip drive is kept because the tilt cancels out in a change of angle: 2° ± 11° and 3° ± 12°, too close to call (it was ± 4° / 7°, meets, before the hip-point check widened it). | **Correct behaviour.** Before the tilt check, this video gave a false "meets" for depth. |
| [`mirrored`](mirrored/) | Mirrored left to right (lifter faces right), full resolution | Facing detected as right. 2 reps (correct). The sleeve-end offset mirrors exactly (+30 / +24 px against −27 / −21), and the midfoot is within 2 px of the clean sample's. Bar path 0.38 / 0.35: does not meet. Bar over midfoot −0.27 ± 0.08 / −0.24 ± 0.07: **does not meet** (clean: −0.21 / −0.22, cannot assess by a hair). Each rep's window ends 2 frames later here, while the bar is still moving back as the lifter stands. **Depth cannot assess** (the model puts the hip ~40% of thigh length lower on the mirrored picture; the mirror check exposes it). Knee 0.30 ± 0.04: does not meet (clean: 0.11 ± 0.31 / 0.27 ± 0.08, cannot assess). Back angle cannot assess. Hip drive meets (−2° ± 6°, 1° ± 4°; clean: cannot assess). | **Acceptable.** No result is the opposite of the clean sample's. Some are confident here and borderline there. The bar-over-midfoot difference comes from the rep boundary, not the bar. |
| [`lowres`](lowres/) | Scaled to 240×426 | Warning: "You are small in the picture (thigh about 53 pixels; at least 100 needed)". 2 reps (correct). Body checks **cannot assess** with that reason. The plate (radius 37 px) is too small to trust the sleeve end, so bar over midfoot gets the ±0.25 allowance: 0.40 / 0.35, cannot assess. Bar path, plate's own travel ±20%: 0.44 / 0.43, does not meet. | **Correct behaviour.** Before the size check, rep 2 was split in two and gave a false depth "meets". In the first run of this round, the app read noise as a 4 px sleeve end and called bar over midfoot; plates under 60 px now don't use it. |
| [`mirrored_lowres_15fps`](mirrored_lowres_15fps/) | Mirrored, 240×426, 15 fps | Same as `lowres`: small-lifter warning (thigh 51 px), 2 reps, body checks cannot assess. Bar over midfoot 0.41 / 0.34 ± 0.26: cannot assess. Bar path 0.46 / 0.43: does not meet. | **Correct behaviour.** Before the size check, rep 2 depth was a false "meets". |
| [`cut_mid_descent`](cut_mid_descent/) | First 5.5 s only: the video ends partway down rep 2 | 2 reps. Rep 1 is judged as on the full sample: depth −19.9 ± 12.0%, does not meet; bar path 0.34, does not meet; bar over midfoot (−0.19), back angle, knee and hip drive cannot assess. **Rep 2: all six checks cannot assess**: "The video starts or ends partway through this rep, so its bottom was not seen clearly…". The timeline marks it "R2 cut", and the overlay says "depth not judged (rep cut off)" ([rep2_bottom.jpg](cut_mid_descent/rep2_bottom.jpg)). | **Correct behaviour.** Before the fix, a live recording stopped mid-descent had that half-rep's depth judged "does not meet" (−22.5 ± 8.5%) at a frame that wasn't the bottom. |
| [`no_lifter_in_frame`](no_lifter_in_frame/) | Top 45% of the frame only (rack, no lifter) | Clear error: "We couldn't analyse that video. We could not find a person in most of the video. Make sure your whole body is in frame and well lit." No findings ([error screenshot](no_lifter_in_frame/error.jpg)). | **Correct behaviour.** |


## 3. Live camera ([`live_camera/`](live_camera/))

There's no webcam in a headless test, so Chromium's fake camera plays a 540×960 copy of the common sample on a loop (`--use-file-for-fake-video-capture`); the sample starts and ends standing, so the loop is seamless. The run is `npm run e2e -- sample_540.y4m evidence/raw/live_camera --cpu --no-coach --live=16`. It starts the camera, waits for a warm-up rep, records 16 s with no countdown, stops, and saves the analysis like any other run. It also saves the recording with the "Save the recording" button.

| Stage | What happened |
|---|---|
| Setup ([`live_setup.jpg`](live_camera/live_setup.jpg)) | All six framing checks ok: lifter in 100 % of frames, whole body visible, hip gap 0.05 thigh lengths (≤ 0.27), thigh 119 px (≥ 100), plate tracked in 100 %, floor line 1.2° (≤ 6°). 2 warm-up reps counted. Pose ran at about 9 fps while previewing (CPU, headless, with another analysis running alongside). |
| Recording ([`live_recording.jpg`](live_camera/live_recording.jpg)) | 4 reps counted live; pose at about 7 fps while recording, because the video encoder shares the CPU. The checks stayed ok. The file is a 17.2 s H.264 MP4 (Constrained Baseline, 540×960). |
| Analysis ([`results_page.jpg`](live_camera/results_page.jpg)) | 67 s (pose and bar 64 s, mirror check 2.2 s), alongside another analysis. 5 reps; no warnings; side view 0.06, camera level 0.7°, thigh 119 px. Rep 1 began before recording started and rep 5 was cut off by the stop. |

The fake camera loops the 7.9 s sample, so reps 2 and 4 are the sample's rep 2, and rep 3 is its rep 1.

| Check | Rep 1 (started before recording) | Rep 2 | Rep 3 | Rep 4 | Rep 5 (cut off) | Common sample (1080p upload) |
|---|---|---|---|---|---|---|
| Depth | cannot assess (−14 ± 27) | cannot assess (0 ± 19) | cannot assess (hip and knee estimated) | cannot assess (+1 ± 10) | cut off | rep 1 −25 ± 12, does not meet / rep 2 cannot assess |
| Bar over midfoot | bar tracked in 19 % of the rep | −0.25 ± 0.08, **does not meet** | −0.23 ± 0.09, cannot assess | −0.22 ± 0.08, cannot assess | cut off | −0.21 / −0.22, cannot assess (rep 2 by a hair) |
| Bar path drift | bar tracked in 19 % | 0.43, does not meet | 0.41, does not meet | 0.41, does not meet | cut off | 0.37 / 0.37, does not meet |
| Back angle | not found | 70° ± 20°, cannot assess | cannot assess | 68° ± 17°, cannot assess | cut off | cannot assess (both) |
| Knee vs toe | cannot assess | cannot assess (0.28 ± 0.14) | cannot assess | cannot assess (0.25 ± 0.17) | cut off | cannot assess (both) |
| Hip drive | not tracked | cannot assess | cannot assess | −6° ± 14°, **meets** | cut off | cannot assess (both) |

The live recording is the same lifter as the sample, so the results should match the upload. No verdict is the opposite of the upload's:
- Bar path agrees: does not meet everywhere.
- Bar over midfoot on the sample's rep 2 reads −0.25 here against −0.22 on the upload. Both are on the same side, one just over the line and one just under.
- Hip drive on rep 4 is called here and not on the upload. The ranges overlap (−20° to +8° here, −14° to +15° there).
- Depth isn't called on any rep: at 540×960 the mirror check and the hip point move too much.

The previous run of this round, before the last two fixes, called back angle "does not meet" on two reps (71°, 67°) and bar over midfoot +0.33 on one. Both came from bugs that are now fixed (see the BUILD_NOTE limitations and the accuracy notes in section 1).

**Checks on this run:**
- **Same analysis as an upload** (checked on an earlier run, before the accuracy round). The saved recording was uploaded through the normal file input. The reps and all 24 findings were identical to the live flow's. This needed the tracker-reset fix; before it, values differed by about 0.2 % because the pose tracker carried over from the camera preview.
- **Cut-off reps.** Earlier live runs stopped or started mid-rep, as a real user would. One stopped mid-descent and found the bug fixed above (a half-rep judged at a non-bottom frame). One started 0.7 s before a bottom with the hips already 0.9 thigh lengths down; after the fix that rep was cannot assess with the cut-off reason. The final run stopped while descending into a fifth rep. That half-rep wasn't counted at all (no ascent), so nothing was judged on it.
- **Frame rate shown during live use.** The first runs reported 46–270 fps while previewing. The figure averaged 1/Δt, so two video-frame callbacks close together pushed it up. It now averages the time between frames, and this run shows 8.6 fps. Only the display was affected: the live analysis uses timestamps.

## 4. YouTube videos, pasted as links ([`youtube/`](youtube/))

**How this was tested.** Each video was pasted into the app's link field by the e2e runner (`--link`, with `--from`/`--to` for parts of long videos). The local link helper downloaded and cut it, and the app analysed it like an upload, on the same build and settings as sections 1–3. The answer for each video was then worked out by hand from contact sheets and full-resolution frames with the app's points and a pixel grid drawn on, not from the app's output:
- how many squats there are, and where;
- the camera setup (square side view or angle, still or moving, edited or not);
- where the bar and the lifter are;
- depth and bar position where the frames show them clearly.

The videos are third-party content: only `report.json` is committed for each (numbers, the link and the title), no frames or video. One folder per video in [`youtube/`](youtube/). `yt_jO4-1B8LcVs_whole_refused` is the whole 61 s slow-motion video pasted without From and To. It was refused in 3.8 s with "This video is 1:01 long. Squat Check analyses up to 60 s: enter From and To around the set you want checked."

Each video was run twice: **before** the fixes in this round, and **after**. "Confident" means meets or does not meet. A confident result is **unsupported** when the video can't support that kind of measurement, for example a position check from a moving or angled camera, or a check on a pseudo-rep.

| Video (link, part used) | What it shows (checked by hand) | Before the fixes | After the fixes | Verdict |
|---|---|---|---|---|
| [Back Squat - Side View](https://www.youtube.com/watch?v=txnwoJz-Rno) (14 s, 1080p) | Square side view, still camera, barbell. Unracks at the very start, then 2 squats. | 3 reps (the unrack was one); 1 meets, 4 do not meet | **2 reps**; the unrack dip is ignored (the legs never fold). Bar over midfoot **+0.37 ± 0.06 / +0.45 ± 0.07, does not meet**; bar path 0.42 / 0.41, does not meet; knee −0.01 ± 0.15, meets. Depth, back angle and hip drive cannot assess. | **Supported.** At the first squat's bottom the sleeve end sits on the plate centre (camera square to the bar), and the plate centre is about 40 px (≈ 7 cm) in front of the midfoot, over the front of the shoe. The knee is level with the shoe tip. 5 confident, none wrong. |
| [Deep Squat - Side View](https://www.youtube.com/watch?v=daDK0huWvfc) (12 s, 720p) | Square side view, still camera, 3 deep bodyweight squats. A medicine ball sits on a shelf behind. | 3 reps; 8 meets, 3 do not meet: the ball was tracked as the bar, so bar over midfoot said about 2 foot lengths off on every rep | Warning: a round object was tracked but didn't move with the lifter, so it isn't the bar. Depth **+42 / +38 / +46 ± 8 % of thigh, meets**; back angle 53° ± 4°, meets (rep 2); knee 0.11 ± 0.09, meets (rep 3); hip drive meets on all 3. Re-run on the final build: unchanged. | **Supported.** The bottoms show the hip crease well below the knee. The thigh measured 98–100 % of its length at every bottom (hip point not slipped). 3 wrong results removed; 8 confident, none found wrong. |
| [Back Squat (side view)](https://www.youtube.com/watch?v=CPnGGyozmL4) (16 s, 720p) | Hand-held phone, about 30–45° behind the side. Unrack dip, walk-out, 2 squats. | 4 reps (the walk-out was one); 1 meets, 7 do not meet | Angled-camera warning (hip gap 0.31): only hip drive is judged. Walk-out ignored (knees straight) and unrack dip ignored (the legs never fold). **2 reps**, the 2 squats. Hip drive −9° ± 15°, meets (rep 1). | **Correct behaviour.** 7 unsupported results (positions from an angled, moving camera; a walk-out judged as a squat) are gone. The one left, a change of angle, is plausible but wasn't measured by hand. |
| [Back Squat - Side View](https://www.youtube.com/watch?v=Lk-or3aDaHM) (10 s, 1080p) | 3 squats. The camera is in front of the side and raised, and settles during the first 2 s. | 3 reps; 3 meets (hip drive) | "Camera looks tilted (about 6°)": only hip drive judged. Rep 1 not judged (camera still settling: the ankle and toe move together by 95 px). Hip drive meets on reps 2 and 3. | **Correct behaviour, for the wrong reason.** Positions aren't judged, as they shouldn't be, but the message says "tilted" when the real cause is the camera's angle (hip gap 0.14 looks square from in front and above). 1 unsupported result removed. |
| [Form Fix - Barbell Back Squat (Side on View)](https://www.youtube.com/watch?v=Xu7HycdqJnc) (31 s, 1080p) | Split screen, the same lifter twice, facing each other. Left ("wrong"): about 11 quick partial squats with the knees going forward ("break through the hips"). Right ("right"): 2 squats, then a third cut off by the end. | 14 reps; 5 meets, 19 do not meet. The pose was mostly the left figure and the plate the right figure's: bar over midfoot "does not meet" by 8 foot lengths on 11 reps. | Off-body plate ignored, with a warning; "another person" warning. 14 reps: 1 right, 11 left, 2 right (the last cut off). Bar path **0.42, does not meet** on both full right-hand reps; hip drive meets on rep 10 (left) and rep 13 (right). Back angle on rep 13 (was 72°, does not meet) is now cannot assess: the thigh measured 33 % short. | **Acceptable, with a miss.** The rep count matches what's shown. Bar path follows the plate's visible travel (about 44 px back and forth). By hand, rep 13's hip joint is about 70 px behind the model's point, giving about 57°, so the old "does not meet" was wrong. Missed: the left figure's fault. Its knee reads 0.47–0.60 foot lengths in front of the toe, but with ±0.25 of noise (the pose jumps between the two figures), so it isn't called. |
| [445lb Back Squat in Slow Motion](https://www.youtube.com/watch?v=jO4-1B8LcVs) (0:00–1:00, 720p) | 1 squat in slow motion, hand-held, from behind and to the side. Standing until about 10 s; the bottom is at about 20–26 s, and the ascent is so slow the lifter is still in a half squat at 55 s and up at about 59 s. The knee angle shows it: 179° → 66° → 179°. | 6 reps; 5 meets, 18 do not meet | Angled-camera warning; a straight-leg movement ignored. **1 rep** (after the stand-up rule below), not judged: the camera moved (the ankle shifted 0.4 thigh lengths). Nothing confident. The rep's window ends at 27 s, where a pose glitch briefly put the hips at standing height; the real stand-up is at 59 s. | **Correct count, nothing judged.** In the first run after the fixes it listed 5 reps: pose glitches of 1–3 frames during the slow ascent each looked like a stand-up, and one fake rep kept a hip-drive "meets". Two bottoms now count as separate reps only if the knees are seen straight for 0.2 s between them. 23 confident results → 0. Only the rep's displayed end is off. |
| [How To Low Bar Squat…](https://www.youtube.com/watch?v=bbNA17KjBzU) (6:00–6:15, 1080p) | Edited explainer: 2 low-bar squats filmed from in front of the side, with a cut at the start. | 3 reps; 2 meets (hip drive) | Angled-camera warning: only hip drive judged. **2 reps**: the last 0.2 s of a squat before the cut is ignored. Hip drive meets on both squats (−9° ± 11°, −6° ± 12°). | **Correct behaviour.** Both reps are real squats. The hip-drive results are plausible but weren't measured by hand. |
| [How to PROPERLY Squat for Growth…](https://www.youtube.com/watch?v=gcNh17Ckjgg) (3:29–3:36, 1080p) | Edited, angled views, 2 squats with a cut. | 2 reps; nothing confident | Angled-camera warning; rep 2 not judged (camera moved). Nothing confident. | **Correct behaviour.** |
| [Exercise Tutorial - Squat](https://www.youtube.com/watch?v=xqvCmoLULNY) (48 s, 1080p) | Edited tutorial: mostly a front view, cutting to a near-side view for one squat (about 32–35 s). Bodyweight. | 5 reps; 6 meets, 8 do not meet (depth, back angle and knee judged from front-on footage) | Angled-camera warning (hip gap 0.41); reps 1–2 not judged (camera cuts). Hip drive meets on rep 3, the near-side squat (1° ± 4°). | **Correct behaviour.** 13 unsupported results are gone. The one left is from a real squat in a near-side view. |

**Unrack rule (17 Dec).** Taking the bar out of the rack was listed as a rep (never judged) on two clips. A rep must now fold the legs: the thigh 40° from vertical or the knee at 110° for 0.1 s somewhere in the movement. The unracks reach 24–30°; every real squat here reaches 45° or more. All the videos in sections 1, 2 and 4 except `cut_mid_descent` were run again from the saved files: three entries went (two unracks and one 0.2 s fragment), and no verdict or measurement changed. Reps on those three clips are renumbered, and their `report.json` files are from this run.

**In total**, across the 9 videos:
- **Before the fixes:** 90 confident results. 69 of them were wrong or unsupported by what the video shows.
- **After the fixes:** 23 confident results.
  - **Measured by hand and right (5):** bar over midfoot and knee on the square-view clip's rep 1; depth on all three bodyweight squats.
  - **Matching what the frames show, not measured separately (5):** the square-view clip's rep 2 bar position and both of its bar paths; the split screen's two bar paths.
  - **Not checked by hand (13):** hip drive on the angled and split-screen clips; the bodyweight clip's back angle, knee and hip drive.
  - **Known wrong: none.** The last one, hip drive on a fake rep of the slow-motion clip, went when that clip's rep count was fixed.
- **Still missing:** the split screen's knee fault isn't caught, and the slow-motion clip's single rep ends at a glitch (27 s) instead of the real stand-up (59 s).

## 5. Hosted coach backup ([`hosted_coach/`](hosted_coach/))

The common sample run with no local model, so the coach request went to the hosted backup (the Cloudflare Worker in front of OpenRouter's free models). Run on 14 Dec 2026 with `--coach-url=http://127.0.0.1:8099` (nothing listening) and the default backup address.

| File | What it shows |
|---|---|
| `report.json` | The full report: the same 0 meet / 3 don't meet / 9 can't assess as section 1 (the coach can't change results), plus the coach output with `"where": "hosted"` |
| `coach_request.json` | Exactly what the browser sent: the findings, measurements and skill quotes as text. No video, no frames. |
| `coach_reply.json` | The hosted model's raw reply, before the app's checks |
| `results_page.jpg` | The results page, with the coach card labelled **HOSTED BACKUP** and the model that answered |

**Result:** `nvidia/nemotron-3.5-super-vl:free` answered in about 10 s; the validator accepted all 12 texts and hid none. The first choice, `z-ai/glm-5.3:free`, didn't give a complete reply on any of these runs, so the Worker moved on to the second.

**What was checked by hand:** every number in the coach text against `report.json` (for example back angle 64 ± 13°, bar travel 0.37 foot lengths, rep 2 depth −15 ± 31% of thigh length), and every page reference against the skill. All matched. One explanation is wrong in a way the validator doesn't catch: for rep 1 knee position it says the knee or toe points "were not clear enough", but the points were seen; the call was withheld because the pose model's answer moved by 0.31 foot lengths when the picture was mirrored. The finding's own note, shown under it, gives the real reason.

**Two failures found and fixed on the way:**
- First run: an empty reply, cut off at the 2,000-token limit. Nemotron is a reasoning model and spent the whole allowance on hidden reasoning. The Worker now gives every request a fixed 8,000 tokens.
- Second run: 7,352 of 8,000 tokens still went on reasoning (Nemotron ignores "low" effort), and the reply was cut off mid-way through the findings. The Worker now sets reasoning per model (GLM-5.3 can't turn it off but accepts "low"; Nemotron can turn it off; Gemma doesn't reason by default) and moves to the next model when a reply is empty, cut off or refused. With reasoning off, Nemotron used 967 tokens.

In both cases the app did what it should with a bad reply: it showed "AI coach failed" and kept the standard's own wording.

## How the difficult videos were made

```bash
ffmpeg -i common_sample.mp4 -an -vf "eq=brightness=-0.22:contrast=0.8,noise=alls=18:allf=t" -c:v libvpx-vp9 -b:v 2M dark_noisy.webm
ffmpeg -i common_sample.mp4 -an -vf "crop=iw:ih*0.88:0:0" -c:v libvpx-vp9 -b:v 2M feet_cropped.webm
ffmpeg -i common_sample.mp4 -an -vf "rotate=8*PI/180:fillcolor=black,eq=brightness=-0.22:contrast=0.8,noise=alls=18:allf=t" -c:v libvpx-vp9 -b:v 2M rotated_dark_noisy.webm
ffmpeg -i common_sample.mp4 -an -vf "hflip" -c:v libvpx-vp9 -b:v 2M mirrored.webm
ffmpeg -i common_sample.mp4 -an -vf "scale=-2:426" -c:v libvpx-vp9 -b:v 500k lowres.webm
ffmpeg -i common_sample.mp4 -an -vf "hflip,scale=-2:426,fps=15" -c:v libvpx-vp9 -b:v 500k mirrored_lowres_15fps.webm
ffmpeg -i common_sample.mp4 -an -vf "crop=iw:ih*0.45:0:0" -c:v libvpx-vp9 -b:v 2M no_lifter_in_frame.webm
ffmpeg -i common_sample.mp4 -an -t 5.5 -c:v libx264 -crf 18 -pix_fmt yuv420p cut_mid_descent.mp4
ffmpeg -i common_sample.mp4 -vf scale=540:960 -pix_fmt yuv420p sample_540.y4m          # fake camera for the live run
```
