/**
 * Home v2 (Nov 2026, OPEN-QUESTIONS Q167): the Home category asks for the fields common to the SBI General, ICICI
 * Lombard, HDFC ERGO and Bajaj General home brochures; the sum insured is optional (worked out per property);
 * a live Home template from before gets the new features by the upgrade.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, err, newMobile, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { istToday } from '../src/lib/clock.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';
import { checkDetails, productForm } from '../src/modules/catalogue/productForms.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const day = (n: number) => { const d = new Date(`${istToday()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10).split('-').reverse().join('-'); };
const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
const BASE = { uin: 'IRDAN144RP0002V01201617', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 18, name: 'Simple Home Insurance', policyTerms: [1, 2, 3] };
/** As the SBI General Simple Home brochure reads. */
const SBI_DETAILS = {
  propertyTypes: ['Apartment / flat', 'Independent house'], occupancy: ['Owner', 'Tenant'], tenantsCanInsure: 'Contents only', constructionAccepted: 'Not kutcha construction',
  coverFor: ['Building structure', 'Home contents', 'Valuables and jewellery', 'Portable equipment'], coverBasis: 'Named perils',
  perils: ['Fire', 'Lightning', 'Explosion / implosion', 'Aircraft damage', 'Riot and strike', 'Flood and storm', 'Bursting of water tanks and pipes', 'Missile testing', 'Sprinkler leakage', 'Bush fire', 'Earthquake', 'Burglary and theft', 'Terrorism'],
  valuationBasis: ['Reinstatement value', 'Market value', 'Agreed value'], contentsValuation: ['New for old / replacement', 'Market value'],
  sumInsuredMethod: 'Area of the building (sq ft) × current cost of construction in the locality', multiYearDiscount: '2 years 5%, 3 years 7.5%',
};

async function world() {
  await seedCategoryTemplates({ apply: true });
  const ins = await Insurer.create({ name: 'SBI General', nameKey: 'sbi general', shortCode: 'SBIG', category: 'General', irdaiRegNo: '144', paymentDomains: ['sbigeneral.in'], status: 'ACTIVE' });
  const types = Object.fromEntries((await InsuranceType.find({ ownerAccountId: null }).lean<Array<{ _id: string; name: string }>>()).map((t) => [t.name, t._id])) as Record<string, string>;
  const adv = await registerAdvisor();
  return { insurerId: ins._id as string, types, adv, A: as(adv.token) };
}

