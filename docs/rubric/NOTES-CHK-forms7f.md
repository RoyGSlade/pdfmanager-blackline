# NOTES-CHK-forms7f: held-out check of 1-bit rule pictures, rotation, figure guard (wp/r7-forms6 head 7db55eb vs base 57f39e4)

Independent checker, not the builder. Nothing under src/, cli/, eval/ edited. All numbers "measured (own check)". CLI defaults, imported `match_boxes`, IoU 0.5 and 0.4, 1600 runs, 0 CLI errors, 0 invalid AcroForms.
**v8 is blind: aggregates and classes only, no pictures of it, no forms named.**

## (1) v8 heldout (blind): 20 forms, 460 fields, 160 decoys (100 specks, 60 slivers). F1 (P/R) tp/fp/fn

### v8 IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 57f39e4 | (b) head 7db55eb |
|---|---|---|
| text-bitonalrules | 0.578 (0.73/0.48) 219/79/241 | 0.997 (0.99/1.00) 460/3/0 |
| **WHOLE** | 0.578 (0.73/0.48) 219/79/241 | 0.997 (0.99/1.00) 460/3/0 |

recall by class (found/total), a vs b:
| raster-block-rule / rotated | 16/40 (0.400) | 40/40 (1.000) |
| raster-block-rule / unrotated | 40/40 (1.000) | 40/40 (1.000) |
| raster-box / rotated | 4/10 (0.400) | 10/10 (1.000) |
| raster-box / unrotated | 10/10 (1.000) | 10/10 (1.000) |
| raster-rule / rotated | 0/80 (0.000) | 80/80 (1.000) |
| raster-rule / unrotated | 0/80 (0.000) | 80/80 (1.000) |
| raster-strip-line / rotated | 20/59 (0.339) | 59/59 (1.000) |
| raster-strip-line / unrotated | 61/61 (1.000) | 61/61 (1.000) |
| raster-tick-edges / rotated | 20/20 (1.000) | 20/20 (1.000) |
| raster-tick-edges / unrotated | 20/20 (1.000) | 20/20 (1.000) |
| raster-tick-image / rotated | 8/20 (0.400) | 20/20 (1.000) |
| raster-tick-image / unrotated | 20/20 (1.000) | 20/20 (1.000) |

### v8 IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base 57f39e4 | (b) head 7db55eb |
|---|---|---|
| text-bitonalrules | 0.623 (0.79/0.51) 236/62/224 | 0.997 (0.99/1.00) 460/3/0 |
| **WHOLE** | 0.623 (0.79/0.51) 236/62/224 | 0.997 (0.99/1.00) 460/3/0 |

recall by class (found/total), a vs b:
| raster-block-rule / rotated | 16/40 (0.400) | 40/40 (1.000) |
| raster-block-rule / unrotated | 40/40 (1.000) | 40/40 (1.000) |
| raster-box / rotated | 4/10 (0.400) | 10/10 (1.000) |
| raster-box / unrotated | 10/10 (1.000) | 10/10 (1.000) |
| raster-rule / rotated | 8/80 (0.100) | 80/80 (1.000) |
| raster-rule / unrotated | 9/80 (0.113) | 80/80 (1.000) |
| raster-strip-line / rotated | 20/59 (0.339) | 59/59 (1.000) |
| raster-strip-line / unrotated | 61/61 (1.000) | 61/61 (1.000) |
| raster-tick-edges / rotated | 20/20 (1.000) | 20/20 (1.000) |
| raster-tick-edges / unrotated | 20/20 (1.000) | 20/20 (1.000) |
| raster-tick-image / rotated | 8/20 (0.400) | 20/20 (1.000) |
| raster-tick-image / unrotated | 20/20 (1.000) | 20/20 (1.000) |

(Base found 0 of 160 single-rule picture fields and 40 to 100 percent of the rest; per-class figures are in the table.)
* **Decoy hits: 0 of 160 at the head (slivers 0, specks 0) and also 0 at base.** The decoys therefore do not separate the two builds; they only show that nothing in the new path latches onto specks or hairline slivers.
* Head false positives 3, all near-misses (overlap a truth box at IoU 0.1 to 0.5); head false negatives 0. Base: 69 near-miss + 10 spurious FP, 241 FN. Truth fields found at base but lost at head: 0. Gained at head, by class: raster-rule unrotated 80 and rotated 80, strip-line rotated 39, block-rule rotated 24, tick-image rotated 12, box rotated 6.

### Combing the 1.000 tune score
* It is not a copy: matched head boxes have mean IoU **0.73** (p10 0.64, median 0.71; only 7 percent at 0.9 or higher). v7 is the same (mean 0.75).
* **The margin to the 0.5 threshold is thin and the score is a convention score.** v8 head F1 at stricter IoU: 0.6 gives 0.958 (442/21/18), 0.7 gives 0.594, 0.8 gives 0.210 (base 0.578, 0.311, 0.037 at the same thresholds). So the 0.997 says "the right rule, within a box that overlaps by two-thirds"; the picture strips and the generator's box height (the 15 pt strip above the rule) are
  matched only approximately. It matches the earlier halves' pattern (their matches are also at 0.77 to 0.84), so it is a property of the shared box convention, not of this branch.
