# NOTES-CHK-forms7d: held-out check on the per-line truth sets (wp/r7-forms4 head 1d0bf83 vs base a45b403)

Independent checker, not the builder. Nothing under src/, cli/, eval/ edited. All numbers "measured (own check)".

## Method
* Held-out halves of the PER-LINE truth sets `/dev/shm/form-fixtures-v2-pl` to `v6-pl` (440 files x 2 configs = 880 runs, all exit 0), CLI defaults (per-line stacks are now the default), widgets read back with `formutil.field_boxes`,
  `harness.metrics.match_boxes` imported, IoU 0.5 and 0.4, all types together, per page. `--fields` JSON saved for every run.
* Base a45b403 = merged review round 3 (so it already has typed tokens and one-tall-field stacks); the per-line truth therefore penalises base for its stack convention as well as for what it misses.

## Held-out results (F1 (precision/recall) tp/fp/fn)

### v6-pl heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-answerstack | 0.616 (0.76/0.52) 261/82/243 | 0.999 (1.00/1.00) 503/0/1 |
| text-tableblanks | 0.792 (0.74/0.86) 480/172/80 | 1.000 (1.00/1.00) 560/0/0 |
| **ALL** | 0.808 (0.83/0.79) 1337/273/362 | 0.999 (1.00/1.00) 1697/0/2 |

recall by draw (tp/total), a vs b:
| text / frame | 5/5 | 5/5 |
| text / vector-line | 112/151 | 150/151 |
| text-answerstack / drawn-box | 20/20 | 20/20 |
| text-answerstack / drawn-check | 0/30 | 30/30 |
| text-answerstack / typed-token | 30/30 | 30/30 |
| text-answerstack / typed-underscore | 46/143 | 143/143 |
| text-answerstack / vector-line | 165/281 | 280/281 |
| text-tableblanks / drawn-box | 20/20 | 20/20 |
| text-tableblanks / drawn-check | 0/80 | 80/80 |
| text-tableblanks / typed-token | 64/64 | 64/64 |
| text-tableblanks / typed-underscore | 263/263 | 263/263 |
| text-tableblanks / vector-line | 133/133 | 133/133 |

### v6-pl heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-answerstack | 0.687 (0.85/0.58) 291/52/213 | 0.999 (1.00/1.00) 503/0/1 |
| text-tableblanks | 0.924 (0.86/1.00) 560/92/0 | 1.000 (1.00/1.00) 560/0/0 |
| **ALL** | 0.878 (0.90/0.85) 1452/158/247 | 0.999 (1.00/1.00) 1697/0/2 |

### v5-pl heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets-mono | 0.957 (0.98/0.94) 596/14/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets-sans | 0.957 (0.98/0.94) 596/14/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets-serif | 0.957 (0.98/0.94) 596/14/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-underscores-mono | 0.954 (0.97/0.94) 596/18/39 | 0.998 (1.00/1.00) 632/0/3 |
| text-inline-underscores-sans | 0.955 (0.97/0.94) 597/18/38 | 0.998 (1.00/1.00) 633/0/2 |
| text-inline-underscores-serif | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| **ALL** | 0.956 (0.97/0.94) 4173/116/272 | 0.999 (1.00/1.00) 4435/0/10 |

