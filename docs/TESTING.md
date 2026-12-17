# Testing strategy

## Executable gates

```bash
npm run typecheck
npm run test:unit
npm run test:e2e
npm run build
```

`npm run check` runs typecheck, unit tests, and the production build. Playwright
is separate so local contributors can run fast checks without launching a
browser; CI runs both.

## Current automated evidence

Vitest covers:

- SHA-256 known vectors and typed-array slice handling;
- coordinate round trips at 0, 90, 180, and 270 degrees, form boxes on pages
  with an offset CropBox, and overlays turning with their page;
- PDF page selection, reorder, rotation, and flattened overlay export;
- source-byte immutability;
- structural output reopen and typed invalid-input failures;
- forms (`src/engine/forms/__tests__/`): sanitizing, reading order, unlinking,
  auto-fit, both export paths, and regressions for pre-filled answers with
  stale appearances, characters Helvetica can't encode, widgets without
  `/Subtype`, broken boxes nobody touched, marks over boxes with a background,
  CropBox geometry, inline streams and object streams, and the proof wording;
- editor history under StrictMode (`src/context/__tests__/`): one undo per
  edit, undoing an unlink relinks, source swaps that race with typing,
  closing or a second document, and page turns moving overlays.

Playwright covers:

- the explicit home-to-sample workbench journey;
- primary mode navigation and the privacy dialog;
- proof-pass export, browser download, and reopening the downloaded PDF.

By default, Playwright starts the local Vite server. Set `PLAYWRIGHT_BASE_URL`
to exercise an already-deployed build instead:

```bash
PLAYWRIGHT_BASE_URL=https://roygslade.github.io/pdfmanager-blackline/ npm run test:e2e
```

```powershell
$env:PLAYWRIGHT_BASE_URL = 'https://roygslade.github.io/pdfmanager-blackline/'
npm run test:e2e
Remove-Item Env:PLAYWRIGHT_BASE_URL
```

All PDF fixtures are generated from source. Do not commit customer documents.

## Manual compatibility charter

The remaining manual matrix lives in
[`tests/e2e/smoke.spec.md`](../tests/e2e/smoke.spec.md). Prioritize:

1. file picker and drag/drop failures;
2. multi-page reorder/rotate/duplicate/delete export;
3. text, drawing, image, and signature coordinate fidelity;
4. supported AcroForm value flattening;
5. output rendering in PDF.js, Edge, Adobe Reader, and another independent
   reader;
6. memory and responsiveness at the 100 MB input limit.

Encrypted, signed, XFA, scripted, and redaction workflows are negative
tests until their implementations and acceptance criteria exist.

The [spreadsheet acceptance checks](PDF-TO-SPREADSHEET.md) cover raster and
selectable-text PDFs, layout correction, and CSV and Excel downloads.

## CI contract

`.github/workflows/ci.yml` uses Node 22, installs with `npm ci`, installs the
Playwright Chromium runtime, and runs typecheck, Vitest, Playwright, and the
production build. A failing gate blocks the build from being treated as
shareable. The Pages workflow repeats the release checks, deploys the static
artifact, and runs the same Playwright PDF journey against the resulting public
URL.

## Failure invariants

- Invalid input cannot replace or mutate the active source.
- Delete cannot remove the final page.
- Export must reject missing/duplicate sources, invalid page references,
  unsupported image data, and invalid ranges with typed errors.
- A passing proof report requires a parseable output, expected page count,
  non-empty bytes, and unchanged source hashes.
- UI copy must not claim editable annotations, encryption/signature support,
  recovery, secure signature storage, or cross-reader fidelity without tests.
