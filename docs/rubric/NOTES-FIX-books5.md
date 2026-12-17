# Fix round 5: books (BOOK-06 bookmarks for scanned books; shared heading code)

Branch `wp/r5-books`. Before = round 4 official run (BOOK-06 bookmark_f1 0.638, precision 0.55, recall 0.759, n = 29, score 3).
Held-out rule kept: the two answer-key books `gospelwoeslents01hallgoog` and `nationalelectric00ayle` were never opened, rendered or read by me. The harness ran the CLI on them (it does that for every BOOK-06 run) and I read only its aggregate numbers, three times, never their outputs. Development used the 19 files of NOTES-WPH 4d/4e (their cached OCR reads, so each experiment took 2 s) plus the two tuning books.

## What was built

1. `src/engine/outline/body.ts`: a body-versus-heading decision from structure, no word lists. Applied as a veto on lines the scorer already accepted (`bodyReason`) and as three document-level checks (`bodyFilter`). Rules (name = the switch used by `PDFMANAGER_BODY_SKIP`):
   - `table-row`: two or more other cells on the line's own row (Fowl | 600 lbs. | $1.00).
   - `shares-row`: text close beside it on the same row (a run-in label "PERSONNEL. Adults and young ...", a body line read in fragments). Capital display lines beside each other (two pages of a spread) are exempt.
   - `fragment-of-row`: pieces of one row that together fill the column and include lower-case text.
   - `numbered-plain`: a number plus capitals with no size, space or centring (drill commands "3. MARCH.").
   - `unfinished`: a line stopping on a comma or a dangling "and/of/the" (not for keyword/numbered lines).
   - `byline`, `next-continues` / `continues-prev` (a paragraph runs through it), `full-width` and `numbered-sentence` (a numbered paragraph opening read as a heading).
   - `contents-list`: a page that starts three or more "CHAPTER ..." headings is a contents list.
   - `running-head-echo`: a small heading at the page edge whose text is (nearly) a chapter heading or a larger heading within 8 pages.
   - A recall rule (inside the scorer): a short centred capital line alone on its row, over left-aligned paragraph lines, gets +1.5 (`centred-caps-alone`). This fixes the 4e follow-up on manualinteriorg p13 (small centred heading above a numbered paragraph: "DETAILS AND ROSTERS." is back) and found five more real sub-heads in the same two books (TROOP STABLE GUARDS., GUARD MOUNTING., OCCUPANCY TRESPASS., ...).
   Vetoed lines still count towards the existing "five candidates on a page is a table" rule (without that, removing a candidate made a target-card page look clean and let the scanner-target lines in).
2. `boilerplate.ts` (default ON, the 4e imprint follow-up): four entries, each with where it appears beyond this corpus: company name ending the line ("HAWN CORPORATION"), street address, postal zone ("Washington 25, D. C."), public-library stamp; `gpo` now matches "printing office" without "government". Lines thrown out by boilerplate also count for the five-per-page rule.
3. Option `bodyModel` / `BODY_MODEL_DEFAULT` in `headings.ts`: **OFF by default** (see the result below). `PDFMANAGER_BODY_MODEL=1` turns it on for a run (for harness measurement); `PDFMANAGER_BODY_SKIP=rule,rule` turns single rules off (for the independent per-rule check); `PDFMANAGER_BODY_DEBUG=1` prints every veto with its reason.
4. Tried and dropped: a one-word veto (a single capital word needs a series of at least four centred capital headings on three pages). It removed STORY, GRAIN, STREET, EXISTING, TRACKING, TAXATION on the 19 files but also the one-word cover titles GRADUATION and PROGRAMME. of a tuning book (BOOK-06 harness went 0.667 -> 0.610 with it). One-word lines cannot be separated from one-word titles by structure.