recall by draw (tp/total), a vs b:
| text / frame | 5/5 | 5/5 |
| text / vector-line | 112/151 | 150/151 |
| text-inline-brackets-mono / frame | 5/5 | 5/5 |
| text-inline-brackets-mono / inline-token | 345/345 | 345/345 |
| text-inline-brackets-mono / vector-line | 112/151 | 150/151 |
| text-inline-brackets-sans / frame | 5/5 | 5/5 |
| text-inline-brackets-sans / inline-token | 345/345 | 345/345 |
| text-inline-brackets-sans / vector-line | 112/151 | 150/151 |
| text-inline-brackets-serif / frame | 5/5 | 5/5 |
| text-inline-brackets-serif / inline-token | 345/345 | 345/345 |
| text-inline-brackets-serif / vector-line | 112/151 | 150/151 |
| text-inline-underscores-mono / frame | 5/5 | 5/5 |
| text-inline-underscores-mono / inline-underscore | 95/126 | 123/126 |
| text-inline-underscores-mono / vector-line | 17/25 | 25/25 |
| text-inline-underscores-sans / frame | 5/5 | 5/5 |
| text-inline-underscores-sans / inline-underscore | 96/126 | 124/126 |
| text-inline-underscores-sans / vector-line | 17/25 | 25/25 |
| text-inline-underscores-serif / frame | 5/5 | 5/5 |
| text-inline-underscores-serif / inline-underscore | 95/126 | 125/126 |
| text-inline-underscores-serif / vector-line | 17/25 | 25/25 |

### v5-pl heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets-mono | 0.965 (0.99/0.95) 601/9/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets-sans | 0.965 (0.99/0.95) 601/9/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets-serif | 0.965 (0.99/0.95) 601/9/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-underscores-mono | 0.954 (0.97/0.94) 596/18/39 | 0.998 (1.00/1.00) 632/0/3 |
| text-inline-underscores-sans | 0.955 (0.97/0.94) 597/18/38 | 0.998 (1.00/1.00) 633/0/2 |
| text-inline-underscores-serif | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| **ALL** | 0.960 (0.98/0.94) 4193/96/252 | 0.999 (1.00/1.00) 4435/0/10 |

### v4-pl heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets | 0.953 (0.97/0.93) 593/17/42 | 0.994 (1.00/0.99) 631/3/4 |
| text-inline-underscores | 0.950 (0.97/0.93) 593/20/42 | 0.998 (1.00/1.00) 633/0/2 |
| **ALL** | 0.952 (0.97/0.94) 1782/56/123 | 0.997 (1.00/1.00) 1898/3/7 |

recall by draw (tp/total), a vs b:
| text / frame | 5/5 | 5/5 |
| text / vector-line | 112/151 | 150/151 |
| text-inline-brackets / frame | 5/5 | 5/5 |
| text-inline-brackets / inline-token | 342/345 | 342/345 |
| text-inline-brackets / vector-line | 112/151 | 150/151 |
| text-inline-underscores / frame | 5/5 | 5/5 |
| text-inline-underscores / inline-underscore | 92/126 | 124/126 |
| text-inline-underscores / vector-line | 17/25 | 25/25 |

### v4-pl heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-brackets | 0.965 (0.99/0.95) 601/9/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-inline-underscores | 0.950 (0.97/0.93) 593/20/42 | 0.998 (1.00/1.00) 633/0/2 |
| **ALL** | 0.959 (0.98/0.94) 1795/43/110 | 0.999 (1.00/1.00) 1901/0/4 |

### v3-pl heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-bracketboxes | 0.955 (0.97/0.94) 596/17/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-rasterlines | 0.956 (0.97/0.94) 596/16/39 | 0.994 (1.00/0.99) 628/0/7 |
| text-underscores | 0.950 (0.96/0.94) 597/25/38 | 0.995 (0.99/1.00) 635/6/0 |
| **ALL** | 0.954 (0.97/0.94) 2385/77/155 | 0.997 (1.00/1.00) 2531/6/9 |

recall by draw (tp/total), a vs b:
| text / frame | 5/5 | 5/5 |
| text / vector-line | 112/151 | 150/151 |
| text-bracketboxes / frame | 5/5 | 5/5 |
| text-bracketboxes / token | 345/345 | 345/345 |
| text-bracketboxes / vector-line | 112/151 | 150/151 |
| text-rasterlines / frame | 5/5 | 5/5 |
| text-rasterlines / raster-lines | 2/40 | 34/40 |
| text-rasterlines / vector-line | 110/111 | 110/111 |
| text-underscores / frame | 5/5 | 5/5 |
| text-underscores / underscore | 96/126 | 126/126 |
| text-underscores / vector-line | 17/25 | 25/25 |

