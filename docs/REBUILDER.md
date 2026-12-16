# Modernize form

Modernize form turns an old PDF form (a scan, or a fillable PDF from years
ago) into a clean, print-ready template: HTML, a Word-friendly copy, or a
fillable PDF, blank or pre-filled. Every printed line of the original stays,
word for word. Open a PDF and press **Modern** in the left rail.

Everything runs in the browser. Nothing is uploaded. The optional local AI is
the only network call, it is off by default, and it can only reach this
computer.

## Offline mode (the default)

```text
readPageLayouts (formDoctor/reader.ts)     text runs + ruled lines per page
  + inspections.get(id).formFields         the form's own boxes
  -> extract.ts    source lines: printed text with its boxes, blanks and tick boxes
  -> classify.ts   blocks: heading, paragraph, field, kvTable, choice, signature, table
  -> coverage.ts   every source line in exactly one block, unchanged
  -> editor        structure list, preview, coverage banner
  -> renderHtml.ts / renderPdf.ts
```

All of `src/engine/rebuild/` is pure (no DOM) and unit tested in Node. The
editor lives in `src/components/rebuild/`.

**Reading.** `readPageLayouts(source, { read: 'auto', preferImageText: false })`
uses the PDF's own text where a page has it and runs the bundled Tesseract
reader on pages that don't. **Read the page images instead** forces the scan
reader for every page, for scans whose text layer is poor. Reading can be
cancelled.