describe('Home product details (Q167)', () => {
  it('the Home form has the new sections and fields, and says the sum insured is optional', async () => {
    const w = await world();
    const form = (await w.A.get(`/my-products/types/${w.types.Home}/template`)).body.data.form;
    expect(form.sections).toEqual(['Property', 'Cover', 'Valuation', 'Terms']);
    expect(form.sumInsuredOptional).toBe(true);
    expect(form.fields.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['occupancy', 'tenantsCanInsure', 'constructionAccepted', 'underConstructionCovered', 'coverBasis', 'coverCombinations', 'contentsValuation', 'jewelleryValuation', 'sumInsuredMethod', 'multiYearDiscount', 'otherDiscounts', 'siEscalation', 'claimProcess']));
    expect(form.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key).sort()).toEqual(['coverFor', 'propertyTypes']);
    const building = form.fields.find((f: { key: string }) => f.key === 'valuationBasis');
    expect(building).toMatchObject({ label: 'Building valuation', type: 'CHOICES', options: ['Reinstatement value', 'Market value', 'Agreed value', 'Indemnity'] });
  });

  it('an SBI-like home product publishes with no sum insured; a Health product still needs one', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Home, code: 'SBI-HOME', data: { ...BASE, details: SBI_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.status).toBe(201);
    const d = ok.body.data.publishedVersion.entered.details;
    expect(d.valuationBasis).toEqual(['Reinstatement value', 'Market value', 'Agreed value']);
    expect(d.contentsValuation).toEqual(['Market value', 'New for old / replacement']); // the form's order
    expect(d.coverBasis).toBe('Named perils');
    const health = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Health, code: 'H-1', data: { ...BASE, uin: 'ICIHLIP23144V072223', name: 'Health Elite Plus', adultMin: 18, adultMax: 65 } });
    expect(err(health)).toMatchObject({ status: 400, messageId: 'CAT-13' });
    expect(health.body.error.message).toContain('sum insured options or range');
  });

  it('the covers and property types are still required; wrong values are field errors', async () => {
    const w = await world();
    const thin = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Home, code: 'H-0', data: { ...BASE, details: {} } });
    expect(err(thin)).toMatchObject({ status: 400, messageId: 'CAT-13' });
    expect(thin.body.error.message).toBe('This product cannot be saved yet: property types, covers.'); // no sum insured asked for
    const post = (details: object) => w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Home, code: 'H-2', data: { ...BASE, details: { ...SBI_DETAILS, ...details } } });
    expect(fieldIds(await post({ coverBasis: 'Everything' }))).toEqual({ 'details.coverBasis': 'VAL-22' });
    expect(fieldIds(await post({ perils: ['Fire', 'Alien invasion'] }))).toEqual({ 'details.perils': 'VAL-22' });
    expect(fieldIds(await post({ underConstructionCovered: 'no' }))).toEqual({ 'details.underConstructionCovered': 'VAL-22' });
  });

  it('a building valuation saved as one choice (before it took several) is read as a list of one', () => {
    const { problems, clean } = checkDetails(productForm('HOME'), { valuationBasis: 'Reinstatement value', perils: ['Fire', 'Riot and strike'] });
    expect(problems).toEqual([]);
    expect(clean).toEqual({ valuationBasis: ['Reinstatement value'], perils: ['Fire', 'Riot and strike'] });
    expect(checkDetails(productForm('HOME'), { valuationBasis: 'Guesswork' }).problems).toEqual([{ field: 'details.valuationBasis', messageId: 'VAL-22' }]);
  });
});

describe('Home features (Q167)', () => {
  it('a new Home template has the brochure features; formula limits are Text; fire, burglary and exclusions required', async () => {
    await seedCategoryTemplates({ apply: true });
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Home' }).lean<{ _id: string }>())!._id;
    const tpl = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    const by = Object.fromEntries(tpl!.features.map((f) => [f.key, f]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['terrorism', 'appliance_breakdown', 'portable_equipment', 'art_curios', 'plate_glass', 'public_liability', 'personal_accident', 'baggage', 'cash_in_transit', 'key_replacement', 'domestic_staff', 'valuables_worldwide', 'deductible', 'architect_fees', 'debris_removal', 'temporary_resettlement', 'emergency_purchases', 'si_reinstatement', 'average_waived', 'unoccupied_limit']));
    expect(by.alternate_accommodation!.dataType).toBe('Text');
    expect(by.contents_limit!.dataType).toBe('Text');
    expect(by.unoccupied_limit!.dataType).toBe('Days');
    expect(tpl!.features.filter((f) => f.requiredToPublish).map((f) => f.key).sort()).toEqual(['burglary', 'exclusions', 'fire']);
  });

  it('an add-on cover is saved with its status (terrorism optional, appliance breakdown not covered)', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Home, code: 'ICICI-HOME', data: { ...BASE, uin: '2427II', name: 'Home Insurance Policy', details: { propertyTypes: ['Apartment / flat'], coverFor: ['Building structure', 'Home contents'] },
      features: { fire: { value: true, cover: 'BUILT_IN' }, terrorism: { value: true, cover: 'ADD_ON' }, appliance_breakdown: { cover: 'NOT_COVERED' }, alternate_accommodation: { value: '₹1,00,000', cover: 'ADD_ON' }, unoccupied_limit: { value: 30 } } } });
    expect(ok.status).toBe(201);
    const f = ok.body.data.publishedVersion.entered.features;
    expect(f.terrorism).toMatchObject({ value: true, cover: 'ADD_ON' });
    expect(f.appliance_breakdown).toMatchObject({ cover: 'NOT_COVERED' });
    expect(f.unoccupied_limit.value).toBe(30);
  });
});

