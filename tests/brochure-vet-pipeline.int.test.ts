/**
 * Q165 end to end: an advisor reads a brochure written like Health Elite Plus; the reading the advisor gets back has
 * the checks applied (years converted, unusual values flagged, product-name words not taken as variants, the
 * sum-insured list in lakhs read as a list).
 */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, as, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType } from '../src/modules/catalogue/types.model.js';
import { seedCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';

type Page = { number: number; confidence: number; text: string };
const ELITE: Page[] = [
  { number: 1, confidence: 0.96, text: 'Health Elite Plus\nUIN: ICIHLIP23144V072223\nComplete Health Insurance plans: Plus and Elite variants\nSum Insured: 5,7.5,10,15,20,25 Lacs\nPolicy term: 1, 2 or 3 years' },
  { number: 2, confidence: 0.95, text: 'In-patient hospitalisation covered\nPre-existing disease waiting period: 2 years\nPost-hospitalisation: 5 days\nPre-hospitalisation: 60 days\nInitial waiting period: 30 days' },
];
vi.mock('../src/modules/documents/reader.js', () => ({
  readerEnabled: () => true,
  readDocument: async () => null,
  ocrText: async () => '',
  ocrPages: async () => ({ text: ELITE.map((p) => p.text).join('\n'), pages: ELITE }),
}));

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n2 0 obj << /Type /Page >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
async function settled(get: () => Promise<{ body: { data: { status: string } } }>) {
  let job = (await get()).body.data;
  for (let i = 0; i < 100 && ['QUEUED', 'PROCESSING'].includes(job.status); i++) { await new Promise((r) => setTimeout(r, 20)); job = (await get()).body.data; }
  return job as Record<string, any>;
}

describe('brochure reading with the checks (Q165)', () => {
  it('years become months, an unusual value is flagged, product-name words are no variants, lakh lists are read in full', async () => {
    await seedCategoryTemplates({ apply: true });
    await Insurer.create({ name: 'ICICI Lombard', nameKey: 'icici lombard', shortCode: 'ICICI', category: 'General', irdaiRegNo: '115', paymentDomains: ['icicilombard.com'], status: 'ACTIVE' });
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Health' }).lean<{ _id: string }>())!._id;
    const adv = await registerAdvisor('Asha Rao');
    const fileId = (await request(app).post('/v1/files?purpose=BROCHURE').set('Authorization', `Bearer ${adv.token}`).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'b.pdf').send(PDF)).body.data.id;
    const start = await as(adv.token).post('/my-products/brochure-reading', { typeId, fileId });
    const job = await settled(() => as(adv.token).get(`/my-products/brochure-reading/${start.body.data.id}`));
    expect(job.status).toBe('REVIEW_REQUIRED');
    const row = (k: string) => job.rows.find((r: { key: string }) => r.key === k);
    expect(row('ped_wait')).toMatchObject({ found: true, value: '24', check: null });
    expect(row('post_hosp')).toMatchObject({ found: true, value: '5' });
    expect(row('post_hosp').check).toMatch(/unusual for post-hospitalisation/);
    expect(row('pre_hosp')).toMatchObject({ found: true, value: '60', check: null });
    expect(job.variants).toEqual([]); // "Plus" and "Elite" are words of the product's name
    const result = (await as(adv.token).post(`/my-products/brochure-reading/${job.id}/result`)).body.data;
    expect(result.data.features.ped_wait).toMatchObject({ value: 24 });
    expect(result.data.sumInsured.options).toEqual([500000, 750000, 1000000, 1500000, 2000000, 2500000]);
    expect(result.variants ?? []).toEqual([]);
  });
});