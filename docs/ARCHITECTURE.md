# Architecture

## System boundary

PDFManager is a client-only React application built with Vite. There is no
application backend, database, account system, or native helper. Source PDF
bytes, the virtual page graph, overlays, and form values stay in browser memory
for the editing session.

```text
HomeHub -> EditorContext -> virtual pages / overlays / history
                         -> pdfRenderer (PDF.js + bundled worker)
                         -> pdfEngine (pdf-lib composition + proof report)

Shell -> ContextStrip / DocumentCanvas / PageThumbnailSidebar
      -> PageLoomContactSheet / export and information dialogs
```

## Module boundaries

- `components/` owns presentation and input. It uses `useEditor()` instead of
  manipulating PDF bytes directly.
- `context/EditorContext.tsx` owns document lifecycle, selection, in-memory
  state, edit history, search, and the opt-in local signature list.
- `engine/pdfRenderer.ts` owns PDF.js parsing, canvas rendering, text extraction,
  annotations, caching, and the bundled worker URL.
- `engine/pdfEngine.ts` owns inspection, input validation, immutable source
  copies, virtual-page materialization, flattened overlay/form export, typed
  errors, and verification reports.
- `engine/formDoctor/` owns form repair and page rebuilding. `layout.ts` (pure:
  line finding from pixels, splitting text into words, blanks and tick boxes),
  `formRepair.ts` and `pageRebuild.ts` (pdf-lib, no DOM) are unit tested in
  Node; `reader.ts` is the browser half that renders pages with PDF.js and reads
  scans with the bundled Tesseract worker.
- `types/` defines the contracts crossing those layers. `fixtures/` creates
  redistributable PDFs used by the product and tests.

## Data flow

1. The browser reads a selected `File` into a `Uint8Array`.
2. Inspection clones and hashes those bytes, parses document metadata, and
   creates virtual `PageNode` records.
3. PDF.js renders cloned bytes. User operations change the page graph and
   overlays, not the source byte array.
4. Export validates source IDs, pages, coordinates, overlays, and settings;
   composes a fresh PDF; then flattens supported form values and marks.
5. Verification checks the PDF header, reopens the output, checks page count and
   non-empty bytes, and hashes every retained source again.
6. Only a passing report enables the browser download.

## Trust and failure boundaries

- SHA-256 requires Web Crypto. There is no counterfeit non-cryptographic
  fallback; verification fails if real SHA-256 is unavailable.
- PNG and JPEG are the only supported image/signature export formats.
- Files larger than 100 MB are rejected before parsing in this MVP.
- Encrypted, signed, XFA, scripted, and malformed documents are unsupported or
  unqualified and must fail without mutating retained source bytes.
- Opted-in saved signatures use unencrypted `localStorage`. Session recovery is
  not implemented and is not advertised.
- The app has no document-upload or telemetry code. The PDF.js worker and fonts
  are local build assets, but extensions and host infrastructure remain outside
  the app's control.

## Next modular cuts

1. Extract pure editor transitions into a reducer with transaction-level
   history tests for pointer gestures.
2. Put inspect/render/export behind a `PdfAdapter` interface.
3. Add a redistributable compatibility corpus for forms, rotations, annotations,
   malformed inputs, and large files.
4. Prove cross-reader output before offering editable annotations.
5. Keep any future desktop filesystem access behind a narrow typed boundary.

## Forms

Fill & Sign works on the form inside the PDF; everything stays in the browser.

