# NOTES-CHK-forms7b: held-out check of typed fields and raster rules (wp/r7-forms2 head 44cc44b vs base 3858ebd)

Independent checker, not the builder. Nothing under src/, cli/, eval/ edited. All numbers "measured (own check)".

## Method
* Held-out halves only: `/dev/shm/form-fixtures-v3/heldout` (20 forms x text, text-underscores, text-bracketboxes, text-rasterlines) and
  `/dev/shm/form-fixtures-v2/heldout` (20 forms x text, scan, degraded, text-fillrules, text-imgrules). 180 files, 3 configs, all runs exit 0.
* CLI `make-fillable`, widgets read back with `harness.formutil.field_boxes`, `harness.metrics.match_boxes` imported (IoU 0.5 and 0.4, all types together, per page).
* (a) base 3858ebd (temp worktree under /dev/shm, removed), (b) head 44cc44b defaults, (c) head `--plain-forms off`. The typed rules have no switch of their
  own: they sit inside plainForms, so (c) turns them off together with every other plain-form rule (not a clean typed-only off).

## v3 held-out, IoU 0.5: F1 (precision/recall) tp/fp/fn

### fixtures v3 heldout, IoU>=0.5: F1 (P/R); counts tp/fp/fn
| variant | (a) base 3858ebd | (b) head 44cc44b | (c) head --plain-forms off |
|---|---|---|---|
| text | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 | 0.829 (0.77/0.89) 539/157/66 |
| text-bracketboxes | 0.586 (0.93/0.43) 258/18/347 | 0.977 (0.97/0.98) 595/18/10 | 0.404 (0.54/0.32) 194/162/411 |
| text-rasterlines | 0.983 (0.99/0.98) 594/9/11 | 0.986 (0.98/0.99) 600/12/5 | 0.837 (0.79/0.89) 540/146/65 |
| text-underscores | 0.917 (0.89/0.95) 572/71/33 | 0.980 (0.97/1.00) 602/21/3 | 0.824 (0.76/0.90) 543/170/62 |
| **ALL** | 0.890 (0.95/0.84) 2027/110/393 | 0.983 (0.97/0.99) 2400/63/20 | 0.746 (0.74/0.75) 1816/635/604 |

recall by draw class (tp/total):
| variant/draw | (a) | (b) | (c) |
|---|---|---|---|
| text / frame | 5/5 | 5/5 | 0/5 |
| text / plain | 479/479 | 479/479 | 460/479 |
| text / vector-line | 119/121 | 119/121 | 79/121 |
| text-bracketboxes / frame | 5/5 | 5/5 | 0/5 |
| text-bracketboxes / plain | 134/134 | 134/134 | 115/134 |
| text-bracketboxes / token | 0/345 | 337/345 | 0/345 |
| text-bracketboxes / vector-line | 119/121 | 119/121 | 79/121 |
| text-rasterlines / frame | 5/5 | 5/5 | 0/5 |
| text-rasterlines / plain | 479/479 | 479/479 | 460/479 |
| text-rasterlines / raster-lines | 0/10 | 6/10 | 2/10 |
| text-rasterlines / vector-line | 110/111 | 110/111 | 78/111 |
| text-underscores / frame | 5/5 | 5/5 | 0/5 |
| text-underscores / plain | 479/479 | 479/479 | 461/479 |
| text-underscores / underscore | 70/103 | 100/103 | 70/103 |
| text-underscores / vector-line | 18/18 | 18/18 | 12/18 |

### fixtures v3 heldout, IoU>=0.4: F1 (P/R); counts tp/fp/fn
| variant | (a) base 3858ebd | (b) head 44cc44b | (c) head --plain-forms off |
|---|---|---|---|
| text | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 | 0.829 (0.77/0.89) 539/157/66 |
| text-bracketboxes | 0.588 (0.94/0.43) 259/17/346 | 0.979 (0.97/0.99) 596/17/9 | 0.404 (0.54/0.32) 194/162/411 |
| text-rasterlines | 0.983 (0.99/0.98) 594/9/11 | 0.988 (0.98/0.99) 601/11/4 | 0.840 (0.79/0.90) 542/144/63 |
| text-underscores | 0.933 (0.91/0.96) 582/61/23 | 0.980 (0.97/1.00) 602/21/3 | 0.842 (0.78/0.92) 555/158/50 |
| **ALL** | 0.895 (0.95/0.84) 2039/98/381 | 0.984 (0.98/0.99) 2403/60/17 | 0.751 (0.75/0.76) 1830/621/590 |

