/**
 * Minimal pure-TypeScript Parquet reader (no dependencies, no network).
 *
 * Reads flat tables (columns that are not nested): the layout Parquet files
 * written by pandas / pyarrow use for the newspaper shards. Supports
 * PLAIN, RLE and dictionary encodings, data pages v1 and v2, and the
 * UNCOMPRESSED, SNAPPY and GZIP codecs. BOOLEAN, INT32, INT64, FLOAT, DOUBLE,
 * BYTE_ARRAY (UTF-8 string or bytes) and FIXED_LEN_BYTE_ARRAY columns.
 * Nested columns, other codecs and encrypted files raise a plain ParquetError.
 *
 * Why not hyparquet: it needs a second package for Snappy; this reader is about
 * 350 lines and covers what the corpus needs. Swap it in later if wider
 * Parquet support is wanted.
 */

export class ParquetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParquetError';
  }
}

export interface ParquetColumn {
  name: string;
  /** Parquet physical type name. */
  type: 'BOOLEAN' | 'INT32' | 'INT64' | 'INT96' | 'FLOAT' | 'DOUBLE' | 'BYTE_ARRAY' | 'FIXED_LEN_BYTE_ARRAY';
  /** True when the column may hold nulls. */
  optional: boolean;
  /** True when BYTE_ARRAY is annotated as text (UTF8 / STRING). */
  isString: boolean;
}

export interface ParquetFile {
  numRows: number;
  columns: ParquetColumn[];
  /** Row-oriented records: one object per row keyed by column name. */
  rows: Array<Record<string, string | number | boolean | bigint | Uint8Array | null>>;
}

type Thrift = number | bigint | boolean | Uint8Array | Thrift[] | { [id: number]: Thrift };
type Struct = { [id: number]: Thrift };

class ThriftReader {
  pos = 0;
  constructor(readonly buf: Uint8Array, start = 0) { this.pos = start; }

  private byte(): number {
    if (this.pos >= this.buf.length) throw new ParquetError('The file ended early (damaged or cut off).');
    return this.buf[this.pos++];
  }
  varint(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const b = this.byte();
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7n;
    }
    return result;
  }
  zigzag(): bigint {
    const n = this.varint();
    return (n >> 1n) ^ -(n & 1n);
  }
  struct(): Struct {
    const out: Struct = {};
    let last = 0;
    for (;;) {
      const header = this.byte();
      if (header === 0) return out;
      const type = header & 0x0f;
      const delta = header >> 4;
      const id = delta === 0 ? Number(this.zigzag()) : last + delta;
      last = id;
      out[id] = this.value(type);
    }
  }
  value(type: number): Thrift {
    switch (type) {
      case 1: return true;
      case 2: return false;
      case 3: return this.byte();
      case 4: case 5: return Number(this.zigzag());
      case 6: return this.zigzag();
      case 7: { const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8).getFloat64(0, true); this.pos += 8; return v; }
      case 8: { const len = Number(this.varint()); const v = this.buf.subarray(this.pos, this.pos + len); this.pos += len; return v; }
      case 9: case 10: {
        const h = this.byte();
        let size = h >> 4;
        const et = h & 0x0f;
        if (size === 15) size = Number(this.varint());
        const list: Thrift[] = [];
        for (let i = 0; i < size; i++) list.push(et === 1 || et === 2 ? this.byte() === 1 : this.value(et));
        return list;
      }
      case 12: return this.struct();
      default: throw new ParquetError(`Unsupported Thrift type ${type} in the file footer.`);
    }
  }
}

const TYPE_NAMES = ['BOOLEAN', 'INT32', 'INT64', 'INT96', 'FLOAT', 'DOUBLE', 'BYTE_ARRAY', 'FIXED_LEN_BYTE_ARRAY'] as const;

/** Decompresses one Snappy block (raw format, as Parquet uses). */
export function snappyDecompress(input: Uint8Array, expected?: number): Uint8Array {
  let pos = 0;
  let len = 0;
  for (let shift = 0; ; shift += 7) {
    const b = input[pos++];
    if (b === undefined) throw new ParquetError('Snappy data ended early.');
    len |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
  }
  if (expected !== undefined && expected !== len) throw new ParquetError('Snappy length does not match the page header.');
  const out = new Uint8Array(len);
  let o = 0;
  while (pos < input.length) {
    const tag = input[pos++];
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) {
        const extra = n - 59;
        n = 0;
        for (let i = 0; i < extra; i++) n |= input[pos++] << (8 * i);
      }
      n += 1;
      if (pos + n > input.length || o + n > len) throw new ParquetError('Snappy literal runs past the end.');
      out.set(input.subarray(pos, pos + n), o);
      pos += n; o += n;
    } else {
      let n: number, offset: number;
      if (kind === 1) {
        n = ((tag >> 2) & 7) + 4;
        offset = ((tag >> 5) << 8) | input[pos++];
      } else if (kind === 2) {
        n = (tag >> 2) + 1;
        offset = input[pos] | (input[pos + 1] << 8); pos += 2;
      } else {
        n = (tag >> 2) + 1;
        offset = (input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24)) >>> 0; pos += 4;
      }
      if (offset === 0 || offset > o || o + n > len) throw new ParquetError('Snappy copy points outside the data.');
      for (let i = 0; i < n; i++) { out[o] = out[o - offset]; o++; }
    }
  }
  if (o !== len) throw new ParquetError('Snappy output is shorter than announced.');
  return out;
}

