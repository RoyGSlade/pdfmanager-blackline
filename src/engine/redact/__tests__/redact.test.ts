// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { nodePlatform } from '../../platform/node';
import { createOcrService } from '../../ocr/service';
import { annotatePdf } from '../annotate';
import { redactPdf } from '../redact';
import { compileTargets, findMatches } from '../patterns';
import { applyReplacements, parseContent } from '../tokenizer';
import { readPage, textView } from '../textmap';
import { verifyRedaction } from '../verify';
import { makeFilledForm, makeFlattenedForm, makeScanWithHiddenLayer, PLANTED } from './fixtures';

const latin1 = new TextDecoder('latin1');

/** Every place a value could still hide in the output, checked by the test itself (not by the engine under test). */
async function recoverable(bytes: Uint8Array, values: string[]): Promise<string[]> {
  const found: string[] = [];
  const raw = latin1.decode(bytes);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const streams: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    if (obj.dict.has(PDFName.of('Length1'))) continue; // font programs hold glyph tables
    try {
      const data = obj instanceof PDFRawStream ? decodePDFRawStream(obj).decode() : obj.getContents();
      streams.push(latin1.decode(data));
    } catch { /* image data */ }
  }
  const strings: string[] = [];
  const walk = (o: unknown, seen = new Set<unknown>()) => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    const x = o as { decodeText?: () => string; entries?: () => [unknown, unknown][]; asArray?: () => unknown[]; dict?: unknown };
    if (typeof x.decodeText === 'function' && !x.entries) { try { strings.push(x.decodeText()); } catch { /* skip */ } return; }
    if (x.entries) x.entries().forEach(([, v]) => walk(doc.context.lookup(v as never) ?? v, seen));
    else if (x.asArray) x.asArray().forEach(v => walk(doc.context.lookup(v as never) ?? v, seen));
    else if (x.dict) walk(x.dict, seen);
  };
  walk(doc.catalog);
  doc.getPages().forEach(p => walk(p.node));
  for (let i = 0; i < doc.getPageCount(); i++) {
    const pt = await readPage(doc, i);
    streams.push(textView(pt.glyphs, false).text, textView(pt.glyphs, true).text);
  }
  const hay: [string, string][] = [['file', raw], ...streams.map(s => ['stream', s] as [string, string]), ...strings.map(s => ['string', s] as [string, string])];
  for (const v of values) for (const [where, h] of hay) if (h.includes(v) || h.includes(v.replace(/-/g, ''))) found.push(`${where}:${v}`);
  return found;
}

const SECRETS = [PLANTED.ssn, PLANTED.ein, PLANTED.account, PLANTED.routing, PLANTED.comb, PLANTED.keyword];

describe('content stream tokenizer', () => {
  it('reads strings, arrays and operators with exact byte ranges', () => {
    const src = new TextEncoder().encode('BT /F1 12 Tf 10 20 Td [(He) -20 (llo \\(x\\))] TJ <48656c6c6f> Tj ET');
    const ops = parseContent(src);
    expect(ops.map(o => o.op)).toEqual(['BT', 'Tf', 'Td', 'TJ', 'Tj', 'ET']);
    const tj = ops[3];
    expect(latin1.decode(src.subarray(tj.start, tj.end))).toBe('[(He) -20 (llo \\(x\\))] TJ');
    const arr = tj.operands[0];
    expect(arr.t === 'arr' && arr.items.map(i => (i.t === 'str' ? latin1.decode(i.bytes) : i.t === 'num' ? i.v : '?'))).toEqual(['He', -20, 'llo (x)']);
    const hex = ops[4].operands[0];
    expect(hex.t === 'str' && latin1.decode(hex.bytes)).toBe('Hello');
    const out = applyReplacements(src, [{ start: tj.start, end: tj.end, text: '[<41>] TJ' }]);
    expect(latin1.decode(out)).toContain('[<41>] TJ <48656c6c6f> Tj ET');
  });
  it('skips inline images without being fooled by binary data', () => {
    const bytes = Uint8Array.from([...new TextEncoder().encode('q BI /W 1 /H 1 /BPC 8 /CS /G ID '), 0x45, 0x49, 0x20, 0x00, 0xff, ...new TextEncoder().encode(' EI Q (x) Tj')]);
    const ops = parseContent(bytes).map(o => o.op);
    expect(ops[0]).toBe('q');
    expect(ops).toContain('Tj');
  });
});

