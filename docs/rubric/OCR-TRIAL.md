# OCR trial: PaddleOCR (PP-OCR) behind the existing recogniser interface

Branch `wp/ocr-trial`. Approved by Donaven on 2026-12-17 ("Run the trial": a ~40 MB download and some agent time).
Status of every number below: **measured** with the unchanged harness (`eval/run.py`, run ids `fx-trial-old-*`, `fx-trial-new-*`, `fx-trial-v6-*`; never committed). The product default is still Tesseract; nothing here is release-ready.

## 1. Why, outcome, test, build (the building-constitution page)
1. Why: round 3 left several goals that the notes call capped by the bundled engine (NEWS-01/02, MAN-03, MISC-04, RES-03, BOOK-06). That was a claim with no second engine to compare against.
2. Outcome: a measured old-vs-new table, per goal, plus speed and size, so Donaven can decide on a bigger bundled engine.
3. Test: the unchanged harness on the nine named goals and two "must not break" goals (BOOK-05, FORM-04); seconds per page and CPU seconds per page on the same pages; bundle sizes from the real files.
4. Build: a second `OcrWorker` (`src/engine/platform/paddleNode.ts` + `src/engine/ocr/paddle/core.ts`) that returns the same `RawOcrLine[]` as the Tesseract worker, so the column pass, the headline pass, the sparse sweep, the vocabulary correction and the searchable layer are all unchanged.
Looked back first: tesseract.js worker (`platform/node.ts`) is the only recogniser; nothing from earlier projects fits (no ONNX runtime existed in the repo). Reused: the whole `src/engine/ocr` + `imaging` pre/post-processing.

## 2. What was built
- `PDFM_OCR_ENGINE=paddle` (or `createOcrWorker({engine:'paddle'})`) selects the new engine. Default is unchanged (Tesseract). Models are read from `PDFM_OCR_MODELS` (default `<repo>/models/ocr`, git-ignored). `PDFM_OCR_DET` / `PDFM_OCR_REC` pick the model folders (default PP-OCRv5 mobile det + English mobile rec). **No network at run time**: `onnxruntime-web` is given the model bytes and loads its wasm from `node_modules`.
- Detection: DB text detector, probability map -> connected components -> boxes grown by the DB unclip rule. Recognition: CTC rec net at 48 px height; greedy CTC decode; words are cut at the space class (or at a gap far wider than a glyph); word x-extents come from the CTC time steps and are then snapped to the ink; y-extents are the ink of the word. Confidence = mean character probability x 100.
- Tesseract page-segmentation modes map as: psm 7/8/10/13 (one line / word / char) skip detection and read the ink box as one line; every other psm detects lines first.
- `onnxruntime-web` runs its wasm on the calling thread and cannot be called by two workers at once (first attempt failed with "Can't access output tensor data": two pool workers calling one wasm module). Each Paddle worker therefore lives in its own `worker_threads` thread (`paddleThread.mjs`); inside the batch reader (already a thread) it runs in place. `PDFM_OCR_THREADS=0` forces in-process.
- Not done: the browser platform (`platform/browser.ts`) has no Paddle worker. The core (`ocr/paddle/core.ts`) is runtime-neutral, so a browser worker is the model fetch + `ort.InferenceSession` + a web worker, but it is **unverified** here (no browser run).
- Unit tests: `src/engine/ocr/__tests__/paddle.test.ts` (dictionary parser, CTC decode, word splitting, ink box, detection post-processing, single-line read with fake nets). They need no models.
- New dependency: `onnxruntime-web` 1.31.1 (MIT; npm tarball 34.6 MB, 150 MB unpacked; transitive: onnxruntime-common MIT, flatbuffers Apache-2.0, guid-typescript ISC, long Apache-2.0, platform MIT, protobufjs BSD-3-Clause).

## 3. Downloaded files (nothing else was downloaded)
All from the official PaddlePaddle organisation on Hugging Face, `https://huggingface.co/PaddlePaddle/<repo>/resolve/main/<file>`. Licence is the repo's declared licence metadata (apache-2.0). SHA-256 matches the LFS hash Hugging Face reports. Stored in `/home/donaven/Desktop/pdfmanager-data/ocr-trial/models/<repo>/` (never in git).