### v3-pl heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| text | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-bracketboxes | 0.963 (0.98/0.95) 601/12/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-rasterlines | 0.959 (0.98/0.94) 598/14/37 | 0.994 (1.00/0.99) 628/0/7 |
| text-underscores | 0.958 (0.97/0.95) 602/20/33 | 0.995 (0.99/1.00) 635/6/0 |
| **ALL** | 0.960 (0.98/0.95) 2402/60/138 | 0.997 (1.00/1.00) 2531/6/9 |

### v2-pl heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| degraded | 0.931 (0.96/0.90) 573/23/62 | 0.967 (0.98/0.96) 607/14/28 |
| scan | 0.932 (0.93/0.93) 592/44/43 | 0.974 (0.96/0.99) 630/28/5 |
| text | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-fillrules | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| text-imgrules | 0.954 (0.97/0.94) 596/19/39 | 0.999 (1.00/1.00) 634/0/1 |
| **ALL** | 0.945 (0.96/0.93) 2953/124/222 | 0.988 (0.99/0.99) 3139/42/36 |

### v2-pl heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| degraded | 0.936 (0.97/0.91) 576/20/59 | 0.970 (0.98/0.96) 609/12/26 |
| scan | 0.946 (0.94/0.95) 601/35/34 | 0.981 (0.96/1.00) 634/24/1 |
| text | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-fillrules | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| text-imgrules | 0.962 (0.98/0.95) 601/14/34 | 0.999 (1.00/1.00) 634/0/1 |
| **ALL** | 0.953 (0.97/0.94) 2980/97/195 | 0.990 (0.99/0.99) 3145/36/30 |

## Too-good check
Head F1 is 0.997 to 0.999 on v3 to v6 with 0 false positives on most variants, so I combed it. (1) It is not a copy of the truth: the matched pairs have mean IoU 0.82 at v6 (0.77 at v2) and only 8 percent are at 0.9 or
higher. (2) The base numbers on the same truth are 0.81 to 0.96, so the truth is not trivially satisfied. (3) The gains are in the draw classes the changes target (below). (4) **Caveat that matters: these held-out forms are no longer blind.**
My notes for checks 1 to 3 named the held-out forms and failure classes (f27 stack, f22/f38 pale fill, f09 radio tokens, f13/f29 dates, f02/f18/f34 raster blocks), and this round fixed several of them. Treat v2-pl to v6-pl held-out as "tuned
against our own failure lists". A fresh seed and a new held-out half are needed before calling 0.999 a generalisation number.

## (a) Prose false positives (same 10 corpus PDFs, 68 pages, plus the stress page)
| file | base | head |
|---|---|---|
| FM16-100 | 1 checkbox | 1 checkbox |
| FM17-71, 3 scanned books | 0 | 0 |
| nasa 19730022970 | 20 text + 1 checkbox | 20 text + **1 checkbox** |
| nasa 20250000680 | 33 (5 checkboxes) | 29 (**1 checkbox**) |
| nasa 20250006213 | 21 blank | 21 blank |
| nasa 19940012018, 20190029042 | 14, 33 | 14, 33 |

* `(c_m)`: gone (airfoil 5 checkboxes to 1). The one left is a tall parenthesis pair around a fraction `(u/V)` in equation (7), picture `r4-8-prose-tick-remaining-airfoil-p4.png`.
* **`(32)` is not gone**: the equation number still becomes a checkbox in nasa 19730022970 (picture `r4-8b-prose-tick-remaining-nasa73-p11.png`). So 2 prose checkboxes remain on 68 pages (6 at the last check).
* Stress page (now with `(c_l)`, `(c_d)`, `(c_m)` and `Eq. (32)` in a sentence added): 15 fields at base and 15 at head: 6 checkboxes from the deliberate `[ ]` and `( )` sentences ("Press [ ] to continue", "The note [ ] was removed", "the field ( ) was renamed"),
  9 text fields from underscore-heavy code. The synthetic `(c_m)` and `(32)` lines make no field. `Yes / No` lists, citations, `x[ ]`, `f( )`, `a[i]`: 0.

