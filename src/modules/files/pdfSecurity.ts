/**
 * Q166 (client report, Nov 2026: Care Health brochures refused as "password-protected"). Many insurer brochures are
 * locked with only an owner password: they open without a password but restrict editing or printing, and carry an
 * /Encrypt dictionary. A PDF needs a password to open only when the empty user password does not unlock it.
 *
 * This checks the empty user password with the PDF standard security handler (ISO 32000-2, 7.6.4):
 *   R2 (RC4 40-bit): Algorithm 2 + 4 · R3/R4 (RC4 / AES-128): Algorithm 2 + 5
 *   R5 (AES-256, Adobe extension level 3): SHA-256 of the validation salt · R6 (AES-256, PDF 2.0): Algorithm 2.B
 * Node's crypto only; RC4 is written out (OpenSSL 3 no longer offers it by default).
 *
 * Returns 'open' (no password needed), 'password' (a password is needed) or 'unknown' (no /Encrypt dictionary could be
 * read, or an unknown security handler): callers treat 'unknown' as before, i.e. refuse the file.
 */
import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

export type PdfLock = 'none' | 'open' | 'password' | 'unknown';

/** The 32-byte padding of the standard security handler (Algorithm 2, step a). */
const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');

// ── A small PDF object reader: enough for the encryption dictionary and the trailer's /ID ──
/** An indirect reference "n g R" (a class, so it is never mistaken for a dictionary). */
class Ref { constructor(readonly n: number, readonly g: number) {} }
type PdfDict = { [k: string]: PdfValue };
type PdfValue = string | number | boolean | null | Buffer | PdfValue[] | PdfDict | Ref;
const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

function skip(b: Buffer, i: number) {
  for (;;) {
    while (i < b.length && WS.has(b[i]!)) i++;
    if (b[i] === 0x25) { while (i < b.length && b[i] !== 0x0a && b[i] !== 0x0d) i++; continue; } // % comment
    return i;
  }
}
function literal(b: Buffer, i: number): [Buffer, number] {
  const out: number[] = []; let depth = 1; i++; // after "("
  while (i < b.length) {
    const c = b[i]!;
    if (c === 0x5c) { // backslash escape
      const n = b[i + 1]!;
      const map: Record<number, number> = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
      if (map[n] !== undefined) { out.push(map[n]!); i += 2; continue; }
      if (n >= 0x30 && n <= 0x37) { let j = i + 1; let v = 0; while (j < i + 4 && b[j]! >= 0x30 && b[j]! <= 0x37) { v = v * 8 + (b[j]! - 0x30); j++; } out.push(v & 0xff); i = j; continue; }
      if (n === 0x0d) { i += b[i + 2] === 0x0a ? 3 : 2; continue; } // line continuation
      if (n === 0x0a) { i += 2; continue; }
      i++; continue; // unknown escape: the backslash is ignored
    }
    if (c === 0x28) depth++;
    if (c === 0x29 && --depth === 0) return [Buffer.from(out), i + 1];
    out.push(c); i++;
  }
  throw new Error('unterminated string');
}
function value(b: Buffer, i: number): [PdfValue, number] {
  i = skip(b, i);
  const c = b[i];
  if (c === undefined) throw new Error('end of data');
  if (c === 0x3c && b[i + 1] === 0x3c) { // << dict >>
    const d: PdfDict = {}; i += 2;
    for (;;) {
      i = skip(b, i);
      if (b[i] === 0x3e && b[i + 1] === 0x3e) return [d, i + 2];
      const [k, j] = value(b, i);
      if (typeof k !== 'string' || !k.startsWith('/')) throw new Error('dictionary key');
      const [v, n] = value(b, j); d[k] = v; i = n;
    }
  }
  if (c === 0x3c) { // <hex>
    const end = b.indexOf(0x3e, i);
    const hex = b.subarray(i + 1, end).toString('latin1').replace(/[^0-9a-fA-F]/g, '');
    return [Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex'), end + 1];
  }
  if (c === 0x28) return literal(b, i);
  if (c === 0x5b) { // [ array ]
    const a: PdfValue[] = []; i++;
    for (;;) { i = skip(b, i); if (b[i] === 0x5d) return [a, i + 1]; const [v, n] = value(b, i); a.push(v); i = n; }
  }
  if (c === 0x2f) { let j = i + 1; while (j < b.length && !WS.has(b[j]!) && !DELIM.has(b[j]!)) j++; return [b.subarray(i, j).toString('latin1'), j]; }
  // number, possibly an indirect reference "12 0 R", or true / false / null
  let j = i; while (j < b.length && !WS.has(b[j]!) && !DELIM.has(b[j]!)) j++;
  const word = b.subarray(i, j).toString('latin1');
  if (word === 'true' || word === 'false') return [word === 'true', j];
  if (word === 'null') return [null, j];
  const n = Number(word);
  if (!Number.isFinite(n)) throw new Error(`unexpected "${word}"`);
  const ref = /^\s*(\d+)\s+R\b/.exec(b.subarray(j, j + 16).toString('latin1'));
  if (Number.isInteger(n) && ref) return [new Ref(n, Number(ref[1])), j + ref[0].length];
  return [n, j];
}
const isRef = (v: PdfValue | undefined): v is Ref => v instanceof Ref;
const isDict = (v: PdfValue | undefined): v is PdfDict => !!v && typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v) && !(v instanceof Ref);

