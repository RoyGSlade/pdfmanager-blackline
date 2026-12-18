# NOTES-CHK-forms7e: held-out check of rules and ticks inside pictures (wp/r7-forms5 head 2e62ad3 vs base 1d53fbd)

Independent checker, not the builder. Nothing under src/, cli/, eval/ edited. All numbers "measured (own check)". CLI defaults, `harness.metrics.match_boxes` imported, IoU 0.5 and 0.4, widgets read with `formutil.field_boxes`.
1560 runs (780 files x 2 configs), 0 CLI errors in all halves. **v7 and blind1 are blind: aggregates and draw-part classes only, no pictures, no form names.**

## (1) v7 heldout (blind): one variant, 20 forms, 360 fields. F1 (P/R) tp/fp/fn

### v7 IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 1d53fbd | (b) head 2e62ad3 |
|---|---|---|
| text-rasterrules | 0.946 (0.97/0.93) 333/11/27 | 0.993 (0.99/0.99) 357/2/3 |
| **WHOLE** | 0.946 (0.97/0.93) 333/11/27 | 0.993 (0.99/0.99) 357/2/3 |

recall by class (found/total), a vs b:
| initials | 19/20 (0.950) | 20/20 (1.000) |
| raster only | 146/155 (0.942) | 155/155 (1.000) |
| raster+tail | 68/76 (0.895) | 76/76 (1.000) |
| raster+vector | 28/29 (0.966) | 27/29 (0.931) |
| ticks | 72/80 (0.900) | 79/80 (0.988) |
config a: FP classes {'near-miss': 9, 'spurious': 2}; CLI errors 0
config b: FP classes {'near-miss': 2}; CLI errors 0

### v7 IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base 1d53fbd | (b) head 2e62ad3 |
|---|---|---|
| text-rasterrules | 0.946 (0.97/0.93) 333/11/27 | 0.993 (0.99/0.99) 357/2/3 |
| **WHOLE** | 0.946 (0.97/0.93) 333/11/27 | 0.993 (0.99/0.99) 357/2/3 |

recall by class (found/total), a vs b:
| initials | 19/20 (0.950) | 20/20 (1.000) |
| raster only | 146/155 (0.942) | 155/155 (1.000) |
| raster+tail | 68/76 (0.895) | 76/76 (1.000) |
| raster+vector | 28/29 (0.966) | 27/29 (0.931) |
| ticks | 72/80 (0.900) | 79/80 (0.988) |

Draw-part classes at IoU 0.5 (found/total, base to head): raster only 146/155 to **155/155**; raster+tail 68/76 to **76/76**; initials 19/20 to **20/20**; ticks 72/80 to **79/80**; raster+vector 28/29 to **27/29 (one worse than base)**.
Both IoU thresholds give identical numbers. Head FP are 2 near-misses (base 9 near-miss + 2 spurious). Remaining misses by class: raster+vector 2, ticks 1.

## (2) blind1 (aggregates only): no regression
Whole set at IoU 0.5: base 0.993 (88 FP, 59 FN) to head 0.993 (88 FP, **53 FN**); at IoU 0.4 0.994 (78/49) to 0.994 (**80/45**). Every variant is identical at 0.5 except text-rasterlines (0.989 to 0.994, 9 to 3 FN).
Per draw class at 0.5: raster-lines 45/51 to 51/51, everything else identical. At IoU 0.4 one variant (text-underscores) is slightly worse (0.998 to 0.995: 2 more FP and 2 more FN, underscore recall 122/122 to 120/122); the same fields pass at 0.5 in neither config,
so this is two typed-underscore boxes moving a few points. Full table:

### blind1 IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 1d53fbd | (b) head 2e62ad3 |
|---|---|---|
| degraded | 0.967 (0.96/0.98) 630/27/16 | 0.967 (0.96/0.98) 630/27/16 |
| scan | 0.983 (0.98/0.99) 640/16/6 | 0.983 (0.98/0.99) 640/16/6 |
| text | 0.994 (0.99/1.00) 643/5/3 | 0.994 (0.99/1.00) 643/5/3 |
| text-answerstack | 0.998 (1.00/1.00) 497/0/2 | 0.998 (1.00/1.00) 497/0/2 |
| text-bracketboxes | 0.994 (0.99/1.00) 643/5/3 | 0.994 (0.99/1.00) 643/5/3 |
| text-fillrules | 0.994 (0.99/1.00) 643/5/3 | 0.994 (0.99/1.00) 643/5/3 |
| text-imgrules | 0.994 (0.99/1.00) 643/5/3 | 0.994 (0.99/1.00) 643/5/3 |
| text-inline-brackets-mono | 0.994 (0.99/1.00) 644/5/3 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-brackets-sans | 0.994 (0.99/1.00) 644/5/3 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-brackets-serif | 0.994 (0.99/1.00) 644/5/3 | 0.994 (0.99/1.00) 644/5/3 |
| text-inline-underscores-mono | 0.999 (1.00/1.00) 645/0/1 | 0.999 (1.00/1.00) 645/0/1 |
| text-inline-underscores-sans | 0.999 (1.00/1.00) 645/0/1 | 0.999 (1.00/1.00) 645/0/1 |
| text-inline-underscores-serif | 0.999 (1.00/1.00) 645/0/1 | 0.999 (1.00/1.00) 645/0/1 |
| text-rasterlines | 0.989 (0.99/0.99) 637/5/9 | 0.994 (0.99/1.00) 643/5/3 |
| text-tableblanks | 1.000 (1.00/1.00) 545/0/0 | 1.000 (1.00/1.00) 545/0/0 |
| text-underscores | 0.995 (0.99/1.00) 644/5/2 | 0.995 (0.99/1.00) 644/5/2 |
| **WHOLE** | 0.993 (0.99/0.99) 10032/88/59 | 0.993 (0.99/0.99) 10038/88/53 |

