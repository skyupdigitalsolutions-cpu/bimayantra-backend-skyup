/**
 * Travel v2 (Nov 2026, OPEN-QUESTIONS Q168): the Travel category asks for the fields common to the Niva Bupa
 * TravelAssure, HDFC ERGO Travel, ICICI Lombard TripSecure+ and Tata AIG International Plus brochures, plus the student
 * items of Care Student Explore; policy terms are optional (cover is in trip days); amounts are Text (USD, with their
 * own deductibles); a live Travel template from before gets the new features by the upgrade.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, err, newMobile, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { istToday } from '../src/lib/clock.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const day = (n: number) => { const d = new Date(`${istToday()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10).split('-').reverse().join('-'); };
const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
/** As the Tata AIG International Plus brochure reads (sums insured are per-incident caps in USD). */
const TATA = { uin: 'TATTIOP25045V022425', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 18, name: 'Travel Insurance - International Plus', adultMin: 0, adultMax: 70, sumInsured: { options: [50000, 100000, 250000, 500000] } };
const TATA_DETAILS = {
  tripTypes: ['Single trip', 'Annual multi-trip', 'Senior citizen'], tripPurposes: ['Holiday', 'Business'], regions: ['Worldwide', 'Worldwide excluding USA and Canada', 'Schengen'],
  maxTripDays: 360, amtTripDays: [180, 30, 45, 60, 90, 120, 150, 30], seniorPlans: 'Senior plans for 71–80 and 81 onwards', currency: 'USD', freeLookDays: 30,
};

async function world() {
  await seedCategoryTemplates({ apply: true });
  const ins = await Insurer.create({ name: 'TATA AIG', nameKey: 'tata aig', shortCode: 'TATA', category: 'General', irdaiRegNo: '108', paymentDomains: ['tataaig.com'], status: 'ACTIVE' });
  const types = Object.fromEntries((await InsuranceType.find({ ownerAccountId: null }).lean<Array<{ _id: string; name: string }>>()).map((t) => [t.name, t._id])) as Record<string, string>;
  const adv = await registerAdvisor();
  return { insurerId: ins._id as string, types, adv, A: as(adv.token) };
}

describe('Travel product details (Q168)', () => {
  it('the Travel form has the new sections and fields, and says policy terms are optional', async () => {
    const w = await world();
    const form = (await w.A.get(`/my-products/types/${w.types.Travel}/template`)).body.data.form;
    expect(form.sections).toEqual(['Trip', 'Eligibility', 'Cover', 'Terms']);
    expect(form.policyTermsOptional).toBe(true);
    expect(form.sumInsuredOptional).toBe(false);
    expect(form.fields.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['tripPurposes', 'amtTripDays', 'familyCover', 'seniorPlans', 'whoCanBuy', 'preMedicalCheckup', 'freeLookDays', 'cancellationRefund']));
    expect(form.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key).sort()).toEqual(['maxTripDays', 'regions', 'tripTypes']);
    expect(form.fields.find((f: { key: string }) => f.key === 'tripTypes').options).toContain('Senior citizen');
  });

  it('a Tata-like travel product publishes with no policy terms; a Health product still needs them', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'TATA-IP', data: { ...TATA, details: TATA_DETAILS,
      features: { medical_emergency: { value: 'Unlimited; USD 100,000 per incident; deductible USD 100', cover: 'BUILT_IN' }, baggage_delay: { value: 'After 4 hours: USD 45' }, adventure_sports: { value: 'Up to USD 500,000', cover: 'ADD_ON' } } } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.status).toBe(201);
    const v = ok.body.data.publishedVersion.entered;
    expect(v.details.amtTripDays).toEqual([30, 45, 60, 90, 120, 150, 180]); // sorted, de-duplicated
    expect(v.details).toMatchObject({ currency: 'USD', maxTripDays: 360, freeLookDays: 30 });
    expect(v.policyTerms ?? []).toEqual([]);
    expect(v.features.adventure_sports).toMatchObject({ value: 'Up to USD 500,000', cover: 'ADD_ON' });
    const health = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Health, code: 'H-1', data: { ...TATA, uin: 'ICIHLIP23144V072223', name: 'Health Elite Plus', adultMin: 18, adultMax: 65 } });
    expect(err(health)).toMatchObject({ status: 400, messageId: 'CAT-13' });
    expect(health.body.error.message).toContain('policy term options');
  });

  it('trip types, regions and the longest trip are still required; wrong values are field errors', async () => {
    const w = await world();
    const thin = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'T-0', data: { ...TATA, details: {} } });
    expect(err(thin)).toMatchObject({ status: 400, messageId: 'CAT-13' });
    expect(thin.body.error.message).toBe('This product cannot be saved yet: trip types, regions covered, longest trip.'); // no policy terms asked for
    const post = (details: object) => w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'T-2', data: { ...TATA, details: { ...TATA_DETAILS, ...details } } });
    expect(fieldIds(await post({ amtTripDays: [30, 400] }))).toEqual({ 'details.amtTripDays': 'VAL-12' });
    expect(fieldIds(await post({ tripPurposes: ['Holiday', 'Pilgrimage'] }))).toEqual({ 'details.tripPurposes': 'VAL-22' });
    expect(fieldIds(await post({ freeLookDays: 90 }))).toEqual({ 'details.freeLookDays': 'VAL-12' });
  });
});

