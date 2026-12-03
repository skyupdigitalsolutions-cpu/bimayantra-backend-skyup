/**
 * Personal Accident v2 (Dec 2026, OPEN-QUESTIONS Q175): the Personal Accident category asks for the fields common to
 * the SBI General, Niva Bupa, National Insurance and HDFC ERGO personal accident brochures; the feature template has
 * the brochure benefits (each in at least two of them); a live PA template from before gets them by the upgrade; and a
 * PA brochure from a health insurer is read as Personal Accident, not Health, while travel brochures stay Travel.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { defaultTemplateFor, seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';
import { categoryMismatch, detectCategory } from '../src/modules/catalogue/brochureCategory.js';
import { extractUin } from '../src/modules/catalogue/ocr.service.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
const keys = (list: Array<{ key: string }>) => list.map((f) => f.key);
/** As the HDFC ERGO Individual Personal Accident brochure reads (Essential, Advanced, Elite). */
const HDFC = { uin: 'HDHHLIP21346V042021', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 18, name: 'Individual Personal Accident', adultMin: 18, adultMax: 69, coversChildren: true, childMin: 0, childMax: 25,
  sumInsured: { min: 2000000, max: 100000000 }, policyTerms: [1, 2, 3] };
const HDFC_DETAILS = {
  coverages: ['Accidental death', 'Permanent total disability', 'Permanent partial disability', 'Temporary total disability'], ttdWeeklyBenefit: 75000, ttdMaxWeeks: 52, ttdRule: '2% of sum insured a week, earning members only',
  incomeMultiple: 25, sumInsuredRule: 'Salaried 20×, self-employed 25× annual income', familyMembers: ['Self', 'Spouse', 'Children', 'Parents'], dependantSumInsured: 'Non-earning spouse and parents 50% of the policy holder, max ₹1 crore',
  childOnlyWithParent: true, familyDiscount: '10% for 2 or more members', multiYearDiscount: '2 years 7.5%, 3 years 10%', freeLookDays: 15,
};

async function world() {
  await seedCategoryTemplates({ apply: true });
  const ins = await Insurer.create({ name: 'HDFC ERGO', nameKey: 'hdfc ergo', shortCode: 'HDFCERGO', category: 'General', irdaiRegNo: '146', paymentDomains: ['hdfcergo.com'], status: 'ACTIVE' });
  const types = Object.fromEntries((await InsuranceType.find({ ownerAccountId: null }).lean<Array<{ _id: string; name: string }>>()).map((t) => [t.name, t._id])) as Record<string, string>;
  const adv = await registerAdvisor();
  return { insurerId: ins._id as string, types, adv, A: as(adv.token) };
}

describe('Personal Accident product details (Q175)', () => {
  it('the form has the new sections and fields; required ones are unchanged; v1 fields are kept', async () => {
    const w = await world();
    const form = (await w.A.get(`/my-products/types/${w.types['Personal Accident']}/template`)).body.data.form;
    expect(form.sections).toEqual(['Cover', 'Eligibility', 'Discounts', 'Policy terms']);
    expect(keys(form.fields)).toEqual(expect.arrayContaining(['coverages', 'ttdWeeklyBenefit', 'incomeMultiple', 'occupationClasses', 'coverOptions', 'ttdMaxWeeks', 'ttdRule', 'worldwideCover', 'sumInsuredRule',
      'familyMembers', 'dependantSumInsured', 'childOnlyWithParent', 'familyDiscount', 'multiYearDiscount', 'otherDiscounts', 'freeLookDays']));
    expect(new Set(form.fields.map((f: { section: string }) => f.section))).toEqual(new Set(form.sections));
    expect(form.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key)).toEqual(['coverages']);
    expect(form).toMatchObject({ entryAges: 'ADULT_CHILD', variantCoverTypes: true });
  });

  it('an HDFC ERGO-like product publishes with its details', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Personal Accident'], code: 'IPA', data: { ...HDFC, details: HDFC_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.status).toBe(201);
    expect(ok.body.data.publishedVersion.entered.details).toMatchObject({ ttdMaxWeeks: 52, familyMembers: ['Self', 'Spouse', 'Children', 'Parents'], childOnlyWithParent: true, freeLookDays: 15 });
  });

  it('a product saved before with only the v1 details still saves', async () => {
    const w = await world();
    const v1 = { coverages: ['Accidental death', 'Permanent total disability'], ttdWeeklyBenefit: 20000, incomeMultiple: 6, occupationClasses: ['Class I', 'Class II'] };
    expect((await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Personal Accident'], code: 'OLD', data: { ...HDFC, details: v1 } })).status).toBe(201);
  });

  it('wrong values are field errors', async () => {
    const w = await world();
    const post = (details: object) => w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Personal Accident'], code: 'IPA-2', data: { ...HDFC, details: { ...HDFC_DETAILS, ...details } } });
    expect(fieldIds(await post({ ttdMaxWeeks: 0 }))).toEqual({ 'details.ttdMaxWeeks': 'VAL-12' });
    expect(fieldIds(await post({ familyMembers: ['Self', 'Friends'] }))).toEqual({ 'details.familyMembers': 'VAL-22' });
    expect(fieldIds(await post({ freeLookDays: 90 }))).toEqual({ 'details.freeLookDays': 'VAL-12' });
  });
});

