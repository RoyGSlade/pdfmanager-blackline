# Fix round 5: DOCX / Markdown export of equations (RES-03; BOOK-04, BOOK-02 re-run)

Branch wp/r5-docx. Files: src/engine/docx (flowBuilder, new mathLayout, math, writer), cli/commands/docx.ts, wp4-common.ts (one option).

## Result (measured, unchanged harness)
| goal | before (round 4) | after |
| --- | --- | --- |
| RES-03 symbol_fidelity | 2 (0.40, 20/50) | 2 (0.48, 24/50); 30/50 needed for a pass |
| BOOK-04 docx_fidelity | 5 (0.946) | 5 (0.946) |
| BOOK-02 clean_word_rate | 5 (0.9826) | 5 (0.9826) |
RES-03 does not pass. With the opt-in `--repair-units` (see below, off by default) the same test reads 27/50 (measured with my own count on the same output, not by the harness).

## Token by token (nasa_19990008037, born-digital, 28 tokens: 17 hit before)
| token | before (got) | cause | now |
| --- | --- | --- | --- |
| ĉ = [PᵀP]⁻¹ Pᵀ y | `[Pᵀ P]⁻¹` | space after a superscript written from the word list, not the gap; the ⁻¹ was left as a loose "− 1" on a tall bracket | hit |
| piᵀ pj = 0 , i ≠ j , i, j = ... | `0, i ≠ j, i, ...` | tight-join rule removed a space the page really has (gap 9 pt before the comma) | hit |
| var(ĉ) = E{...} = Ĵ/(N − n) [PᵀP]⁻¹ | `Ĵ var (ĉ)...=` then `[Pᵀ P]⁻¹ (6) arbitrary order...` inside the other column's paragraph | stacked fraction written as three lines; a tall bracket made the line builder join the equation tail with the right column; hat on its own text row | hit |
| PSE = Ĵ/N + σo² n/N | `ˆ n J + σo² PSE = N N` | numerator and denominator rows read in y order | hit |
| ĉj = (pjᵀ y) / (pjᵀ pj) | `(pᵀj y) (pᵀj pj)` | T before j (x order); the "/" is a stretchy slash that is not in the text layer at all | still miss (order fixed, slash cannot be read) |
| Ĵ = yᵀ y − Σ(j=1 to n) (pjᵀ y)² / (pjᵀ pj) | `−j Σⁿ=1 ...` | limits read as scripts | limits now right; slash still missing |
| σo² = (1/N) Σ(...) (yi − ȳ)² , ȳ = ... | | the bar over y is drawn as a line, not a glyph | miss (cannot be read from the text layer) |
| ȳ, c̄ | | same: overbars are vector lines | miss |
| Cℓ, Cm, Cn | `Cl` | the text layer holds a plain l | miss |
| xcg_ref | `xcg ref` | script of a script | miss |
Scan nasa_19940012018 (22 tokens, 3 hit): equation regions are read by Tesseract as `T| =0`, `h(x) T(x) T(x)`; subscripts and the dotted m are lost. Unit lines: `0.008 m3/s` (expected m³/s), `m™3/s` (expected m^3/s) are fixable by the opt-in repair; `3 ×10% W/m?` and `W/m^2` are recognition errors.

## What was built
- `mathLayout.ts`: `layoutMath` rebuilds an equation region from glyph boxes: main row by ink, a row of full-size glyphs above/below as numerator/denominator (written `num/den`, operands bracketed when more than one token), small glyphs far above/below a big operator as limits (`Σ(j=1 to n)`), scripts attached to the glyph before them with sub written before sup when stacked, spacing from the real gap (0.18 em), binary operators and relations always set off, brackets and punctuation hug unless a real gap. Falls back to the old path when a region has more than one row above or below.
- `attachAccents`: a lone hat/bar/tilde joins the one-letter word under it on the page words, so a hat on its own text row is no longer a stray line (also in prose: "Ĵ is the cost").
- flowBuilder: equation regions are grown from a math line by position (any math line or short fragment whose rows touch the region), not by order in the line list; lines that a tall bracket merged across the column gutter are cut at their widest gap inside the gutter; the equation number is split off the end of the region and never part of the equation text; stacked equations keep the picture and get properly ordered text beside it.
- writer: an equation paragraph is `tab, equation, tab, (n)` with a centre tab and a right tab (Word's layout) instead of a literal tab character inside a text run.
- math.ts: LaTeX for the Markdown copy writes accents as `\hat{c}`, `\bar{y}` (ĉ used to be left as a combining character).
- Opt-in, OFF by default: `--repair-units` (FlowOptions.repairScanUnits) writes `m3/s` after a number as m³/s and `m™3` as m^3 in scan text. I wrote it after seeing these misses, on two files, so by the round-5 rule it ships off until an independent checker runs it on files I never opened.
- One spacing rule is fitted by eye: after a superscript on a closing bracket (`]⁻¹`) the next factor gets a space. It is on, because it only changes `)ᵀx`/`]⁻¹x` runs; flagged for the checker.
- Not done on purpose: inferring a "/" from an unexplained gap between two tall brackets (would give +2 tokens here but can invent a division in a product), and `l` -> `ℓ` for a subscript l (+1). Both are fitted guesses with real false-positive risk.

## Unit tests (src/engine/docx/__tests__/mathLayout.test.ts, docx.test.ts), each fails without its fix
spacing from gaps, comma spacing, sub before sup, stacked fraction + number split, sum limits, hat on its own row (checked by disabling attachAccents), gutter split (disabled splitAtGutter: test fails), layout (disabled layout: 5 fail), writer tabs, LaTeX accents, scan units opt-in. The old "stacked fraction goes to the picture fallback" test still holds (text is now `(a b)/(d e)`).

## Dead ends / found on the way
- Spacing from a single global threshold cannot reproduce the ground truth: T->P is 1.7 pt (tight), T->y 2.0 pt (space), `]⁻¹`->P 1.3 pt (space in the reference). Hence 0.18 em plus the bracket rule.
- Ground truth spells the missing glyphs (slash, overbars, ℓ) as the author saw them on the page image; none are in the text layer. The page has them as vector shapes. The page-reading step (outline/pageSource) does not expose vector rules or slashes; reading them would be a change outside this folder.
- RES-03 cannot reach 30/50 by export formatting alone: of the 28 born-digital tokens 21 are now hit, the 7 left need vector shapes. The 20 scan tokens need recognition (the OCR trial's PP-OCRv6 small got 27/50 with the old formatting; formatting fixes plus that engine could clear 30: product decision, not tested here).

## Round questions
1. Why was it needed? RES-03 sat at 20/50 because the export wrote equations in the order the text layer lists glyphs, not the order a reader sees them, and set spacing from the word list. The formatting loss (11 of 28 tokens in the born-digital paper) was larger than the recognition loss.
2. Why could it not have been right the first time? Round 2 fixed spacing with word-level rules (join brackets, join accents) tested on the equations visible then; stacked fractions, limits and the gutter merge only show up when a whole page region is compared with the page image. Spacing also has no single threshold (see dead ends), which only a per-token table of expected vs got makes visible.
3. What makes the next attempt a large step better? (a) The per-token table above: the 7 remaining born-digital misses are all vector shapes (slash, bars) or font quirks, so the next step is exposing drawn rules/paths from the page reader to the export (additive field on StructurePage) rather than more spacing rules. (b) The scan tokens wait on the OCR engine decision. (c) Run `--repair-units` and the two parked heuristics through an independent checker before turning them on.
