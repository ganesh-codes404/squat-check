# Evidence

All runs below used the **real app**: a production build in headless Chromium, with the CPU delegate. They were driven by `npm run e2e -- <video> <outDir> --cpu`, which uploads the file through the normal file input, waits for the analysis and the coach, and saves what the user would see. Sections 1 and 2 ran with the local Qwen coach. The live-camera and cut-clip runs (sections 3 and the last row of section 2) were run later with the coach server stopped (`--no-coach`); the coach doesn't change findings.

Each folder contains:
- `report.json`: quality checks, reps, every finding (value, uncertainty, inputs and their sources, threshold, explanation, feedback, pages), the coach output and rejections, the per-frame bar position, and a per-frame point track (hip y plus observed/estimated flags).
- `results_page.jpg`: the full results page.
- `rep{n}_{start|bottom|ascent}.jpg`: the video with the overlay at three moments of each rep.

The deployed site (https://ganesh-codes404.github.io/squat-check/) was also run on the common sample with `E2E_URL=… npm run e2e`: the same 12 findings as below, and the coach answered once local-network access was allowed.

The input videos aren't committed (third-party content). The difficult videos are made from the common sample with ffmpeg (commands below), so the right answer is known for each one.

## 1. Common sample ([`common_sample/`](common_sample/))

7.9 s, 1080×1920, 30 fps, two reps, lifter facing left. Analysis took 49 s (CPU delegate, headless; 1.5 s of that is the mirror check), plus about 20 s for the coach.

**Data quality:** body found in 99 % of frames; bar detected in 237 of 237 frames, none interpolated; side-view ratio 0.07 (very side-on); camera level 0.8°; no warnings.

| Check (source pages) | Rep 1 | Rep 2 | Threshold (origin) |
|---|---|---|---|
| Depth: hip below top of kneecap (ref p.2, 15, 33, 35) | −25.0 ± 12.1 % of thigh, **does not meet** (the mirror check moved it by 6.6 %, inside its ±12 %) | −15.0 ± 31.1 %, **cannot assess**: the mirror check moved it by 31 %, more than the ±20 limit | > 0 (document) |
| Bar over midfoot (ref p.8, 11, 32) | 0.40 ± 0.04 foot lengths toward the toes, **does not meet** | 0.38 ± 0.04, **does not meet** | within ±0.15 (app tolerance) |
| Bar path vertical (ref p.6) | 0.40 ± 0.04 foot lengths of drift, **does not meet** | 0.44 ± 0.04, **does not meet** | ≤ 0.25 (app tolerance) |
| Back angle at bottom (ref p.11, 22, 32, 35) | 65° ± 10°, **cannot assess** (too close to 60°) | 68° ± 7°, **does not meet** | 30–60° (app tolerance; "about 45°" is the document's) |
| Knee vs toe (ref p.17, 22) | 0.11 ± 0.31 foot lengths, **cannot assess** (mirror check moved it 0.31) | 0.27 ± 0.08, **cannot assess** (too close to 0.25) | ±0.25 (app tolerance) |
| Hip drive, proxy (ref p.22, 32, 35) | −2° ± 14°, **meets** | −7° ± 10°, **meets** | ≤ 12° torso rise (app tolerance) |

Overall: the coach's top priority is depth. Rep 1 is clearly above the line; rep 2 is above it by eye, but the model's answer isn't stable enough to call. The coach ran in about 20 s and none of its text was rejected.

### What was verified, and how

- **Landmark placement:** looked at the overlay at the start, bottom and ascent of each rep (`rep*_*.jpg`). The skeleton follows the body, and the hip, knee and ankle points sit on the joints. Heel and toe sit on the shoe.
- **Depth:** full-resolution crops at both bottoms ([`common_sample_checks/depth_check_both_reps.jpg`](common_sample_checks/depth_check_both_reps.jpg)): red = model hip, cyan = model knee, yellow = estimated kneecap top. In both reps the hip, and the visible hip crease, are clearly above the kneecap line, and the thigh slopes down to the knee. "Does not meet" is supported. The size of the miss depends on the kneecap-top estimate, which is calibrated by eye on this video.
- **Bar path:** the circle sits on the plate in every frame, checked across all frames while building the tracker. At each bottom the plate centre is in front of the dashed midfoot line, toward the toes, which matches +0.4 foot lengths. The path is smooth, with no jumps.
- **Back angle:** the torso is visibly upright, consistent with a high-bar squat. The 60° limit is an app tolerance around the document's "about 45°", which is why rep 1 (65° ± 10°) is not called.
- **Heels:** the pose model's heel point slid up the ankle as the shins tilted, reading as a 0.2–0.4 foot-length "lift" in flat shoes. Heels down was therefore made not assessable.
- **Source grounding:** `npm run verify-skill` finds all 30 quotes on their cited pages. Every finding card shows its pages and labels its threshold as document or app tolerance.
- **Final feedback:** the coach text was read against the findings. It cites (ref p.33), (ref p.35) and (ref p.32), uses the document's cues ("flop forward", "drive the hips up"), and gives the real reason for "cannot assess". An earlier version blamed visibility; that was fixed.
- **Repeatability:** An earlier GPU (WebGL) run of this video, on an older build, differed from CPU by about 14 % of thigh length in depth (still above the line), 9° in back angle (74° / 73°, which would be "does not meet" for both reps) and up to 0.7 s in the chosen bottom of the paused second rep. Depth and bar verdicts agree between the two; back angle is the one that's sensitive. All evidence here uses CPU so runs are comparable.


## 2. Difficult and unsuitable videos

Each one is made from the common sample, so the right answer is known. What matters is that the app never gives a confident wrong result: either it gets the answer right, or it says it can't assess and why.

| Video | What was done to it | What the app did | Verdict |
|---|---|---|---|
| [`dark_noisy`](dark_noisy/) | Darker, lower contrast, heavy film grain | 2 reps (correct). Bar over midfoot 0.41 / 0.39 and bar drift 0.42 / 0.38 foot lengths, matching the clean sample (0.40 / 0.38, 0.40 / 0.44): does not meet. **Depth cannot assess** (+16 ± 68 %, +17 ± 21 %): the model put the hip about 35 % of thigh length lower than on the clean video, and the mirror check exposed it. Knee position and hip drive cannot assess. Rep 2 back angle 77° ± 12°: does not meet (clean sample: 68° ± 7°, also does not meet). | **Correct behaviour.** Without the mirror check, depth was within 1–2 % of a false "meets". |
| [`feet_cropped`](feet_cropped/) | Bottom 12 % of the frame removed (shoes out of shot) | Warning: "feet were not clearly visible". **Only 1 rep found (of 2):** through the whole first rep the model's hip jumped *above* standing height (see the `track` in report.json), so that descent never appears. Every check for the rep found is **cannot assess**, each with a reason (midfoot unknown, knee estimated, too uncertain). | **Safe but incomplete.** No wrong verdicts, but a missed rep. |
| [`rotated_dark_noisy`](rotated_dark_noisy/) | Rotated 8°, darkened, grain | Warning: "camera looks tilted (about 8°)" (measured −7.7°). 2 reps (correct). All position and angle checks **cannot assess** ("level the camera"). Hip drive is kept because the tilt cancels out in a change of angle; it came out borderline (14° ± 8°, 4° ± 11° against ≤ 12°), so also cannot assess. | **Correct behaviour.** Before the tilt check, this video gave a false "meets" for depth. In one earlier run of this build the coach's hip-drive text was rejected for both reps as contradicting the result (the standard wording was shown instead); the rerun here had no rejections. That text wasn't saved, so the app now keeps rejected text in `report.json` and behind "Show the hidden AI text" on the card. |
| [`mirrored`](mirrored/) | Mirrored left to right (lifter faces right), full resolution | Facing detected as right. 2 reps (correct). Bar over midfoot 0.39 / 0.36 and drift 0.45 / 0.44: does not meet (same as the clean sample). **Depth cannot assess** (+18 ± 51 %, +20 ± 23 %): on the mirrored picture the model puts the hip about 40 % of thigh length lower than on the original, and the mirror check (which runs the original orientation again) exposes the disagreement. Back angle 72° / 77° and knee 0.30 / 0.30 foot lengths: does not meet, on the same side of the line as the clean sample (where they were borderline). Rep 1 bottom picked at 2.15 s instead of 1.68 s: the hip stays near its lowest for about a second and the per-frame hip height jitters by ±50 px, so the deepest frame moves. | **Correct behaviour.** No verdict flips to the opposite one. Before the mirror check, rep 1 depth came out "meets" here and "does not meet" on the original. |
| [`lowres`](lowres/) | Scaled to 240×426 | Warning: "You are small in the picture (thigh about 53 pixels; at least 100 needed)". 2 reps (correct). Depth, back angle, knee and hip drive **cannot assess** with that reason. Bar over midfoot 0.40 / 0.35 and drift 0.44 / 0.43: does not meet (clean: 0.40 / 0.38, 0.40 / 0.44). | **Correct behaviour.** Before the size check, rep 2 was split into two reps, then (after the 1 s merge) gave a false depth "meets". |
| [`mirrored_lowres_15fps`](mirrored_lowres_15fps/) | Mirrored, 240×426, 15 fps | Same as `lowres`: small-lifter warning (thigh 51 px), 2 reps, body checks cannot assess, bar over midfoot 0.41 / 0.34 and drift 0.46 / 0.43: does not meet. | **Correct behaviour.** Before the size check, rep 2 depth was a false "meets". |
| [`cut_mid_descent`](cut_mid_descent/) | First 5.5 s only: the video ends partway down rep 2 | 2 reps. Rep 1 is judged as on the full sample (depth −19.9 ± 12.0 %, bar 0.40 / 0.40: does not meet; back angle and knee cannot assess; hip drive meets). **Rep 2: all six checks cannot assess**: "The video starts or ends partway through this rep, so its bottom was not seen clearly…". The timeline marks it "R2 cut", and the overlay says "depth not judged (rep cut off)" ([rep2_bottom.jpg](cut_mid_descent/rep2_bottom.jpg)). | **Correct behaviour.** Before the fix, a live recording stopped mid-descent had that half-rep's depth judged "does not meet" (−22.5 ± 8.5 %) at a frame that wasn't the bottom. |
| [`no_lifter_in_frame`](no_lifter_in_frame/) | Top 45 % of the frame only (rack, no lifter) | Clear error: "We couldn't analyse that video. We could not find a person in most of the video. Make sure your whole body is in frame and well lit." No findings ([error screenshot](no_lifter_in_frame/error.jpg)). | **Correct behaviour.** |


## 3. Live camera ([`live_camera/`](live_camera/))

There's no webcam in a headless test, so Chromium's fake camera plays a 540×960 copy of the common sample on a loop (`--use-file-for-fake-video-capture`); the sample starts and ends standing, so the loop is seamless. The run is `npm run e2e -- sample_540.y4m evidence/raw/live_camera --cpu --no-coach --live=16`. It starts the camera, waits for a warm-up rep, records 16 s with no countdown, stops, and saves the analysis like any other run. It also saves the recording with the "Save the recording" button.

| Stage | What happened |
|---|---|
| Setup ([`live_setup.jpg`](live_camera/live_setup.jpg)) | All six framing checks ok: lifter in 100 % of frames, whole body visible, hip gap 0.07 thigh lengths (≤ 0.45), thigh 116 px (≥ 100), plate tracked in 100 %, floor line 1.1° (≤ 6°). 2 warm-up reps counted. Pose ran at about 46 fps while previewing (CPU, headless). |
| Recording ([`live_recording.jpg`](live_camera/live_recording.jpg)) | 4 reps counted live. Pose dropped to about 8 fps while recording, because the video encoder shares the CPU. The checks stayed ok. The file is a 16.6 s H.264 MP4 (Constrained Baseline, 540×960). |
| Analysis ([`results_page.jpg`](live_camera/results_page.jpg)) | 57 s (pose and bar 55 s, mirror check 1.8 s). 4 reps; no warnings; side view 0.06, camera level 0.7°, thigh 119 px. Rep 1 began when recording started (hips already 0.16 thigh lengths down); its descent and bottom were seen, so it's judged. |

| Check | Rep 1 | Rep 2 | Rep 3 | Rep 4 | Common sample (1080p upload) |
|---|---|---|---|---|---|
| Depth | −21 ± 12 %, **does not meet** | cannot assess (+3 ± 23) | cannot assess (−16 ± 22) | cannot assess (−5 ± 15) | −25 ± 12 does not meet / cannot assess |
| Bar over midfoot | 0.40, does not meet | 0.38, does not meet | 0.41, does not meet | 0.37, does not meet | 0.40 / 0.38, does not meet |
| Bar path drift | 0.41, does not meet | 0.45, does not meet | 0.44, does not meet | 0.45, does not meet | 0.40 / 0.44, does not meet |
| Back angle | 66° ± 7, cannot assess | 71°, does not meet | 68°, does not meet | 69°, does not meet | 65° cannot assess / 68° does not meet |
| Knee vs toe | 0.13 ± 0.09, meets | cannot assess | cannot assess | cannot assess | cannot assess (both) |
| Hip drive | meets | meets | meets | meets | meets (both) |

The live recording is the same lifter as the sample, so the results should match the upload. They do: no verdict is the opposite of the sample's. The bar checks agree to within 0.05 foot lengths, and the back angle is on the same side of 60°. Depth is more often cannot assess, because at 540×960 the mirror check moved the depth reading by 12–23 % of thigh length (12 % on rep 1, which is why it's still called; 15–23 % on reps 2–4). At 1080×1920 it moved by 7 % and 31 %.

**Checks on this run:**
- **Same analysis as an upload.** The saved recording was uploaded through the normal file input. The reps and all 24 findings were identical to the live flow's. This needed the tracker-reset fix; before it, values differed by about 0.2 % because the pose tracker carried over from the camera preview.
- **Cut-off reps.** Earlier live runs stopped or started mid-rep, as a real user would. One stopped mid-descent and found the bug fixed above (a half-rep judged at a non-bottom frame). One started 0.7 s before a bottom with the hips already 0.9 thigh lengths down; after the fix that rep was cannot assess with the cut-off reason. The final run stopped while descending into a fifth rep. That half-rep wasn't counted at all (no ascent), so nothing was judged on it.
- **Common sample re-run** on the final build: the same 12 findings as section 1, value for value.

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