describe('quoting without sum insured limits (Q167)', () => {
  it('a home product with no sum insured limits is quoted for the amount worked out for the property', async () => {
    const w = await world();
    let p = (await w.A.get('/profile')).body.data;
    await w.A.put('/profile/professional', { version: p.sections.professional.version, advisorType: 'POSP', categories: ['Home'], licenceNumber: 'POSP-1', licenceValidUntil: day(400) });
    p = (await w.A.get('/profile')).body.data;
    await w.A.put('/profile/personal', { version: p.sections.personal.version, dob: '15-04-1988' });
    await w.A.post('/my-insurers', { insurerId: w.insurerId, agentCode: 'AG-77', declaration: true });
    const prod = (await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Home, code: 'SBI-HOME', data: { ...BASE, details: SBI_DETAILS, features: { fire: { value: true } } } })).body.data;
    const cus = (await w.A.post('/customers', { name: 'Meera Iyer', mobile: newMobile(), dob: '02-02-1980' })).body.data;
    const q0 = (await w.A.post('/quotations', { customerId: cus.id })).body.data;
    // 1,200 sq ft × ₹2,500 a sq ft
    const r = await w.A.patch(`/quotations/${q0.id}`, { version: q0.version, step: 7, inputs: { typeId: w.types.Home, insurerId: w.insurerId, productId: prod.id, people: [`C:${cus.id}`], sumInsured: 3000000, policyTerm: 1, startDate: day(1), answers: { cover_for: 'Building and contents' } } });
    expect(r.body.error ?? null).toBeNull();
    expect(r.status).toBe(200);
    expect(r.body.data.step).toBe(7);
  });
});

describe('upgrade of a live Home template from before (catalogue:upgrade-templates)', () => {
  it('Home v1 becomes version 2 with every new feature; its Amount and Yes/No limits become Text; running again changes nothing', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Home' }).lean<{ _id: string }>())!._id;
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const v1 = await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions: [{ key: 'cover_for', label: 'Cover for', dataType: 'Text', required: true }], factors: [],
      features: [f('fire', 'Fire and allied perils', 'Coverage', 'Yes/No', true), f('earthquake', 'Earthquake', 'Coverage', 'Yes/No'), f('flood', 'Flood and storm', 'Coverage', 'Yes/No'), f('burglary', 'Burglary and theft', 'Coverage', 'Yes/No'),
        f('contents_limit', 'Contents limit', 'Limits and sub-limits', 'Amount in ₹'), f('jewellery_limit', 'Jewellery and valuables limit', 'Limits and sub-limits', 'Amount in ₹'),
        f('alternate_accommodation', 'Alternate accommodation', 'Benefits', 'Yes/No'), f('rent_loss', 'Loss of rent', 'Benefits', 'Yes/No'), f('exclusions', 'Main exclusions', 'Exclusions', 'Text')].map((x, i) => ({ ...x, order: i + 1 })) });
    const r = await upgradeCategoryTemplates({ apply: true, forms: ['HOME'] });
    expect(r.upgraded[0]).toMatchObject({ type: 'Home', form: 'HOME', from: 1, to: 2, retyped: ['contents_limit', 'jewellery_limit', 'alternate_accommodation'] });
    expect(r.upgraded[0]!.added).toEqual(expect.arrayContaining(['terrorism', 'portable_equipment', 'deductible', 'unoccupied_limit']));
    expect((await TemplateVersion.findById(v1._id).lean())!.status).toBe('RETIRED');
    const v2 = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    const by = Object.fromEntries(v2!.features.map((x) => [x.key, x]));
    expect(by.burglary!.requiredToPublish).toBe(false); // the live template's own flag is kept
    expect(by.contents_limit!.dataType).toBe('Text');
    expect(by.alternate_accommodation!.dataType).toBe('Text');
    expect(v2!.questions.map((q) => q.key)).toEqual(['cover_for']);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['HOME'] })).skipped).toEqual([{ type: 'Home', reason: 'already up to date' }]);
    // the default run covers every SkyUp category: Health, Home, Travel, Term Life, Motor (Q173), Life Savings (Q174), Personal Accident (Q175)
    expect((await upgradeCategoryTemplates({ apply: false })).skipped.map((s) => s.type).sort()).toEqual(['Health', 'Home', 'Life Savings', 'Motor Private Car', 'Motor Two-wheeler', 'Personal Accident', 'Term Life', 'Travel']);
  });
});