async function gunzip(input: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([input as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decompress(codec: number, data: Uint8Array, uncompressedSize: number): Promise<Uint8Array> {
  if (codec === 0) return data;
  if (codec === 1) return snappyDecompress(data, uncompressedSize);
  if (codec === 2) return gunzip(data);
  throw new ParquetError(`Compression codec ${codec} is not supported (only none, Snappy and gzip).`);
}

/** Decodes the RLE / bit-packed hybrid used for levels and dictionary indices. */
function readHybrid(buf: Uint8Array, start: number, end: number, bitWidth: number, count: number): number[] {
  const out: number[] = [];
  let pos = start;
  const byteWidth = (bitWidth + 7) >> 3;
  while (out.length < count && pos < end) {
    let header = 0;
    for (let shift = 0; ; shift += 7) {
      const b = buf[pos++];
      header |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
    }
    if (header & 1) {
      const groups = header >> 1;
      const total = groups * 8;
      let bitPos = pos * 8;
      for (let i = 0; i < total && out.length < count; i++) {
        let v = 0;
        for (let b = 0; b < bitWidth; b++, bitPos++) v |= ((buf[bitPos >> 3] >> (bitPos & 7)) & 1) << b;
        out.push(v);
      }
      pos += groups * bitWidth;
    } else {
      const run = header >> 1;
      let v = 0;
      for (let i = 0; i < byteWidth; i++) v |= buf[pos + i] << (8 * i);
      pos += byteWidth;
      for (let i = 0; i < run && out.length < count; i++) out.push(v);
    }
  }
  return out;
}

type Cell = string | number | boolean | bigint | Uint8Array;

function readPlain(buf: Uint8Array, start: number, type: number, count: number, typeLength: number, asString: boolean): { values: Cell[]; end: number } {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const values: Cell[] = [];
  let pos = start;
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < count; i++) {
    switch (type) {
      case 0: values.push(((buf[start + (i >> 3)] >> (i & 7)) & 1) === 1); if (i === count - 1) pos = start + ((count + 7) >> 3); break;
      case 1: values.push(dv.getInt32(pos, true)); pos += 4; break;
      case 2: { const v = dv.getBigInt64(pos, true); values.push(v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v); pos += 8; break; }
      case 3: values.push(buf.slice(pos, pos + 12)); pos += 12; break;
      case 4: values.push(dv.getFloat32(pos, true)); pos += 4; break;
      case 5: values.push(dv.getFloat64(pos, true)); pos += 8; break;
      case 6: {
        const len = dv.getUint32(pos, true); pos += 4;
        if (pos + len > buf.length) throw new ParquetError('A text value runs past the end of its page.');
        const bytes = buf.subarray(pos, pos + len);
        values.push(asString ? decoder.decode(bytes) : bytes.slice());
        pos += len; break;
      }
      case 7: values.push(buf.slice(pos, pos + typeLength)); pos += typeLength; break;
      default: throw new ParquetError(`Unknown column type ${type}.`);
    }
  }
  return { values, end: pos };
}

/** Reads a whole Parquet file held in memory. */
export async function readParquet(bytes: Uint8Array): Promise<ParquetFile> {
  const n = bytes.length;
  const magic = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (n < 12 || magic(0) !== 'PAR1') throw new ParquetError('This is not a Parquet file (missing PAR1 header).');
  if (magic(n - 4) !== 'PAR1') {
    if (magic(n - 4) === 'PARE') throw new ParquetError('This Parquet file is encrypted; encrypted files are not supported.');
    throw new ParquetError('The Parquet file is cut off (missing PAR1 footer).');
  }
  const footerLen = new DataView(bytes.buffer, bytes.byteOffset + n - 8, 4).getUint32(0, true);
  if (footerLen + 8 > n) throw new ParquetError('The Parquet footer length is wrong (damaged file).');
  const meta = new ThriftReader(bytes, n - 8 - footerLen).struct();
  const schemaList = (meta[2] as Struct[]) ?? [];
  if (!schemaList.length) throw new ParquetError('The Parquet file has no schema.');
  const elements = schemaList.slice(1);
  if (elements.some(e => e[5] !== undefined && (e[5] as number) > 0)) throw new ParquetError('Nested Parquet columns are not supported.');
  const dec = new TextDecoder();
  const columns: ParquetColumn[] = [];
  const typeLengths: number[] = [];
  for (const e of elements) {
    const t = e[1] as number;
    const converted = e[6] as number | undefined; // 0 = UTF8
    const logical = e[10] as Struct | undefined; // field 1 = STRING
    columns.push({
      name: dec.decode(e[4] as Uint8Array),
      type: TYPE_NAMES[t],
      optional: e[3] === 1,
      isString: t === 6 && (converted === 0 || (logical !== undefined && logical[1] !== undefined)),
    });
    typeLengths.push((e[2] as number) ?? 0);
  }
  const numRows = Number(meta[3] as number | bigint);
  const data: Cell[][] = columns.map(() => []);
  const nulls: boolean[][] = columns.map(() => []);

  for (const rg of (meta[4] as Struct[]) ?? []) {
    const chunks = rg[1] as Struct[];
    chunks.forEach((chunk, ci) => {
      const cm = chunk[3] as Struct;
      const codec = cm[4] as number;
      const total = Number(cm[5] as number | bigint);
      const dictOffset = cm[11] !== undefined ? Number(cm[11] as number | bigint) : undefined;
      const dataOffset = Number(cm[9] as number | bigint);
      const compressedSize = Number(cm[7] as number | bigint);
      (chunk as Struct & { _start?: number })._start = dictOffset && dictOffset > 0 ? dictOffset : dataOffset;
      (chunk as Struct & { _size?: number })._size = compressedSize;
      (chunk as Struct & { _total?: number })._total = total;
      void ci;
    });
    for (let ci = 0; ci < chunks.length; ci++) {
      const chunk = chunks[ci] as Struct & { _start: number; _size: number; _total: number };
      const col = columns[ci];
      const cm = chunk[3] as Struct;
      const codec = cm[4] as number;
      const typeNum = TYPE_NAMES.indexOf(col.type);
      let pos = chunk._start;
      const stop = chunk._start + chunk._size;
      let dict: Cell[] | undefined;
      let seen = 0;
      while (seen < chunk._total && pos < stop) {
        const tr = new ThriftReader(bytes, pos);
        const header = tr.struct();
        const body = tr.pos;
        const pageType = header[1] as number;
        const compSize = header[3] as number;
        const uncompSize = header[2] as number;
        const raw = bytes.subarray(body, body + compSize);
        pos = body + compSize;
        if (pageType === 2) {
          const dh = header[7] as Struct;
          const page = await decompress(codec, raw, uncompSize);
          dict = readPlain(page, 0, typeNum, dh[1] as number, typeLengths[ci], col.isString).values;
        } else if (pageType === 0 || pageType === 3) {
          let page: Uint8Array;
          let numValues: number, encoding: number;
          let defLevels: number[] | undefined;
          let valuesStart = 0;
          if (pageType === 0) {
            const dh = header[5] as Struct;
            numValues = dh[1] as number;
            encoding = dh[2] as number;
            page = await decompress(codec, raw, uncompSize);
            if (col.optional) {
              const len = new DataView(page.buffer, page.byteOffset, page.byteLength).getUint32(0, true);
              defLevels = readHybrid(page, 4, 4 + len, 1, numValues);
              valuesStart = 4 + len;
            }
          } else {
            const dh = header[8] as Struct;
            numValues = dh[1] as number;
            encoding = dh[4] as number;
            const defLen = (dh[5] as number) ?? 0;
            const repLen = (dh[6] as number) ?? 0;
            const compressed = dh[7] !== false;
            const levels = raw.subarray(0, repLen + defLen);
            const rest = raw.subarray(repLen + defLen);
            const values = compressed ? await decompress(codec, rest, uncompSize - repLen - defLen) : rest;
            page = values;
            if (col.optional) defLevels = readHybrid(levels, repLen, repLen + defLen, 1, numValues);
          }
          const present = defLevels ? defLevels.reduce((s, v) => s + (v === 1 ? 1 : 0), 0) : numValues;
          let vals: Cell[];
          if (encoding === 2 || encoding === 8) {
            if (!dict) throw new ParquetError('A dictionary-encoded page came before its dictionary.');
            const bitWidth = page[valuesStart];
            const idx = readHybrid(page, valuesStart + 1, page.length, bitWidth, present);
            vals = idx.map(i => dict![i]);
          } else if (encoding === 0) {
            vals = readPlain(page, valuesStart, typeNum, present, typeLengths[ci], col.isString).values;
          } else {
            throw new ParquetError(`Page encoding ${encoding} is not supported.`);
          }
          let vi = 0;
          for (let i = 0; i < numValues; i++) {
            if (defLevels && defLevels[i] !== 1) { nulls[ci].push(true); data[ci].push(''); } else { nulls[ci].push(false); data[ci].push(vals[vi++]); }
          }
          seen += numValues;
        } else {
          // index pages and unknown types carry nothing we need
        }
      }
    }
  }

  const rows: ParquetFile['rows'] = [];
  const total = data[0]?.length ?? 0;
  for (let r = 0; r < total; r++) {
    const row: ParquetFile['rows'][number] = {};
    columns.forEach((c, ci) => { row[c.name] = nulls[ci][r] ? null : data[ci][r]; });
    rows.push(row);
  }
  if (rows.length !== numRows) throw new ParquetError(`Expected ${numRows} rows but read ${rows.length}.`);
  return { numRows, columns, rows };
}