| repo (revision) | file | size (bytes) | SHA-256 | licence |
| --- | --- | --- | --- | --- |
| PP-OCRv5_mobile_det_onnx (e6f4fa85f0) | inference.onnx | 4,826,518 | a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d | Apache-2.0 |
| PP-OCRv5_mobile_det_onnx | inference.yml | 903 | 98069072e1b6b37d727fd9d9f11725faa46d6ea0de012f2ed26caea011c37699 | Apache-2.0 |
| en_PP-OCRv5_mobile_rec_onnx (3fafbc3b5d) | inference.onnx | 7,848,423 | b5f833dfc5d0eb71da397b4efa06ebeee9b431b690a47d6af40d77d8eabc557f | Apache-2.0 |
| en_PP-OCRv5_mobile_rec_onnx | inference.yml | 3,964 | 27e91d0582f40168aa218303c76e184bc78fa7a5d105aad0cfbad8458b441067 | Apache-2.0 |
| PP-OCRv6_small_det_onnx (28fe5895c2) | inference.onnx | 9,880,512 | d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e | Apache-2.0 |
| PP-OCRv6_small_det_onnx | inference.yml | 885 | 193f435274bf9f0b5f71a929bbfbcf148282df7e633b34e7c373e8f44741b516 | Apache-2.0 |
| PP-OCRv6_small_rec_onnx (b8f84f0b80) | inference.onnx | 21,159,378 | 5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634 | Apache-2.0 |
| PP-OCRv6_small_rec_onnx | inference.yml | 150,579 | ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1 | Apache-2.0 |

Total model download 43.9 MB; with the npm tarball 34.6 MB the trial downloaded about 80 MB, under the 150 MB stop line. Official ONNX exports existed, so `paddle2onnx` and the converter venv were not needed (no pip cache to clean).
Choice: **PP-OCRv5 mobile det + English mobile rec** was the first pick (smallest, 12.7 MB, English dictionary of 436 symbols); **PP-OCRv6 small det + rec** (current generation, 31.0 MB, 18,708-symbol dictionary including Greek, operators and super/subscripts) was added because RES-03 is a symbol goal. Server models (88 MB det, 84 MB rec) were not downloaded: they alone would break the budget. No maths model was downloaded.

## 4. Results, old vs new (unchanged harness)
old = Tesseract (identical to the round-3 official numbers for every goal re-run, e.g. NEWS-02 0.352459). new = PP-OCRv5 mobile. v6 = PP-OCRv6 small. "Pass" = the goal's own pass score in `eval/bands.json`.

| goal (metric) | pass at | old: Tesseract | new: PP-OCRv5 mobile | v6: PP-OCRv6 small |
| --- | --- | --- | --- | --- |
| NEWS-01 (cer) | score 4 | 0.08846 -> score 3 (fail) | 0.06251 -> score 3 (fail) | 0.0692 -> score 3 (fail) |
| NEWS-02 (phrase_hit_rate) | score 4 | 0.3525 -> score 2 (fail) | 0.4508 -> score 2 (fail) | 0.459 -> score 2 (fail) |
| NEWS-04 (block_f1) | score 3 | 0.06667 -> score 1 (fail) | 0.2212 -> score 1 (fail) | 0.2006 -> score 1 (fail) |
| NEWS-05 (row_recovery) | score 3 | 0 -> score 1 (fail) | 0 -> score 1 (fail) | 0 -> score 1 (fail) |
| MAN-03 (code_recall) | score 4 | 0.6207 -> score 2 (fail) | 0.7241 -> score 2 (fail) | 0.7414 -> score 2 (fail) |
| MAN-06 (redaction_score) | score 5 | 0.9474 -> score 3 (fail) | 0.9474 -> score 3 (fail) | 0.9737 -> score 4 (fail) |
| RES-03 (symbol_fidelity) | score 3 | 0.4 -> score 2 (fail) | 0.44 -> score 2 (fail) | 0.54 -> score 2 (fail) |
| MISC-04 (query_recall) | score 4 | 0.5476 -> score 2 (fail) | 0.6667 -> score 3 (fail) | 0.7857 -> score 3 (fail) |
| BOOK-06 (bookmark_f1) | score 3 | 0.5455 -> score 2 (fail) | 0.6154 -> score 3 (pass) | 0.6667 -> score 3 (pass) |
| BOOK-05 (ssim) | score 4 | 1 -> score 5 (pass) | 1 -> score 5 (pass) | 1 -> score 5 (pass) |
| FORM-04 (pii_score) | score 5 | 1 -> score 5 (pass) | 1 -> score 5 (pass) | 1 -> score 5 (pass) |