* The generator has rotation up to 0.30 rad (17 degrees, 229 of 460 fields rotated); the head gets every rotated field, base 0 of 80 single rules and 0.34 to 0.40 of the other rotated classes.
* Tune 1.000 against held-out 0.997 (3 near-miss FP): a gap of 0.003, which is what a rules-fitted detector on a same-generator set would show. The real risk is not overfit to these forms but that no real CCITT/JBIG2 scan exists in the corpus to test the picture path; every picture here is synthetic.

## (2) v7 (now exposed) and blind1: aggregates
* v7 IoU 0.5: 0.993 to **0.999** (357/2/3 to 359/0/1); raster+vector 27/29 to 29/29, the class that was one worse than base at check 5. The one remaining miss is a tick.
* blind1 (all 16 variants): identical to base (IoU 0.5 0.993, 88 FP, 53 FN; IoU 0.4 0.994, 80/45) in every variant and draw class. No regression.

## (3) -pl heldouts v2 to v6
Identical to base in every half (v2 0.988, v3 0.998, v4 0.997, v5 0.999, v6 0.999 at IoU 0.5). **Truth fields found at base and lost at head: 0 in every class** (the fix is the "label text left of or above" requirement). Caveat: the -pl halves contain no pictures, so they exercise the
requirement only trivially; v7 and v8 do contain picture rules and also lose 0 (I did not check whether any v8 field lacks a label, so this does not prove the requirement is safe for unlabelled picture rules).

## (4) Prose and figures
Same 10 corpus PDFs (68 pages): FM16-100 1 to 1; FM17-71 0 to 0; scanned books 0 to 0; nasa 19730022970 21 to 21 (equation-number checkbox still there); nasa 20250000680 23 to 12; nasa 20250006213 21 to 21 (dot-leader TOC); nasa 19940012018 14 to 14;
nasa 20190029042 13 to 0. No file gains a field overall.
The 31 NASA picture pages (79 pictures; fields counted by centre inside a picture):
| | base 57f39e4 | head 7db55eb |
|---|---|---|
| fields on those pages | 84 | 29 |
| of which inside a picture | 72 | **16** |
| fields only in this config (IoU 0.3 against the other) | 64, all inside a picture (56 text, 8 checkbox) | **8** (7 inside a picture, all text) |

The guard removes about three quarters of the figure fields and creates 8 new ones (legend frames and a chart-title line, pictures `/dev/shm/chk-forms-shots/r6-1-new-fields-in-figure-a.png`, `r6-2-new-fields-in-figure-b.png`); 16 remain inside figures on 31 pages (about 0.5 per page; base 2.3 per page, previous round 21 new).

## (5) FORM-01 and FORM-02
FORM-01 0.6894 (was 0.6895): f4868 0.800 to 0.774, all other forms identical. Cause: one extra 20 x 17 pt cell field next to "To Make" on f4868 (not a loss). FORM-02 5, 179 values, all filled, the same as base.

## (6) Time per page (serial, median of 3; (8 pages minus 1 page) / 7; shared machine)
| input | base ms/page | head ms/page |
|---|---|---|
| plain text, FM16-100 | 311 | 311 |
| text + figures, NASA 20250004156 | 506 | 529 (+5 percent) |
| text + figures, NASA 20190029042 | 512 | 514 |
No slowdown from this branch; the picture-page cost seen at check 5 (about +25 percent over its base) is already in base now.

## Worst classes and verdict
1. **Box-overlap margin**: matched IoU mean 0.73; at IoU 0.6 v8 falls to 0.958 and at 0.7 to 0.594. The detections are right but the box convention for strips and ruled lines is only approximate.
2. **Fields inside figures**: 16 remain (7 are new against base, legend frames and chart title lines); the guard cut 72 to 16, not to zero.
3. **FORM-01 f4868**: one extra small cell field (form 0.800 to 0.774; total flat).
4. **v7 residual**: one tick missed; v8 residual: 3 near-miss FP, no misses.
5. **Carry-over, untouched**: scan and degraded residuals, the equation-number tick (nasa 19730022970), one single vector line missed per f27 variant, the printed-cell FP on scan tables.
Verdict: **ship.** v8 0.578 to 0.997 with zero decoy hits and zero lost fields; v7 0.999; blind1 and all -pl halves identical to base; FORM-02 unchanged; no time cost; figure fields down 72 to 16. Two cautions: the picture path is verified only on synthetic 1-bit pictures
(no real CCITT or JBIG2 scan in the corpus), and a fixture set with unlabelled rule pictures that a real form would need would be the right test of the label-text requirement.
