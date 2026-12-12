# Evidence

All runs below used the **real app**: a production build in headless Chromium, with the CPU delegate and the local Qwen coach. They were driven by `npm run e2e -- <video> <outDir> --cpu`, which uploads the file through the normal file input, waits for the analysis and the coach, and saves what the user would see.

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
| [`no_lifter_in_frame`](no_lifter_in_frame/) | Top 45 % of the frame only (rack, no lifter) | Clear error: "We couldn't analyse that video. We could not find a person in most of the video. Make sure your whole body is in frame and well lit." No findings ([error screenshot](no_lifter_in_frame/error.jpg)). | **Correct behaviour.** |


## How the difficult videos were made

```bash
ffmpeg -i common_sample.mp4 -an -vf "eq=brightness=-0.22:contrast=0.8,noise=alls=18:allf=t" -c:v libvpx-vp9 -b:v 2M dark_noisy.webm
ffmpeg -i common_sample.mp4 -an -vf "crop=iw:ih*0.88:0:0" -c:v libvpx-vp9 -b:v 2M feet_cropped.webm
ffmpeg -i common_sample.mp4 -an -vf "rotate=8*PI/180:fillcolor=black,eq=brightness=-0.22:contrast=0.8,noise=alls=18:allf=t" -c:v libvpx-vp9 -b:v 2M rotated_dark_noisy.webm
ffmpeg -i common_sample.mp4 -an -vf "hflip" -c:v libvpx-vp9 -b:v 2M mirrored.webm
ffmpeg -i common_sample.mp4 -an -vf "scale=-2:426" -c:v libvpx-vp9 -b:v 500k lowres.webm
ffmpeg -i common_sample.mp4 -an -vf "hflip,scale=-2:426,fps=15" -c:v libvpx-vp9 -b:v 500k mirrored_lowres_15fps.webm
ffmpeg -i common_sample.mp4 -an -vf "crop=iw:ih*0.45:0:0" -c:v libvpx-vp9 -b:v 2M no_lifter_in_frame.webm
```
