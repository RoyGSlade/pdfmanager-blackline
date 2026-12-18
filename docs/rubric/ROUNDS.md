# Fix rounds

## Round 1 — redaction (Fable review, 2026-12-17)

What was wrong: redacting a scanned page drew a new render over the page but kept the
original scan image referenced from the page resources, so the unredacted picture stayed
in the file while the proof said "verified clean" (R1). Vector paths under a box were only
covered, not removed (R2). Glyph removal in TJ arrays left a gap equal to the removed
text's advance (R3). The harness only fed text-layer inputs to MAN-06 and FORM-04, so it
would have scored R1 as a pass.

- Why it was needed: a redaction tool that leaves the original pixels in the file is a
  privacy failure, not a quality gap; and the score for it was not trustworthy.
- Why it could not have been right the first time: the builder's proof checked what the
  page *paints* (rendered text, OCR of the page) rather than what the file *contains*, and
  every test fixture put the secret in a text layer, so the scan path was never exercised
  end to end. The harness had the same blind spot, written from the same assumption.
- What makes the next attempt a large step better: proofs and leak checks now enumerate
  every image object in the saved file (painted or not, incl. inline images, forms,
  patterns, annotations) and OCR each one; any image that overlapped a box and is still
  reachable fails closed; MAN-06 and FORM-04 run a scanned-input variant where the secret
  exists only in pixels. Rule for future tools: verify the bytes of the output, not its
  rendering, and give every check an input where the secret lives in each place it can
  live (text, pixels, vectors, form values, metadata).

Independent check by the orchestrator after merge: the exact repro (one-page JPEG scan
with an SSN) now leaves one image object in the output, and that image shows the SSN
blacked out.

## Round 2 — first full fix round after Phase 2 (2026-12-17)

Five Sonnet fix agents ran in parallel, one per failing group: OCR, layout and reflow,
tables, structure, and redaction plus batch speed plus the CLI parser. Alongside them, a
harness agent took Fable's review of the 247/430 run and the harness defects the fix
agents reported. Each group's attempt log is in docs/rubric/NOTES-FIX-<group>.md, and the
harness verdicts are in NOTES-WPH.md, "Review round 2". The scores are in
eval/results/round2-full/.

What was wrong, by layer:
- Product, OCR: on real broadsheets, page-level column finding failed. The gutters drift
  sideways and headlines cross them, so the page was read in full-width bands and lines
  from neighbouring columns were joined. NEWS-01 character error was 71%, and 1.8% on the
  same snippet once fixed.
- Product, layout: page numbers sat in deep margins, footnotes had no clean markers,
  paragraph starts fell inside a line, verse had hanging lines, and headline decks were
  typed as ads. Each of these gave blocks the wrong type, and reflow drops or reorders
  blocks by type.
- Product, tables: blank gaps left by erased leaders were treated as gutters, skewed
  typewritten pages scrambled the rows, and math-italic unit glyphs were not normalised.
- Product, structure: headings were measured page-wide on two-page spreads, and one tall
  letter inflated a line's size.
- Product, redaction: the finder read scans at one size, page-wide, while the proof read
  the images at their own size. The proof failed closed correctly; the finder was the weak
  part.
- Harness: there were five real defects. BOOK-05 drew its probe words from pages with no
  image text. RES-03 normalised only one side. Table row matching was greedy. MAN-01's page
  subset left out pages that its items continue onto. BOOK-03's sentence check did not
  fold quotes and dashes. Two BOOK-01 transcriptions also skipped a printed line. Fable's
  review found three more: MAN-05 and RES-06 scored 5 on output that was identical to the
  input, BOOK-02's 5 missed a leftover soft hyphen, and the LOW-N flag mixed items with
  files.

- Why it was needed: 19 of 36 goals failed, and several of the passing scores did not
  measure the feature at all.
- Why it could not have been right the first time: every cause sat in a layer below the
  one being tuned, and none of them shows up on generated fixtures or on a single
  hand-cropped column. They only appear when the exact harness input is run end to end and
  the words handed to the next stage are dumped. In Phase 1 the builders tuned by eye on
  pages they chose, before ground truth existed. The harness was written from the same
  clean-input assumptions, so it carried matching blind spots, and a pass-through output
  could score 5.
- What makes the next attempt a large step better:
  - Before any tuning, run the whole harness path for the goal and dump what each stage
    receives: words, blocks, lines.
  - Show one ground-truth item end to end (image, output, ground truth, alignment) before
    calling a gap an engine limit or a harness bug.
  - Every scored record now carries did_work, so a pass-through can no longer score.
  - Tests that check deskew and compression now feed degraded inputs.
  - Several groups (NEWS-04, NEWS-05, RES-03, MAN-06, the rest of NEWS-02) now have
    measured evidence that the bundled Tesseract model is their ceiling. That makes the OCR
    engine a decision for Donaven, not more tuning.