recall by class (found/total), a vs b:
| drawn-box | 40/40 (1.000) | 40/40 (1.000) |
| drawn-check | 110/110 (1.000) | 110/110 (1.000) |
| frame | 51/56 (0.911) | 51/56 (0.911) |
| inline-token | 1140/1140 (1.000) | 1140/1140 (1.000) |
| inline-underscore | 363/366 (0.992) | 363/366 (0.992) |
| plain | 5247/5256 (0.998) | 5247/5256 (0.998) |
| raster-lines | 45/51 (0.882) | 51/51 (1.000) |
| token | 380/380 (1.000) | 380/380 (1.000) |
| typed-token | 90/90 (1.000) | 90/90 (1.000) |
| typed-underscore | 443/443 (1.000) | 443/443 (1.000) |
| underscore | 120/122 (0.984) | 120/122 (0.984) |
| vector-line | 2003/2037 (0.983) | 2003/2037 (0.983) |

## (3) -pl heldouts v2 to v6 (regression; pictures allowed)
Whole-half F1 at IoU 0.5, base to head: v6 0.999 / 0.999, v5 0.999 / 0.999, v4 0.997 / 0.997, v3 0.997 to **0.998** (raster answer lines: 9 FN to 3), v2 0.988 / 0.988. Identical elsewhere: no variant is worse. The only v3 miss left in a raster variant is one vector line
(`/dev/shm/chk-forms-shots/r5-1-pl-v3-one-vector-line-missed.png`); before and after for the raster answer lines `r5-2-pl-v3-raster-answer-lines-base.png` and `r5-2b-pl-v3-raster-answer-lines-head.png`; the v2 scan-table carry-over (printed cells read as fields, 28 FP,
unchanged for four checks) is `r5-3-pl-v2-scan-table-printed-cells-carryover.png`.
Per-variant tables for every half are in the run output; the exposed halves cannot tell these apart because both configs already score 0.997 to 0.999 there.

## (4) Prose and figures
Same 10 corpus PDFs (68 pages), fields per file base to head: FM16-100 1 to 1; FM17-71 0 to 0; the three scanned books 0 to 0 (OCR) each; nasa 19730022970 21 to 21 (still 1 equation-number checkbox); nasa 20250000680 29 to 23 (underline 19 to 14, cell 9 to 8; the checkbox stays 1);
nasa 20250006213 21 to 21; nasa 19940012018 14 to 14; nasa 20190029042 33 to 13 (all 21 checkboxes gone, text 12 to 13).
Pages with pictures: all 11 NASA reports, up to 14 text-layer pages each that carry a picture (not a page-size scan, at least 40 x 40 pt); 31 pages and 79 pictures. Fields counted by centre inside a picture:
| | base | head |
|---|---|---|
| fields on those pages | 163 | 84 |
| of which inside a picture | 80 | 72 |
| fields only in this config (no field with IoU 0.3 in the other) | 98 (27 in a picture; 75 checkboxes) | **21, all inside a picture (14 text, 7 checkbox)** |

So the head makes **21 new fields inside figures** on 31 sampled picture pages (about 0.7 per page), and removes 98 base fields (mostly drawn-tick checkboxes in figures and tables). Net it is far cleaner than base on these papers, but it is not clean:
the new fields are mesh squares and rule fragments inside a CFD figure (10 on one slide page: `r5-4a-new-fields-inside-figure.png`; a second page `r5-4b-new-fields-inside-figure.png`). Forms are not hurt by this (v7, blind1 and -pl all show it
helps), but a general document still gets stray fields in diagrams.

## (5) FORM-01 and FORM-02 at head (official harness, `--no-robust`)
FORM-01 0.6895 (precision 0.688, recall 0.691), identical to 1d53fbd per form. FORM-02 5, 179 values, all filled. Field lists of the three FORM-02 inputs are identical to base. Run folder deleted.

## (6) Time per page (serial, median of 3; (8 pages minus 1 page) / 7; machine shared with another session, so read the ratio)
| input | base ms/page | head ms/page |
|---|---|---|
| plain text, FM16-100 | 304 | 292 (no change) |
| text + figures, NASA 20250004156 | 371 | 474 (+28 percent) |
| text + figures, NASA 20190029042 | 399 | 487 (+22 percent) |
One-page runs (start-up dominated) are 1.5 s, 1.9 to 2.2 s and 1.4 s. The cost is only on pages with pictures, about 0.1 s per page.

## Worst classes and verdict
1. **Fields inside figures on text pages**: 21 new in 31 picture pages (14 text, 7 checkbox), mesh cells and rule fragments; the only class that costs ordinary documents.
2. **raster+vector joined lines**: 27/29 in v7, one worse than base (the only class that went down); 2 misses.
3. **Ticks in pictures**: 79/80, 1 miss. **Initials boxes** and **raster only / raster+tail**: 100 percent.
4. **blind1 at IoU 0.4**: text-underscores 2 FP + 2 FN more than base (0.998 to 0.995), tiny.
5. **Time** on picture pages +22 to 28 percent; **carry-over** unchanged: scan and degraded residuals, the equation-number tick, one single vector line missed per f27 variant.
Verdict: **ship.** v7 0.946 to 0.993 (raster only, tail and initials all 100 percent, ticks 99 percent), blind1 and the -pl halves show no regression (v3 +6 true positives), FORM-01 and FORM-02 unchanged, plain-text time unchanged. Recommend before
general documents: a guard that skips a picture whose inside is a dense line texture (mesh, hatch) and a check of the raster+vector join; neither blocks form use.
