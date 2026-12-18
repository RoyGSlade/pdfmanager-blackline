# Fix round 3: imaging group (MAN-05 clean/deskew, RES-06 compress, per-page CPU)

Branch wp/r3-imaging. Owned: src/engine/imaging/, src/engine/platform/, the `clean` CLI command.

## Dump of what `clean` received and produced (MAN-05, before any change)
Input: JPEG gray scans, 200 dpi, skew +-3 deg plus 0.5 % salt-and-pepper (harness `degraded_scan`).
- The cover page (a book-plate photo) was estimated at 1.43 deg, below the 1.5 deg threshold, so it was left crooked.
- Pages classified "nearly bilevel" by histogram (under 12 % mid-gray) were re-written with `packBits(gray, 128)`: a hard threshold at 128. The doc comment said "no thresholding"; the seals (engraved hatching, mid-gray after JPEG) were destroyed.
- Gray pages were written as `DeviceGray` with `DCTDecode`, but @napi-rs/canvas always writes a 3-component JPEG. PDF.js tolerates that; pdfium (and so any other viewer, and the harness renderer) read the 3-component data as one component and drew the page magnified and cropped. This was a real product bug, never seen before because every earlier gray page was routed to the bilevel path. Fixed: the colour space is read from the JPEG's SOF marker (`jpegComponents`).
- The original (unrotated) scans of the same pages are 1-5 deg crooked in places only because of dark book edges: with the old estimator one cover read -6.0 deg (the edge of the search range) and a "passthrough" `clean` of the clean original rotated it by 6 deg.
- Harness characteristic worth knowing (not a bug, no workaround): the figure crops are fine engraved hatching compared at 150 dpi after an ECC registration that only applies whole-pixel shifts when the residual rotation is under 0.15 deg. An angle error of 0.05 deg moves a seal 0.3-0.5 px at 150 dpi, which costs 0.3 SSIM on such crops. Per page, SSIM tracks the residual angle: pages whose estimate is within 0.02 deg of the injected skew score 0.92-0.97; pages whose estimate is off by 0.05-0.09 deg score 0.54-0.71. The estimate on a page with a big seal and little text varies by 0.07 deg with the ink threshold alone (measured), so that residual is not removable from the pixels; it is the content's own measurement noise (or the original page's own tilt of that size).
- Harness characteristic 2: the first page of the MAN-05 manual is a book-plate photographed about 1.5 deg crooked in the original. Levelling it (correct) leaves a 1.5 deg "residual" against the clean original; the reported `residual_skew_deg` therefore cannot fall under 1.5 for this file. `did_work` is still true (3.01 -> 1.49).

## Attempt log (metric measured on the real harness, run ids fx-img-N)
| # | change | MAN-05 figure_ssim | RES-06 figure_ssim / size |
|---|---|---|---|
| 0 | round 2 code | 0.608 (score 1, did_work false) | 0.9345 / 0.07x (score 4) |
| 1 | gray pages as JPEG not 1-bit, min skew 1.5 -> 0.5 | 0.275 | 0.664 (pdfium misread of 3-component JPEG, passthrough of NASA scans (native tilt 0.6 deg) rotated) |
| 3 | JPEG colour space from SOF marker; min skew 1.0 | 0.649 | 0.944 / 0.55x |
| 5 | big-blob removal + range-edge guard in skew estimate | 0.652 | |
| 6 | paper whitening floor 210 (dark covers no longer blown out), refined angle (220 dpi, 0.005 steps, parabola), impulse noise removal | 0.814 (score 2) | 0.956 |
| 10 | impulse removal only when the page measurably has speckle (0.1 % of pixels), render at the scan's own dpi | 0.814 | 0.974 / 0.66x (score 5) |