## (b) FORM-01 and FORM-02 at head (official harness, `--no-robust`)
* FORM-01 F1 **0.6895** (precision 0.688, recall 0.691), a45b403 0.6893. Moved: f1040sa 0.494 to 0.462, f2848 0.545 to 0.529, f1099nec 0.809 to 0.820, f1040sb 0.682 to 0.698, fw2 0.643 to 0.645; the rest identical. Score 3.
* FORM-02: 5, **179** values, all filled. Base a45b403 has 181. Net -2 is -3 and +1, confirmed by running the CLI on the three flattened forms (field lists compared by position):
  * **-3 Schedule B ticks, by design**: f1040sb base had checkboxes on the "(a)", "(b)" and "(c)" in the sentence "if you (a) had over $1,500 ...; (b) had a foreign account; or (c) received a distribution" (12 x 10 pt at y 583 to 594). They are gone. Picture `r4-9-form02-sb-abc-ticks-at-base.png` (boxes shown are base).
  * **+1 on f1040sa**: one 27 pt tall text field at "bought the home, see instructions" (name, identifying number and address, Part Home Mortgage Interest) is now two 12 pt per-line fields, "name identifying no and address 1" and "... 2". That is the extra value.
  * f1040sa's three ticks also grew from 7 x 7 to 9 x 10 (small drawn ticks get boxes with air); f1040sc is identical.

## (c) fields.json group and line ids
Checked all 440 head files (269 groups): group and line always appear together; lines run 1 to n with no gaps; every group has at least 2 lines; a group never spans pages; line order follows y; a group has one stem and one kind;
names are unique per file. Against truth (v6 answerstack): 72 truth stacks and 72 detected groups (324 truth lines, 311 detected). One inconsistency: **9 fields (f36 freetext scan 6, f18 survey-grid answerstack 3) carry a line number but keep a generic name
("Text field page 1 no 4") instead of "Stem N"**, which happens when a stack has no label to take a stem from. Cosmetic, but the name no longer tells the line.

## Five worst failure classes at the head (IoU 0.5; pictures `/dev/shm/chk-forms-shots/r4-*`, truth green, found red)
1. **Printed item cells read as fields on clean scan tables, and pale-filled entry boxes dropped on tilted scans** (v2 scan 28 FP, 24 of them in f08/f24/f40; degraded 14 text FN plus 14 FP): unchanged from check 1.
   Pictures `r4-1-scan-table-printed-cells.png`, `r4-1b-degraded-pale-fill-missed.png`. The only class that still moves the whole-half number (v2 0.988).
2. **Pasted raster answer lines**: 6 of 40 per-line fields missed (34/40) in f02, f18, f34. Picture `r4-2-raster-answer-lines-missed.png`.
3. **Underscore signature after a wrapped label** missed: 8 FN (v5 mono 3, sans 2, serif 1; v4 2). Picture `r4-3-underscore-signature-wrapped-label-missed.png`.
4. **Typed underscore date**: v3 text-underscores 6 FP (f13, f29): the `MM`, `DD`, `YYYY` captions under a `__ / __ / ____` date each get a box (date field itself is right). Picture `r4-4-underscore-date-pieces.png`.
5. **Inline radio tokens a few points off** (v4 f09: 3 FN and 3 near-miss FP, all fine at 0.4; picture `r4-5-inline-radio-tokens-offset.png`) and one single answer line missed in every f27 variant (1 FN each, 10 across the halves).
Also still present: 2 equation-parenthesis checkboxes on prose (above).
Per-line stacks look right: `r4-6-per-line-stack-ok.png` (head) against `r4-6b-per-line-stack-base.png` (base); table blanks `r4-7-table-blanks-head.png`.

