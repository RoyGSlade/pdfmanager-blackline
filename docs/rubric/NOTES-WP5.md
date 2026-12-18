# WP5 notes: forms and redaction

All numbers are "measured (own check)" on this machine unless stated; scripts were scratch (not in the repo, not in eval/).

## What exists
- `src/engine/fielddetect/`: `vector.ts` (ruled lines and boxes read from the page's drawing operators via PDF.js), `detect.ts` (cell finder by flood fill between rules, tick boxes, comb runs, write-on lines, "$" amount lines, label naming), `raster.ts` (pixel rule fallback for scans, reuses Form Doctor `findRules`), `page.ts`, `fillable.ts` (names, AcroForm writer, XFA removal), `verify.ts` (validity, overlaps, bounds). No form-specific tables; never reads an existing form.
- `src/engine/forms/flattenBatch.ts`, `fillBytes.ts`: flatten to a locked PDF plus values; fill with values or synthetic answers. Reuses `fillForm` / `flattenForm`.
- `src/engine/redact/`: content-stream tokenizer, font reader, text/image interpreter (`textmap.ts`, recurses into form XObjects), patterns, `redact.ts`, `verify.ts`, `annotate.ts`.
- CLI: `flatten`, `flatten-batch`, `make-fillable`, `fill`, `roundtrip`, `redact`, `annotate` (see `docs/rubric/CLI-WP5.md`). `cli/lib/browserRoundTrip.ts` drives headless Chromium with the PDF.js form viewer.
- Tests: `src/engine/fielddetect/__tests__`, `src/engine/redact/__tests__`, `src/engine/forms/__tests__/flattenBatch.test.ts`, `cli/wp5.test.ts` (all generated fixtures). `npm run typecheck` and `npm run test:unit` pass (31 files, 301+ tests).

## Measured
FORM-01 field detection (originals flattened with our `flatten`, ground truth = original AcroForm boxes read with pypdf, detector sees the flat page only). "Centre-cover" = share of original boxes whose centre lies inside a detected slot; F1 at IoU 0.5 in brackets.
- W-4 0.94 (0.84), W-9 0.83 (0.59), 1040 0.87 (0.87), 1040 sa 0.91, sc 0.95, se 0.91, 1099-NEC 0.96, 1099-MISC 1.00, 941 0.94, W-2 0.82, 4506-T 0.45, 4868 0.71. All 20 forms: centre-cover 0.885, F1 0.68. Result does not change when flattened widget backgrounds are ignored (0.878 vs 0.885 on the three named forms), so it does not lean on the tint.
- So the 90% bar is met on W-4 only; 1040 (0.87) and W-9 (0.83) are just under. Not claiming 5/5 for FORM-01.
- Overlapping widgets: 0 on all 20 (the command refuses to write otherwise). XFA: removed.
- FORM-02 round trip: 20 of 20 generated forms, 2,002 values (text, comb, check boxes) intact after fill, save in headless Chromium (PDF.js viewer) and re-read with pdf-lib and with pypdf.
- FORM-05 fidelity: min page SSIM at 150 dpi: flatten vs original as a viewer shows it 0.997 to 0.9998 (941, 8949, 4506-T, W-4, 1040); fillable vs flat page 1.0 (widgets undrawn) and 0.989 to 1.0 (widgets drawn). Page counts equal.
- FORM-06: flatten-batch on 10 forms with synthetic values: 0 `/AcroForm`, 0 widgets, values visible in pdftotext 8/8 except fields with a short MaxLength (value truncated by the field, same in the JSON). Output byte-identical across two runs.
- FORM-04: planted SSN, EIN, account, routing, comb value, signature field, annotation, title/subject on a generated filled form, its flattened version and a scan with a hidden text layer: all verified clean by the engine, and by pypdf text, pdftotext, pikepdf object dump and raw bytes (checked separately). 10 planted values in each of 1099-NEC, 1099-MISC, W-2 (pypdf-filled): all cleared, XFA dropped.
- MAN-06: handbookforunite (16 pp scan with hidden layer), keywords "service,regulations": 379 raw matches before de-duplication fix, then verified clean after OCR re-read (88 s). provisionalinst (38 pp), keywords public/Google/domain/materials/provisional: 36 matches, verified clean, 64 s (includes a logo image the text layer did not hold).

## Does not work / limits
- Detection: cells whose slot has no printed line at all (IRS "MM/DD/YYYY" placeholders, "label then open space" inside a cell, 4506-T signature/phone areas) are missed. IRS gives some table cells a field only in the lower half (8949), so IoU is low there while the centre is covered. Signature lines are detected as text slots although the IRS forms have no field there (counts as extra).
- Names are the nearest printed words; amount rows sometimes get a clipped text label.
- Redaction: boxes for hidden-layer text on scans are only roughly placed, so pages of scans are OCR'd (about 3 s per page, 2 workers) and both box sets are used. Scanned pages with matches are re-rendered at 200 dpi (quality drop, all images on that page replaced). Very common words as keywords ("the") fail verification on OCR noise; a failed proof writes nothing by design. Vertical text and Type3 fonts are not followed.
- Verification by OCR cannot prove absence of what OCR cannot read.

## Dead ends and lessons
- Raw-byte regex scan for digit patterns false-fires on xref offsets and font glyph tables ("0123456789"); the proof scans exact matched values in bytes/streams (skipping font programs) and runs patterns only on text, strings and OCR.
- Whole-page pixel rules needed virtual walls at the content edges (open table sides); a stray short rule moved them until edges required 3 shared rule ends.
- Why rounds were needed: first detector cut cells too tall and ignored "$" lines; fixed by band-under-label and row splitting. Next time: start from the miss list per form, not eyeballing.

## For the orchestrator
- New dependencies: none. (Uses existing pdf-lib, pdfjs-dist, @napi-rs/canvas, @playwright/test; Chromium needed for `roundtrip`.)
- Model change requests: none (`Box`/`Word` used as is).
- Extra files outside owned folders: `cli/lib/wp5io.ts`, `cli/lib/browserRoundTrip.ts`, `cli/wp5.test.ts`, `cli/README.md` rows.

## Review round 1 (redaction): R1, R2, R3
Findings from `REVIEW-R1-REDACTION.md`. R1 was blocking: a redacted scan kept the original, unredacted image in the file while the proof said "verified clean".

**Why it happened.** When a page's pixels were replaced, the new page render was added to the page resources but the old resource dictionary was copied over whole, and only the `Do` operators were removed from the content. The image object stayed referenced from `/Resources`, so `pruneUnreachable` kept it. The proof could not see it: `verify.ts` skipped DCT/JPX/JBIG2/CCITT streams and only OCR'd what a page paints.

**Why it was not caught the first time.** The tests checked the redacted page (text layer, rendered OCR) and a PNG scan fixture. Nothing looked at image objects the page no longer painted, and the fixture used a Flate PNG whose bytes the stream scan could decode and string-search. The proof was written around "what does the page show", while the promise was "what is in the file".

**What now prevents it.**
- Resources are pruned with the content: on a page whose pixels are replaced, every image object is removed from the page resources and from the (cloned) form XObjects that lost an image paint; inline images go with their operators. A shared form is cloned for the redacted page, other pages keep the original (test: shared form on two pages).
- `verify.ts` has a check named `embeddedImages` that does not depend on what any page paints: every image stream among the file's objects, plus every inline image in page, form and pattern content, is rendered alone (PDF.js decodes DCT/JPX/JBIG2/CCITT/Flate) and read with OCR; a target or literal match fails the proof. An image that cannot be decoded fails the proof when any page had a pixel redaction (PDF.js skips a broken picture silently, so the check asks it for the decoded picture object).
- Fail closed on reuse: image objects that sat under any redaction box are recorded; if one is still reachable from anywhere in the output (e.g. painted on another, unredacted page) the proof fails and nothing is written.
- Tests: `src/engine/redact/__tests__/review1.test.ts` (JPEG scan with no text layer, exactly one image object left and none DCT; image reused on an unredacted page; undecodable image; inline image under a box; shared form XObject).
- R2: the interpreter now records every painted path (fill, stroke with line width, shading as "everything") with its box. A box that overlaps any painted path, like one that overlaps a picture, makes the page render and the covered path operations (construction plus painting) are removed from the content; the render goes underneath, the black boxes on top. Shadings count as covering the whole page (the clip is not tracked), so a page with a shading and a redaction is always re-rendered. Cost: a redaction over a page background rectangle also re-renders that page (at 200 dpi, text stays real).
- R3: a run of removed glyphs inside a TJ becomes one displacement that is the advance plus 1.5 pt each side (the box padding), not the exact advance; the black box is padded 1.5 pt horizontally and 15% of the size (at least 1 pt) vertically. Honest limit: the box itself still shows the width of what was removed, and text after the run moves right by 3 pt.
- Raster pages are now rebuilt from the original content in one pass (the previous two-pass edit re-read its own black boxes).
- Not measured: OCR of small images (< 24 px or < 1500 px area) is skipped and reported as "too small to read"; Tesseract on a tight crop of a native-resolution picture sometimes misreads one digit (so OCR-found targets inside pictures are best-effort, the removal of the picture is what protects).
