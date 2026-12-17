import { PDFDocument } from 'pdf-lib';
import type { Section } from './sections';

/** A new PDF holding the section's pages (copied; the source is untouched). */
export async function writeSectionPdf(source: PDFDocument, section: Section): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setTitle(section.title);
  out.setProducer('PDFManager');
  out.setCreator('PDFManager');
  out.setCreationDate(new Date(0));
  out.setModificationDate(new Date(0));
  const indices = Array.from({ length: section.endPage - section.startPage + 1 }, (_, i) => section.startPage - 1 + i);
  const pages = await out.copyPages(source, indices);
  for (const p of pages) out.addPage(p);
  return out.save({ useObjectStreams: false });
}

export async function loadSource(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
}