## Verdict
* **Per-line default: ship.** On the per-line truth v6 answerstack goes 0.616 to 0.999, tableblanks 0.792 to 1.000, typed underscores 46/143 to 143/143 (answerstack), drawn ticks 0/110 to 110/110, raster lines 2/40 to 34/40; no variant is worse than base anywhere
  (v2 to v6). Names and group/line ids are consistent except the 9 generic names.
* **Prose:** better than check 3 (6 to 2 checkboxes on 68 pages, `(c_m)` gone) but `(32)` and fraction parentheses still tick. Not blocking for a form tool; fix before general documents.
* **FORM-02 change is by design** (-3 prose ticks, +1 split stack line). FORM-01 is flat (0.6895), with f1040sa and f2848 slightly lower.
* **Do not quote 0.999 as generalisation**: the held-out half was exposed through my previous failure lists. Generate a new seed.

## Blind set 1 (fresh seed, never viewed; aggregates only)
Code at 1d0bf83 (wp/r7-forms4, merged) against base a45b403, CLI defaults, imported `match_boxes`, `/dev/shm/form-fixtures-blind1/heldout`: 16 variants x 20 forms = 320 files, 640 runs, 0 CLI errors, 0 invalid AcroForms, 0 overlapping widgets (both configs).
No pictures were made, no page was viewed, and no form is named here. The truth is per-line; the 16 variants are scan, degraded and 14 text-layer variants (plain, fill/image rules, raster lines, typed and inline underscores and brackets in three font families, bracket boxes, answer stacks, table blanks). Failure classes are counts by draw class only.

### blind set 1, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| degraded | 0.927 (0.94/0.91) 590/37/56 | 0.967 (0.96/0.98) 630/27/16 |
| scan | 0.935 (0.95/0.92) 594/30/52 | 0.983 (0.98/0.99) 640/16/6 |
| text | 0.946 (0.97/0.92) 597/19/49 | 0.994 (0.99/1.00) 643/5/3 |
| text-answerstack | 0.602 (0.76/0.50) 250/81/249 | 0.998 (1.00/1.00) 497/0/2 |
| text-bracketboxes | 0.946 (0.97/0.92) 597/19/49 | 0.994 (0.99/1.00) 643/5/3 |
| text-fillrules | 0.946 (0.97/0.92) 597/19/49 | 0.994 (0.99/1.00) 643/5/3 |
| text-imgrules | 0.946 (0.97/0.92) 597/19/49 | 0.994 (0.99/1.00) 643/5/3 |
| text-inline-brackets-mono | 0.945 (0.97/0.92) 596/19/51 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-brackets-sans | 0.945 (0.97/0.92) 596/19/51 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-brackets-serif | 0.945 (0.97/0.92) 596/19/51 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-underscores-mono | 0.948 (0.97/0.92) 596/16/50 | 0.999 (1.00/1.00) 645/0/1 |
| text-inline-underscores-sans | 0.950 (0.98/0.93) 598/15/48 | 0.999 (1.00/1.00) 645/0/1 |
| text-inline-underscores-serif | 0.950 (0.98/0.93) 598/15/48 | 0.999 (1.00/1.00) 645/0/1 |
| text-rasterlines | 0.948 (0.97/0.92) 597/16/49 | 0.989 (0.99/0.99) 637/5/9 |
| text-tableblanks | 0.788 (0.73/0.85) 465/170/80 | 1.000 (1.00/1.00) 545/0/0 |
| text-underscores | 0.943 (0.97/0.92) 595/21/51 | 0.995 (0.99/1.00) 644/5/2 |
| **WHOLE SET** | 0.920 (0.94/0.90) 9059/534/1032 | 0.993 (0.99/0.99) 10032/88/59 |