Reading the table:
- Both Paddle models beat Tesseract on the metric of every goal that depends on recognition (NEWS-01 CER 0.0885 -> 0.0625 / 0.0692, but still score band 3; band 4 needs < 0.05). NEWS-05 is 0.0 for all three: a table-structure problem, not recognition.
- Score changes: MISC-04 2 -> 3, BOOK-06 2 -> 3 (now passes), MAN-06 3 -> 4 (v6 only). Nothing else changes band; MAN-03 is one code short of band 3 with v6 (0.741 vs 0.75), RES-03 is 3 tokens short of passing with v6 (27/50, 30 needed).
- The two goals that must not break (BOOK-05, FORM-04) stay at 5.
- v6 beats v5 on MISC-04, MAN-03, MAN-06, RES-03, BOOK-06 and is slightly behind on NEWS-01 and NEWS-04. v6 is the better single choice; v5 is the cheaper one.
- Confidence: Paddle's confidences are on a different scale from Tesseract's (peaked at 99-100 for clean text, fewer low values). The pipeline thresholds (trust 90, sweep 85, vocabulary 70, display votes) were tuned for Tesseract and were left alone. A recalibration is a likely further gain and was not tried (one change per trial).

### What improved, with evidence
- MAN-03 (codes, typewriter dates): Tesseract found 36 of 58 codes, v6 43. Only-new hits: 8-20-47, 7-22-48, 3-6-47, 2-20-46, 6-17-46, 9-22-49, 103.2, F76 (digit slips of typewriter dates are what the round-3 notes said no voting could fix). Only-old hits: "XVIII" and one title line.
- MISC-04 (index names), BOOK-06 (headings), NEWS-01/02/04: more words read whole; NEWS-02 phrase hit 0.352 -> 0.451 / 0.459, NEWS-04 block F1 0.067 -> 0.221 / 0.201, still band 1 (band 2 starts 0.30).
- Word boxes agree with Tesseract's: on one broadsheet page, 2,342 words matched by text and position had mean box IoU 0.83, median edge differences 0 pt. (NEWS-02 `mean_iou` fell 0.396 -> 0.293, but it is the mean over *hit* phrases only and 12 more phrases are now hit (43 -> 55 of 122); not a box regression, not proven either way.)

### What broke / what does not work yet
- Speed (see section 5): 2 to 6 times the CPU of Tesseract per page.
- Lost readings: Tesseract-only hits in MAN-03 ("XVIII", a title); in RES-03 v5 lost the "×" glyph (v6 recovers it); v6 dropped the unit "K" in "810 K" in one equation sentence.
- Concurrency: one wasm module cannot serve two overlapping calls (fixed by one thread per worker; a browser build must serialise calls or use one web worker per engine).
- Memory: peak RSS is 0.3 to 0.6 GB higher per process (see section 5).
- NEWS-05 stays 0.0 with all three engines: the harness measures table rows from the `tables` command, so the cap is not recognition (cause not diagnosed here).
- Not measured: browser behaviour, GPU/WebGPU backends, multi-threaded wasm (Node cannot run it), int8 models, rotated-text detection (the box finder is axis-aligned; the pipeline deskews first).

## 5. Speed and size
Measured on four pages with the unchanged CLI (`pdfmanager ocr <pdf> --pages N --workers 2`, same machine, run back to back; script `bench.sh`). The machine was shared with other agents and a local language model, so wall seconds are noisy (load average at start 10 to 27); **CPU seconds (user, summed over threads) are the number to trust.** Peak memory is the process's maximum resident size.

| page (words read) | Tesseract wall / CPU / mem | PP-OCRv5 mobile wall / CPU / mem | PP-OCRv6 small wall / CPU / mem | CPU ratio v5 / v6 |
| --- | --- | --- | --- | --- |
| broadsheet newspaper p1 (3,860) | 27.3 s / 50.9 s / 1.48 GB | 81.1 s / 160.5 s / 1.84 GB | 145.5 s / 278.1 s / 1.80 GB | 3.2x / 5.5x |
| typewriter manual p3 (156) | 3.7 s / 6.6 s / 0.88 GB | 6.7 s / 13.5 s / 1.18 GB | 8.6 s / 16.6 s / 1.25 GB | 2.1x / 2.5x |
| book page p12 (140) | 2.2 s / 3.8 s / 0.63 GB | 3.7 s / 7.6 s / 0.92 GB | 5.1 s / 10.2 s / 1.00 GB | 2.0x / 2.7x |
| scanned technical p11 (280) | 4.8 s / 8.9 s / 0.80 GB | 11.4 s / 21.1 s / 1.42 GB | 15.6 s / 28.7 s / 1.50 GB | 2.4x / 3.2x |

