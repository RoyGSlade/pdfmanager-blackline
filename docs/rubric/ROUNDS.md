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
