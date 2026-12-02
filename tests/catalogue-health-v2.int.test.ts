/**
 * Health v2 (Nov 2026, OPEN-QUESTIONS Q162–Q163): the Health category asks for the fields common to real brochures
 * (ICICI Health Elite Plus, Care Classic, Corona Kavach), every feature can say how it is offered (built-in, add-on,
 * not covered), and a live Health template from before gets the new features by an upgrade.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ProductVersion } from '../src/modules/catalogue/product.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';
import { buildRequest, mergeAi } from '../src/modules/catalogue/brochureAi.js';
import { decidedResult } from '../src/modules/catalogue/ocr.service.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
const BASE = { uin: 'ICIHLIP23144V072223', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 0, name: 'Health Elite Plus', adultMin: 6, adultMax: 65, coversChildren: true, childMin: 0, childMax: 25, sumInsured: { options: [500000, 1000000, 2500000] }, policyTerms: [1, 2, 3] };

async function insurer() {
  return (await Insurer.create({ name: 'ICICI Lombard', nameKey: 'icici lombard', shortCode: 'ICICI', category: 'General', irdaiRegNo: '115', paymentDomains: ['icicilombard.com'], status: 'ACTIVE' }))._id as string;
}
async function healthType() {
  return (await InsuranceType.findOne({ ownerAccountId: null, name: 'Health' }).lean<{ _id: string }>())!._id;
}

describe('Health product details (Q162)', () => {
  it('the Health form has the new sections and fields; an Elite Plus-like product saves them all', async () => {
    await seedCategoryTemplates({ apply: true });
    const [insurerId, typeId] = [await insurer(), await healthType()];
    const adv = await registerAdvisor();
    const form = (await as(adv.token).get(`/my-products/types/${typeId}/template`)).body.data.form;
    expect(form.sections).toEqual(['Plan', 'Eligibility', 'Members', 'Cost sharing', 'Discounts', 'Renewal', 'Policy terms', 'Network']);
    expect(form.fields.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['zonalPricing', 'pricingZones', 'proposerMinAge', 'noMaxEntryAge', 'childFloaterOnlyUpTo', 'childExitAge', 'preMedicalCheckup', 'relationshipsCovered', 'voluntaryCoPayOptions', 'zoneCoPay', 'multiYearDiscount', 'otherDiscounts', 'freeLookDays', 'taxBenefit80D', 'claimIntimation', 'claimSettlementTime', 'cancellationRefund']));
    expect(form.fields.some((f: { required: boolean }) => f.required)).toBe(false); // Health details stay optional
    const details = {
      planType: 'Comprehensive', zonalPricing: true, pricingZones: 'Zone A: Delhi, Mumbai; Zone B: Bangalore, Pune', childFloaterOnlyUpTo: 5,
      preMedicalCheckup: 'Not needed below age 46 and sum insured up to ₹10 lakh', relationshipsCovered: ['Siblings', 'Self', 'Spouse', 'Children', 'Parents'],
      voluntaryCoPayOptions: [20, 5, 10, 15, 5], zoneCoPay: '8% one zone up, 16% two zones up', multiYearDiscount: '2 years: 10% on 2nd year; 3 years: 15% on 3rd year',
      otherDiscounts: 'Pneumococcal vaccine 2.5%', lifelongRenewal: true, portability: true, freeLookDays: 15, taxBenefit80D: true,
      claimIntimation: '48 hours before a planned admission; 24 hours after an emergency', claimSettlementTime: 'Reimbursement 14 days; cashless reply 2 hours',
    };
    const ok = await as(adv.token).post('/my-products', { insurerId, typeId, code: 'HEP-1', data: { ...BASE, details } });
    expect(ok.status).toBe(201);
    const d = ok.body.data.publishedVersion.entered.details;
    expect(d.relationshipsCovered).toEqual(['Self', 'Spouse', 'Children', 'Parents', 'Siblings']); // the form's order
    expect(d.voluntaryCoPayOptions).toEqual([5, 10, 15, 20]); // sorted, de-duplicated
    expect(d).toMatchObject({ planType: 'Comprehensive', zonalPricing: true, freeLookDays: 15, taxBenefit80D: true, childFloaterOnlyUpTo: 5 });
  });

  it('wrong values are field errors', async () => {
    await seedCategoryTemplates({ apply: true });
    const [insurerId, typeId] = [await insurer(), await healthType()];
    const adv = await registerAdvisor();
    const post = (details: object) => as(adv.token).post('/my-products', { insurerId, typeId, code: 'HEP-1', data: { ...BASE, details } });
    expect(fieldIds(await post({ voluntaryCoPayOptions: [5, 60] }))).toEqual({ 'details.voluntaryCoPayOptions': 'VAL-12' });
    expect(fieldIds(await post({ relationshipsCovered: ['Self', 'Neighbour'] }))).toEqual({ 'details.relationshipsCovered': 'VAL-22' });
    expect(fieldIds(await post({ freeLookDays: 90 }))).toEqual({ 'details.freeLookDays': 'VAL-12' });
    expect(fieldIds(await post({ taxBenefit80D: 'yes' }))).toEqual({ 'details.taxBenefit80D': 'VAL-22' });
  });

  it('"No upper entry age" sets the adult maximum to the highest age that can be entered (CFG-150)', async () => {
    await seedCategoryTemplates({ apply: true });
    const [insurerId, typeId] = [await insurer(), await healthType()];
    const adv = await registerAdvisor();
    const ok = await as(adv.token).post('/my-products', { insurerId, typeId, code: 'HEP-1', data: { ...BASE, adultMax: 65, details: { noMaxEntryAge: true } } });
    expect(ok.status).toBe(201);
    expect(ok.body.data.publishedVersion.entered).toMatchObject({ adultMin: 6, adultMax: 99, details: { noMaxEntryAge: true } });
  });
});

describe('Health features (Q162) and how each is offered (Q163)', () => {
  it('a new Health template has the brochure features; formula limits are Text', async () => {
    await seedCategoryTemplates({ apply: true });
    const tpl = await TemplateVersion.findOne({ typeId: await healthType(), status: 'ACTIVE' }).lean();
    const by = Object.fromEntries(tpl!.features.map((f) => [f.key, f]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['inpatient', 'home_care', 'modern_treatments', 'air_ambulance', 'organ_donor', 'assisted_reproduction', 'worldwide_cover', 'opd_cover', 'hospital_daily_cash', 'lifestyle_wait', 'critical_illness_wait', 'cataract_limit', 'ncb_max', 'ncb_reduces', 'second_opinion', 'tele_consultation', 'compassionate_visit', 'nursing_at_home', 'si_protector', 'wellness']));
    expect(by.ambulance).toMatchObject({ name: 'Road ambulance', dataType: 'Text' });
    expect(by.restoration!.dataType).toBe('Text');
    expect(tpl!.features.filter((f) => f.requiredToPublish).map((f) => f.key).sort()).toEqual(['initial_wait', 'inpatient', 'ped_wait', 'post_hosp', 'pre_hosp', 'room_rent']);
  });

  it('built-in / add-on / not covered is saved, shown to the advisor and in the feature table; a bad value is refused', async () => {
    await seedCategoryTemplates({ apply: true });
    const [insurerId, typeId] = [await insurer(), await healthType()];
    const adv = await registerAdvisor();
    const features = {
      inpatient: { value: 'Up to sum insured', cover: 'BUILT_IN' },
      nursing_at_home: { value: 'Up to 15 days after discharge', cover: 'ADD_ON' },
      maternity: { cover: 'NOT_COVERED' },
      wellness: { value: 'Available' },
    };
    expect(fieldIds(await as(adv.token).post('/my-products', { insurerId, typeId, code: 'HEP-1', data: { ...BASE, features: { inpatient: { value: 'x', cover: 'MAYBE' } } } }))).toHaveProperty(['data.features.inpatient.cover']);
    const ok = await as(adv.token).post('/my-products', { insurerId, typeId, code: 'HEP-1', data: { ...BASE, features } });
    expect(ok.status).toBe(201);
    const seen = (await as(adv.token).get(`/products/${ok.body.data.id}`)).body.data.publishedVersion.data.features;
    expect(seen.inpatient).toMatchObject({ value: 'Up to sum insured', cover: 'BUILT_IN' });
    expect(seen.nursing_at_home).toMatchObject({ cover: 'ADD_ON' });
    expect(seen.wellness.cover).toBeUndefined();
    const ft = (await as(adv.token).get(`/catalogue/feature-table?typeId=${typeId}`)).body.data;
    const rows = Object.fromEntries(ft.groups.flatMap((g: { rows: Array<{ key: string }> }) => g.rows).map((r: { key: string }) => [r.key, r]));
    expect(rows.nursing_at_home).toMatchObject({ values: ['Up to 15 days after discharge'], covers: ['ADD_ON'] });
    expect(rows.maternity).toMatchObject({ values: [false], covers: ['NOT_COVERED'] }); // not covered with no value reads ✗
    expect(rows.wellness).toMatchObject({ values: ['Available'], covers: [null] });
  });

  it('the AI is asked for the cover, and an accepted reading carries it into the product', () => {
    const body = buildRequest([{ number: 1, text: 'Nursing at Home* (add-on)' }], [{ key: 'nursing_at_home', name: 'Nursing at home', dataType: 'Text' }], []);
    const item = (body.response_format.json_schema.schema as { properties: { features: { items: { required: string[]; properties: { cover: { enum: unknown[] } } } } } }).properties.features.items;
    expect(item.required).toContain('cover');
    expect(item.properties.cover.enum).toEqual(['BUILT_IN', 'ADD_ON', 'NOT_COVERED', null]);
    expect(body.messages[0]!.content).toContain('ADD_ON');
    const rows = [{ key: 'nursing_at_home', name: 'Nursing at home', dataType: 'Text', found: false, value: null, confidence: 0, page: null, decision: null, editedValue: null }];
    const out = mergeAi(rows, { details: [], variants: [], suggestions: [] }, { features: [{ key: 'nursing_at_home', value: 'Up to 15 days', page: 5, cover: 'ADD_ON' }], details: [], variants: [], extraFeatures: [] }, {});
    expect(out.rows[0]).toMatchObject({ found: true, cover: 'ADD_ON' });
    const res = decidedResult({ rows: out.rows.map((r) => ({ ...r, decision: 'ACCEPT' })) as never, details: [] as never, variants: [] as never, suggestions: [] as never });
    expect(res.data.features.nursing_at_home).toMatchObject({ value: 'Up to 15 days', page: 5, cover: 'ADD_ON' });
    const junk = mergeAi(rows, { details: [], variants: [], suggestions: [] }, { features: [{ key: 'nursing_at_home', value: 'Yes', page: 1, cover: 'SOMETIMES' as never }], details: [], variants: [], extraFeatures: [] }, {});
    expect(junk.rows[0]!.cover).toBeNull();
  });
});

describe('upgrade of a live Health template from before (catalogue:upgrade-templates)', () => {
  /** The Health template as the earlier seed made it, with an admin's renamed feature and an admin-added one. */
  async function oldHealth() {
    await ensureStartingTypes();
    const typeId = await healthType();
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const features = [
      f('room_rent', 'Room rent cap', 'Limits and sub-limits', 'Text', true), // renamed by an admin
      f('initial_wait', 'Initial waiting period', 'Waiting periods', 'Days', true),
      f('ped_wait', 'Pre-existing disease waiting period', 'Waiting periods', 'Months', true),
      f('ambulance', 'Ambulance cover', 'Coverage', 'Amount in ₹'),
      f('restoration', 'Restoration of sum insured', 'Benefits', 'Yes/No'),
      f('ncb', 'No-claim bonus', 'Benefits', 'Percentage'),
      f('icu_limit', 'ICU limit', 'Limits and sub-limits', 'Number'), // type changed by an admin: not in RETYPED, kept
      f('admin_extra', 'Ayushman card accepted', 'Other', 'Yes/No'),
    ].map((x, i) => ({ ...x, order: i + 1 }));
    const v1 = await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, features, factors: [{ key: 'sum_insured', name: 'Sum insured', kind: 'VALUE', source: 'Sum insured', values: ['500000'] }], questions: [], makerId: 'system:seed' });
    return { typeId, v1Id: v1._id as string };
  }

  it('dry run writes nothing; apply makes version 2 live with every feature, keeping admin edits; running again changes nothing', async () => {
    const { typeId, v1Id } = await oldHealth();
    const [insurerId] = [await insurer()];
    const adv = await registerAdvisor();
    const before = await as(adv.token).post('/my-products', { insurerId, typeId, code: 'OLD-1', data: { ...BASE, features: { ambulance: { value: 2000 }, restoration: { value: true } } } });
    expect(before.status).toBe(201);

    const dry = await upgradeCategoryTemplates({ apply: false, forms: ['HEALTH'] });
    expect(dry.upgraded).toHaveLength(1);
    expect(await TemplateVersion.countDocuments({ typeId })).toBe(1);

    const r = await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] });
    expect(r.upgraded[0]).toMatchObject({ type: 'Health', form: 'HEALTH', from: 1, to: 2, retyped: ['ambulance', 'restoration'] });
    expect(r.upgraded[0]!.added).toEqual(expect.arrayContaining(['inpatient', 'air_ambulance', 'ncb_max', 'wellness']));
    expect(r.upgraded[0]!.added).not.toContain('room_rent');
    const v1 = await TemplateVersion.findById(v1Id).lean();
    const v2 = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    expect(v1!.status).toBe('RETIRED');
    expect(v2!.number).toBe(2);
    const by = Object.fromEntries(v2!.features.map((x) => [x.key, x]));
    expect(by.room_rent).toMatchObject({ name: 'Room rent cap', requiredToPublish: true }); // admin's name kept
    expect(by.ambulance).toMatchObject({ name: 'Road ambulance', dataType: 'Text' });
    expect(by.restoration!.dataType).toBe('Text');
    expect(by.icu_limit!.dataType).toBe('Number'); // an admin's own type change is left alone
    expect(v2!.features.at(-1)!.key).toBe('admin_extra'); // admin's own feature kept, at the end
    expect(v2!.features.map((x) => x.order)).toEqual(v2!.features.map((_x, i) => i + 1));
    expect(v2!.factors.map((x) => x.key)).toEqual(['sum_insured']);

    // the product published on version 1 keeps it, values unchanged; a new product is built on version 2
    const pv = await ProductVersion.findById(before.body.data.publishedVersion.id).lean();
    expect(pv!.templateId).toBe(v1Id);
    expect((pv!.data as { features: Record<string, { value: unknown }> }).features.ambulance!.value).toBe(2000);
    const after = await as(adv.token).post('/my-products', { insurerId, typeId, code: 'NEW-1', data: { ...BASE, uin: 'CHIHLIP26048V022526', name: 'Care Classic', features: { air_ambulance: { value: 'Up to sum insured', cover: 'BUILT_IN' } } } });
    expect(after.body.error ?? null).toBeNull();
    expect(after.status).toBe(201);
    expect((await ProductVersion.findById(after.body.data.publishedVersion.id).lean())!.templateId).toBe(v2!._id);

    const again = await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] });
    expect(again.upgraded).toEqual([]);
    expect(again.skipped).toEqual([{ type: 'Health', reason: 'already up to date' }]);
  });

  it('a type with an open draft, or without a live template, is skipped', async () => {
    const { typeId } = await oldHealth();
    await TemplateVersion.create({ typeId, number: 2, status: 'DRAFT', isOpen: true, features: [], factors: [], questions: [], makerId: 'usr_x' });
    const r = await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] });
    expect(r.skipped).toEqual([{ type: 'Health', reason: 'a template draft is open: publish or discard it first' }]);
    await TemplateVersion.deleteMany({});
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] })).skipped[0]!.reason).toMatch(/no live template/);
  });
});