describe('patterns', () => {
  it('matches SSN, EIN, nine-digit and account shapes and tolerates separators in keywords', () => {
    const t = (spec: Parameters<typeof compileTargets>[0]) => compileTargets(spec);
    const text = `SSN ${PLANTED.ssn} EIN ${PLANTED.ein} id ${PLANTED.routing} acct ${PLANTED.account} Falcon   Heavy`;
    expect(findMatches(t({ pii: ['ssn'] })[0], text)).toHaveLength(1);
    expect(findMatches(t({ pii: ['ein'] })[0], text)).toHaveLength(1);
    expect(findMatches(t({ pii: ['id9'] })[0], text)).toHaveLength(1);
    expect(findMatches(t({ pii: ['account'] })[0], text)).toHaveLength(1);
    expect(findMatches(t({ keywords: ['falcon heavy'] })[0], text)).toHaveLength(1);
    expect(() => compileTargets({ regex: ['('] })).toThrow(/not a valid/);
  });
});

describe('true redaction', () => {
  it('removes planted SSN/EIN/account/routing from a filled form: no recoverable copy in text, strings, annotations, metadata or streams', async () => {
    const original = await makeFilledForm();
    expect((await recoverable(original, SECRETS)).length).toBeGreaterThan(5); // the test can see them before
    const { bytes, report } = await redactPdf(original, { pii: 'all', keywords: [PLANTED.keyword], signatures: true }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(report.verification.leaks).toEqual([]);
    expect(bytes).toBeDefined();
    expect(await recoverable(bytes!, SECRETS)).toEqual([]);
    // hit counts: SSN printed + SSN field + note annotation, EIN, account, two nine-digit (routing, comb), keyword
    expect(report.hits['pii:ssn']).toBe(3);
    expect(report.hits['pii:ein']).toBe(1);
    expect(report.hits['pii:account']).toBe(1);
    expect(report.hits['pii:id9']).toBe(2);
    expect(report.hits['keyword:Falcon']).toBe(1);
    expect(report.formValuesCleared).toBe(6);
    expect(report.annotationsRemoved).toBe(1);
    expect(report.metadataStripped).toBe(true);
    // the non-sensitive value survives
    const after = await PDFDocument.load(bytes!);
    expect(after.getForm().getTextField('Name').getText()).toBe('Jane Q Taxpayer');
    expect(after.getTitle()).toBeUndefined();
    expect(after.getSubject()).toBeUndefined();
  }, 60000);

  it('redacts values that were flattened into form XObjects', async () => {
    const original = await makeFlattenedForm();
    expect((await recoverable(original, SECRETS)).length).toBeGreaterThan(3);
    const { bytes, report } = await redactPdf(original, { pii: 'all', keywords: [PLANTED.keyword] }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(report.verification.ok).toBe(true);
    expect(await recoverable(bytes!, SECRETS)).toEqual([]);
    // unmatched text is still real text
    const doc = await PDFDocument.load(bytes!);
    const pt = await readPage(doc, 0);
    expect(textView(pt.glyphs, false).text).toContain('Payee statement');
  }, 60000);

  it('keeps the position of the text that follows a removed word', async () => {
    const { bytes } = await redactPdf(await makeFilledForm(), { keywords: ['Printed copy'] }, { platform: nodePlatform, verifyOcr: 'off' });
    const doc = await PDFDocument.load(bytes!);
    const pt = await readPage(doc, 0);
    const keep = pt.glyphs.filter(g => g.text === 'k').pop()!; // the "k" of "keep"
    const original = await readPage(await PDFDocument.load(await makeFilledForm()), 0);
    const was = original.glyphs.filter(g => g.text === 'k').pop()!;
    expect(keep.box[0]).toBeCloseTo(was.box[0], 1);
  }, 60000);

  it('removes the hidden text layer and replaces the pixels of a scanned page (OCR confirms)', async () => {
    const original = await makeScanWithHiddenLayer();
    const { bytes, report } = await redactPdf(original, { pii: ['ssn'], keywords: [PLANTED.keyword] }, { platform: nodePlatform, verifyOcr: 'matches' });
    expect(report.verification.leaks).toEqual([]);
    expect(report.pages[0].rasterised).toBe(true);
    expect(await recoverable(bytes!, [PLANTED.ssn, PLANTED.keyword])).toEqual([]);
    // an independent OCR of the output reads the rest of the page and none of the secrets
    const pdf = await nodePlatform.loadPdf(bytes!);
    const service = createOcrService(nodePlatform, { maxWorkers: 1 });
    const page = await pdf.getPage(1);
    const text = (await service.ocrPage(page, { dpi: 200, psm: 11 })).words.map(w => w.text).join(' ');
    await service.close();
    await pdf.loadingTask.destroy();
    expect(text.toLowerCase()).toContain('nothing');
    expect(text).not.toMatch(/6789|Falcon/i);
  }, 120000);

  it('blanks a box and a signature field, and refuses to write when its own proof fails', async () => {
    const original = await makeFilledForm();
    const { bytes, report } = await redactPdf(original, { boxes: [{ page: 1, x: 40, y: 40, w: 300, h: 30 }], signatures: true }, { platform: nodePlatform, verifyOcr: 'off' });
    expect(report.verification.ok).toBe(true);
    const doc = await PDFDocument.load(bytes!);
    expect(doc.getForm().getTextField('Signature').getText()).toBeUndefined();
    expect(report.glyphsRemoved).toBeGreaterThan(5); // "Payee statement" sat under the box
    // The proof catches a leak: verifying the untouched file against the same target fails.
    const verdict = await verifyRedaction(original, compileTargets({ pii: ['ssn'] }), [PLANTED.ssn], { platform: nodePlatform, ocr: 'off' });
    expect(verdict.ok).toBe(false);
    expect(verdict.leaks.length).toBeGreaterThan(0);
  }, 60000);

  it('needs something to redact, and never changes its input', async () => {
    const original = await makeFilledForm();
    const copy = original.slice();
    await expect(redactPdf(original, {}, { platform: nodePlatform })).rejects.toThrow(/Nothing to redact/);
    await redactPdf(original, { keywords: ['Falcon'] }, { platform: nodePlatform, verifyOcr: 'off' });
    expect(Buffer.from(original).equals(Buffer.from(copy))).toBe(true);
  }, 60000);
});

describe('annotations', () => {
  it('adds highlights and callouts with their own appearance and exact hit counts', async () => {
    const { bytes, report } = await annotatePdf(await makeFilledForm(), { keywords: ['Falcon', 'confidential'], pii: ['ssn'] }, { platform: nodePlatform, mode: 'both', ocr: 'off' });
    expect(report.hits['keyword:Falcon']).toBe(1);
    expect(report.hits['keyword:confidential']).toBe(1);
    expect(report.hits['pii:ssn']).toBe(1); // the printed copy; the field value and note are not page text
    expect(report.highlights).toBe(3);
    expect(report.callouts).toBe(3);
    const doc = await PDFDocument.load(bytes);
    const subtypes = (doc.getPages()[0].node.Annots()?.asArray() ?? []).map(r => (doc.context.lookup(r) as unknown as { get(n: PDFName): PDFName }).get(PDFName.of('Subtype')).decodeText());
    expect(subtypes.filter(s => s === 'Highlight')).toHaveLength(3);
    expect(subtypes.filter(s => s === 'FreeText')).toHaveLength(3);
    // The text itself is untouched.
    const pt = await readPage(doc, 0);
    expect(textView(pt.glyphs, false).text).toContain('Falcon');
  }, 60000);
});
