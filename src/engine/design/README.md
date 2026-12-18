# Core document model

Placeholder for phase 2 (see `docs/designer/PLAN.md`).

`model.ts` will grow from two files on the extraction build-out branch, which are not on main yet:
`src/engine/doc/model.ts` (page geometry) and `src/engine/rebuild/model.ts` (headings, paragraphs,
fields and tables tied to their source). It adds frames, images, styles and page masters.
Every element keeps a pointer to where it came from.