### fixtures v2 heldout, IoU>=0.5: F1 (P/R); counts tp/fp/fn
| variant | (a) base 3858ebd | (b) head 44cc44b | (c) head --plain-forms off |
|---|---|---|---|
| degraded | 0.959 (0.97/0.95) 576/20/29 | 0.959 (0.97/0.95) 576/20/29 | 0.846 (0.82/0.88) 530/118/75 |
| scan | 0.965 (0.94/0.99) 599/37/6 | 0.965 (0.94/0.99) 599/37/6 | 0.824 (0.78/0.88) 532/154/73 |
| text | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 | 0.829 (0.77/0.89) 539/157/66 |
| text-fillrules | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 | 0.828 (0.77/0.89) 540/160/65 |
| text-imgrules | 0.917 (0.98/0.86) 520/9/85 | 0.989 (0.98/1.00) 603/12/2 | 0.828 (0.77/0.89) 540/160/65 |
| **ALL** | 0.964 (0.97/0.96) 2901/90/124 | 0.978 (0.97/0.99) 2984/93/41 | 0.831 (0.78/0.89) 2681/749/344 |

### fixtures v2 heldout, IoU>=0.4: F1 (P/R); counts tp/fp/fn
| variant | (a) base 3858ebd | (b) head 44cc44b | (c) head --plain-forms off |
|---|---|---|---|
| degraded | 0.964 (0.97/0.96) 579/17/26 | 0.964 (0.97/0.96) 579/17/26 | 0.868 (0.84/0.90) 544/104/61 |
| scan | 0.973 (0.95/1.00) 604/32/1 | 0.973 (0.95/1.00) 604/32/1 | 0.824 (0.78/0.88) 532/154/73 |
| text | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 | 0.829 (0.77/0.89) 539/157/66 |
| text-fillrules | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 | 0.828 (0.77/0.89) 540/160/65 |
| text-imgrules | 0.919 (0.98/0.86) 521/8/84 | 0.990 (0.98/1.00) 604/11/1 | 0.828 (0.77/0.89) 540/160/65 |
| **ALL** | 0.968 (0.97/0.96) 2912/79/113 | 0.982 (0.97/0.99) 2995/82/30 | 0.835 (0.79/0.89) 2695/735/330 |

(Per-draw rows give recall only: false positives carry no draw class. Base misses every typed bracket checkbox (0/345) and every raster rule (0/10).)

## (a) False positives on ordinary prose
10 corpus PDFs, 68 pages sampled (text layer for FM16-100, FM17-71 and 5 NASA reports, pages 3-12; OCR for 3 scanned books, 4 pages each). CLI default, fields per file:

| file | pages | base | head |
|---|---|---|---|
| FM16-100 | 5-12 | 1 (1 checkbox) | 1 (1 checkbox) |
| FM17-71 | 5-12 | 0 | 0 |
| nasa 19730022970 | 5-12 | 20 text | 20 text |
| nasa 20250000680 | 3-10 | 25 text | 28 text |
| nasa 20250006213 | 3-10 | 21 text | 16 text |
| nasa 19940012018 | 3-10 | 12 text + 2 checkbox | 12 text + 2 checkbox |
| nasa 20190029042 | 3-10 | 12 text + 21 checkbox | 12 text + 21 checkbox |
| 3 scanned books (OCR) | 4 pages each | 0, 0, 0 | 0, 0, 0 |