recall by draw class (found/total):
| draw class | (a) | (b) |
|---|---|---|
| drawn-box | 40/40 (1.000) | 40/40 (1.000) |
| drawn-check | 0/110 (0.000) | 110/110 (1.000) |
| frame | 51/56 (0.911) | 51/56 (0.911) |
| inline-token | 1140/1140 (1.000) | 1140/1140 (1.000) |
| inline-underscore | 247/366 (0.675) | 363/366 (0.992) |
| plain | 5248/5256 (0.998) | 5247/5256 (0.998) |
| raster-lines | 6/51 (0.118) | 45/51 (0.882) |
| token | 380/380 (1.000) | 380/380 (1.000) |
| typed-token | 90/90 (1.000) | 90/90 (1.000) |
| typed-underscore | 315/443 (0.711) | 443/443 (1.000) |
| underscore | 80/122 (0.656) | 120/122 (0.984) |
| vector-line | 1462/2037 (0.718) | 2003/2037 (0.983) |

config a: FP classes {'near-miss': 382, 'spurious': 150, 'on-decoy': 2}; FN by draw class {('drawn-check', 'found-but-IoU<thr'): 110, ('frame', 'found-but-IoU<thr'): 5, ('inline-underscore', 'found-but-IoU<thr'): 60, ('inline-underscore', 'missed'): 59, ('plain', 'found-but-IoU<thr'): 1, ('plain', 'missed'): 7, ('raster-lines', 'found-but-IoU<thr'): 35, ('raster-lines', 'missed'): 10, ('typed-underscore', 'found-but-IoU<thr'): 110, ('typed-underscore', 'missed'): 18, ('underscore', 'found-but-IoU<thr'): 33, ('underscore', 'missed'): 9, ('vector-line', 'found-but-IoU<thr'): 518, ('vector-line', 'missed'): 57}; CLI errors 0, invalid AcroForms 0, overlapping widgets 0

config b: FP classes {'spurious': 58, 'on-decoy': 1, 'near-miss': 29}; FN by draw class {('frame', 'found-but-IoU<thr'): 5, ('inline-underscore', 'missed'): 3, ('plain', 'found-but-IoU<thr'): 1, ('plain', 'missed'): 8, ('raster-lines', 'missed'): 6, ('underscore', 'found-but-IoU<thr'): 2, ('vector-line', 'found-but-IoU<thr'): 21, ('vector-line', 'missed'): 13}; CLI errors 0, invalid AcroForms 0, overlapping widgets 0

### blind set 1, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base a45b403 | (b) head 1d0bf83 |
|---|---|---|
| degraded | 0.943 (0.96/0.93) 600/27/46 | 0.975 (0.97/0.98) 635/22/11 |
| scan | 0.948 (0.96/0.93) 602/22/44 | 0.988 (0.98/1.00) 643/13/3 |
| text | 0.954 (0.98/0.93) 602/14/44 | 0.994 (0.99/1.00) 643/5/3 |
| text-answerstack | 0.675 (0.85/0.56) 280/51/219 | 0.998 (1.00/1.00) 497/0/2 |
| text-bracketboxes | 0.954 (0.98/0.93) 602/14/44 | 0.994 (0.99/1.00) 643/5/3 |
| text-fillrules | 0.954 (0.98/0.93) 602/14/44 | 0.994 (0.99/1.00) 643/5/3 |
| text-imgrules | 0.954 (0.98/0.93) 602/14/44 | 0.994 (0.99/1.00) 643/5/3 |
| text-inline-brackets-mono | 0.954 (0.98/0.93) 602/13/45 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-brackets-sans | 0.954 (0.98/0.93) 602/13/45 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-brackets-serif | 0.954 (0.98/0.93) 602/13/45 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-underscores-mono | 0.949 (0.98/0.92) 597/15/49 | 0.999 (1.00/1.00) 645/0/1 |
| text-inline-underscores-sans | 0.952 (0.98/0.93) 599/14/47 | 0.999 (1.00/1.00) 645/0/1 |
| text-inline-underscores-serif | 0.952 (0.98/0.93) 599/14/47 | 0.999 (1.00/1.00) 645/0/1 |
| text-rasterlines | 0.952 (0.98/0.93) 599/14/47 | 0.989 (0.99/0.99) 637/5/9 |
| text-tableblanks | 0.924 (0.86/1.00) 545/90/0 | 1.000 (1.00/1.00) 545/0/0 |
| text-underscores | 0.949 (0.97/0.93) 599/17/47 | 0.998 (1.00/1.00) 646/3/0 |
| **WHOLE SET** | 0.938 (0.96/0.92) 9234/359/857 | 0.994 (0.99/1.00) 10042/78/49 |