/** The object "n g obj" (its last definition: incremental updates append newer ones). */
function object(b: Buffer, n: number, g: number): PdfValue | undefined {
  const re = new RegExp(`(?:^|[^0-9])${n}\\s+${g}\\s+obj\\b`, 'g');
  const s = b.toString('latin1'); let at = -1;
  for (const m of s.matchAll(re)) at = m.index! + m[0].length;
  return at < 0 ? undefined : value(b, at)[0];
}

/** The /Encrypt dictionary and the first /ID string of the latest trailer (or cross-reference stream). */
function encryption(b: Buffer): { dict: PdfDict; id0: Buffer } | null {
  const s = b.toString('latin1');
  const last = (re: RegExp) => { let at = -1; for (const m of s.matchAll(re)) at = m.index! + m[0].length; return at; };
  const at = last(/\/Encrypt(?![A-Za-z])/g); // not /EncryptMetadata
  if (at < 0) return null;
  let enc: PdfValue | undefined = value(b, at)[0];
  if (isRef(enc)) enc = object(b, enc.n, enc.g);
  if (!isDict(enc)) return null;
  let id0: Buffer = Buffer.alloc(0);
  const idAt = last(/\/ID(?![A-Za-z])/g);
  if (idAt >= 0) { const [ids] = value(b, idAt); if (Array.isArray(ids) && Buffer.isBuffer(ids[0])) id0 = ids[0]; }
  return { dict: enc, id0 };
}

// ── The standard security handler ──
function rc4(key: Buffer, data: Buffer) {
  const S = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + S[i]! + key[i % key.length]!) & 0xff; [S[i], S[j]] = [S[j]!, S[i]!]; }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 0xff; j = (j + S[i]!) & 0xff; [S[i], S[j]] = [S[j]!, S[i]!];
    out[k] = data[k]! ^ S[(S[i]! + S[j]!) & 0xff]!;
  }
  return out;
}
const md5 = (...parts: Buffer[]) => createHash('md5').update(Buffer.concat(parts)).digest();

/** Algorithm 2.B (R6): the hash of a password with a salt (and the user key, for owner checks; empty here). */
function hash2B(password: Buffer, salt: Buffer, udata: Buffer) {
  let K = createHash('sha256').update(Buffer.concat([password, salt, udata])).digest();
  for (let i = 0; ; i++) {
    const K1 = Buffer.concat(Array.from({ length: 64 }, () => Buffer.concat([password, K, udata])));
    const c = createCipheriv('aes-128-cbc', K.subarray(0, 16), K.subarray(16, 32)); c.setAutoPadding(false);
    const E = Buffer.concat([c.update(K1), c.final()]);
    let sum = 0; for (let k = 0; k < 16; k++) sum += E[k]!;
    K = createHash(['sha256', 'sha384', 'sha512'][sum % 3]!).update(E).digest();
    if (i >= 63 && E[E.length - 1]! <= i - 31) break;
  }
  return K.subarray(0, 32);
}