describe('Travel features (Q168)', () => {
  it('a new Travel template has the brochure and student features; no money is in ₹ any more', async () => {
    await seedCategoryTemplates({ apply: true });
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Travel' }).lean<{ _id: string }>())!._id;
    const tpl = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    const by = Object.fromEntries(tpl!.features.map((f) => [f.key, f]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['outpatient', 'repatriation', 'dental', 'hospital_cash', 'road_ambulance', 'compassionate_visit', 'personal_accident', 'common_carrier', 'adventure_sports', 'electronics_loss', 'card_fraud', 'trip_curtailment', 'flight_cancellation', 'missed_connection', 'hijack', 'stay_extension', 'bounced_booking', 'visa_rejection', 'emergency_cash', 'home_burglary', 'cruise', 'auto_extension', 'medical_sublimits', 'university_requirements', 'coinsurance', 'out_of_pocket_max', 'sponsor_protection', 'study_interruption', 'bail_bond', 'university_insolvency']));
    expect(tpl!.features.filter((f) => f.dataType === 'Amount in ₹')).toEqual([]);
    expect(by.ped_covered).toMatchObject({ name: 'Pre-existing diseases in emergencies', dataType: 'Text' });
    expect(by.university_requirements!.dataType).toBe('Yes/No');
    expect(tpl!.features.filter((f) => f.requiredToPublish).map((f) => f.key).sort()).toEqual(['baggage_delay', 'baggage_loss', 'evacuation', 'exclusions', 'flight_delay', 'hijack', 'medical_emergency', 'passport_loss', 'personal_accident', 'personal_liability', 'repatriation']);
  });
});

describe('quoting without policy terms (Q168)', () => {
  it('a travel product with no policy terms is quoted for the term typed in', async () => {
    const w = await world();
    let p = (await w.A.get('/profile')).body.data;
    await w.A.put('/profile/professional', { version: p.sections.professional.version, advisorType: 'POSP', categories: ['Travel'], licenceNumber: 'POSP-1', licenceValidUntil: day(400) });
    p = (await w.A.get('/profile')).body.data;
    await w.A.put('/profile/personal', { version: p.sections.personal.version, dob: '15-04-1988' });
    await w.A.post('/my-insurers', { insurerId: w.insurerId, agentCode: 'AG-77', declaration: true });
    const prod = (await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'TATA-IP', data: { ...TATA, details: TATA_DETAILS } })).body.data;
    const cus = (await w.A.post('/customers', { name: 'Ravi Kumar', mobile: newMobile(), dob: '02-02-1985' })).body.data;
    const q0 = (await w.A.post('/quotations', { customerId: cus.id })).body.data;
    const r = await w.A.patch(`/quotations/${q0.id}`, { version: q0.version, step: 7, inputs: { typeId: w.types.Travel, insurerId: w.insurerId, productId: prod.id, people: [`C:${cus.id}`], sumInsured: 100000, policyTerm: 1, startDate: day(5), answers: { trip_days: '8 to 15 days' } } });
    expect(r.body.error ?? null).toBeNull();
    expect(r.status).toBe(200);
  });
});

