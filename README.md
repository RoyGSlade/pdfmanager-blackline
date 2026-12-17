# PDFManager

PDFManager is a shareable, browser-based PDF workbench from Underplain. It does
one job well: open a local PDF, make reversible edits, and export a verified new
copy without sending the document to an application server. It can also recover
printed tables as editable spreadsheets.

This is the MVP, not an Acrobat clone. The browser workflow is real and tested;
desktop packaging, redaction, certificate signing, and broad PDF
interoperability are deliberately outside this release.

## MVP scope

- Open a PDF from the file picker or drag and drop (up to 100 MB).
- Render pages locally, navigate thumbnails, zoom, and search extracted text.
- Inspect page dimensions, form fields, file size, and the source SHA-256.
- Add text, highlights, freehand marks, lines, rectangles, checkmarks, PNG/JPEG
  stamps, and electronic signature appearances.
- Fill supported AcroForm text, checkbox, dropdown, and radio fields.
- Undo/redo; reorder, rotate, duplicate, delete, and insert pages.
- Use **Fix** to mend a badly built form. *Repair the boxes only* keeps the
  page as it looks and splits boxes that copy each other, turns yes/no tick
  pairs into one-answer choices, turns tiny text boxes into tick boxes, adds
  boxes on blank lines and `[ ]` marks, names each box after its printed label,
  and fixes tab order. *Rebuild clean pages* also reads each page (OCR for
  scans) and redraws it with typeset text and straight lines, dropping scan
  specks. Both download a fillable PDF or open it in the workbench.
- Form boxes are filled in place, on the page where each one sits.
- **Sign** mode opens a form panel beside the page:
  - *Fields* lists every box by page in reading order, with the right control
    for each kind of box, a filter and a filled count. Clicking an entry jumps
    to its box and back. Boxes that share one name (typing in one fills all)
    are flagged and can be unlinked into separate boxes. Long answers shrink to
    fit their box (down to 6 pt) instead of being cut off.
  - *Auto-fill* keeps reusable profiles (personal details, education, up to
    five employers, references and usual yes/no answers) in this browser, with
    JSON backup and restore. It proposes values for empty boxes, marks them
    amber for review and applies them as one undoable step. *Fill blanks with
    N/A* covers strict forms. Social Security numbers are never saved.
  - Click-to-place text, ticks, crosses, today's date, signatures and initials
    anywhere on the page, for flat PDFs or lines that have no box.
- Old and broken forms are mended quietly on open and on save: broken box
  rectangles, dangling references, missing text styles and boxes without a type
  no longer stop a save.
- Use **Modern** to turn an old or scanned form into a clean, print-ready form:
  an editable outline of headings, text, fields, tables, choices and signature
  lines, a live preview, and HTML, Word-friendly and fillable PDF downloads,
  blank or pre-filled. Every line of the original text must have a place in the
  new form; anything missing is listed. An optional local AI (Ollama on this
  computer) can restructure it; it may only talk to `localhost`, and its answer
  is refused if it drops, repeats or changes any text. See
  [docs/REBUILDER.md](docs/REBUILDER.md).
- Use **Table** to recover rows from scanned or selectable-text PDFs, adjust
  columns, edit headers and cells, and download CSV or Excel.