/** True when the empty user password opens a PDF with this encryption dictionary. */
function emptyPasswordOpens(d: PdfDict, id0: Buffer): boolean | null {
  const R = typeof d['/R'] === 'number' ? d['/R'] : null;
  const O = d['/O']; const U = d['/U']; const P = d['/P'];
  if (d['/Filter'] !== '/Standard' || R === null || !Buffer.isBuffer(U) || !Buffer.isBuffer(O) || typeof P !== 'number') return null;
  const empty = Buffer.alloc(0);
  if (R === 5) return createHash('sha256').update(Buffer.concat([empty, U.subarray(32, 40)])).digest().equals(U.subarray(0, 32));
  if (R === 6) return hash2B(empty, U.subarray(32, 40), empty).equals(U.subarray(0, 32));
  if (R < 2 || R > 4) return null;
  const p = Buffer.alloc(4); p.writeInt32LE(P | 0);
  const n = R === 2 ? 5 : Math.max(5, Math.min(16, (typeof d['/Length'] === 'number' ? d['/Length'] : 40) / 8));
  let key = md5(PAD, O.subarray(0, 32), p, id0, R >= 4 && d['/EncryptMetadata'] === false ? Buffer.from([0xff, 0xff, 0xff, 0xff]) : empty);
  if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, n));
  key = key.subarray(0, n);
  if (R === 2) return rc4(key, PAD).equals(U.subarray(0, 32));
  let x = rc4(key, md5(PAD, id0));
  for (let i = 1; i <= 19; i++) x = rc4(Buffer.from(key.map((k) => k ^ i)), x);
  return x.equals(U.subarray(0, 16));
}

/** How a PDF is locked: not at all, only against changes (opens without a password), with a password, or unknown. */
export function pdfLock(bytes: Buffer): PdfLock {
  if (!/\/Encrypt(?![A-Za-z])/.test(bytes.toString('latin1'))) return 'none';
  try {
    const enc = encryption(bytes);
    if (!enc) return 'unknown';
    const opens = emptyPasswordOpens(enc.dict, enc.id0);
    return opens === null ? 'unknown' : opens ? 'open' : 'password';
  } catch {
    return 'unknown';
  }
}


// ── Page count of a PDF locked only against changes (Q166) ──
// pdf-lib cannot read objects kept in encrypted object streams, so it cannot count such a PDF's pages, nor split it.
// The brochure reader then sends the original file to Document AI in page ranges; for that it needs the page count,
// read here: the file key from the empty password, the object streams decrypted and inflated, Root → Pages → /Count.

type Cipher = 'RC4' | 'AESV2' | 'AESV3';
function fileKey(d: PdfDict, id0: Buffer): { key: Buffer; cipher: Cipher } | null {
  const R = d['/R']; const O = d['/O']; const U = d['/U']; const P = d['/P'];
  if (typeof R !== 'number' || !Buffer.isBuffer(O) || !Buffer.isBuffer(U) || typeof P !== 'number') return null;
  const empty = Buffer.alloc(0);
  if (R === 5 || R === 6) {
    const UE = d['/UE'];
    if (!Buffer.isBuffer(UE)) return null;
    const k = R === 5 ? createHash('sha256').update(U.subarray(40, 48)).digest() : hash2B(empty, U.subarray(40, 48), empty);
    const c = createDecipheriv('aes-256-cbc', k, Buffer.alloc(16)); c.setAutoPadding(false);
    return { key: Buffer.concat([c.update(UE.subarray(0, 32)), c.final()]), cipher: 'AESV3' };
  }
  const p = Buffer.alloc(4); p.writeInt32LE(P | 0);
  const n = R === 2 ? 5 : Math.max(5, Math.min(16, (typeof d['/Length'] === 'number' ? d['/Length'] : 40) / 8));
  let key = md5(PAD, O.subarray(0, 32), p, id0, R >= 4 && d['/EncryptMetadata'] === false ? Buffer.from([0xff, 0xff, 0xff, 0xff]) : empty);
  if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, n));
  const cf = d['/CF']; const std = isDict(cf) ? cf['/StdCF'] : undefined;
  const cfm = isDict(std) ? std['/CFM'] : undefined;
  return { key: key.subarray(0, n), cipher: R === 4 && cfm === '/AESV2' ? 'AESV2' : 'RC4' };
}
function decrypt(fk: { key: Buffer; cipher: Cipher }, num: number, gen: number, data: Buffer) {
  if (fk.cipher === 'AESV3') { const c = createDecipheriv('aes-256-cbc', fk.key, data.subarray(0, 16)); return Buffer.concat([c.update(data.subarray(16)), c.final()]); }
  const salt = fk.cipher === 'AESV2' ? Buffer.from('sAlT', 'latin1') : Buffer.alloc(0);
  const k = md5(fk.key, Buffer.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, (gen >> 8) & 0xff]), salt).subarray(0, Math.min(fk.key.length + 5, 16));
  if (fk.cipher === 'AESV2') { const c = createDecipheriv('aes-128-cbc', k, data.subarray(0, 16)); return Buffer.concat([c.update(data.subarray(16)), c.final()]); }
  return rc4(k, data);
}