describe('Personal Accident features (Q175)', () => {
  it('a new template has the brochure benefits; formulas are Text; only accidental death is required', () => {
    const t = defaultTemplateFor('PERSONAL_ACCIDENT')!;
    const by = Object.fromEntries(t.features.map((f) => [f.key, f]));
    expect(t.features).toHaveLength(25);
    expect(new Set(keys(t.features)).size).toBe(25);
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['adventure_sports', 'hospital_cash', 'accidental_opd', 'road_ambulance', 'air_ambulance', 'mortal_remains', 'funeral_expenses', 'loan_protector', 'broken_bones',
      'burns', 'coma', 'home_vehicle_modification', 'prosthetics', 'marriage_expenses', 'elderly_care', 'family_transport', 'head_spinal_injury']));
    for (const k of ['ppd', 'ttd', 'child_education', 'loan_protector']) expect(by[k]!.dataType).toBe('Text');
    expect(by.accidental_death).toMatchObject({ dataType: 'Percentage', requiredToPublish: true });
    expect(t.features.filter((f) => f.requiredToPublish).map((f) => f.key)).toEqual(['accidental_death']);
    expect(t.questions.map((q) => q.key)).toEqual(['occupation_class']); // the quotation question is kept
  });

  it('a benefit is saved with how it is offered (loan protector as an add-on, pet care not a template feature)', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Personal Accident'], code: 'IPA', data: { ...HDFC, details: HDFC_DETAILS,
      features: { accidental_death: { value: 100, cover: 'BUILT_IN' }, ttd: { value: '2% of sum insured a week, max ₹75,000, 52 weeks', cover: 'ADD_ON' }, loan_protector: { value: 'Outstanding principal, up to the sum insured', cover: 'ADD_ON' }, coma: { cover: 'NOT_COVERED' } } } });
    expect(ok.status).toBe(201);
    const f = ok.body.data.publishedVersion.entered.features;
    expect(f.ttd).toMatchObject({ cover: 'ADD_ON' });
    expect(f.loan_protector).toMatchObject({ value: 'Outstanding principal, up to the sum insured', cover: 'ADD_ON' });
    expect(f.coma).toMatchObject({ cover: 'NOT_COVERED' });
  });
});