- Export a flattened copy (answers burned in) or an editable copy (boxes stay
  fillable, offered when the pages are the original file's pages in order),
  reopen it in memory, validate its structure, page count and form, and confirm
  the retained source bytes still match their SHA-256 before enabling download.
- Use generated W-9, medical intake, and architecture fixtures without checking
  customer documents into the repository.

## Honest limitations

- Editable copies keep form boxes; placed marks and signatures go in as print
  stamps on top. Other editable annotation interchange is not claimed.
- Auto-fill is keyword matching on box names, tooltips and printed labels. It
  only proposes; check every amber box. Scans without a text layer give it
  names and tooltips only.
- Undoing an unlink restores the shared box, but the file you opened on disk is
  never changed either way.
- Encrypted PDFs, XFA, PDF JavaScript, existing certificate signatures,
  secure redaction, and complex form structures are not qualified.
- Form rebuilding is machine reading: words can be misread or dropped, bold,
  italics and underlines are not kept, and pictures and logos on rebuilt pages
  are removed. The result says how many phrases were hard to read; compare it
  with the original before sending it.
- Table recovery uses English OCR on scan-only pages and is designed for upright
  printed tables. Check flagged cells and account IDs against the scan. Use Excel
  when leading zeros matter since spreadsheet apps can reinterpret CSV values.
- The proof pass validates the generated bytes in memory. It does not prove how
  every third-party PDF reader will render the file or reopen the downloaded
  file from disk.
- Saved signatures are an explicit opt-in convenience stored unencrypted in the
  browser profile. Do not save sensitive signatures on a shared device.
- The app code has no document-upload or telemetry endpoint, and the PDF.js
  worker, image decoders and fonts are bundled locally. The only network call
  the app can make is the optional local-AI request, to `localhost` or
  `127.0.0.1` only, after you click for it. Browser extensions, the hosting layer,
  and the user's device remain outside the app's trust boundary.
- Browser memory and canvas limits still apply. This is not a signed desktop
  application.

## Run locally

Requires Node.js 22.13 or newer.

```bash
npm ci
npm run dev
```

Open `http://localhost:3000`, choose **Try Sample PDF**, or open your own file.
No API key or backend service is required.

## Offline on Windows

Use **Start PDFManager.cmd** from the installed local PDFManager folder. It
serves the bundled app on loopback. Keep that copy available for work documents:
some organizations restrict opening internal files on public domains even when
the browser handles the files locally. Follow your organization's policy.

## Deploy to donavencrenshaw.com

```bash
npm ci
npm run build:domain
npx wrangler deploy --dry-run
```

The domain build writes `dist-domain/` with Vite's
`/pdfmanager/` base. Its canonical and social links target
[donavencrenshaw.com/pdfmanager/](https://donavencrenshaw.com/pdfmanager/).
The default `npm run build` still produces a root build for offline
use. The GitHub Pages build can still set its own asset base.

The live apex serves the rest of the website from GitHub Pages. The supplied
Wrangler config is for a Cloudflare Worker route on the existing apex. Before
activation, verify that the apex record is proxied in Cloudflare, the GitHub Pages
origin is healthy through the proxy, and TLS is set to **Full (strict)**.
The route covers the workbench and forwards any other prefix match to the
existing origin. Keep the Worker first so the security headers apply to both
HTML and assets. Once ready, run `npx wrangler deploy` from an account
with access to the zone.

Verify that HTTP redirects to HTTPS, and that HTTPS returns the expected
canonical URL, Content-Security-Policy, X-Content-Type-Options and
Referrer-Policy headers. Open the sample, render its pages, and export a copy
in a fresh browser session. Also check the homepage and
`/underplain/pdfmanager/` through the proxy. Remove the Worker route to
roll back just the workbench.

## Quality gates

```bash
npm run check
npm run test:e2e
```

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | TypeScript no-emit check. |
| `npm run test:unit` | Vitest engine and utility tests. |
| `npm run test:e2e` | Playwright Chromium user-journey tests. |
| `npm run build` | Production Vite build. |
| `npm run check` | Typecheck, unit tests, and production build. |

The browser harness may need `npx playwright install chromium` once on a new
machine. GitHub Actions runs install, typecheck, unit tests, browser tests, and
the production build on every push to `main` and every pull request.

With standalone GitHub Pages enabled, pushes to `main` also build the app with the `/pdfmanager-blackline/` base path
and deploy `dist/` through the included GitHub Pages workflow.

## Repository map

```text
.github/workflows/  CI
.openai/             Sites deployment metadata
docs/                Architecture and testing contracts
public/              Static share assets
src/components/      Product UI by workflow
src/context/         In-memory editor orchestration and history
src/engine/          PDF inspection, rendering, composition, and verification
src/fixtures/        Generated, redistributable PDF fixtures
src/types/           Shared contracts
src/utils/           Hashing and coordinate helpers
tests/e2e/           Playwright journeys and manual compatibility charter
```

Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/TESTING.md](docs/TESTING.md). The larger post-MVP direction remains in
[V1_BUILD_PLAN.md](V1_BUILD_PLAN.md); it is a plan, not a claim about this build.

## Contribution rule

Keep UI components behind typed context/engine contracts. Every PDF behavior
needs a generated fixture or deterministic test, and every unsupported format
needs honest user-facing copy. Run `npm run check` and `npm run test:e2e` before
opening a pull request.

## License

MIT. See [LICENSE](LICENSE).