## Measured on the 19 files (own check, one reader: me, judged against the 4d/4e checker lists plus my reading of the titles; page images looked at: the handbook spread p7-p9, the CAT poultry/transmittal pages, the interior p13 line dump, hawn p76 line dump, headgear p32)
The judgement is fitted to these files, so these are development numbers, not independent ones. Right = not on my wrong list; the wrong list reproduces the checker's count (138 right of 221 against the checker's 135 of 218).
| state | bookmarks | right | wrong | precision |
|---|---|---|---|---|
| round 4e code | 221 | 138 | 83 | 0.62 |
| + imprint entries (default ON now) | 214 | 138 | 76 | 0.65 |
| + body model (OFF by default) | 183 | 140 | 43 | 0.77 |
The imprint entries removed 7 wrong bookmarks, no right one (HAWN CORPORATION, the Fillebrown street line, the USDA letterhead, the NYPL stamp, WASHINGTON PRINTING OFFICE, and two scanner-target fragments by the five-per-page effect). The body model removed 31 more bookmarks, 5 of them judged right-but-borderline (the repeated pamphlet title on george p7 as a running head; two headgear advert heads) and added 6 right ones (the recall rule). Still wrong after it (43): letterheads and epigraphs, certificate lines, headgear advert heads, one-word lines (STORY, STREET, SERVICE, PERSONNEL.) once the one-word veto was dropped, running-head fragments of CAT11099675082, drill lines in manualinteriorg.

## BOOK-06 on the full 29-item key (harness, one run each, nothing else changed)
| code | bookmark_f1 | precision | recall | score |
|---|---|---|---|---|
| round 4 | 0.638 | 0.55 | 0.759 | 3 |
| imprint entries only (the shipped default) | 0.667 | 0.595 | 0.759 | 3 |
| + body model on, with one-word veto | 0.610 | 0.600 | 0.621 | 3 |
| + body model on, one-word veto dropped | 0.623 | 0.594 | 0.655 | 3 |
Verdict: the body model improves the 19 development files (precision 0.65 -> 0.77) but costs three true positives on the key (22 -> 19 of 29; the two tuning books are intact, so the losses are in the two held-out books) while removing only about five false ones. That is the held-out check failing, which is exactly why the FIXROUND rule says a fitted heuristic ships off. It stays OFF. I did not look at the held-out outputs and did not ablate rule by rule against the key (that would be tuning on the held-out measure); the ablation switch is there for the independent checker: run the key with `PDFMANAGER_BODY_MODEL=1` and `PDFMANAGER_BODY_SKIP=<rule>` for each rule above, keep the rules whose removal does not lose a true positive.
Likely suspects, from the rule text only (unverified): `unfinished` (a wrapped real heading ending in a comma or "THE"), `running-head-echo`, `shares-row` and `full-width` on older typography where a heading has marginal numerals or sits close to its text.

## Not done
- BOOK-06 at 95 % is not reachable by this route: the remaining wrong bookmarks on the key are not separable by line structure alone, and the one structural model built gives up recall on unseen books.
- Heading recall (missed headings such as hawn italic sub-heads, clews sub-heads) not addressed beyond the centred-capital rule.

## Round questions
1. Why was the round needed? Precision on scanned books stayed at 0.55 because the scorer judged each line alone and body-text lines that looked like headings (run-in labels, table rows, paragraph openings, running heads, imprints) had no structural veto.
2. Why could it not have been right the first time? The earlier rounds fitted rules to six items and two files; the structural facts that separate body from heading (what shares the row, what the paragraph does around it, what repeats) were only visible once a per-file list of wrong bookmarks existed (the 4d/4e checks). And a model fitted to 21 files and judged by its author gains 12 points of precision there but loses recall on two other books: only the held-out key shows that.
3. What makes the next attempt a large step better? (a) The independent per-rule run of the key with the ablation switch, which tells in one pass which rules generalise; (b) a held-out list of 4 to 6 more scanned books with their wrong-bookmark lists judged by someone other than the builder, so a model can be fitted on some and verified on others before it counts; (c) the cached-OCR loop (2 s for 19 files) kept as a script: `PDFMANAGER_BODY_DEBUG=1` shows every veto with its reason.

## Shared-code re-run (default settings, same code as shipped)
BOOK-01 5 (clean_flow 0.9567), BOOK-02 5 (0.9826), BOOK-03 3 (0.9147), BOOK-04 5 (0.9462), MAN-01 5 (1.000), MAN-04 4 (0.8333): all identical to round 4.
