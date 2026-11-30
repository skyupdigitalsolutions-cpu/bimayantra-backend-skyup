/**
 * Q166: PDFs locked only against changes (they open without a password, as the Care Health brochures) are told apart
 * from PDFs that need a password, for every lock revision; locked PDFs longer than one OCR request are read as page
 * ranges of the original file. Test PDFs: tests/pdf-security-fixtures.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { lockedPdf } from './pdf-security-fixtures.js';
import { lockedPdfPageCount, pdfLock } from '../src/modules/files/pdfSecurity.js';
import { opensCleanly } from '../src/modules/files/files.service.js';

const requests: Array<{ pages?: number[] }> = [];
vi.mock('../src/config/env.js', async (orig) => {
  const real = (await orig()) as { env: Record<string, unknown> };
  return { ...real, env: { ...real.env, DOCUMENT_READER: 'google', DOCUMENT_AI_PROJECT_ID: 'p', DOCUMENT_AI_PROCESSOR_ID: 'x' } };
});
vi.mock('@google-cloud/documentai', () => ({
  v1: {
    DocumentProcessorServiceClient: class {
      async processDocument(req: { processOptions?: { individualPageSelector?: { pages: number[] } } }) {
        const pages = req.processOptions?.individualPageSelector?.pages;
        requests.push({ pages });
        const sel = pages ?? [1];
        const text = sel.map((n) => `text of page ${n}\n`).join('');
        let at = 0;
        // as Document AI: one page per selected page, numbered as in the original file
        return [{ document: { text, pages: sel.map((n) => { const t = `text of page ${n}\n`; const seg = { startIndex: at, endIndex: at + t.length }; at += t.length; return { pageNumber: n, layout: { confidence: 0.9, textAnchor: { textSegments: [seg] } } }; }) } }];
      }
    },
  },
}));

const fx = lockedPdf;

describe('which locked PDFs open without a password', () => {
  it('every lock revision: owner-only locks open, user-password locks do not', () => {
    for (const r of ['r2', 'r3', 'r4', 'r5', 'r6']) {
      expect(pdfLock(fx(`${r}-open.pdf`)), `${r}-open`).toBe('open');
      expect(pdfLock(fx(`${r}-password.pdf`)), `${r}-password`).toBe('password');
      expect(opensCleanly(fx(`${r}-open.pdf`), 'PDF'), `${r}-open accepted`).toBe(true);
      expect(opensCleanly(fx(`${r}-password.pdf`), 'PDF'), `${r}-password refused`).toBe(false);
    }
  });

  it('no lock is "none"; a lock that cannot be read is "unknown" and still refused', () => {
    expect(pdfLock(Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1'))).toBe('none');
    const unreadable = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n', 'latin1');
    expect(pdfLock(unreadable)).toBe('unknown');
    expect(opensCleanly(unreadable, 'PDF')).toBe(false);
    // /EncryptMetadata alone is not a lock
    expect(pdfLock(Buffer.from('%PDF-1.4\n1 0 obj << /EncryptMetadata false >> endobj\n%%EOF\n', 'latin1'))).toBe('none');
  });

  it('the page count of a locked PDF whose pages are in encrypted object streams (pdf-lib cannot read it)', () => {
    expect(lockedPdfPageCount(fx('r6-open-17-pages-objstm.pdf'))).toBe(17);
    expect(lockedPdfPageCount(fx('r3-open.pdf'))).toBe(1);
    expect(lockedPdfPageCount(fx('r6-password.pdf'))).toBeNull(); // needs a password: not read
  });
});

describe('reading a locked brochure longer than one OCR request', () => {
  it('17 locked pages → the original file twice, pages 1–15 then 16–17, numbered as in the brochure', async () => {
    const { ocrPages, splitPdf } = await import('../src/modules/documents/reader.js');
    const bytes = fx('r6-open-17-pages-objstm.pdf');
    const parts = await splitPdf(bytes, 15);
    expect(parts.map((p) => [p.firstPage, p.pages])).toEqual([[1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]], [16, [16, 17]]]);
    expect(parts.every((p) => p.bytes === bytes)).toBe(true); // never cut into new files: their content would stay encrypted
    requests.length = 0;
    const read = await ocrPages(bytes, 'application/pdf');
    expect(requests.map((r) => r.pages?.length)).toEqual([15, 2]);
    expect(read.pages.map((p) => p.number)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    expect(read.pages[16]!.text).toBe('text of page 17\n');
  });

  it('a short locked PDF goes in one request without a page selector', async () => {
    const { ocrPages } = await import('../src/modules/documents/reader.js');
    requests.length = 0;
    await ocrPages(fx('r6-open.pdf'), 'application/pdf');
    expect(requests).toEqual([{ pages: undefined }]);
  });
});