About 2 to 3 times the CPU of Tesseract on ordinary pages with v5, 2.5 to 5.5 times with v6; the broadsheet (about 550 text lines) is the worst case, about 1.5 to 2.5 minutes of wall time per page on this loaded machine against 27 s. Memory is 0.3 to 0.6 GB higher. Cause: the recogniser runs once per detected text line at 48 px height, single-threaded wasm (Node cannot run onnxruntime's multi-threaded wasm; the browser could, if cross-origin isolation is on). Batching lines into one run was measured and did not help (77 ms per line batched against 99 ms single).

CPU seconds in the table above are load-independent and are the fair comparison. The harness's own `latency_sec_per_page` (wall seconds, taken under heavy shared load: 4 agents plus a local LLM, load average 8 to 47 during these runs) is below for completeness.
Harness `latency_sec_per_page` per goal (wall, loaded machine; only the ratio inside a row is meaningful):

| goal | old | new (v5) | v6 |
| --- | --- | --- | --- |
| NEWS-01 | 16.631 s | 84.205 s | 84.761 s |
| NEWS-02 | 32.511 s | 62.398 s | 75.325 s |
| NEWS-04 | 86.039 s | 109.921 s | 163.521 s |
| NEWS-05 | 90.73 s | 120.803 s | 123.02 s |
| MAN-03 | 5.781 s | 11.532 s | 8.395 s |
| MAN-06 | 17.228 s | 35.913 s | 36.8 s |
| RES-03 | 3.965 s | 5.759 s | 7.601 s |
| MISC-04 | 15.692 s | 12.795 s | 23.654 s |
| BOOK-06 | 4.114 s | 5.897 s | 15.681 s |
| BOOK-05 | 6.677 s | 11.772 s | 21.166 s |
| FORM-04 | 41.06 s | 131.021 s | 211.633 s |

Size added to the product (raw / gzip -9):
- Today (Tesseract): tesseract-core wasm 2.9 MB + eng.traineddata.gz 3.0 MB, about 5.8 MB per variant used.
- onnxruntime-web runtime: `ort-wasm-simd-threaded.wasm` 14.8 MB (3.8 MB gz) + 0.08 MB of JS.
- PP-OCRv5 mobile pair: 12.7 MB (11.8 MB gz). Total added with runtime: **27.6 MB raw, about 15.6 MB gz**.
- PP-OCRv6 small pair: 31.0 MB (26.0 MB gz). Total added with runtime: **45.9 MB raw, about 29.8 MB gz**.
- CLI (Node): the same files in the package folder; the CLI already ships `node_modules`, so it grows by the same amount plus the `onnxruntime-web` package (150 MB unpacked, only the one wasm file and two small JS files are used; a CLI bundle can drop the rest).
- Model bytes compress poorly (they are float32 weights); an int8 quantisation would cut the size and CPU roughly 2 to 4 times but was not downloaded or built here.

## 6. RES-03: is a maths-capable recognition model needed?
Short answer: **no, not to pass, and not for the part that fails today.** Evidence:

1. Only one of the two RES-03 files depends on OCR. `nasa_19990008037` (28 tokens) has a born-digital text layer (Symbol and Times fonts); its tokens come from the docx writer's own text path, so no OCR engine changes them. `nasa_19940012018` (22 tokens) is a scan; OCR matters only there. Hits on those 22 tokens: Tesseract 3, PP-OCRv5 5, PP-OCRv6 10. Whole goal: 20/50, 22/50, 27/50 (0.40, 0.44, 0.54). Pass needs 30/50.
2. The 11 misses on the born-digital file are formatting, not recognition. Example, the text really is in the DOCX: `piᵀ pj = 0, i ≠ j, i, j = 1, 2, ..., n<tab>(7)` against ground truth `piᵀ pj = 0 , i ≠ j , i, j = 1, 2, ..., n` (space before commas, equation number glued with a tab); `ĉ = [Pᵀ P]⁻¹ Pᵀ y<tab>(5)` against `ĉ = [PᵀP]⁻¹ Pᵀ y`. Others (`var(ĉ)`, `ȳ`, `c̄`, `Cℓ`) are combining accents or symbols that the writer drops or splits. That is docx/equation code, and it is worth up to 11 tokens (0.22) with no OCR at all.
3. On the scan, line recognition of the equations is already close with v6. Same crop of equation (3), ground truth `q(x) = h(x) [ Tw(x) - Tb(x) ]`: Tesseract `q(x) =h(x) [ T,(x) - T,(x) ] 3)`, v5 `q(x) = h(x) [ T,(x) - Tb(x) ] (3)`, v6 `q(x) = h(x) [ Tw(x)- Tb(x)] (3)` (subscripts come out as plain letters, only spacing differs). Upscaling the line 2x or 3x changes nothing for v6.
4. What a line recogniser cannot produce is the annotator's linearisation of two-dimensional layout: stacked fractions `dTb/dx`, `(1/(ṁcp))`, integral limits `∫0^x`, sub-subscripts `Tb0`, `Redh`. Of the 12 scan tokens v6 still misses: 3 need `ṁ` (m with a dot), a glyph that is in neither model's character set; 3 more need stacked fractions or integral limits (`dTb/dx`, `∫0^x`, equation 5); 3 are sub-subscripts or a code point mismatch (`Tb0`, `Redh`; OCR gives µ U+00B5, ground truth μ U+03BC); 1 is only spacing (equation 3); 2 are table exponents that the pipeline flattens to plain digits (`3 ×10⁵ W/m²` comes out as `3 ×105 W/m²`, a geometry/superscript step, not a model limit). A LaTeX-output formula model would not fix these either: the harness accepts the ground-truth LaTeX only as an exact string (`T_{b_0}`, `\dot{m}c_p \frac{dT_b}{dx}`), so the model would have to match the annotator's spacing and grouping choices on every token.
5. Arithmetic: from 27/50 (v6) the goal needs 3 more tokens for the pass score. Tokens that need no new model: the 11 born-digital formatting misses, the `μ` code-point mapping, the equation-(3) spacing. A maths model is not on the path; the gap is docx equation assembly plus a small text normalisation after OCR.
The v6 model is still useful here because its dictionary has the Greek letters, operators and superscripts (v5 lacks `⁵ ⁶` and others).

## 7. Recommendation
1. Adopt PaddleOCR as an **optional second engine**, with **PP-OCRv6 small** as the default models when it is on. It is the only change in this project that has moved goals the round-3 notes called engine-capped: MAN-03 recall 0.62 -> 0.74, MISC-04 0.55 -> 0.79, MAN-06 to band 4, BOOK-06 to a pass, RES-03 +0.14 with no maths model.
2. Keep Tesseract as the default for now: Paddle costs 2 to 6 times the CPU per page and 28 to 46 MB more app size. A reasonable product shape is "fast mode (Tesseract) / careful mode (Paddle)", or Paddle only for pages the Tesseract pass reads with low confidence (not built or measured here).
3. Cheapest next steps, in order of expected value: (a) re-tune the confidence thresholds (trust, sweep, vocabulary, display votes) for Paddle's scale; (b) fix the RES-03 docx formatting misses above; (c) int8-quantise the models for speed and size; (d) a browser worker; (e) combine the two engines per line by agreement (they miss different tokens: MAN-03 has 8 only-new and 2 only-old codes).
4. Do not buy the server-size models yet: the mobile/small models already reach the same band edges, and the remaining misses in MAN-03, NEWS-02 and RES-03 are handwriting, stamps, layout and notation, not general print recognition.
5. No goal reaches band 5 with either engine, so this does not by itself move the 95% target; it removes the "engine is the cap" excuse for MAN-03, MISC-04 and BOOK-06.

## 8. Round questions (constitution)
- Why was the trial needed? Round 3 asserted engine caps with no second engine to test against.
- Why could it not have been right the first time? An engine swap only shows its cost on real pages (speed, memory, a wasm that cannot take overlapping calls) and its gain only on the harness's own items.
- What makes the next attempt a large step better? The engine is now a flag, models are on disk, `fx-trial-*` queue scripts exist (`/home/donaven/Desktop/pdfmanager-data/ocr-trial/logs/queue.sh`, `bench.sh`), and the miss lists per goal are written down above, so the next round can start from confidence calibration and the RES-03 docx fixes instead of from "is Paddle any good".

## RES-03 with the round-5 equation formatting (2026-12-17, orchestrator)

Trial branch merged with the integration branch at cf743a1 (round-5 Word-export equation layout),
unchanged harness, one run each:

| reader | RES-03 symbol fidelity | score |
| --- | --- | --- |
| Tesseract (default) | 0.48 (24/50) | 2 |
| PP-OCRv6 small | 0.62 (31/50) | 3 (pass) |

The pair clears the pass line (30/50); neither change does alone (formatting alone 24/50, reader alone
27/50 with the old formatting).

Update (add7496): with the bracket-superscript spacing rule off by default (review round 5b), RES-03 is
0.46 (23/50, score 2) with Tesseract and 0.60 (30/50, score 3, exactly on the pass line) with PP-OCRv6
small. One token depended on that rule in each case.