Orchestrator fix during the merge: the harness's degraded scans stamped the current time
into the PDF, so the same input could give different bytes. This was the "flaky"
determinism test. The dates are now fixed.

Result (official run round2-full): 281/430, up from 247. That is +34 net, after the
stricter harness took back about 14 points (MAN-05 5→1, RES-06 5→4, BOOK-02 5→4).
21 goals pass and 15 fail. The damaged corpus is still 30/30 clean, and no goal scores 4
or 5 without doing real work.

One regression: RES-05 metadata fell from 4 to 2. Title, report number and date
extraction got worse (title 1.00→0.54, report number 0.50→0.00, date 1.00→0.50). The cause
is not yet identified, and it goes first in round 3.

## Round 3 — four groups (imaging, layout, data, OCR) plus harness review fixes

What changed:
- Data: RES-05 regression traced by bisection to round 2's table work, which made the shared
  getPageWords deskew every scan tilted 0.25° or more. Metadata now asks for 1.0° (new
  `deskewMinAngle` option). MISC-03 and MAN-02 table/index fixes.
- Imaging: cleaner keeps figures as greyscale instead of thresholding them; per-page prep CPU
  on a broadsheet fell from 10.6 s to 3.3 s.
- Layout: footnote and running-header handling for BOOK-03; NEWS-04 ad match restored.
- OCR: a sparse-text sweep for pages the column pass nearly emptied (BOOK-05), a large-glyph
  headline pass that reads display lines at their own scale (NEWS-02), and document-vocabulary
  correction. Each text-layer word now ends with a space, so search finds wide-spaced titles.