- `engine/forms/` holds the form logic, pure or pdf-lib only:
  - `sanitize.ts` mends what makes pdf-lib crash on old forms: dangling
    annotation and kid references, indirect or reversed `/Rect`s, boxes without
    a page, text boxes without a style, wrong-kind entries, widgets without
    `/Subtype` (given `/Subtype /Widget`), appearance entries that point at
    nothing (dropped, so the box is drawn afresh) and a `/Kids` that isn't an
    array (rebuilt from the objects whose `/Parent` is the field). It also
    rewrites text styles written with escape codes and moves streams written
    inline inside another object out into objects of their own (neither counted
    as a repair). An inline stream can't sit inside a compressed object stream,
    which is where pdf-lib puts the widget that holds it: Poppler (Evince,
    Okular) then reported "Form field child is not a dictionary" for 21 boxes of
    a real 7-page application form. `isWidgetAnnotation` is the one widget test
    shared by the sanitizer, the flattener and the proof. Form Doctor uses the
    same sanitizer.
  - `inventory.ts` lists every box by page in reading order (top to bottom,
    then left to right; tops within 60% of the smaller box count as one row)
    and makes labels from the tooltip or the raw name.
  - `unlink.ts` gives each box of a shared name its own field ("Name (2)"...),
    keeping its rectangle, look, flags, value and the field's actions (`/AA`,
    merged with the box's own; a box that now calculates joins `/CO` right
    after its field). Each checkbox keeps its own ticked state. Radio groups
    are never linked.
  - `autoFit.ts` picks the largest size up to the box's own that fits the
    answer: never larger, 6 pt at the least, flagged when it still overflows.
    The page boxes use the same numbers, so screen and export agree.
  - `fill.ts` writes answers, fits them and draws fresh appearances, then, for
    a flattened copy, burns each box's appearance into the page. An answer
    equal to what the file holds is never rewritten. Redrawn: fields whose
    answer changed, boxes without an appearance, every text and choice box
    that shows an answer (a form pre-filled by a tool that only set `/V` has a
    stale, often empty, appearance) and, when the file sets `NeedAppearances`,
    every text and choice box. Checkboxes and radio buttons keep their own look
    with `/AS` pointed at the state `/V` names. Characters Helvetica can't
    encode are drawn as "?" but kept in `/V`. `NeedAppearances` is removed only
    when every box was drawn faithfully; otherwise it is set so readers redraw
    from the stored answers. Only a box whose answer the user changed and that
    can't be drawn fails the proof ("Answers Drawn"); an untouched box that
    can't be redrawn keeps its old look and is listed as information.
  - `marks.ts` holds the tick, cross, date and text geometry shared by the page
    view and the exporter.
- Where the sanitizer runs: on inspection (a private parsed copy; the retained
  source bytes stay byte-identical and are re-hashed by the proof pass), in
  unlink before saving the new bytes, and in both export paths before filling.
- Unlinking swaps the source through `replaceSourceBytes(sourceId, bytes,
  { description, renamed, fixes })`, which re-inspects the new bytes, keeps the
  values typed into every open document, copies the old text or choice value
  to every new name, and gives each split checkbox the state read back from the
  new bytes unless the user changed the old value. The swapped-in source keeps
  `originalSha256` (the file as opened) and counts `boxFixes`; the proof,
  export footer, document info and Fields tab say "your file on disk is never
  changed" and how many box fixes the working copy carries.
- History (`EditorContext`): the project state, inspections and history live in
  refs (React state mirrors them for rendering), so callers that resume after
  an await build on the latest state and no history step is recorded inside a
  React updater (StrictMode runs those twice). Each entry carries pages,
  overlays, answers, the sources and their inspections, so undoing an unlink
  relinks the boxes. Up to 35 entries.
- Pages are measured by their visible box: the CropBox clipped to the MediaBox
  (`pageViewBox`, what PDF.js renders). Inspection reports its size and its
  lower-left corner (`pages[i].x/y`); the page view subtracts that corner from
  widget rects (`widgetDisplayRect`), and `displayFrame` maps overlays onto it.
- Overlays (`OverlayObject`) are in points from the top-left of the page as
  displayed, after its own and any added rotation. Turning a page turns its
  overlays with it (`rotateOverlay`: shapes and drawings turn, text, marks and
  signatures stay upright on the same spot). `drawOverlaysOnPage` maps that
  frame back onto the page for both export paths.
- Export (`ExportSettings.flattenForms`):
  - Flattened (default): every source is filled and flattened on its own copy,
    then pages are copied into a new file. No boxes remain; the proof checks
    that no widget is left.
  - Editable: only when the pages are exactly all of one source's pages in
    their original order (rotation allowed, the whole document, none removed;
    see `editableExportBlocker`). The source copy is filled in place, so the
    form survives; the proof checks the reopened form still has the same number
    of fields. Widgets paint over page content, so a mark drawn into the
    content would hide under a box with a background (`/MK /BG`). Each overlay
    is instead drawn (by the same code) into its own Form XObject and placed in
    a printable, read-only, locked `/Stamp` annotation covering just the mark,
    appended after the widgets in `/Annots` (`stampOverlaysOnPage`); the proof
    checks they are all there ("Marks On Top").