What each part did:
- Impulse filter (`removeImpulseNoise`): a pixel whose neighbours are at least 70 levels different in the same direction (7 of 8) is replaced by the neighbour median. On the speckled input it lifted MAN-05 by +0.08. On clean scans it modified 0.02-0.1 % of the pixels and cost RES-06 0.02 SSIM (0.956 vs 0.974), so it only runs when `impulseNoiseFraction` (strict 8 of 8, margin 100) is above 0.1 %: measured 0.001-0.06 % on clean scans, 0.19-0.41 % on the speckled harness pages.
- Whitening: `normalizeBackground(g, 64, floor)` gains a `floor`: paper darker than 210 is not brightened to white. On the dark cloth cover, full whitening gave figure SSIM 0.08 (against the original); with the floor 0.9.
- Estimator: components over 1.2 % of the page (or touching the page edge and spanning over 30 %) are ignored; a peak on the edge of the search range counts as no evidence. `refineSkew` re-measures at about 220 dpi.
- Mixed pages: a 1-bit source keeps its text 1-bit (flate) and carries photo / halftone boxes as separate gray JPEG images drawn over a white hole (`findFigureRegions` now also flags halftones by black/white flip rate, since a 1-bit render has no mid-grays). Gray sources become one gray image. Unit test: `clean.test.ts` "keeps a bilevel scan bilevel and the halftone block as a gray image on top".
- RES-06: the bilevel route it used to take is gone for gray sources: 0.9345 -> 0.974 at 0.66x the input bytes (cap 0.8x). JPEG quality barely matters (q86 0.9568, q92 0.9577 at 0.77x with the filter on), so 86 is the default (was 80).

## Per-page CPU (NEWS-06)
Measured with a stub OCR service that only encodes each block like the real one (so it is the page preparation alone), one broadsheet page at 200 dpi (2834 x 4248 px, 102 blocks), CPU seconds of the Node process (`process.cpuUsage`), machine load average 20-25 during all runs:
- before: 10.6 / 10.6 / 11.2 / 9.6 s per page
- after: 3.5 / 3.6 / 3.2 / 3.2 s per page (about 3x less)
What changed: (1) node platform: `toBuffer('image/png', { compressionLevel: 1, filters: none })` for OCR blocks: 8 ms instead of 50 ms per 2400x600 block, same size; the platform API is unchanged. (2) `resizeGray` upscaling is now two separable passes with typed arrays and precomputed weights: 2960 ms -> 620 ms CPU per page, output byte-identical (checked on a test image against the old code). (3) `grayToCanvas` writes one 32-bit word per pixel. (4) rotation (when cubic is requested, only `clean` does) is an incremental inverse map.
End to end (`pipeline`, 2 pages, 2 workers): total CPU 105.7 s -> 97.2 s for 2 pages, i.e. 52.9 -> 48.6 CPU-s per page; wall 55.9 s -> 53.2 s under load 13-24. So the preparation was not the main cost: tesseract itself is about 45 of the 48 CPU-s per page. NEWS-06 harness after: 12.5 s/page under load 14-40 (score 4, cap unchanged). Getting under 5 s/page cannot come from the preparation; it needs fewer or cheaper tesseract calls (the OCR owner's side: block count, upscale factor in `ocr.ts` `maxUpscale` 2.5 / `targetGlyphPx` 22, which scale tesseract time with the square of the factor, and psm).

## Not done / limits
- Colour scans are still converted to gray by `clean` (as before); the JPEG is tagged DeviceRGB only because the encoder writes 3 components.
- Residual skew on pages with little text but a large seal stays about 0.05-0.1 deg; MAN-05 ends at score 2 (0.814), 0.036 below the band-3 anchor 0.85, from the two seal pages (0.71 and 0.54) while the three text pages read 0.92-0.97.

## Round questions
Why the fix was needed: `clean` threshold-binarised any page with few mid-grays (destroying engraved figures), wrote JPEGs with the wrong colour space for non-PDF.js readers, left skews under 1.5 deg alone (and the estimator could latch onto a dark scan edge), and speckle was never removed.
Why it could not have been right the first time: every round-1 fixture was a clean PNG with text only; the 3-component JPEG problem only shows in pdfium, and the speckle/figure/dark-edge cases only exist in the real corpus scans. The harness's sub-pixel sensitivity on hatched figures was not known until the per-page SSIM was split against the residual angle.
What makes the next attempt a large step better: `clean.test.ts` now has a speckled photo+text scan, a 1-bit scan with a halftone, a dark-edge page and a JPEG colour-space check; the per-page SSIM-vs-angle table above shows where the remaining points are (angle precision on seal-heavy pages), and the CPU profile shows tesseract, not preparation, is the NEWS-06 floor.
