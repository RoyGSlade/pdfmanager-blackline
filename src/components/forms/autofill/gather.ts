// Collects the open document's boxes, with the printed words around them, for
// the auto-fill mapper. Page text is read once per source and kept until the
// source's bytes change (unlinking or fixing boxes swaps them).
import type { FormFieldInfo, SourceDocument } from '../../../types';
import type { DocumentInspection } from '../../../engine/pdfEngine';
import type { TextRun } from '../../../engine/formDoctor/layout';
import { extractTextRuns } from '../../../engine/pdfRenderer';
import { describeFields } from '../../../engine/profiles/labels';
import type { MapperField } from '../../../engine/profiles/mapper';

const pageCache = new WeakMap<Uint8Array, Map<number, Promise<TextRun[]>>>();

function runsFor(source: SourceDocument, pageIndex: number) {
  let pages = pageCache.get(source.bytes);
  if (!pages) {
    pages = new Map();
    pageCache.set(source.bytes, pages);
  }
  let runs = pages.get(pageIndex);
  if (!runs) {
    runs = extractTextRuns(source.sourceId, source.bytes, pageIndex).catch(() => []);
    pages.set(pageIndex, runs);
  }
  return runs;
}

export interface GatheredFields {
  fields: MapperField[];
  /** Every box in the document, for the "Matched N of M" line. */
  total: number;
}

export function formFieldsOf(sources: SourceDocument[], inspections: Map<string, DocumentInspection>) {
  return sources.map(source => ({ source, fields: inspections.get(source.sourceId)?.formFields ?? [] as FormFieldInfo[] }));
}

/** Plain descriptions without page text: fast, for "Fill blanks with N/A". */
export function plainFields(
  sources: SourceDocument[], inspections: Map<string, DocumentInspection>, values: Record<string, string | boolean>,
): MapperField[] {
  return formFieldsOf(sources, inspections).flatMap(({ fields }) => describeFields(fields, new Map(), values));
}

/** Descriptions with labels read from the page text (only pages that hold boxes are read). */
export async function gatherFields(
  sources: SourceDocument[], inspections: Map<string, DocumentInspection>, values: Record<string, string | boolean>,
): Promise<GatheredFields> {
  const out: MapperField[] = [];
  let total = 0;
  for (const { source, fields } of formFieldsOf(sources, inspections)) {
    total += fields.length;
    if (!fields.length) continue;
    const pages = new Set<number>();
    for (const field of fields) {
      for (const widget of field.widgets?.length ? field.widgets : [{ pageIndex: field.pageIndex }]) pages.add(widget.pageIndex);
    }
    const runsByPage = new Map<number, TextRun[]>();
    await Promise.all([...pages].map(async pageIndex => {
      const runs = await runsFor(source, pageIndex);
      if (runs.length) runsByPage.set(pageIndex, runs);
    }));
    out.push(...describeFields(fields, runsByPage, values));
  }
  return { fields: out, total };
}

/** Today as forms in the U.S. usually want it: MM/DD/YYYY. */
export function todayForForms(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(now.getMonth() + 1)}/${pad(now.getDate())}/${now.getFullYear()}`;
}
