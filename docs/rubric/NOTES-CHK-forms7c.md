# NOTES-CHK-forms7c: held-out check of inline typed tokens (wp/r7-forms3 head cefa446 vs base 87e8e0a)

Independent checker, not the builder. Nothing under src/, cli/, eval/ edited. All numbers "measured (own check)".

## Method
* Held-out halves only: v5 (inline underscores and brackets x serif/sans/mono + text), v4 (inline brackets, inline underscores, text), v3 and v2 for regression. 380 files x 2 configs = 760 runs, all exit 0.
* CLI `make-fillable` defaults, widgets read back with `harness.formutil.field_boxes`, `harness.metrics.match_boxes` imported (IoU 0.5 and 0.4, all types together, per page). (a) base 87e8e0a = r7-forms2 plus review notes (temp worktree, removed), (b) head cefa446.

## Held-out results (F1 (precision/recall) tp/fp/fn)

### fixtures v5 heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| text | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 |
| text-inline-brackets-mono | 0.894 (0.97/0.83) 500/14/105 | 0.993 (0.99/1.00) 603/7/2 |
| text-inline-brackets-sans | 0.771 (0.84/0.71) 432/84/173 | 0.993 (0.99/1.00) 603/7/2 |
| text-inline-brackets-serif | 0.730 (0.73/0.73) 443/166/162 | 0.993 (0.99/1.00) 603/7/2 |
| text-inline-underscores-mono | 0.973 (0.96/0.99) 596/24/9 | 0.986 (0.98/0.99) 601/13/4 |
| text-inline-underscores-sans | 0.974 (0.96/0.99) 597/24/8 | 0.987 (0.98/1.00) 602/13/3 |
| text-inline-underscores-serif | 0.975 (0.96/0.99) 598/24/7 | 0.987 (0.98/1.00) 602/13/3 |
| **ALL** | 0.903 (0.92/0.89) 3769/348/466 | 0.989 (0.98/1.00) 4217/72/18 |

recall by draw (tp/total), a vs b:
| text / frame | 5/5 | 5/5 |
| text / vector-line | 119/121 | 119/121 |
| text-inline-brackets-mono / frame | 5/5 | 5/5 |
| text-inline-brackets-mono / inline-token | 242/345 | 345/345 |
| text-inline-brackets-mono / vector-line | 119/121 | 119/121 |
| text-inline-brackets-sans / frame | 5/5 | 5/5 |
| text-inline-brackets-sans / inline-token | 174/345 | 345/345 |
| text-inline-brackets-sans / vector-line | 119/121 | 119/121 |
| text-inline-brackets-serif / frame | 5/5 | 5/5 |
| text-inline-brackets-serif / inline-token | 185/345 | 345/345 |
| text-inline-brackets-serif / vector-line | 119/121 | 119/121 |
| text-inline-underscores-mono / frame | 5/5 | 5/5 |
| text-inline-underscores-mono / inline-underscore | 94/103 | 99/103 |
| text-inline-underscores-mono / vector-line | 18/18 | 18/18 |
| text-inline-underscores-sans / frame | 5/5 | 5/5 |
| text-inline-underscores-sans / inline-underscore | 95/103 | 100/103 |
| text-inline-underscores-sans / vector-line | 18/18 | 18/18 |
| text-inline-underscores-serif / frame | 5/5 | 5/5 |
| text-inline-underscores-serif / inline-underscore | 96/103 | 100/103 |
| text-inline-underscores-serif / vector-line | 18/18 | 18/18 |

### fixtures v5 heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| text | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 |
| text-inline-brackets-mono | 0.908 (0.99/0.84) 508/6/97 | 0.994 (0.99/1.00) 604/6/1 |
| text-inline-brackets-sans | 0.810 (0.88/0.75) 454/62/151 | 0.994 (0.99/1.00) 604/6/1 |
| text-inline-brackets-serif | 0.794 (0.79/0.80) 482/127/123 | 0.994 (0.99/1.00) 604/6/1 |
| text-inline-underscores-mono | 0.973 (0.96/0.99) 596/24/9 | 0.986 (0.98/0.99) 601/13/4 |
| text-inline-underscores-sans | 0.974 (0.96/0.99) 597/24/8 | 0.987 (0.98/1.00) 602/13/3 |
| text-inline-underscores-serif | 0.975 (0.96/0.99) 598/24/7 | 0.990 (0.98/1.00) 604/11/1 |
| **ALL** | 0.919 (0.93/0.91) 3839/278/396 | 0.991 (0.98/1.00) 4223/66/12 |

### fixtures v4 heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| text | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 |
| text-inline-brackets | 0.698 (0.70/0.70) 423/184/182 | 0.988 (0.98/0.99) 600/10/5 |
| text-inline-underscores | 0.973 (0.96/0.99) 597/25/8 | 0.989 (0.98/1.00) 602/11/3 |
| **ALL** | 0.887 (0.88/0.89) 1623/221/192 | 0.988 (0.98/0.99) 1805/33/10 |

