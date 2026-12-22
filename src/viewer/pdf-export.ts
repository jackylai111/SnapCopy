import type { OcrLine } from '../shared/types';

export interface PdfImagePayload {
  bytes: Uint8Array;
  width: number;
  height: number;
  filter: 'DCTDecode' | 'FlateDecode' | null;
}

export interface SearchablePdfOptions {
  image: PdfImagePayload;
  lines: readonly OcrLine[];
  title?: string;
}

const MAX_PDF_PAGE_PT = 14400;
const DEFAULT_PT_PER_PX = 0.75; // 72 pt/in / 96 px/in
const LOSSLESS_RGB_MAX_PIXELS = 4_000_000;
const CMAP_CHUNK_SIZE = 100;

const utf8Encoder = new TextEncoder();

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function uint32Checksum(data: Uint8Array): number {
  const paddedLen = Math.ceil(data.byteLength / 4) * 4;
  let sum = 0;
  for (let i = 0; i < paddedLen; i += 4) {
    const b0 = data[i] ?? 0;
    const b1 = data[i + 1] ?? 0;
    const b2 = data[i + 2] ?? 0;
    const b3 = data[i + 3] ?? 0;
    sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function writeTableHeader(tag: string): Uint8Array {
  return utf8Encoder.encode(tag);
}

/**
 * Builds a minimal, valid TrueType font (~450 bytes) with a single empty
 * `.notdef` glyph (advanceWidth = 1000, unitsPerEm = 1000).
 * Used with PDF Text Rendering Mode `3 Tr` (invisible) + `/ToUnicode` CMap so
 * every Unicode script (Latin, CJK, Arabic, Thai, Cyrillic, emoji) is fully
 * selectable and searchable with zero font downloads.
 */
export function buildGlyphlessTtf(): Uint8Array {
  // 1. head (54 bytes)
  const head = new Uint8Array(54);
  const headView = new DataView(head.buffer);
  headView.setUint32(0, 0x00010000); // major/minor version 1.0
  headView.setUint32(4, 0x00010000); // fontRevision 1.0
  headView.setUint32(8, 0); // checkSumAdjustment (filled after assembly)
  headView.setUint32(12, 0x5f0f3cf5); // magicNumber
  headView.setUint16(16, 0x000b); // flags
  headView.setUint16(18, 1000); // unitsPerEm
  // created/modified left as 0
  headView.setInt16(36, 0); // xMin
  headView.setInt16(38, -120); // yMin
  headView.setInt16(40, 1000); // xMax
  headView.setInt16(42, 880); // yMax
  headView.setUint16(44, 0); // macStyle
  headView.setUint16(46, 8); // lowestRecPPEM
  headView.setInt16(48, 2); // fontDirectionHint
  headView.setInt16(50, 0); // indexToLocFormat (short offsets)
  headView.setInt16(52, 0); // glyphDataFormat

  // 2. hhea (36 bytes)
  const hhea = new Uint8Array(36);
  const hheaView = new DataView(hhea.buffer);
  hheaView.setUint32(0, 0x00010000); // version
  hheaView.setInt16(4, 880); // ascender
  hheaView.setInt16(6, -120); // descender
  hheaView.setInt16(8, 0); // lineGap
  hheaView.setUint16(10, 1000); // advanceWidthMax
  hheaView.setUint16(34, 1); // numberOfHMetrics

  // 3. maxp (32 bytes, version 1.0)
  const maxp = new Uint8Array(32);
  const maxpView = new DataView(maxp.buffer);
  maxpView.setUint32(0, 0x00010000); // version
  maxpView.setUint16(4, 1); // numGlyphs

  // 4. hmtx (4 bytes: 1 metric for .notdef)
  const hmtx = new Uint8Array(4);
  const hmtxView = new DataView(hmtx.buffer);
  hmtxView.setUint16(0, 1000); // advanceWidth
  hmtxView.setInt16(2, 0); // lsb

  // 5. loca (4 bytes: 2 short entries for 1 empty glyph)
  const loca = new Uint8Array(4);

  // 6. glyf (4 bytes empty padded placeholder so length > 0)
  const glyf = new Uint8Array(4);

  // 7. cmap (format 4, single empty segment 0xFFFF -> GID 0)
  const cmap = new Uint8Array(44);
  const cmapView = new DataView(cmap.buffer);
  cmapView.setUint16(0, 0); // version
  cmapView.setUint16(2, 1); // numTables
  cmapView.setUint16(4, 3); // platformID = Windows
  cmapView.setUint16(6, 1); // encodingID = Unicode BMP
  cmapView.setUint32(8, 12); // subtable offset
  cmapView.setUint16(12, 4); // format 4
  cmapView.setUint16(14, 32); // length
  cmapView.setUint16(16, 0); // language
  cmapView.setUint16(18, 2); // segCountX2 (1 segment)
  cmapView.setUint16(20, 2); // searchRange
  cmapView.setUint16(22, 0); // entrySelector
  cmapView.setUint16(24, 0); // rangeShift
  cmapView.setUint16(26, 0xffff); // endCode[0]
  cmapView.setUint16(28, 0); // reservedPad
  cmapView.setUint16(30, 0xffff); // startCode[0]
  cmapView.setInt16(32, 1); // idDelta[0] (0xFFFF + 1 = 0)
  cmapView.setUint16(34, 0); // idRangeOffset[0]

  // 8. name (minimal empty table with 0 records)
  const name = new Uint8Array(6);

  // 9. post (format 3.0, 32 bytes)
  const post = new Uint8Array(32);
  const postView = new DataView(post.buffer);
  postView.setUint32(0, 0x00030000); // format 3.0
  postView.setInt16(8, -100); // underlinePosition
  postView.setInt16(10, 50); // underlineThickness

  // Alphabetically sorted by tag per OpenType/TrueType spec
  const tables: Array<{ tag: string; data: Uint8Array }> = [
    { tag: 'cmap', data: cmap },
    { tag: 'glyf', data: glyf },
    { tag: 'head', data: head },
    { tag: 'hhea', data: hhea },
    { tag: 'hmtx', data: hmtx },
    { tag: 'loca', data: loca },
    { tag: 'maxp', data: maxp },
    { tag: 'name', data: name },
    { tag: 'post', data: post },
  ];

  const numTables = tables.length;
  const headerSize = 12 + numTables * 16;
  const offsets: number[] = [];
  const paddedTables: Uint8Array[] = [];
  let cursor = headerSize;

  for (const table of tables) {
    offsets.push(cursor);
    const paddedLen = Math.ceil(table.data.byteLength / 4) * 4;
    const padded = new Uint8Array(paddedLen);
    padded.set(table.data);
    paddedTables.push(padded);
    cursor += paddedLen;
  }

  const font = new Uint8Array(cursor);
  const view = new DataView(font.buffer);

  // Offset table
  const searchRange = 128; // largest power of 2 <= 9 is 8; 8 * 16 = 128
  const entrySelector = 3; // log2(8)
  const rangeShift = numTables * 16 - searchRange;
  view.setUint32(0, 0x00010000); // sfntVersion
  view.setUint16(4, numTables);
  view.setUint16(6, searchRange);
  view.setUint16(8, entrySelector);
  view.setUint16(10, rangeShift);

  let headOffset = 0;
  for (let i = 0; i < numTables; i++) {
    const table = tables[i];
    const recOffset = 12 + i * 16;
    font.set(writeTableHeader(table.tag), recOffset);
    view.setUint32(recOffset + 4, uint32Checksum(paddedTables[i]));
    view.setUint32(recOffset + 8, offsets[i]);
    view.setUint32(recOffset + 12, table.data.byteLength);
    font.set(paddedTables[i], offsets[i]);
    if (table.tag === 'head') {
      headOffset = offsets[i];
    }
  }

  // Whole-file checksum adjustment stored in head bytes 8..11
  const totalChecksum = uint32Checksum(font);
  const adjustment = (0xb1b0afba - totalChecksum) >>> 0;
  view.setUint32(headOffset + 8, adjustment);

  return font;
}

export function estimatePdfCharWidth(codePoint: number): number {
  if (codePoint <= 0x024f) return 500;
  if (codePoint >= 0xff61 && codePoint <= 0xffdc) return 500;
  return 1000;
}

export function encodeUtf16BeHex(char: string): string {
  let hex = '';
  for (let i = 0; i < char.length; i++) {
    hex += char.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return hex;
}

export function buildToUnicodeCmap(cidToChar: readonly string[]): string {
  const parts: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /SnapCopy-ToUnicode def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];

  // PDF 1.7 §9.10.3: each beginbfchar block must have at most 100 entries
  for (let start = 0; start < cidToChar.length; start += CMAP_CHUNK_SIZE) {
    const slice = cidToChar.slice(start, start + CMAP_CHUNK_SIZE);
    parts.push(`${slice.length} beginbfchar`);
    for (let i = 0; i < slice.length; i++) {
      const cidHex = (start + i + 1).toString(16).toUpperCase().padStart(4, '0');
      const unicodeHex = encodeUtf16BeHex(slice[i]);
      parts.push(`<${cidHex}> <${unicodeHex}>`);
    }
    parts.push('endbfchar');
  }

  parts.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return parts.join('\n');
}

export function computePdfPageMetrics(
  imgWidth: number,
  imgHeight: number,
): { pageWidthPt: number; pageHeightPt: number; ptPerPx: number } {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const maxDim = Math.max(safeW, safeH);
  const ptPerPx = Math.min(DEFAULT_PT_PER_PX, MAX_PDF_PAGE_PT / maxDim);
  return {
    pageWidthPt: safeW * ptPerPx,
    pageHeightPt: safeH * ptPerPx,
    ptPerPx,
  };
}

function fmt(n: number): string {
  const rounded = Number(n.toFixed(3));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function sanitizePdfLiteral(input: string): string {
  return input
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .trim()
    .slice(0, 120);
}

export function buildSearchablePdfBytes(options: SearchablePdfOptions): Uint8Array {
  const { image, lines, title } = options;
  const { pageWidthPt, pageHeightPt, ptPerPx } = computePdfPageMetrics(image.width, image.height);

  // Assign sequential CIDs 1..N for every unique Unicode character across lines
  const charToCid = new Map<string, number>();
  const cidToChar: string[] = [];
  const validLines: Array<{ line: OcrLine; chars: string[]; cids: number[]; totalEm: number }> = [];

  for (const line of lines) {
    const bw = line.bbox.x1 - line.bbox.x0;
    const bh = line.bbox.y1 - line.bbox.y0;
    if (bw <= 0 || bh <= 0) continue;
    const chars = Array.from(line.text).filter((ch) => ch !== '\r' && ch !== '\n');
    if (chars.length === 0) continue;

    const cids: number[] = [];
    let totalEm = 0;
    for (const ch of chars) {
      let cid = charToCid.get(ch);
      if (cid === undefined) {
        cid = cidToChar.length + 1;
        charToCid.set(ch, cid);
        cidToChar.push(ch);
      }
      cids.push(cid);
      const cp = ch.codePointAt(0) ?? 0x4e00;
      totalEm += estimatePdfCharWidth(cp) / 1000;
    }

    if (totalEm > 0) {
      validLines.push({ line, chars, cids, totalEm });
    }
  }

  const hasText = cidToChar.length > 0;

  // Build page content stream
  const contentOps: string[] = [
    'q',
    `${fmt(pageWidthPt)} 0 0 ${fmt(pageHeightPt)} 0 0 cm`,
    '/Im0 Do',
    'Q',
  ];

  for (const item of validLines) {
    const { bbox, isVertical } = item.line;
    const px = bbox.x0 * ptPerPx;
    const pw = Math.max(0.5, (bbox.x1 - bbox.x0) * ptPerPx);
    const ph = Math.max(0.5, (bbox.y1 - bbox.y0) * ptPerPx);
    const hexString = item.cids
      .map((cid) => cid.toString(16).toUpperCase().padStart(4, '0'))
      .join('');

    if (isVertical) {
      const fontSize = pw;
      const tz = Math.max(5, Math.min(1000, (ph / (item.totalEm * fontSize)) * 100));
      const xStart = px + pw * 0.12;
      const yTop = pageHeightPt - bbox.y0 * ptPerPx;
      contentOps.push(
        `BT 3 Tr /F0 ${fmt(fontSize)} Tf ${fmt(tz)} Tz 0 -1 1 0 ${fmt(xStart)} ${fmt(yTop)} Tm <${hexString}> Tj ET`,
      );
    } else {
      const fontSize = ph;
      const tz = Math.max(5, Math.min(1000, (pw / (item.totalEm * fontSize)) * 100));
      const baselineY = pageHeightPt - bbox.y1 * ptPerPx + ph * 0.12;
      contentOps.push(
        `BT 3 Tr /F0 ${fmt(fontSize)} Tf ${fmt(tz)} Tz 1 0 0 1 ${fmt(px)} ${fmt(baselineY)} Tm <${hexString}> Tj ET`,
      );
    }
  }

  const contentBytes = utf8Encoder.encode(contentOps.join('\n'));

  // Build objects list with exact numbering
  const objects: Array<{ id: number; body: Uint8Array }> = [];

  const pushObj = (id: number, content: string | Uint8Array): void => {
    objects.push({
      id,
      body: typeof content === 'string' ? utf8Encoder.encode(content) : content,
    });
  };

  const pushStreamObj = (id: number, dictEntries: string, streamData: Uint8Array): void => {
    const header = utf8Encoder.encode(`<< ${dictEntries} /Length ${streamData.byteLength} >>\nstream\n`);
    const footer = utf8Encoder.encode('\nendstream');
    objects.push({ id, body: concatBytes([header, streamData, footer]) });
  };

  const infoId = hasText ? 12 : 6;

  // 1: Catalog
  pushObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  // 2: Pages
  pushObj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  // 3: Page
  const fontRes = hasText ? ' /Font << /F0 6 0 R >>' : '';
  pushObj(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageWidthPt)} ${fmt(pageHeightPt)}] /Resources << /XObject << /Im0 4 0 R >>${fontRes} >> /Contents 5 0 R >>`,
  );
  // 4: Image XObject
  const filterEntry = image.filter ? ` /Filter /${image.filter}` : '';
  pushStreamObj(
    4,
    `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8${filterEntry}`,
    image.bytes,
  );
  // 5: Content Stream
  pushStreamObj(5, '', contentBytes);

  if (hasText) {
    // Build /W array specifying exact width (500 or 1000) per CID range
    const wEntries: string[] = [];
    let rangeStart = 1;
    let rangeWidth = estimatePdfCharWidth(cidToChar[0].codePointAt(0) ?? 0x4e00);
    for (let i = 1; i < cidToChar.length; i++) {
      const w = estimatePdfCharWidth(cidToChar[i].codePointAt(0) ?? 0x4e00);
      if (w !== rangeWidth) {
        wEntries.push(`${rangeStart} ${i} ${rangeWidth}`);
        rangeStart = i + 1;
        rangeWidth = w;
      }
    }
    wEntries.push(`${rangeStart} ${cidToChar.length} ${rangeWidth}`);

    const ttfBytes = buildGlyphlessTtf();
    const cmapBytes = utf8Encoder.encode(buildToUnicodeCmap(cidToChar));
    // All CIDs map to GID 0 (.notdef) since text is invisible (3 Tr)
    const cidToGidBytes = new Uint8Array((cidToChar.length + 1) * 2);

    // 6: Type0 Font
    pushObj(
      6,
      '<< /Type /Font /Subtype /Type0 /BaseFont /SnapCopyGlyphless /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 10 0 R >>',
    );
    // 7: CIDFontType2
    pushObj(
      7,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SnapCopyGlyphless /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 1000 /W [${wEntries.join(' ')}] /CIDToGIDMap 11 0 R >>`,
    );
    // 8: FontDescriptor
    pushObj(
      8,
      '<< /Type /FontDescriptor /FontName /SnapCopyGlyphless /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 0 /FontFile2 9 0 R >>',
    );
    // 9: FontFile2 (glyphless TTF)
    pushStreamObj(9, `/Length1 ${ttfBytes.byteLength}`, ttfBytes);
    // 10: ToUnicode CMap
    pushStreamObj(10, '', cmapBytes);
    // 11: CIDToGIDMap
    pushStreamObj(11, '', cidToGidBytes);
  }

  // Info dictionary
  const cleanTitle = title ? sanitizePdfLiteral(title) : '';
  const titleEntry = cleanTitle ? ` /Title (${cleanTitle})` : '';
  pushObj(infoId, `<< /Producer (SnapCopy)${titleEntry} >>`);

  // Assemble PDF binary with exact byte-offset xref table
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // index 0 unused (free object)
  let byteOffset = 0;

  const pushRaw = (bytes: Uint8Array): void => {
    chunks.push(bytes);
    byteOffset += bytes.byteLength;
  };

  pushRaw(utf8Encoder.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));

  for (const obj of objects) {
    offsets[obj.id] = byteOffset;
    pushRaw(utf8Encoder.encode(`${obj.id} 0 obj\n`));
    pushRaw(obj.body);
    pushRaw(utf8Encoder.encode('\nendobj\n'));
  }

  const xrefOffset = byteOffset;
  const totalObjects = objects.length + 1;
  const xrefLines: string[] = [
    'xref',
    `0 ${totalObjects}`,
    '0000000000 65535 f ',
  ];
  for (let i = 1; i < totalObjects; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `);
  }
  xrefLines.push(
    'trailer',
    `<< /Size ${totalObjects} /Root 1 0 R /Info ${infoId} 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF\n',
  );
  pushRaw(utf8Encoder.encode(xrefLines.join('\n')));

  return concatBytes(chunks);
}