describe('upgrade of a live Personal Accident template from before (catalogue:upgrade-templates)', () => {
  it('v1 becomes version 2; PPD, TTD and education become Text; the admin\'s own feature stays; running again changes nothing', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Personal Accident' }).lean<{ _id: string }>())!._id;
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const v1Features = [f('accidental_death', 'Accidental death', 'Coverage', 'Percentage', true), f('ptd', 'Permanent total disability', 'Coverage', 'Percentage'), f('ppd', 'Permanent partial disability', 'Coverage', 'Yes/No'),
      f('ttd', 'Temporary total disability', 'Coverage', 'Yes/No'), f('medical_expenses', 'Accident medical expenses', 'Limits and sub-limits', 'Text'), f('child_education', 'Children\'s education benefit', 'Benefits', 'Yes/No'),
      f('cumulative_bonus', 'Cumulative bonus', 'Benefits', 'Percentage'), f('exclusions', 'Main exclusions', 'Exclusions', 'Text'), f('pet_care', 'Pet care', 'Benefits', 'Text')].map((x, i) => ({ ...x, order: i + 1 }));
    const questions = [{ key: 'occupation_class', label: 'Occupation class', dataType: 'Text', required: true }];
    const v1 = await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions, factors: [], features: v1Features });

    const r = await upgradeCategoryTemplates({ apply: true }); // the default run includes Personal Accident
    expect(r.upgraded.map((u) => u.type)).toEqual(['Personal Accident']);
    expect(r.upgraded[0]).toMatchObject({ form: 'PERSONAL_ACCIDENT', from: 1, to: 2, matched: [] });
    expect([...r.upgraded[0]!.retyped].sort()).toEqual(['child_education', 'ppd', 'ttd']);
    expect(r.upgraded[0]!.added).toHaveLength(17);
    expect((await TemplateVersion.findById(v1._id).lean())!.status).toBe('RETIRED');

    const v2 = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    expect(v2!.features).toHaveLength(26); // 25 defaults + the admin's own, at the end
    expect(v2!.features.at(-1)!.key).toBe('pet_care');
    expect(v2!.features.find((x) => x.key === 'ttd')).toMatchObject({ dataType: 'Text', help: expect.stringContaining('a week') });
    expect(v2!.questions.map((q) => q.key)).toEqual(['occupation_class']);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['PERSONAL_ACCIDENT'] })).skipped).toEqual([{ type: 'Personal Accident', reason: 'already up to date' }]);
  });
});

describe('PA brochures from health insurers (Q175)', () => {
  // Short excerpts: a PA brochure of a health insurer also talks of hospitalisation, cashless and network hospitals
  const HDFC_TEXT = 'Individual Personal Accident. Accidental Death. Accident Hospital Cash. Accident In-patient Hospitalisation with Restore Benefit: pre-hospitalization and post hospitalization and daycare procedures. Cashless treatment at network hospitals. '
    + 'Broken Bones. Burns. Coma. Cost of Prosthetics. Elderly Care. Education Fund. Homemaker Care Allowance. Loan Secure. Marriage Expenses for Children. Modification of Residence/Vehicle. Permanent Total Disablement (PTD). '
    + 'Permanent Partial Disablement (PPD). Temporary Total Disablement (TTD). Income support. IPA UIN: HDHHLIP21346V042021';
  const SBI_TEXT = 'SBI General\'s Individual Personal Accident. Accidental Death + Permanent Total Disability (PTD) + Permanent Partial Disability (PPD) + Temporary Total Disability (TTD). Education Benefit. '
    + 'Hospital Confinement Allowance. Cumulative bonus. Premium is calculated on occupation. UIN: SBIPAIP12002V011112';
  const TRAVEL_TEXT = 'Travel insurance for your trip abroad. Trip cancellation, baggage loss, passport loss, flight delay. Emergency medical expenses overseas. Repatriation of mortal remains. Personal accident: accidental death and permanent total disablement. Adventure sports cover. Coma benefit. Single trip and multi-trip, USD 50,000.';

  it.each([['HDFC ERGO', HDFC_TEXT], ['SBI General', SBI_TEXT]])('%s: read as Personal Accident and refused for Health', (_n, text) => {
    expect(detectCategory(text)).toMatchObject({ family: 'PERSONAL_ACCIDENT', form: 'PERSONAL_ACCIDENT', clear: true });
    expect(categoryMismatch('HEALTH', text)).toMatchObject({ form: 'PERSONAL_ACCIDENT' });
    expect(categoryMismatch('PERSONAL_ACCIDENT', text)).toBeNull();
  });

  it('a travel brochure with a PA section and adventure sports stays Travel', () => {
    expect(detectCategory(TRAVEL_TEXT)).toMatchObject({ family: 'TRAVEL', clear: true });
    expect(categoryMismatch('TRAVEL', TRAVEL_TEXT)).toBeNull();
  });

  it('the PA UINs are read', () => {
    expect(extractUin(HDFC_TEXT)).toBe('HDHHLIP21346V042021');
    expect(extractUin(SBI_TEXT)).toBe('SBIPAIP12002V011112');
    expect(extractUin('Product Name: Personal Accident Plan. Product UIN: NBHPAIP25036V022425| UIN: NB/BR/CA/2024-25/480.')).toBe('NBHPAIP25036V022425'); // not the advert's number
    expect(extractUin('Personal Accident Insurance (Individual) Policy Page 1 of 12 UIN: NICPAIP24160V032324')).toBe('NICPAIP24160V032324');
  });
});