recall by draw (tp/total), a vs b:
| text / frame | 5/5 | 5/5 |
| text / vector-line | 119/121 | 119/121 |
| text-inline-brackets / frame | 5/5 | 5/5 |
| text-inline-brackets / inline-token | 165/345 | 342/345 |
| text-inline-brackets / vector-line | 119/121 | 119/121 |
| text-inline-underscores / frame | 5/5 | 5/5 |
| text-inline-underscores / inline-underscore | 95/103 | 100/103 |
| text-inline-underscores / vector-line | 18/18 | 18/18 |

### fixtures v4 heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| text | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 |
| text-inline-brackets | 0.748 (0.75/0.75) 453/154/152 | 0.994 (0.99/1.00) 604/6/1 |
| text-inline-underscores | 0.975 (0.96/0.99) 598/24/7 | 0.990 (0.98/1.00) 603/10/2 |
| **ALL** | 0.905 (0.90/0.91) 1655/189/160 | 0.992 (0.99/1.00) 1811/27/4 |

### fixtures v3 heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| text | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 |
| text-bracketboxes | 0.977 (0.97/0.98) 595/18/10 | 0.990 (0.98/1.00) 603/10/2 |
| text-rasterlines | 0.986 (0.98/0.99) 600/12/5 | 0.986 (0.98/0.99) 600/12/5 |
| text-underscores | 0.980 (0.97/1.00) 602/21/3 | 0.985 (0.97/1.00) 604/18/1 |
| **ALL** | 0.983 (0.97/0.99) 2400/63/20 | 0.987 (0.98/1.00) 2410/52/10 |

### fixtures v3 heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| text | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 |
| text-bracketboxes | 0.979 (0.97/0.99) 596/17/9 | 0.992 (0.99/1.00) 604/9/1 |
| text-rasterlines | 0.988 (0.98/0.99) 601/11/4 | 0.988 (0.98/0.99) 601/11/4 |
| text-underscores | 0.980 (0.97/1.00) 602/21/3 | 0.986 (0.97/1.00) 605/17/0 |
| **ALL** | 0.984 (0.98/0.99) 2403/60/17 | 0.989 (0.98/1.00) 2414/48/6 |

### fixtures v2 heldout, IoU>=0.5: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| degraded | 0.959 (0.97/0.95) 576/20/29 | 0.959 (0.97/0.95) 576/20/29 |
| scan | 0.965 (0.94/0.99) 599/37/6 | 0.965 (0.94/0.99) 599/37/6 |
| text | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 |
| text-fillrules | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 |
| text-imgrules | 0.989 (0.98/1.00) 603/12/2 | 0.989 (0.98/1.00) 603/12/2 |
| **ALL** | 0.978 (0.97/0.99) 2984/93/41 | 0.978 (0.97/0.99) 2984/93/41 |

### fixtures v2 heldout, IoU>=0.4: F1 (P/R) tp/fp/fn
| variant | (a) base 87e8e0a | (b) head cefa446 |
|---|---|---|
| degraded | 0.964 (0.97/0.96) 579/17/26 | 0.964 (0.97/0.96) 579/17/26 |
| scan | 0.973 (0.95/1.00) 604/32/1 | 0.973 (0.95/1.00) 604/32/1 |
| text | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 |
| text-fillrules | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 |
| text-imgrules | 0.990 (0.98/1.00) 604/11/1 | 0.990 (0.98/1.00) 604/11/1 |
| **ALL** | 0.982 (0.97/0.99) 2995/82/30 | 0.982 (0.97/0.99) 2995/82/30 |

No file is worse at head than at base anywhere in v2 to v5 (per-file check). v2 and the v3 raster-lines and text variants are identical or better.

## (a) False positives on ordinary text
10 corpus PDFs, 68 pages sampled (same files and pages as NOTES-CHK-forms7b), CLI default, fields per file base / head:

| file | base | head |
|---|---|---|
| FM16-100 | 1 checkbox | 1 checkbox |
| FM17-71 | 0 | 0 |
| nasa 19730022970 | 20 text | 20 text + **1 checkbox** |
| nasa 20250000680 | 28 (9 cell, 19 underline) | 33 (same + **5 checkboxes**) |
| nasa 20250006213 | 16 blank | 21 blank (TOC dot-leader lines, existing class, positions shifted) |
| nasa 19940012018 | 14 | 14 |
| nasa 20190029042 | 33 | 33 |
| 3 scanned books (OCR) | 0 / 0 / 0 | 0 / 0 / 0 |

