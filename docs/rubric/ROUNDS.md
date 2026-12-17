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