- Harness (Fable's review): MAN-01 compared normalised against raw text offsets and broke ties
  arbitrarily (test bug, 1→4); MAN-05 now measures the output's own skew; output stems are
  unique so saved artefacts no longer overwrite each other.

- Why it was needed: round 2 left 15 goals failing, one regression (RES-05) with no known
  cause, and Fable's review named three harness defects.
- Why it could not have been right the first time: the RES-05 regression came from a change to
  a shared function (getPageWords) that was tested only against the goals of the group that
  changed it. The MAN-01 test bug only shows when a ground-truth item is traced end to end
  through the alignment, which nobody had done for that goal.
- What makes the next attempt a large step better:
  - A change to a shared engine function (getPageWords, prep, the OCR pipeline) re-runs every
    goal that calls it before merge, not just the owner's goals.
  - Bisect a regression before guessing: it took one agent under an hour once it bisected.
  - The OCR group measured that the remaining misses on MAN-03, MISC-04, RES-04 and NEWS-02
    are letter-level reading errors. The next big step there is the reader itself (the trial
    Donaven approved on 2026-12-17), not more heuristics.

Result (official run round3-full): 318/430 (74%), up from 281 (+37). Damaged corpus still
clean, did_work true for all 36 goals, no pass-through scores. Up: BOOK-05 2→5, RES-05 2→5,
RES-06 4→5, MAN-01 1→4, BOOK-03 2→3, MAN-02 3→4, MISC-03 3→4, RES-04 3→4, NEWS-02 1→2,
MISC-04 1→2, MAN-05 1→2. One regression: BOOK-06 bookmarks 3→2 (F1 0.667→0.545, n=6,
indicative only); cause not yet identified, it goes first in round 4. NEWS-01 CER rose
0.0705→0.0885 (score unchanged at 3): the cost of the headline pass trusting the column
reading only above 90% confidence.

## Round 4 — books, imaging/forms, tables/data, reader trial, and five harness reviews

What changed:
- Books: BOOK-06 regression bisected to the one-pixel render change (`ceilPx`), which tipped a
  borderline cover read; bookmarks now read scans with the full OCR pipeline. Layout fixes found by
  reading output beside page images: small-type "rules" no longer split lines, baselines must agree
  before row joins, a speck after a line-end hyphen no longer blocks de-hyphenation, confidence-0
  apostrophe words are kept, side-by-side footnotes. Precision filters for bookmarks (running heads,
  imprint/notice boilerplate in one documented list, captions, contents rows, fragments).
- Imaging/forms: cleaner skew estimate on dark covers (MAN-05 residual 1.49° → 0.01°); comb fields keep
  long answers (FORM-06); redaction re-reads low-resolution pages at 300/200/150 dpi (MAN-06); staged
  headline reads and larger column chunks (17–35% fewer reader calls, NEWS-01 CER 0.088 → 0.070);
  batch lanes respect the cgroup memory cap.
- Tables/data: ditto marks kept (MISC-02), digits after "Number" (MISC-01), page-number re-reads
  (MISC-03), spanning group header labels and cent-sign repair in table headers (RES-01).
- Reader trial (branch wp/ocr-trial, not merged): PaddleOCR via onnxruntime-web reads better on every
  reading-limited goal but lifts only MISC-04 and BOOK-06 a band (MAN-06 too, already fixed otherwise),
  at 2–6x the CPU and about 30 MB compressed. Decision with Donaven. RES-03 needs no maths model.
- Harness (independent reviewers, Fable's rulings): one-to-one entry matching (MISC-01), joined
  multi-row headers plus a cap when a spanning group label is missing (RES-01, NEWS-05), stem-prefix
  rule for index sub-entries (MISC-03), registration keeps sub-0.15° rotations (MAN-05; the reference
  pages are themselves tilted, confirmed by three methods), pass-through and ≥2° residual skew capped
  at 2 (MAN-05, RES-06). BOOK-06 answer key enlarged from 6 to 29 items with two books the builders
  never saw; that is now the only BOOK-06 score. MAN-01 re-derived by hand (34/36 agree with the
  harness; the two differences are a real misread, in the conservative direction).
- Held-out check of the new bookmark rules on 19 other files: two rules were wrong there and ship off.

- Why it was needed: round 3 left 15 goals under 4 and 13 at 4; the owner's target is 95%.
- Why it could not have been right the first time: three of this round's biggest lessons only show
  with data the builder does not tune on. BOOK-06 scored 5 on its 6 tuning items and 3 on the
  enlarged key; two of three new bookmark rules were wrong on held-out files. A one-pixel render
  change in shared code broke a goal two groups away. And two harness defects (sub-0.15° rotation
  dropped, duplicate headings) only appeared when an independent reviewer checked a builder's claim
  against page images.
- What makes the next attempt a large step better:
  - Every heuristic that is fitted on a few files gets a held-out check by a non-builder before it
    ships on by default; the default is off until then.
  - Answer keys get files the builders never open, from the start, for every goal with n < 20.
  - Push gates use exit codes, not grepped output (a pushed red test this round came from that), and
    unit tests carry a 20 s default timeout on this shared machine.
  - Speed work starts from a per-stage profile: 87% of NEWS-06 CPU is the reader itself.

Result (official run round4-full, commit 01a4d69, load 3.2 at start and 4.7 at end, none of my
agents running; other jobs: a local LLM server, a game build, the Unreal multi-user server):
345/430 (80.2%), up from 318 (+27). Damaged corpus 30/30 clean; did_work true on all 36; no
pass-through scores. Up: BOOK-01, BOOK-02, MAN-01, FORM-06, RES-01, MISC-01 4→5; MAN-06 3→5;
MAN-05 2→4; BOOK-06 2→3 (now on n=29). No score went down. NEWS-06 capped speed 6.95 s/page
(round 3: 6.81). MISC-01 and MISC-03 run about twice as slow from the number re-reads.

## Round 5

What changed (all merged into claude/project-thread-9qje7m; independent checks by non-builders):
- Product: equations in Word keep scripts and fractions (RES-03 0.40 → 0.46; a bracket-superscript
  spacing rule ships off, Fable's ruling: 1 of the 24 correct tokens depended on it); four imprint
  boilerplate entries (BOOK-06 0.638 → 0.667); slide pages read in order, keyed on page structure
  only (RES-02 0.807 → 0.924 in auto mode); white entry boxes on tinted forms, date slots, nested
  boxes, fields on drawn entry lines, and write-on lines ("Name ____" pages went from 0 fields to
  all of them). Built and OFF until a held-out check: newspaper column finder, list-to-records
  reader (NEWS-05), body-versus-heading model (BOOK-06).
- Harness (Fable's rulings): FORM-01 widened from 3 to all 20 IRS forms, truth taken mechanically
  from each form's own widgets; NEWS-05 key re-read from the page (4 cells to printed text, 3
  unprinted header rows unscored, 2 damaged cells accept printed and intended readings) plus a real
  parquet check; unique output names with a test; and a hint audit: the harness passed --kind and
  --force from the corpus folder, the app offers neither, so auto detection is now official for
  the 8 goals concerned and the hinted score is reported beside it.

- Why it was needed: round 4 stopped at 345/430 with 9 goals under 4; the target is 409.
- Why it could not have been right the first time: the scoring itself was flattering us in three
  places that only an independent look found: a 3-form FORM-01 set (0.886) against 0.687 on all
  20 forms; corpus-folder hints the app never gives a user (RES-02's first fix only fired because
  of one, RES-06 needs one); and output files overwriting each other. Every one of those was found
  by a non-builder reading code or page images, not by a builder's score.
- What makes the next attempt a large step better:
  - Score as the user gets it: no corpus-derived hints, and a test fails if one is added.
  - Answer keys come mechanically from the source where they can (FORM-01) and widen to the whole
    corpus category, not a hand-picked few files.
  - Product bugs that matter to a real user (underline-only forms) outrank rubric points.
  - Round 6 starts from the kind-detection confusion table: papers are never detected, 12 of 16
    manuals and all index files are called "book".

Result (official run round5-full, commit 9391a89, load 7.9 at start and 2.7 at end, none of my
agents running; other jobs: the Unreal multi-user server, ChatGPT): 343/430 (79.8%), down 2 from
345, on stricter scoring. Damaged corpus 30/30 clean; did_work true on all 36.
Up: BOOK-03 3→4 (0.946), RES-02 4→5 (0.924 auto; 0.938 hinted). Down: FORM-01 4→3 (0.687 over
2375 fields in 20 forms; 0.890 on the old 3), RES-06 5→3 (auto mode: without --force the clean
step leaves the scan alone; 5 with the hint). Unchanged elsewhere.
BOOK-06 on the two held-out books, reported separately as ruled: gospelwoeslents P 0.467 R 0.778;
nationalelectric P 0.647 R 0.786 (together P 0.563 R 0.783); tuning books P 0.800 R 0.667.
NEWS-05 alternative reading (mean of rows and parquet halves) 0.50, band 2; official stays 1.
MAN-06 leak-free 1.0 on the final output. NEWS-06 capped speed 6.86 s/page (round 4: 6.95).

### Round 6 incident: the app did not load in a browser for a whole round

From merge ec85444 (round 5 bookmarks) to 20c73c6 (round 6 app work), about three hours of
pushes, the app crashed on load. src/engine/outline/headings.ts and body.ts read
`process.env.PDFMANAGER_BODY_*` when the module loaded, and a browser has no `process`.

Why nothing caught it:
- My push gate was typecheck, unit tests (Node) and the harness (CLI, Node). None of them loads
  the app in a browser, and Node has `process`, so every one of them passed.
- CI did run the Playwright suite on PR 5, and it did not pass. All 13 runs from ec85444 onward
  ended "cancelled", not "failed". With the app dead, every browser test waited until its timeout.
  The job's 10-minute limit then ran out inside the "Browser smoke tests" step. GitHub shows a job
  timeout as cancelled (grey), not as a failure (red). I never read the PR's CI and treated the
  local gate as enough. CI was not exercising the real built app either: Playwright ran against
  `npm run dev`, and the production build only ran after it.
- Fixed in 20c73c6. CI on that commit: every step green, including the browser tests.
  45/45 browser tests also pass locally against the production build served by `vite preview`.

What makes this impossible next time:
- Every change under src/ passes the browser tests before it is reported or merged (FIXROUND).
  The push gate checks the PR's CI conclusion, and treats cancelled as a failure.
- The engine stays free of Node and DOM globals. Switches come in as options from the CLI. A test
  that imports every engine module in a browser context fails if one reaches for `process`
  (in progress, wp/r6-ui).
- Proposed CI change (sent to Fable as a patch, since workflow edits are pushed from there):
  build first, then run Playwright against the built app; step time limits so a hang shows as a
  failure; job limit 25 minutes.

### Round 6: text survival, and a red eval test I pushed past

Text survival (review 6c, merged 434a3e6; clean fix merged b0f8761):
- Did earlier rounds' `clean` lose text? Yes, every round. 01a4d69 (round 4), 9391a89 (round 5) and
  c709ae5 behave the same: plain `clean` drops the hidden text of every page it rewrites (Portsmouth
  1895-05-15 lost 46.6% of its words, 1895-06-12 lost 50.1%, a skewed generated scan 100%), and
  `clean --force` drops all of it. Earlier RES-06 and MAN-05 scores did not see this, because no goal
  measured the text layer.
- With the cap on and the old clean, MAN-05 4→2, RES-06 3→2, NEWS-06 4→2 (-10 points).
- With wp/r6-clean merged (27fd7b5): RES-06 5 (0.974), MAN-05 4 (0.923), text lost 0.0% on both
  (eval/results/r6d-*). NEWS-06 is waiting on a ruling: the pipeline replaces an archive text layer
  with its own reading, so its "loss" is disagreement between two readings, not an emptied layer.
- Why needed: no goal looked at the text layer, so a tool could wipe it and still score 5.
  Why not right first time: the rubric scores each tool's own output; text kept from the input is
  nobody's metric. Next time: every page-rewriting command runs the survival check automatically
  in Ctx.cli, so a new rewriting tool is covered without anyone remembering to add it.

The red eval test (my gate slip):
- `test_ui_claims_match_the_react_source` went red at the r6-ui merge (20c73c6) and stayed red
  through c709ae5, which I pushed. The app had gained the kind picker and the tidy "force" checkbox,
  and the test rightly said the HINTS record was out of date. Fixed in 80fd572: the record now quotes
  the real controls, and auto stays the official mode (Fable's round 6 ruling), so no score moved.
- Why it slipped: during the r6 merges I ran pytest on the files I had touched instead of the whole
  eval suite after each merge. Next time: the push gate is one script with `set -e` that runs
  typecheck, unit, the whole `pytest -q eval`, build and browser tests, and nothing is pushed unless
  it exits 0.

## Round 6 official result: 349 / 430 (81.2%), up from 343

Run round6-full at fb18ff6, 18:32–19:17, load 4.55 → 2.91. Disk was full, so the run's working
files, cache and outputs were on tmpfs (/dev/shm), removed afterwards. Not a fully quiet machine:
Donaven's llama-server (16 GB) and UnrealMultiUser were running. Robustness 30/30, did_work 36/36.

- Up: RES-06 3→5 (0.974, auto mode; clean keeps text, file no longer grows), NEWS-06 4→5
  (completion 1.0, 1.16 s/page; OCR ran on 0 of 24 pages, the text is the archive's own layer;
  the same files with the layer stripped: 6.91 s/page, completed 1.0, 24 pages OCR'd).
- Text-survival cap: no goal capped; MAN-05 4, FORM-0x 5, MAN-04 4 with 0% text lost.
- Unchanged and still under 4: NEWS-01 3 (CER 0.070), NEWS-02 2 (0.35), NEWS-04 1 (block F1
  0.07), NEWS-05 1 (row recovery 0.0), MAN-03 2 (0.62), FORM-01 3 (0.687), RES-03 2 (0.46),
  MISC-04 2 (0.55), BOOK-06 3 (0.667).
- Newspapers are the weakest category at 41/75 (54.7%); the other five are 78.7–92.0%.
- Round 6 also shipped app work the score does not measure: the app loads in a browser again,
  kind picker with reasons, shared data builders, Pipeline tool with resume, and the keep-text
  default with "read again".

Why needed: round 5 ended below round 4 and the app had been broken in a browser.
Why not right first time: no check looked at the built app or at the text layer.
Next attempt a large step better: the gate (gate.sh) and the text-survival cap now catch both;
round 7 should go where the points are: newspapers (NEWS-04, NEWS-05, NEWS-02: 13 points
available), MAN-03, RES-03, MISC-04, and FORM-01 field detection on surveys and prompts.
To reach 95% (409) needs 60 more points, so round 7 has to lift the newspaper goals, not polish.

## Round 7: NEWS-04 newspaper blocks, stopped (2026-12-18)

- The NEWS-04 key grew from one page to seven (six added pages, 311 blocks, second-read: 214 agreed, 96 fixed, 1 added).
  Official metric since 2026-12-18: macro F1 over labels with at least 5 key boxes (ruling made before any new-page score was seen).
- The builder's first image segmenter scored 0.623 on page 1, the only page then in the key, which it had tuned on. That number does not count.
- After a rework (all pixel constants relative to letter height or page width), on the 7-page aggregate, seen only as an aggregate:
  word path 0.069, image path 0.170 (all-label 0.126, weighted 0.203). Page 1 alone: 0.646. All are band 1; band 2 starts at 0.30.
- Ruling (Fable): the stop rule applies. The image path ships as the default (`--blocks image`) for the layout manifest only, because it
  beats the word path on unseen pages and changes no score; reflow (NEWS-03) keeps the word path. No more NEWS-04 work this round.
- What was learned: a one-page key cannot tell fitting from progress; the 0.64 on page 1 against 0.17 on unseen pages is the size
  of the fit. Known failures on unseen pages: false column walls, large ad boxes swallowing text columns, hollow or letter-spaced
  mastheads not joined. Next time: grow the key to several pages BEFORE building, and tune on generated layouts.
- Harness fix in the same round: two key entries from one file (page 1 and page 3) collided on one output name; the tag now includes the pages.