The 6 new checkboxes are real false positives from the head's inline typed-token rule: a parenthesised italic symbol `(c_m)` in running text (5 in airfoil; picture `r3-7-prose-checkbox-airfoil-p5.png`, also p8 in the folder) and an
equation number `(32)` (nasa 19730022970; picture `r3-7b-prose-checkbox-nasa73-p11.png`). They sit on a text line with a box drawn over the parenthesis group. I did not isolate which test lets them through.
Prose rate: 0 per page at base for checkboxes on these pages, 6 over 68 pages at head (about 0.09 per page), all on pages of NASA reports with symbols in parentheses.

Stress page (hand-written, Helvetica prose and Courier code; 3 copies of each block; counts include both copies where the block repeats):
| block | base | head |
|---|---|---|
| inline `[ ]` and `( )` in sentences ("Press [ ] to continue", "The note [ ] was removed", "the field ( ) was renamed") | 6 checkboxes | 6 checkboxes |
| `x[ ]`, `f( )`, `a[i]`, citations `[12]`, `(1)`, `[sic]`, `(2a)` | 0 | 0 |
| "Yes / No" lists that are not forms (answer lines, changelog bullets, status list) | 0 | 0 |
| underscore-heavy code (`__init__`, `MY_CONST__VALUE____END`, `'/tmp/some_long_file_name__v2.txt'`, `'____...'` string, `# ______ section ______`) | 12 text fields | 9 text fields |

So the Yes/No lists are safe. The inline `[ ] / ( )` sentences are made into checkboxes at both base and head (that is what the rule is for; in a sentence it is ambiguous by design). Underscore-heavy code makes text fields at both; head makes 3 fewer.

## (b) FORM-01 and FORM-02 at head (official harness, `--no-robust`)
* FORM-01 F1 0.6893 (precision 0.686, recall 0.692), the same as 44cc44b and 0.0004 under r7-forms 0.6897 (f1040sb 0.682). Score 3.
* FORM-02 5, 181 of 181 values filled. Run folder deleted.

## Five worst failure classes at the head (pictures `/dev/shm/chk-forms-shots/r3-*`; truth green, found red)
1. **Prose false positives from the typed-token rule**: `(c_m)` and `(32)` in running text become checkboxes (6 over 68 corpus pages); also `[ ]` / `( )` inside sentences (6 on the stress page, same as base).
   Pictures `r3-7-prose-checkbox-airfoil-p5.png`, `r3-7b-prose-checkbox-nasa73-p11.png`. This is the only class that costs ordinary documents.
2. **Underscore signature line on a wrapped label is missed**: 8 FN (v5 mono 3, sans 2, serif 1... plus v4 2). The label wraps to two lines (`Signature of / requester:`) and the underscores sit after the second line; a thin strip above a section bar is also found. Picture `r3-2-underscore-signature-missed.png`.
3. **Typed underscore answer stack is read as separate lines**: f27 and f11 right-column block: 1 multiline FN and 4 near-miss FP in the sans, serif and mono families (v5), plus the same f27 stack as the other variants. Picture `r3-1-underscore-stack-split-f27.png`.
4. **Inline radio tokens a few points off in one numbered survey**: v4 f09 inline brackets: 3 FN and 3 near-miss FP, found boxes 3 to 5 pt right of the token (11 x 11 pt boxes, so IoU falls under 0.5; they all pass at 0.4). Picture `r3-3-inline-radio-tokens-offset.png`.
5. **Carried over, not touched by this branch**: raster ruled blocks 4 of 10 missed (`r3-4-raster-ruled-block-missed.png`), printed item cells read as fields on clean scan tables (24 FP, `r3-5-scan-table-printed-cells.png`), pale-filled entry boxes dropped on tilted scans (16 FN, `r3-5b-degraded-pale-fill-missed.png`), the f27 ruled-line stack split in all variants.
Contrast of the headline gain: `r3-6-base-serif-brackets-for-contrast.png` (base) against `r3-6b-head-serif-brackets.png` (head).

## Verdict
* **On forms: yes, ship ON.** Inline bracket recall 165/345 to 342/345 (v4) and 174-242/345 to 345/345 (v5, per font family); inline underscores 95/103 to 100/103; whole v5 half F1 0.903 to 0.989, v4 0.887 to 0.988 (IoU 0.5). The three font families end at the same F1 (0.993 brackets), so the
  glyph-width positions work for serif, sans and mono. v2, v3 and the text variants have no regressions; FORM-01 and FORM-02 unchanged.
* **On ordinary documents: not yet clean.** Six new checkboxes on 68 prose pages is small but real and the box lands on text. Before it goes ON for a general document, make the token rule refuse a parenthesis group that has letters or digits inside (only blank inside counts), and re-run this page set. If the app only offers Make fillable on a form the user picks, the current rate is tolerable.
* Caveats: fixtures are same-generator; no real typed forms in the corpus; the sample of real prose is 68 pages.
