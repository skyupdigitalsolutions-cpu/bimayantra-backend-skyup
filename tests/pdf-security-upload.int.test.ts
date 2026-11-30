/** Q166: uploading a brochure locked only against changes works; one that needs a password is refused (VAL-26). */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { lockedPdf } from './pdf-security-fixtures.js';
import { app, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const fx = lockedPdf;
const upload = (token: string, bytes: Buffer, purpose = 'BROCHURE') => request(app).post(`/v1/files?purpose=${purpose}`).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'brochure.pdf').send(bytes);

describe('uploading locked PDFs', () => {
  it('a brochure that opens without a password is accepted, for every lock revision', async () => {
    const adv = await registerAdvisor();
    for (const f of ['r2-open.pdf', 'r4-open.pdf', 'r6-open.pdf', 'r6-open-17-pages-objstm.pdf']) {
      const r = await upload(adv.token, fx(f));
      expect(r.status, f).toBe(201);
      expect(r.body.data.type).toBe('PDF');
    }
  });

  it('a PDF that needs a password to open is still refused with VAL-26', async () => {
    const adv = await registerAdvisor();
    for (const f of ['r3-password.pdf', 'r6-password.pdf']) {
      const r = await upload(adv.token, fx(f));
      expect(r.status, f).toBe(400);
      expect(r.body.error.fields[0]).toMatchObject({ field: 'file', messageId: 'VAL-26' });
    }
  });
});