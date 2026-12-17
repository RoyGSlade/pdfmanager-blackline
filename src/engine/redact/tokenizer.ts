/**
 * A byte-exact PDF content stream tokenizer. Every operation keeps the byte
 * range it came from, so an edit replaces only those bytes and everything
 * else in the stream stays as it was.
 */

export type Operand =
  | { t: 'num'; v: number }
  | { t: 'name'; v: string }
  | { t: 'str'; bytes: Uint8Array }
  | { t: 'arr'; items: Operand[] }
  | { t: 'dict' }
  | { t: 'other'; v: string };

export interface Op {
  op: string;
  operands: Operand[];
  /** Byte range of the whole operation: first operand through the operator. */
  start: number;
  end: number;
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isWs = (c: number) => WS.has(c);
const isRegular = (c: number) => !WS.has(c) && !DELIM.has(c);

export function parseContent(data: Uint8Array): Op[] {
  const ops: Op[] = [];
  let pos = 0;
  const n = data.length;
  let operands: Operand[] = [];
  let opStart = -1;

  const skipWs = () => {
    while (pos < n) {
      const c = data[pos];
      if (isWs(c)) pos++;
      else if (c === 0x25) { while (pos < n && data[pos] !== 10 && data[pos] !== 13) pos++; }
      else break;
    }
  };

  const readLiteral = (): Uint8Array => {
    pos++; // (
    const out: number[] = [];
    let depth = 1;
    while (pos < n && depth > 0) {
      const c = data[pos++];
      if (c === 0x5c) {
        const d = data[pos++];
        if (d === 0x6e) out.push(10);
        else if (d === 0x72) out.push(13);
        else if (d === 0x74) out.push(9);
        else if (d === 0x62) out.push(8);
        else if (d === 0x66) out.push(12);
        else if (d >= 0x30 && d <= 0x37) {
          let v = d - 0x30;
          for (let k = 0; k < 2 && pos < n && data[pos] >= 0x30 && data[pos] <= 0x37; k++) v = v * 8 + (data[pos++] - 0x30);
          out.push(v & 255);
        } else if (d === 13) { if (data[pos] === 10) pos++; }
        else if (d === 10) { /* line continuation */ }
        else out.push(d);
      } else if (c === 0x28) { depth++; out.push(c); }
      else if (c === 0x29) { depth--; if (depth > 0) out.push(c); }
      else out.push(c);
    }
    return Uint8Array.from(out);
  };

  const readHex = (): Uint8Array => {
    pos++; // <
    const digits: number[] = [];
    while (pos < n && data[pos] !== 0x3e) {
      const c = data[pos++];
      const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1;
      if (v >= 0) digits.push(v);
    }
    pos++; // >
    if (digits.length % 2) digits.push(0);
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = digits[2 * i] * 16 + digits[2 * i + 1];
    return out;
  };

  const readWord = (): string => {
    const s = pos;
    while (pos < n && isRegular(data[pos])) pos++;
    return String.fromCharCode(...data.subarray(s, pos));
  };

  const readOperand = (): Operand | undefined => {
    skipWs();
    if (pos >= n) return undefined;
    const c = data[pos];
    if (c === 0x28) return { t: 'str', bytes: readLiteral() };
    if (c === 0x3c) {
      if (data[pos + 1] === 0x3c) {
        // dictionary: skip to the matching >>
        let depth = 0;
        while (pos < n) {
          if (data[pos] === 0x3c && data[pos + 1] === 0x3c) { depth++; pos += 2; }
          else if (data[pos] === 0x3e && data[pos + 1] === 0x3e) { depth--; pos += 2; if (depth === 0) break; }
          else if (data[pos] === 0x28) readLiteral();
          else pos++;
        }
        return { t: 'dict' };
      }
      return { t: 'str', bytes: readHex() };
    }
    if (c === 0x5b) {
      pos++;
      const items: Operand[] = [];
      for (;;) {
        skipWs();
        if (pos >= n) break;
        if (data[pos] === 0x5d) { pos++; break; }
        const item = readOperand();
        if (!item) break;
        items.push(item);
      }
      return { t: 'arr', items };
    }
    if (c === 0x2f) {
      pos++;
      const s = pos;
      while (pos < n && isRegular(data[pos])) pos++;
      return { t: 'name', v: String.fromCharCode(...data.subarray(s, pos)).replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === 0x29 || c === 0x3e || c === 0x5d || c === 0x7b || c === 0x7d) { pos++; return { t: 'other', v: String.fromCharCode(c) }; }
    const word = readWord();
    if (!word) { pos++; return { t: 'other', v: '' }; }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return { t: 'num', v: parseFloat(word) };
    return { t: 'other', v: word };
  };

  while (pos < n) {
    skipWs();
    if (pos >= n) break;
    const before = pos;
    const operand = readOperand();
    if (!operand) break;
    if (operand.t === 'other' && operand.v && !/^[+-]?[\d.]/.test(operand.v)) {
      // An operator.
      const op = operand.v;
      if (opStart < 0) opStart = before;
      if (op === 'BI') {
        // Inline image: skip the dictionary and binary data up to EI.
        let q = pos;
        let found = -1;
        while (q < n - 1) {
          if (data[q] === 0x45 && data[q + 1] === 0x49 && (q === 0 || isWs(data[q - 1])) && (q + 2 >= n || isWs(data[q + 2]))) {
            // Confirm the "ID" marker came first.
            found = q;
            break;
          }
          q++;
        }
        pos = found < 0 ? n : found + 2;
        ops.push({ op: 'BI', operands: [], start: opStart, end: pos });
      } else {
        ops.push({ op, operands, start: opStart, end: pos });
      }
      operands = [];
      opStart = -1;
    } else {
      if (opStart < 0) opStart = before;
      operands.push(operand);
    }
  }
  return ops;
}

/** Hex-encodes bytes as a PDF hex string. */
export function hexString(bytes: ArrayLike<number>): string {
  let s = '<';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s + '>';
}

/** Applies byte-range replacements (sorted, non-overlapping) to a buffer. */
export function applyReplacements(data: Uint8Array, replacements: { start: number; end: number; text: string }[]): Uint8Array {
  const sorted = [...replacements].sort((a, b) => a.start - b.start);
  const parts: Uint8Array[] = [];
  let at = 0;
  const enc = new TextEncoder();
  for (const r of sorted) {
    parts.push(data.subarray(at, r.start));
    parts.push(enc.encode(r.text));
    at = r.end;
  }
  parts.push(data.subarray(at));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
