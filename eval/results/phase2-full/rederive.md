# Re-derivation of BOOK-02 (5) and MISC-05 (5) by hand (review round 2, item 3)

Written by the harness owner (not a builder of either feature). Fresh runs: `eval/run.py --goal BOOK-02 --run-id hr2-BOOK-02` and
`--goal MISC-05 --run-id hr2-MISC-05` (not committed). Pages rendered at 300 DPI with pypdfium2 into
`~/Desktop/pdfmanager-data/_gt_renders/rederive/` and looked at one by one. Words are marked `[ground truth -> output]`;
`[x -> ]` means the output lacks the word, `[ -> x]` means the output has an extra word.

## BOOK-02: three passages

Fresh run reproduces the recorded number exactly: clean_word_rate 0.976973 over 3,561 words (3,479 reproduced).
Hand check of the arithmetic: George 1,653/1,714 = 0.964, Headgear 1,826/1,847 = 0.989, pooled 3,479/3,561 = 0.977.

Reading the pages shows the transcriptions are right where they differ from the output: every difference below is a defect of the
output (it is the file's own scan text layer passed through `reflow`), not a ground-truth error.

### Sample 1: henrygeorge, PDF page 9 (the worst passage, 556/593 = 0.938)
Page image: two-page spread, an indented block quotation sits inside the paragraph. The output interleaves the quotation's lines with
the paragraph lines in the first ~120 words, loses a hyphen join and some letters:

- GT : ...but the most cordial feeling toward Mr. George." Professor Seligman, while indulging a dignified resentment at...
- OUT: ...but the [most -> Mr. George." a dignimost] cordial feeling toward [Mr. George -> indulging] Professor [Seligman -> Selig] while [indulging a dignified -> fied] resentment at...
- GT : ...an unconscious subservience to the powers that be. All history disproves this. . . No one is more desirous of attaining social peace, no one has today a deeper sympathy...
- OUT: ...an [unconscious -> unthe conscious proves this] subservience to [the -> ] powers that be. All history [disproves this no -> dis-No] one is more desirous of attaining social peace, [ -> deepen] no one has today a [deeper -> ] sympathy...
- GT : ...in 1850, Mr. Spencer... Mr. George vigorously assailed... as associated with Communism... In "The Perplexed Philosopher," Mr. George went out of his way, to make analytical disposal of Mr. Spencer's pet synthetic labors of a lifetime, his evolution and his materialism. The following isolated passages...
- OUT: ...In [1850 -> 1860]... Mr. [George -> eorge] vigorously... both as [associated -> iated] with [Communism -> C] The latter... [out of his way as -> ] it were, to make analytical [disposal -> out] of [Mr. Spencer's pet synthetic -> his lo ph sp] labors of a lifetime [his evolution -> following materialism the 9 s pet sy p isolated] and his materialism [ -> ] show the...

Verdict: 37 words wrong from three kinds of defect: reading-order interleave of the indented quotation (about 25 words), dropped/garbled letters
(`eorge`, `iated`), and the printed `1850` read as `1860`. The soft hyphen `dis-/proves` is left as `dis-No` in the output.
The scorer did not count that one as an unjoined soft hyphen (it only looked for `dis-` followed directly by `proves`): a harness blind spot, fixed in this round.

### Sample 2: headgear, PDF page 32 (146 words, 141 reproduced = 0.966)
Page image: one centred paragraph and a verse. Output = GT except:
- ...this head-dress was seldom [worn -> ] except when they [ -> worn] went from home...  (`worn` is displaced by one clause: underline speck over the word moved it in the text layer)
- ...in base imitation. [Richard II., Act II., Scene I. -> Rickard Il., Act Il., Scene 1.]  (italic OCR errors)
- plus the next page's opening words run on at the end of the window (not counted against it).
Verdict: 5 words wrong, none from the cleaning step. The de-hyphenation here is fine (`Anglo-Saxon`, `head-dress` kept as true hyphens).

### Sample 3: headgear, PDF page 49 (148 words, 145 reproduced = 0.980)
Page image: a short list, a rule, then a paragraph with `fall-/ing` split across two lines.
- ...Ethiopians wear gray. [ -> 39] Peruvians wear mouse-color...  (printed page number inside the text)
- ...indicates eternal night. "Black," [says -> ] Rabelais, "is the sign of mourning, because [it is -> says itis] the color...  (`says` moved two lines down)
- `fall-/ing` was joined correctly (`falling`).
Verdict: 3 words wrong, again scan-text-layer order and a page number; the joins are right.

### Does the 5 hold?
Numerically yes: 0.977 is above the 0.97 anchor and my recount matches the harness. But the 5 is weak, and the fresh look found a miss the scorer did not see:
1. The margin is 0.7 points and it rests on the cleaner file: henrygeorge alone is 0.964 (below 0.97), headgear alone 0.989.
2. The soft hyphen in `disproves` is left in the output as `dis-No` and was not counted as unjoined. With the check fixed (a first fragment still ending in "-" while the whole word is absent counts as unjoined), `unjoined_soft` = 1 and the band cap (max 4) applies: **BOOK-02 now scores 4** (metric unchanged, 0.976973).
3. What is measured is mostly the pass-through of the scan's own text layer; a layout defect (interleaved block quote) costs only ~6 points of word rate because the words are still present.
My verdict: 5 did not hold; 4 is the honest score. A per-file floor (score = worse of the two files, 0.964 -> 3) would be stricter still; I did not change the metric definition without the reviewer's say.

## MISC-05: three samples

Fresh run: manifest_accuracy 1.0, 4/4 files, 30 pages. I checked three of the four outputs independently of the harness (pikepdf page counts, pypdfium2 renders at 300 DPI, pixel comparison of every page against the source):

| file | manifest pages_expected | source pages | output pages | pages with text | pixel difference (share of pixels differing by >40 levels), all pages |
|---|---|---|---|---|---|
| sim_dial_1917_63_index | 7 | 7 | 7 | 6 | 0.0 on 7 of 7 pages |
| sim_dial_1918_64_index | 9 | 9 | 9 | 8 | 0.0 on 9 of 9 pages |
| sim_journal-of-religion_1925_5_index | 7 | 7 | 7 | 6 | 0.0 on 7 of 7 pages |

The first page of each output was viewed (title "INDEX TO VOLUME LXIII", two-column list, hand notes at top left): complete, upright, readable, not truncated.
The files are valid, the manifest counts are right, no page is lost.

Does the 5 hold? Yes for what the test measures (100% complete, exact page counts, valid PDFs). But "normalize" changed the files only slightly
(output bytes 0.3% smaller than the source, pages pixel-identical, one page per file without a text layer) so the test says little about normalising quality;
it is a completeness test. Report it as 5 on completeness, indicative only (n = 4 files, 30 pages).