recall by draw class (found/total):
| draw class | (a) | (b) |
|---|---|---|
| drawn-box | 40/40 (1.000) | 40/40 (1.000) |
| drawn-check | 110/110 (1.000) | 110/110 (1.000) |
| frame | 56/56 (1.000) | 56/56 (1.000) |
| inline-token | 1140/1140 (1.000) | 1140/1140 (1.000) |
| inline-underscore | 247/366 (0.675) | 363/366 (0.992) |
| plain | 5248/5256 (0.998) | 5247/5256 (0.998) |
| raster-lines | 8/51 (0.157) | 45/51 (0.882) |
| token | 380/380 (1.000) | 380/380 (1.000) |
| typed-token | 90/90 (1.000) | 90/90 (1.000) |
| typed-underscore | 315/443 (0.711) | 443/443 (1.000) |
| underscore | 83/122 (0.680) | 122/122 (1.000) |
| vector-line | 1517/2037 (0.745) | 2006/2037 (0.985) |

Reading (aggregates):
* Whole set F1 0.920 to **0.993** at IoU 0.5 (precision 0.99, recall 0.99), 0.938 to **0.994** at IoU 0.4. Head is better than base in every one of the 16 variants.
* Against the exposed per-line held-out half (check 4: v2 0.988, v3 0.997, v4 0.997, v5 0.999, v6 0.999) the blind set is slightly lower on plain text (0.994 against 0.999: 5 false positives and 3 misses per 20 forms)
  and slightly higher on scan (0.983 against 0.974); degraded matches (0.967 against 0.967). So the gap from exposure is about 0.005 on text and nothing on scans; the earlier near-perfect figures were mildly inflated, not hollow.
* Recall by draw class at the head (IoU 0.5): drawn ticks 110/110 (base 0/110), typed underscores 443/443 (base 315), inline underscores 363/366, underscores 120/122, raster lines 45/51 (0.88, the weakest class), vector lines 2003/2037, frames 51/56
  (all 5 misses are IoU just under 0.5; every one passes at 0.4), plain 5247/5256, tokens 100 percent.
* Head false positives 88 (IoU 0.5): 58 spurious, 29 near-miss (box overlaps a truth box at IoU 0.1 to 0.5), 1 on a decoy. Head false negatives 59 by draw class: vector-line 34 (13 missed, 21 found at IoU under 0.5), plain 9 (8 missed),
  raster-lines 6 missed, frame 5 under threshold, inline-underscore 3 missed, underscore 2 under threshold. Base: 534 FP (382 near-miss, 150 spurious, 2 decoy) and 1032 FN, mostly vector-line under threshold (518, the one-tall-field stack convention).
* Where the remaining error sits, by variant (IoU 0.5, head total 147 = 88 FP + 59 FN): scan 22 and degraded 43 (65 together); the seven plain text-layer variants that share the same layout (text, bracketboxes, fillrules, imgrules and the three inline-bracket fonts)
  each carry the same 5 FP + 3 FN (8 each, 56 together), so that error is one repeated class, not seven; rasterlines 14; underscores 7; answerstack 2; inline-underscore fonts 1 each; tableblanks 0.
