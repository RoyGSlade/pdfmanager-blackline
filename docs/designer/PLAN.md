# PDFManager to document designer: plan

Status: plan and skeleton only (Dec 2026). No designer code until after the Focus beta on Jan 1, 2027.
Full plan with the architecture drawing: the Claude Doc "PDFManager to document designer: plan".

## Goal

Grow PDFManager from a PDF manager into a full editor, then a document designer: image generation and
placement, books, manuals, ads and web pages. Extraction, formatting and accuracy work keeps going in parallel.
"Any and all media" is the direction, not the first release.

## The rule that makes it modular

One core document model, and every lane is a module that only talks to that model.
Modules never call each other directly, so a lane can be added, swapped or parked without breaking the rest.

- **Core model** (`src/engine/design/`): grows from the extraction build-out's `src/engine/doc/model.ts`
  (where things sit on the page) and `src/engine/rebuild/model.ts` (what they mean). Adds frames, images,
  styles and page masters. Every element keeps a pointer to its source.
- **Module contract** (`src/modules/`): each lane ships a manifest (name, what it reads, what it writes,
  which commands it adds) and registers itself, the way `cli/commands/` is auto-loaded on the extraction branch.
  Same engine in the browser and on the command line, so agents can drive it headless.
- **No backend.** The browser app stays local-first. Heavy jobs (art, whole-book layout) run from the
  command line or on the ComfyUI machine.

## Lanes

| Folder | Lane | Spec |
|---|---|---|
| `src/modules/extraction/` | Extraction and OCR, adapter over today's engine | extraction rubric (430 pts) |
| `src/modules/content/` | Content graph and editorial QA | EDIT-01 to 06 |
| `src/modules/layout/` | Blueprint layout and typesetting | BP-01 to 06 |
| `src/modules/templates/` | Book and manual first, ads after | BP + UX goals |
| `src/modules/art/` | ComfyUI job client, art slots, Lock Style | ART-01 to 05 |
| `src/modules/export/` | Vector PDF and HTML, checked by Safe Save | BP-06 |

The EDIT/BP/ART/UX goals are the "Master Editor & Art Goals" tab of the rubric sheet in the
"pdfmanager data" Drive folder: 20 goals, 255 points. They get scored in `eval/designer/`.

## Phases

| Phase | When (rough) | What | Done when |
|---|---|---|---|
| 0. Ship first | Now to Jan 1 | Stardust v3.1 and Focus beta. This skeleton only. | Both shipped |
| 1. Clean the ground | First week of Jan | Merge the extraction build-out (`claude/project-thread-9qje7m`) into main; one project name in LHCmemoryS; rebase this branch | main holds the real engine |
| 2. Core model and contract | January | Model v1, manifest, registry; move 2 or 3 engine modules onto the contract | An extracted page opens in the model and exports back to PDF with Safe Save passing |
| 3. Book lane | February | Content graph, blueprint layout, vector PDF with bookmarks and TOC, tested on the Infinite Ages rulebook | One real Infinite Ages chapter laid out from a blueprint; EDIT and BP goals scored |
| 4. Art lane | After phase 3 | Art slot sends a ComfyUI job, Lock Style, laptop fallback under 8 GB | ART goals scored |
| 5. Ads and web | Later | New templates on the same layout and export lanes | Decided when phase 4 lands |

## Parked

- Video editing: a different product. If it joins, it joins as its own lane.
- Full web design: HTML export of a page, yes; a website builder, no.
- Chasing 95% extraction on Tesseract: the ceiling is roughly 365 to 380 of 430 without a better OCR engine.

## Owner decisions (Dec 18, 2026)

Donaven answered "yes to all" on Dec 18:

1. Set up this `designer/core` skeleton now, no real code until after Jan 1.
2. Merge the extraction build-out (`claude/project-thread-9qje7m`) into main in the first week of January, then rebase this branch onto it.
3. The 318-page book in the editor goals is the Infinite Ages rulebook. It is the test book for phase 3.
4. PDFManager is the one project name in LHCmemoryS (the board's PDFEditor key gets renamed through an LHCmemoryS board card).
5. Video editing and the website builder are parked until the book lane ships.