/** Every "n g obj" in the file: its number, generation, and where its value starts (last definition wins). */
function objectIndex(b: Buffer) {
  const at = new Map<number, { gen: number; start: number }>();
  for (const m of b.toString('latin1').matchAll(/(?:^|[^0-9])(\d+)\s+(\d+)\s+obj\b/g)) at.set(Number(m[1]), { gen: Number(m[2]), start: m.index! + m[0].length });
  return at;
}

/** The page count of a PDF that opens without a password, or null when it cannot be read. */
export function lockedPdfPageCount(bytes: Buffer): number | null {
  try {
    const enc = encryption(bytes);
    if (!enc || !emptyPasswordOpens(enc.dict, enc.id0)) return null;
    const fk = fileKey(enc.dict, enc.id0);
    if (!fk) return null;
    const index = objectIndex(bytes);
    const direct = (n: number): PdfValue | undefined => { const o = index.get(n); return o ? value(bytes, o.start)[0] : undefined; };
    const num = (v: PdfValue | undefined): number | null => (typeof v === 'number' ? v : isRef(v) ? num(direct(v.n)) : null);
    // Objects inside object streams: decrypt and inflate each /Type /ObjStm once, read its header of "number offset" pairs
    let packed: Map<number, PdfValue> | null = null;
    const fromStreams = (n: number): PdfValue | undefined => {
      if (!packed) {
        packed = new Map();
        for (const [objNum, o] of index) {
          const [dict, after] = value(bytes, o.start);
          if (!isDict(dict) || dict['/Type'] !== '/ObjStm') continue;
          const len = num(dict['/Length']); const first = num(dict['/First']); const count = num(dict['/N']);
          if (len === null || first === null || count === null) continue;
          let s0 = bytes.indexOf('stream', after, 'latin1') + 6;
          if (bytes[s0] === 0x0d) s0++;
          if (bytes[s0] === 0x0a) s0++;
          let data = decrypt(fk, objNum, o.gen, bytes.subarray(s0, s0 + len));
          if (dict['/Filter'] === '/FlateDecode' || (Array.isArray(dict['/Filter']) && dict['/Filter'][0] === '/FlateDecode')) data = inflateSync(data);
          const head = data.subarray(0, first).toString('latin1').trim().split(/\s+/).map(Number);
          for (let i = 0; i < count; i++) {
            try { packed.set(head[i * 2]!, value(data, first + head[i * 2 + 1]!)[0]); } catch { /* skip an object that cannot be read */ }
          }
        }
      }
      return packed.get(n);
    };
    const get = (v: PdfValue | undefined): PdfValue | undefined => (isRef(v) ? direct(v.n) ?? fromStreams(v.n) : v);
    const s = bytes.toString('latin1');
    let root: PdfValue | undefined;
    for (const m of s.matchAll(/\/Root\s+(\d+)\s+(\d+)\s+R/g)) root = new Ref(Number(m[1]), Number(m[2]));
    const catalog = get(root);
    const pages = isDict(catalog) ? get(catalog['/Pages']) : undefined;
    const count = isDict(pages) ? num(get(pages['/Count'])) : null;
    return count !== null && count > 0 ? count : null;
  } catch {
    return null;
  }
}