describe('brochure wording for the new Health features (Q162)', () => {
  it('"Air Ambulance" goes to Air ambulance, not Road ambulance; Emergency / Domestic Road Ambulance still goes to Road ambulance', async () => {
    const { matchFeatures } = await import('../src/modules/catalogue/ocr.service.js');
    const F = [{ key: 'ambulance', name: 'Road ambulance', dataType: 'Text' }, { key: 'air_ambulance', name: 'Air ambulance', dataType: 'Text' }, { key: 'organ_donor', name: 'Organ donor expenses', dataType: 'Text' }, { key: 'ncb', name: 'No-claim bonus', dataType: 'Percentage' }];
    const page = (text: string) => [{ number: 1, text, confidence: 0.95 }];
    const read = (text: string) => Object.fromEntries(matchFeatures(F as never, page(text)).map((r) => [r.key, r.found ? r.value : null]));
    const a = read('Air Ambulance Cover  Upto Sum Insured\nDomestic road ambulance  Rs. 2,000 per hospitalisation\nDonor expenses  Upto Sum Insured\nGuaranteed Cumulative Bonus  20% every year');
    expect(a.air_ambulance).toMatch(/Sum Insured/i);
    expect(a.ambulance).toMatch(/2,000/);
    expect(a.organ_donor).toMatch(/Sum Insured/i);
    expect(a.ncb).toBe('20');
    expect(read('Air Ambulance Cover  Upto Sum Insured').ambulance).toBeNull();
    expect(read('Emergency Ambulance  Rs. 2,000 per hospitalisation').ambulance).toMatch(/2,000/);
  });
});
describe('upgrade of an imported Health template (keys made from names, staging Dec 2026, Q172)', () => {
  /** The live Health template on staging: 28 features imported with their own keys. */
  const IMPORTED: Array<[string, string, string, string]> = [
    ['in_patient_hospitalisation', 'In-patient hospitalisation', 'Coverage', 'Yes/No'], ['pre_hospitalisation_cover', 'Pre-hospitalisation cover', 'Coverage', 'Days'],
    ['post_hospitalisation_cover', 'Post-hospitalisation cover', 'Coverage', 'Days'], ['day_care_procedures', 'Day-care procedures', 'Coverage', 'Yes/No'],
    ['ayush_treatment', 'AYUSH treatment', 'Coverage', 'Yes/No'], ['domiciliary_treatment', 'Domiciliary treatment', 'Coverage', 'Yes/No'],
    ['maternity_cover', 'Maternity cover', 'Coverage', 'Yes/No'], ['newborn_cover', 'Newborn cover', 'Coverage', 'Yes/No'], ['opd_cover', 'OPD cover', 'Coverage', 'Yes/No'],
    ['road_ambulance', 'Road ambulance', 'Coverage', 'Amount in ₹'], ['initial_waiting_period', 'Initial waiting period', 'Waiting periods', 'Days'],
    ['pre_existing_disease_waiting_period', 'Pre-existing disease waiting period', 'Waiting periods', 'Months'], ['specific_disease_waiting_period', 'Specific disease waiting period', 'Waiting periods', 'Months'],
    ['maternity_waiting_period', 'Maternity waiting period', 'Waiting periods', 'Months'], ['room_rent_limit', 'Room rent limit', 'Limits and sub-limits', 'Text'],
    ['icu_limit', 'ICU limit', 'Limits and sub-limits', 'Text'], ['co_pay', 'Co-pay', 'Limits and sub-limits', 'Percentage'], ['disease_wise_sub_limits', 'Disease-wise sub-limits', 'Limits and sub-limits', 'Text'],
    ['deductible', 'Deductible', 'Limits and sub-limits', 'Amount in ₹'], ['restore_recharge_benefit', 'Restore / recharge benefit', 'Benefits', 'Yes/No'],
    ['no_claim_bonus', 'No-claim bonus', 'Benefits', 'Text'], ['free_health_check_up', 'Free health check-up', 'Benefits', 'Yes/No'], ['lifelong_renewal', 'Lifelong renewal', 'Benefits', 'Yes/No'],
    ['key_exclusions', 'Key exclusions', 'Exclusions', 'Text'], ['claim_settlement_ratio', 'Claim settlement ratio', 'Other', 'Percentage'], ['claim_settlement_ratio_year', 'Claim settlement ratio year', 'Other', 'Text'],
    ['network_hospitals_count', 'Network hospitals count', 'Other', 'Number'], ['cashless_treatment', 'Cashless treatment', 'Other', 'Yes/No'],
  ];

  it('keeps the imported keys for the same benefits (no duplicates), widens limits to Text, adds only what is missing, keeps the rest', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Health' }).lean<{ _id: string }>())!._id;
    await TemplateVersion.create({ typeId, number: 2, status: 'ACTIVE', isOpen: null, makerId: 'usr_admin1', factors: [], questions: [],
      features: IMPORTED.map(([key, name, group, dataType], i) => ({ key, name, group, dataType, requiredToPublish: false, order: i + 1 })) });
    const r = await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] });
    const u = r.upgraded[0]!;
    expect(u).toMatchObject({ type: 'Health', from: 2, to: 3 });
    expect(u.matched).toHaveLength(18);
    expect(u.matched).toEqual(expect.arrayContaining([{ default: 'inpatient', keptAs: 'in_patient_hospitalisation' }, { default: 'ped_wait', keptAs: 'pre_existing_disease_waiting_period' }, { default: 'ambulance', keptAs: 'road_ambulance' }, { default: 'exclusions', keptAs: 'key_exclusions' }]));
    expect([...u.retyped].sort()).toEqual(['in_patient_hospitalisation', 'restore_recharge_benefit', 'road_ambulance']);
    expect(u.added).toHaveLength(19);
    expect(u.added).not.toEqual(expect.arrayContaining(['inpatient', 'ped_wait', 'room_rent']));
    const v3 = (await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean())!;
    expect(v3.features).toHaveLength(47); // 39 defaults, 20 of them kept under the imported keys, + 8 of the import's own
    const keys = v3.features.map((x) => x.key);
    expect(new Set(keys).size).toBe(47);
    for (const k of IMPORTED.map((x) => x[0])) expect(keys).toContain(k); // every imported key is kept: products' values still show
    expect(v3.features.find((x) => x.key === 'road_ambulance')).toMatchObject({ name: 'Road ambulance', dataType: 'Text' });
    expect(v3.features.find((x) => x.key === 'pre_existing_disease_waiting_period')!.dataType).toBe('Months');
    expect(v3.features.find((x) => x.key === 'opd_cover')!.dataType).toBe('Yes/No'); // same key, not a v1 retype: left as it is
    expect(keys.slice(-8)).toEqual(['newborn_cover', 'disease_wise_sub_limits', 'deductible', 'lifelong_renewal', 'claim_settlement_ratio', 'claim_settlement_ratio_year', 'network_hospitals_count', 'cashless_treatment']);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] })).skipped).toEqual([{ type: 'Health', reason: 'already up to date' }]);
  });

  it('a feature with the default\'s name under another key is matched too', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Health' }).lean<{ _id: string }>())!._id;
    await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'usr_admin1', factors: [], questions: [],
      features: [{ key: 'wellness_prog', name: 'Wellness Programme', group: 'Benefits', dataType: 'Text', requiredToPublish: false, order: 1 }] });
    const u = (await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] })).upgraded[0]!;
    expect(u.matched).toEqual([{ default: 'wellness', keptAs: 'wellness_prog' }]);
    expect(u.added).not.toContain('wellness');
  });

  it('the brochure checks read the ranges of imported keys: post-hospitalisation "5" is flagged', async () => {
    const { vetValue } = await import('../src/modules/catalogue/brochureVet.js');
    expect(vetValue({ key: 'post_hospitalisation_cover', name: 'Post-hospitalisation cover', dataType: 'Days' }, '5', 'exceeding 5 days').check).toMatch(/unusual/);
  });
});