describe('upgrade of a live Travel template from before (catalogue:upgrade-templates)', () => {
  it('Travel v1 becomes version 2; its ₹ amounts and Yes/No covers become Text; the student items are added', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Travel' }).lean<{ _id: string }>())!._id;
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const v1 = await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions: [{ key: 'trip_days', label: 'Trip length', dataType: 'Text', required: true }], factors: [],
      features: [f('medical_emergency', 'Emergency medical expenses', 'Coverage', 'Amount in ₹', true), f('evacuation', 'Medical evacuation', 'Coverage', 'Yes/No'), f('baggage_loss', 'Checked baggage loss', 'Coverage', 'Amount in ₹'),
        f('baggage_delay', 'Baggage delay', 'Coverage', 'Amount in ₹'), f('passport_loss', 'Loss of passport', 'Coverage', 'Amount in ₹'), f('trip_cancellation', 'Trip cancellation', 'Coverage', 'Yes/No'), f('flight_delay', 'Flight delay', 'Coverage', 'Yes/No'),
        f('personal_liability', 'Personal liability', 'Coverage', 'Amount in ₹'), f('deductible', 'Deductible per claim', 'Limits and sub-limits', 'Amount in ₹'), f('ped_covered', 'Pre-existing diseases covered (emergencies)', 'Benefits', 'Yes/No'),
        f('exclusions', 'Main exclusions', 'Exclusions', 'Text')].map((x, i) => ({ ...x, order: i + 1 })) });
    const r = await upgradeCategoryTemplates({ apply: true, forms: ['TRAVEL'] });
    expect(r.upgraded[0]).toMatchObject({ type: 'Travel', form: 'TRAVEL', from: 1, to: 2 });
    expect([...r.upgraded[0]!.retyped].sort()).toEqual(['baggage_delay', 'baggage_loss', 'deductible', 'evacuation', 'flight_delay', 'medical_emergency', 'passport_loss', 'ped_covered', 'personal_liability', 'trip_cancellation']);
    expect(r.upgraded[0]!.added).toEqual(expect.arrayContaining(['repatriation', 'hijack', 'visa_rejection', 'coinsurance', 'university_insolvency']));
    expect((await TemplateVersion.findById(v1._id).lean())!.status).toBe('RETIRED');
    const v2 = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    expect(v2!.features.filter((x) => x.dataType === 'Amount in ₹')).toEqual([]);
    expect(v2!.features.find((x) => x.key === 'ped_covered')).toMatchObject({ name: 'Pre-existing diseases in emergencies', group: 'Benefits' }); // the live group is kept
    expect(v2!.questions.map((q) => q.key)).toEqual(['trip_days']);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['TRAVEL'] })).skipped).toEqual([{ type: 'Travel', reason: 'already up to date' }]);
  });
});

describe('older-style UIN (Q169)', () => {
  it('HDFC ERGO Travel publishes with IRDA/NL-HLT/HDFC-ERGOGI/P-T/V.I/124/13-14; the same UIN again is caught as a duplicate', async () => {
    const w = await world();
    const hdfc = { ...TATA, uin: 'irda/nl-hlt/hdfc-ergogi/p-t/v.i/124/13-14', name: 'Travel Insurance', adultMax: 70 };
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'HDFC-TRAVEL', data: { ...hdfc, details: TATA_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.body.data.publishedVersion.entered.uin).toBe('IRDA/NL-HLT/HDFC-ERGOGI/P-T/V.I/124/13-14');
    const again = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'HDFC-TRAVEL-2', data: { ...hdfc, uin: 'IRDA/NL-HLT/HDFC-ERGOGI/P-T/V.I/124/13-14', details: TATA_DETAILS } });
    expect(fieldIds(again)).toEqual({ 'data.uin': 'CAT-53' });
    const glued = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types.Travel, code: 'HDFC-TRAVEL-3', data: { ...hdfc, uin: 'Travel Insurance, IRDA/NL', details: TATA_DETAILS } });
    expect(fieldIds(glued)).toEqual({ 'data.uin': 'VAL-37' });
  });
});