async function zlibDeflateBytes(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const safeCopy = new Uint8Array(raw.byteLength);
  safeCopy.set(raw);
  void writer.write(safeCopy).then(() => writer.close());
  const ab = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(ab);
}

export async function encodeBlobForPdf(blob: Blob): Promise<PdfImagePayload> {
  const bitmap = await createImageBitmap(blob);
  try {
    const width = Math.max(1, bitmap.width);
    const height = Math.max(1, bitmap.height);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Unable to acquire 2D canvas context for PDF export.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);

    if (width * height <= LOSSLESS_RGB_MAX_PIXELS && typeof CompressionStream === 'function') {
      const imgData = ctx.getImageData(0, 0, width, height);
      const rgba = imgData.data;
      const rgb = new Uint8Array(width * height * 3);
      for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        rgb[j] = rgba[i];
        rgb[j + 1] = rgba[i + 1];
        rgb[j + 2] = rgba[i + 2];
      }
      const compressed = await zlibDeflateBytes(rgb);
      return {
        bytes: compressed,
        width,
        height,
        filter: 'FlateDecode',
      };
    }

    const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return {
      bytes: jpegBytes,
      width,
      height,
      filter: 'DCTDecode',
    };
  } finally {
    bitmap.close();
  }
}

export async function buildSearchablePdfBlob(
  blob: Blob,
  lines: readonly OcrLine[],
  title?: string,
): Promise<Blob> {
  const image = await encodeBlobForPdf(blob);
  const pdfBytes = buildSearchablePdfBytes({ image, lines, title });
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  return new Blob([copy], { type: 'application/pdf' });
}