**Lines** (`extract.ts`). Text runs are grouped by baseline, with a tolerance
relative to the font size. A printed line splits into cells on wide gaps, after
each answer, and between two questions on one line. Each cell is a
`SourceLine` with a stable id (`p2-14`, or `p2-14b` for its second cell); its
text is the printed words, verbatim apart from spacing. The form's boxes are
attached to the line they sit on, or to the line above or below (a second
writing line, a signature line over its caption). Without form fields, places
to write come from underscore blanks and ruled lines (Form Doctor's helpers).
On a fillable form, underscore blanks that no box covers also become places to
write, so a section the form's author left unfillable keeps its lines. Tick
boxes the text layer split in two (`YES [` and `]`) are joined. Running
headers and footers repeated across pages keep their first copy; later copies
and page numbers are left out and listed as left out.

**Blocks** (`classify.ts`), in order of precedence:

- *table*: a row of short column headings with rows of boxes, tick boxes or
  text under them; words left of the first heading become a column of row names.
- *choice*: a line with tick boxes, radio buttons, `[ ] Yes [ ] No`,
  `Yes [ ] No [ ]` or a bare `... Yes No`. Radio groups and yes/no are pick
  one; other check boxes are tick any. Follow-up lines (`If yes, when? ____`)
  join it as write-in lines.
- *signature*: a short line with "signature" and at most one box, paired with
  a date caption beside, below or further along the row.
- *field* / *kvTable*: a label with one box, or a run of them (two columns when
  most labels share their printed line with another). Captions under a blank
  (`(Last) (First) (Middle)`) join its label; a label printed over two lines
  joins too.
- *heading*: short, larger or all-caps text. Only the opening heading(s) are
  the title; each later heading starts a section.
- *paragraph*: everything else. Wrapped lines (same margin, or a hanging
  indent under a number) join into one paragraph; numbered items stay apart.

**Coverage** (`coverage.ts`) checks every source line: in no block (missing),
in more than one (duplicated), or in a block whose text no longer holds its
words as one unbroken run in order (changed). Words are used up as lines are
found in them, so two lines with the same words need the words twice, and a
block that prints a whole line (three words or more) a second time counts as
duplicated. Words split by a hyphen at the end of a line match either way
("employ-" + "ment" and "employ-ment"). It also lists form fields no block
uses. The banner shows the result, lists missing lines, and **Put them back**
restores them next to their neighbours. Lines the automatic version already
could not keep whole are reported as the reader's, not as the person's edits.

**Editor.** Select a block to edit its words, change its type, merge it with
the next (only when nothing would be lost), split it back into one block per
original line, move it, delete it, start a new section there, or join fields
into a two-column table. Undo and **Start over** are always there. The preview
is an iframe with `sandbox=""` and `srcdoc`: no scripts, no access to the
page. A hidden copy of it is measured so the preview can be as tall as the
form and scroll to the selected block; that copy has
`sandbox="allow-same-origin"` (still no scripts), because the page has to read
its height and positions. If no text at all was read, the banner says so and
offers to read the page images. **Blank / Pre-filled** switches
between an empty template and one showing the values typed into the original
form.

**Outputs.**

- HTML: one standalone file, no scripts or external files, every piece of text
  escaped. Letter pages with 0.6 in margins, blocks and table rows never split,
  headings kept with what follows, system fonts, underline slots, CSS tick
  boxes, signature lines.
- Word-friendly `.doc`: the same HTML with Office markup and tick characters.
- Print / Save as PDF: the HTML printed from a hidden frame with
  `sandbox="allow-same-origin allow-modals"` (no scripts), so the page can open
  the print dialog for it.
- Fillable PDF (`renderPdf.ts`, pdf-lib): letter, Helvetica, wrapped text, a
  block or table row never split across pages, table headers repeated, a real
  form field for every place to write or tick (text fields, check boxes, radio
  groups, signature line with a date field), the original field names where
  there were any. Pre-filled copies carry values with appearances. Characters
  the standard fonts cannot print are swapped for the closest plain ones,
  counted and listed; none are dropped silently.

## Local AI (optional)

A local model can propose a better structure. It never replaces the offline
version unless its answer keeps every line word for word, in order, once, with
its boxes beside the same words.

**Setup.**

1. Install [Ollama](https://ollama.com) and pull a model that handles JSON
   output well, for example `ollama pull llama3.1` or `ollama pull qwen2.5`.
2. Let the page call Ollama. Ollama only answers pages it trusts; add this
   site's address to `OLLAMA_ORIGINS` and restart Ollama:
   - Terminal: `OLLAMA_ORIGINS="https://your-site.example" ollama serve`
   - macOS app: `launchctl setenv OLLAMA_ORIGINS "https://your-site.example"`,
     then quit and reopen Ollama.
   - Linux service: `sudo systemctl edit ollama.service`, add
     `Environment="OLLAMA_ORIGINS=https://your-site.example"` under
     `[Service]`, then `sudo systemctl restart ollama`.
   - Windows: add a user environment variable `OLLAMA_ORIGINS`, then restart
     Ollama.
   For a local build use its address, for example `http://localhost:3000`.
   Several origins are separated by commas.
3. In Modernize form, open **Local AI (optional)**, tick **Use a local AI
   model**, check the address (default `http://localhost:11434`) and the model
   name, then press **Restructure with local AI**.

Settings are kept in `localStorage` under `pdfmanager_ollama_v1`.

**What is sent.** One `POST {address}/api/chat` with `stream: false`,
`options.temperature: 0`, `options.num_ctx` sized to the form, `format` set
to the JSON schema of the rebuilt form, a strict system prompt (copy every
line exactly, one block per line, only the given field names), and one user
message holding the extracted lines (id, page, text, the field names on the
line, counts of tick boxes and blanks) and the field list (name, type,
options). Not sent: the PDF, page images, typed answers, tooltips, positions.
Requests carry no cookies or referrer.

**What is checked.** The answer must be JSON that describes a form. Unknown
field names are removed and reported; a section name becomes a heading block
(or is dropped when it only repeats the heading under it). Lines are matched to
blocks from the words themselves (the ids the model wrote are not trusted):
lines and blocks are both taken in reading order, each line has to be one
unbroken run of a block's words that no other line uses, and every word of
every block has to belong to a line. The only words a block may add are an
option name the page does not print, when it is the box's own option value.
The answer is refused if a line is missing or reworded, if lines are out of
order (cells of one printed row may be grouped differently, as in
"Signature  Title  Date"), if it adds words, or if it prints any text twice.
Boxes are checked too: a field name has to sit on the line whose words name
it (or on a line with no words next to it), be the same kind of box (a place
to write, a tick box, a round button), and a round button's option has to keep
the value the automatic reading found beside that label and be one of the
field's own options. An answer that leaves out a box the automatic version
keeps is refused. Then the offline version stays, and the panel lists what was
dropped, out of order, added, repeated, or wrong with the boxes. A good answer
is applied as one step that Undo reverses. The call never follows a redirect,
and an answer from any other address is dropped unread. It times out after 10
minutes and can be cancelled.

**Address rules.** Only `http://` or `https://` addresses whose host is
`localhost` or `127.0.0.1` are accepted, checked with the URL parser
(`localhost.evil.com`, `localhost@evil.com`, LAN addresses and `file:` are
refused). The hosted site's Content Security Policy only allows
`connect-src 'self' http://localhost:* http://127.0.0.1:*`, so the browser
itself blocks any other address. Some browsers ask before a website may reach
this computer; allow it for the call to work.

## Privacy boundary

- The PDF, the page images, the scan reader and every output stay in the
  browser tab. Downloads are made locally (`Blob` URLs).
- The preview, measuring and print frames run no scripts (none of their
  sandboxes has `allow-scripts`).
- The only network call is the local AI, only after the user presses the
  button, only to localhost or 127.0.0.1, with the content listed above.

## Limits

- Coverage proves the new form holds every line that was *read*. If the scan
  reader misreads or skips words (underlined or faint print), the new form
  repeats the misreading. Lines the reader was unsure of are marked; compare
  them with the original. Prefer the PDF's own text when it is good.
- The words are kept as printed, including scanner mistakes in the original's
  text layer ("informat1on"). Fix them by hand in the editor if you want; the
  coverage banner then reports those lines as changed.
- Layout is rebuilt, not copied: logos, images, colours, fonts and exact
  positions are not kept. Complex grids, multi-column pages and text in
  margins may need fixing by hand (merge, split, change type, move).
- On a fillable form, ruled lines without a box are not turned into places to
  write (a section box's edge would look the same); underscore blanks are.
- A signature block always gets a date line, captioned "Date" when the original
  prints none.
- The PDF uses the standard Helvetica font, so characters outside Windows-1252
  are swapped (and listed). The HTML keeps them.
- The local AI is only as good as the model. Small models often reword or drop
  lines, and the answer is then refused.

## Tests

`src/engine/rebuild/__tests__/` covers line finding and classification on
synthetic pages (each block type, tables of tick boxes, wrapped and numbered
paragraphs), coverage (dropped, duplicated and edited lines), edits, HTML
escaping and print CSS, PDF field counts, pre-filled values and character
swaps, page breaks, and the local AI (address rules, request shape, verbatim
check, timeouts, cancel) with `fetch` mocked. `src/hosting/sites-worker.test.ts`
checks the Content Security Policy.