Totals: base 91 text + 24 checkbox = 115 over 68 pages (1.7 per page); head 89 text + 24 checkbox = 113 (1.7 per page). Checkboxes are identical at base and head.
All of this noise is pre-existing and is not from typed rules: the head's field sources on these pages are `underline`, `cell`, `blank` and `tick`; the `blank` ones are
table-of-contents dot-leader lines (nasa 20250006213 and 20250000680, which just moved a few points between base and head), the `tick` ones are the figure/table frames of nasa
19940012018 and 20190029042 (same at base). The sampled real prose has no underscore runs and almost no bracketed text, so this is a weak test of the typed rules.
Synthetic stress page (written by hand, one Letter page of prose, 48 lines): citations `[12]` `[3, 4]`, `[sic]`, `[Table 2]`, `[ref. needed]`, `x[ ]`, `f( )`, `a[i]`, `(1)`, `(2a)`, `(a)`,
`snake_case_name`, `file__init__.py`, a long path with underscores, `[*]`, `----`, `====`, `....`: 0 fields at base and 0 at head.
Verdict on (a): no typed-rule false positives seen on prose. Not covered: a real prose page with a `____` blank or a `[ ]` list item (those would be correct fields).

## (b) FORM-01 and FORM-02 at head (official harness, `--no-robust`)
* FORM-01 F1 0.6893 (precision 0.686, recall 0.692), was 0.6897 at r7-forms 9d0d78d. One form moved: f1040sb 0.698 to 0.682. Others identical. Score 3 as before.
* FORM-02: score 5 (Passed), 181 of 181 values filled (was 178 of 178), no text lost.
Run folder deleted.

## Five worst failure classes at the head (pictures `/dev/shm/chk-forms-shots/r2-*`; truth green, found red)
1. **Typed check box inside a ruled table cell comes out as the whole cell.** f24-tables bracketboxes: 8 FN + 8 FP at IoU 0.5 (found box 54 x 21 pt where the token box is 12 x 15). These are all 8 token misses
   (token recall 337/345). Picture `r2-1-bracket-checkbox-column-too-wide.png`.
2. **Typed underscore dates and slash captions.** text-underscores 14 spurious + 6 near-miss FP, underscore recall 100/103: a date typed as `____ / ____ / ____` gets only the last part as a field plus a
   box for each `MM`, `DD`, `YYYY` caption (f13, f29 label-lines: 4 FP each). Picture `r2-2-underscore-date-and-stray-boxes.png`.
3. **Pasted raster rules.** 6 of 10 found; the 4 misses include a two-line answer block under Q14 in three survey-grid forms (f02, f18, f34), and the raster pass adds two thin FP strips in the gaps between zebra rows
   and a section bar. Picture `r2-4-raster-ruled-block-missed.png`.
4. **Ruled-line stack split into three thin fields (f27 sentence-prompts), now a regression in one variant.** Present in every f27 variant at base (3 FP + 2 FN); text-rasterlines went from 0 FP at base
   to 3 FP at head, text-imgrules 11/3/1 to 10/3/2. Only f27 text-rasterlines is worse overall. Pictures `r2-3-sentence-stack-split-head.png`, `r2-3b-sentence-stack-base.png`.
5. **Carried over from r7, unchanged by this branch:** printed item cells read as fields on clean scan tables (v2 scan: 24 FP in f08, f24, f40; picture `r2-5-scan-table-printed-cells.png`) and pale-filled entry boxes dropped on tilted
   scans (degraded: 16 text FN, picture `r2-6-degraded-pale-fill-missed.png`; the `shade < 238` cut flagged in NOTES-CHK-forms7).

## Verdict: typed rules safe ON by default? Yes.
* Gains: bracket checkboxes recall 0/345 to 337/345, underscore fields 70/103 to 100/103, image strips used as rules (imgrules) F1 0.917 to 0.989 (recall 0.86 to 1.00); whole v3 half F1 0.890 to 0.983, v2 half 0.964 to 0.978 (IoU 0.5).
* No loss on ordinary text: text, fillrules, scan and degraded are tp/fp/fn identical at base and head. Only f27 text-rasterlines (+3 FP) and f1040sb in FORM-01 (-0.016) got worse.
* Prose: no fields created by typed rules (synthetic stress 0; corpus pages unchanged in kind).
* Caveats: the fixtures are same-generator; no real typed form was available (the corpus has none, see NOTES-CHK-forms7); the typed rules cannot be switched off alone, only with all plainForms. Suggest the builder add a separate
  switch before this ships to users, and look at class 1 (token box inside a table cell) and class 2 (slash-caption date) first.
