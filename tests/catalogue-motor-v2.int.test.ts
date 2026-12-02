/**
 * Motor v2 (Dec 2026, OPEN-QUESTIONS Q173): the Motor categories (private car and two-wheeler) ask for the fields
 * common to the SBI General, HDFC ERGO, ICICI Lombard and National Insurance private car brochures; the add-on Yes/No
 * details are retired (the features carry each add-on with its cover status and limit) but values saved earlier stay
 * valid; the feature templates have the brochure covers and add-ons; a live Motor template from before gets them by
 * the upgrade; and a motor brochure is a clear Motor call even though it talks of fire, flood and burglary.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, err, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { defaultTemplateFor, seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';
import { activeFields, formList, productForm } from '../src/modules/catalogue/productForms.js';
import { categoryMismatch, detectCategory } from '../src/modules/catalogue/brochureCategory.js';
import { extractUin, readFormDetails } from '../src/modules/catalogue/ocr.service.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
const keys = (list: Array<{ key: string }>) => list.map((f) => f.key);
/** As the SBI General Private Car Insurance Policy - Package brochure reads. */
const SBI = { uin: 'SBG-MO-P12-57-VO2-11-12', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 18, name: 'Private Car Insurance Policy - Package', sumInsured: { min: 100000, max: 5000000 }, policyTerms: [1, 3] };
const SBI_DETAILS = {
  coverTypes: ['Comprehensive', 'Third-party only'], fuelTypes: ['Petrol', 'Diesel', 'CNG'], maxVehicleAgeYears: 15, paOwnerDriverCover: 1500000, higherOwnerPa: true, paPassengerMaxPerPerson: 200000,
  maxNcbPercent: 50, ncbTransferable: true, ncbRenewalWindowDays: 90, voluntaryDeductibles: [5000, 2500, 15000, 7500], antiTheftDiscount: true,
  claimIntimation: 'Within 3 working days of the damage', claimServices: 'Repair and replacement co-ordinated by the claims team', cancellationRefund: 'Pro-rata refund if no claim',
};

async function world() {
  await seedCategoryTemplates({ apply: true });
  const ins = await Insurer.create({ name: 'SBI General', nameKey: 'sbi general', shortCode: 'SBIG', category: 'General', irdaiRegNo: '144', paymentDomains: ['sbigeneral.in'], status: 'ACTIVE' });
  const types = Object.fromEntries((await InsuranceType.find({ ownerAccountId: null }).lean<Array<{ _id: string; name: string }>>()).map((t) => [t.name, t._id])) as Record<string, string>;
  const adv = await registerAdvisor();
  return { insurerId: ins._id as string, types, adv, A: as(adv.token) };
}

describe('Motor product details (Q173)', () => {
  it('the car form has the new sections and fields; the add-on Yes/No questions are no longer shown; required ones are unchanged', async () => {
    const w = await world();
    const form = (await w.A.get(`/my-products/types/${w.types['Motor Private Car']}/template`)).body.data.form;
    expect(form.sections).toEqual(['Cover', 'Vehicle', 'Discounts', 'Claims', 'Policy terms', 'Network']);
    const k = keys(form.fields);
    expect(k).toEqual(expect.arrayContaining(['higherOwnerPa', 'paPassengerMaxPerPerson', 'ncbTransferable', 'ncbRenewalWindowDays', 'voluntaryDeductibles', 'aaiDiscount', 'antiTheftDiscount', 'otherDiscounts', 'claimIntimation', 'claimServices', 'cancellationRefund']));
    for (const gone of ['ncbProtection', 'zeroDepreciation', 'roadsideAssistance', 'engineProtection', 'returnToInvoice']) expect(k).not.toContain(gone);
    expect(new Set(form.fields.map((f: { section: string }) => f.section))).toEqual(new Set(form.sections)); // every shown field is in a shown section
    expect(form.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key).sort()).toEqual(['coverTypes', 'fuelTypes', 'maxVehicleAgeYears']);
    expect(form.fields.find((f: { key: string }) => f.key === 'zeroDepMaxVehicleAge')).toMatchObject({ section: 'Vehicle' });
    expect(formList().find((f) => f.code === 'MOTOR_CAR')!.fieldCount).toBe(form.fields.length);
  });

  it('the two-wheeler form has the same fields, with pillion words and no car-only questions', () => {
    const bike = productForm('MOTOR_TWO_WHEELER');
    const car = productForm('MOTOR_CAR');
    expect(keys(activeFields(bike))).toEqual(keys(activeFields(car)));
    expect(activeFields(bike).find((f) => f.key === 'paPassengerMaxPerPerson')!.label).toBe('Pillion PA, highest per person');
    expect(keys(bike.fields.filter((f) => f.retired))).toEqual(['ncbProtection', 'zeroDepreciation', 'roadsideAssistance']);
  });

  it('an SBI-like car product publishes with its details: deductibles sorted, days and amounts whole numbers', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Motor Private Car'], code: 'SBI-PC', data: { ...SBI, details: SBI_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.status).toBe(201);
    const d = ok.body.data.publishedVersion.entered.details;
    expect(d.voluntaryDeductibles).toEqual([2500, 5000, 7500, 15000]);
    expect(d).toMatchObject({ ncbRenewalWindowDays: 90, paPassengerMaxPerPerson: 200000, higherOwnerPa: true, claimIntimation: 'Within 3 working days of the damage' });
  });

  it('a product saved before with the retired add-on answers still saves and keeps them', async () => {
    const w = await world();
    const old = { ...SBI_DETAILS, zeroDepreciation: true, roadsideAssistance: true, ncbProtection: false, engineProtection: true, returnToInvoice: false };
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Motor Private Car'], code: 'OLD-1', data: { ...SBI, details: old } });
    expect(ok.status).toBe(201);
    expect(ok.body.data.publishedVersion.entered.details).toMatchObject({ zeroDepreciation: true, roadsideAssistance: true, ncbProtection: false });
    // a two-wheeler never had engine protection or return to invoice in its details
    const bike = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Motor Two-wheeler'], code: 'BIKE-1', data: { ...SBI, details: { ...SBI_DETAILS, fuelTypes: ['Petrol'], engineProtection: true } } });
    expect(fieldIds(bike)).toEqual({ 'details.engineProtection': 'VAL-22' });
  });

  it('wrong values are field errors; the CAT-13 list of what is missing is as before', async () => {
    const w = await world();
    const post = (details: object) => w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Motor Private Car'], code: 'C-2', data: { ...SBI, details: { ...SBI_DETAILS, ...details } } });
    expect(fieldIds(await post({ ncbRenewalWindowDays: 400 }))).toEqual({ 'details.ncbRenewalWindowDays': 'VAL-12' });
    expect(fieldIds(await post({ voluntaryDeductibles: [2500, -1] }))).toEqual({ 'details.voluntaryDeductibles': 'VAL-12' });
    expect(fieldIds(await post({ aaiDiscount: 'yes' }))).toEqual({ 'details.aaiDiscount': 'VAL-22' });
    const thin = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Motor Private Car'], code: 'C-0', data: { ...SBI, details: {} } });
    expect(err(thin)).toMatchObject({ status: 400, messageId: 'CAT-13' });
    expect(thin.body.error.message).toBe('This product cannot be saved yet: cover types offered, fuel types covered, oldest vehicle accepted.');
  });

  it('brochure reading no longer asks for the retired questions', () => {
    const pages = [{ number: 1, confidence: 0.95, text: 'Private Car Package Policy\nComprehensive and Third-party only\nZero depreciation add-on available\nRoadside assistance available\nPetrol and Diesel cars' }];
    const rows = keys(readFormDetails(productForm('MOTOR_CAR'), pages));
    expect(rows).toEqual(expect.arrayContaining(['details.coverTypes', 'details.fuelTypes']));
    expect(rows.filter((r) => /zeroDepreciation|roadsideAssistance/.test(r))).toEqual([]);
  });
});

describe('Motor features (Q173)', () => {
  it('a new car template has the brochure covers and add-ons; limits are Text; own damage and third party required', () => {
    const car = defaultTemplateFor('MOTOR_CAR')!;
    const by = Object.fromEntries(car.features.map((f) => [f.key, f]));
    expect(car.features).toHaveLength(31);
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['towing', 'electrical_accessories', 'non_electrical_accessories', 'cng_kit', 'pa_paid_driver', 'll_paid_driver', 'll_employees',
      'key_replacement', 'tyre_rim', 'emi_protect', 'daily_allowance', 'personal_belongings', 'hospital_cash', 'loss_of_documents', 'pick_drop', 'wrong_fuel']));
    for (const k of ['zero_dep', 'ncb_protect', 'roadside', 'pa_passengers', 'towing', 'key_replacement']) expect(by[k]!.dataType).toBe('Text');
    expect(car.features.filter((f) => f.requiredToPublish).map((f) => f.key).sort()).toEqual(['own_damage', 'third_party']);
    expect(new Set(car.features.map((f) => f.key)).size).toBe(31);
  });

  it('a two-wheeler template leaves out the car-only covers and talks of the pillion rider', () => {
    const bike = defaultTemplateFor('MOTOR_TWO_WHEELER')!;
    const k = keys(bike.features);
    expect(k).toHaveLength(25);
    for (const carOnly of ['cng_kit', 'key_replacement', 'tyre_rim', 'emi_protect', 'personal_belongings', 'wrong_fuel']) expect(k).not.toContain(carOnly);
    expect(bike.features.find((f) => f.key === 'pa_passengers')!.name).toBe('PA cover for pillion rider');
  });

  it('an add-on is saved with how it is offered (key replacement as an add-on, wrong fuel not covered)', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Motor Private Car'], code: 'SBI-PC', data: { ...SBI, details: SBI_DETAILS,
      features: { own_damage: { value: true, cover: 'BUILT_IN' }, third_party: { value: true, cover: 'BUILT_IN' }, key_replacement: { value: 'Up to ₹65,000, once a year', cover: 'ADD_ON' },
        wrong_fuel: { cover: 'NOT_COVERED' }, towing: { value: 'Up to ₹1,500 per accident', cover: 'BUILT_IN' } } } });
    expect(ok.status).toBe(201);
    const f = ok.body.data.publishedVersion.entered.features;
    expect(f.key_replacement).toMatchObject({ value: 'Up to ₹65,000, once a year', cover: 'ADD_ON' });
    expect(f.wrong_fuel).toMatchObject({ cover: 'NOT_COVERED' });
  });
});

describe('upgrade of live Motor templates from before (catalogue:upgrade-templates)', () => {
  it('car and two-wheeler v1 become version 2; four Yes/No add-ons become Text; running again changes nothing', async () => {
    await ensureStartingTypes();
    const typeOf = async (name: string) => (await InsuranceType.findOne({ ownerAccountId: null, name }).lean<{ _id: string }>())!._id;
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const v1Features = [f('own_damage', 'Own damage cover', 'Coverage', 'Yes/No', true), f('third_party', 'Third-party liability', 'Coverage', 'Yes/No', true), f('tp_property_limit', 'Third-party property damage limit', 'Limits and sub-limits', 'Amount in ₹'),
      f('zero_dep', 'Zero depreciation', 'Benefits', 'Yes/No'), f('ncb_protect', 'NCB protection', 'Benefits', 'Yes/No'), f('roadside', 'Roadside assistance', 'Benefits', 'Yes/No'), f('consumables', 'Consumables cover', 'Benefits', 'Yes/No'),
      f('engine_protect', 'Engine protection', 'Benefits', 'Yes/No'), f('return_invoice', 'Return to invoice', 'Benefits', 'Yes/No'), f('pa_owner', 'PA cover for owner-driver', 'Coverage', 'Amount in ₹'), f('pa_passengers', 'PA cover for passengers', 'Coverage', 'Yes/No'),
      f('compulsory_deductible', 'Compulsory deductible', 'Limits and sub-limits', 'Amount in ₹'), f('cashless_garages', 'Cashless garages', 'Other', 'Number'), f('claim_settlement', 'Claim settlement ratio', 'Other', 'Percentage'),
      f('exclusions', 'Main exclusions', 'Exclusions', 'Text'), f('agency_garage', 'Agency garage repairs', 'Benefits', 'Yes/No')].map((x, i) => ({ ...x, order: i + 1 }));
    const carId = await typeOf('Motor Private Car');
    const bikeId = await typeOf('Motor Two-wheeler');
    const questions = [{ key: 'engine_cc', label: 'Engine capacity', dataType: 'Text', required: true }];
    const car1 = await TemplateVersion.create({ typeId: carId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions, factors: [], features: v1Features });
    await TemplateVersion.create({ typeId: bikeId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions, factors: [], features: v1Features.filter((x) => x.key !== 'agency_garage') });

    const r = await upgradeCategoryTemplates({ apply: true }); // the default run now includes Motor
    expect(r.upgraded.map((u) => u.type)).toEqual(['Motor Private Car', 'Motor Two-wheeler']);
    const [car, bike] = r.upgraded;
    expect(car).toMatchObject({ form: 'MOTOR_CAR', from: 1, to: 2, matched: [] });
    expect([...car!.retyped].sort()).toEqual(['ncb_protect', 'pa_passengers', 'roadside', 'zero_dep']);
    expect(car!.added).toHaveLength(16);
    expect(bike!.added).toHaveLength(10);
    expect(bike!.added).not.toContain('cng_kit');
    expect((await TemplateVersion.findById(car1._id).lean())!.status).toBe('RETIRED');

    const v2 = await TemplateVersion.findOne({ typeId: carId, status: 'ACTIVE' }).lean();
    expect(v2!.features).toHaveLength(32); // 31 defaults + the admin's own feature, at the end
    expect(v2!.features.at(-1)!.key).toBe('agency_garage');
    expect(v2!.features.find((x) => x.key === 'zero_dep')).toMatchObject({ dataType: 'Text', help: expect.stringContaining('claims a year') });
    expect(v2!.questions.map((q) => q.key)).toEqual(['engine_cc']);
    const bv2 = await TemplateVersion.findOne({ typeId: bikeId, status: 'ACTIVE' }).lean();
    expect(bv2!.features.find((x) => x.key === 'pa_passengers')).toMatchObject({ name: 'PA cover for pillion rider', dataType: 'Text' });

    expect((await upgradeCategoryTemplates({ apply: true, forms: ['MOTOR_CAR', 'MOTOR_TWO_WHEELER'] })).skipped).toEqual([
      { type: 'Motor Private Car', reason: 'already up to date' }, { type: 'Motor Two-wheeler', reason: 'already up to date' }]);
  });
});

describe('motor brochures (Q173)', () => {
  // Short excerpts of the four brochures: each also talks of fire, flood, earthquake and burglary (Home words)
  const SBI_TEXT = 'Private Car Insurance Policy - Package. Third Party Liability as required by Motor Vehicles Act. Fire, explosion, self-ignition. Lightning, earthquake, flood, storm. Burglary, theft, riot. Personal accident cover for owner driver. Paid driver. Bifuel-Kit: the CNG-LPG kit. Depreciation Reimbursement. Key Replacement. Tyre & Rim guard. No Claim Bonus. Voluntary Excess and Compulsory Excess. UIN: SBG-MO-P12-57-VO2-11-12 I ADBRO/0083/JUL/17-18 I';
  const HDFC_TEXT = 'HDFC ERGO Comprehensive Car Insurance. 24x7 emergency roadside assistance. Access to 9,200+ cashless garages. Own damage caused by accident, burglary, housebreaking or theft, fire, earthquake, flood, storm. Personal accident cover for registered owner of the vehicle. Third Party Legal Liability. Reimbursement of towing charges up to 1500. Damage to tyres and tubes. No Claim Bonus 20% to 50%. UIN: Motor Insurance- Pricing Revision- Private Cars - IRDAN125RP0001V02201415 | Engine & Gear Box Protector - Add-on cover - IRDAN125RP0001V02201415/A0064V01202122';
  const ICICI_TEXT = 'ICICI Lombard Private Car Package Policy. Natural calamities: fire, explosion, earthquake, flood. Man-made calamities: burglary, theft, riot. Electrical/non-electrical accessories. Bi-fuel system such as CNG. Insured\'s Declared Value (IDV). Voluntary Deductible in addition to compulsory excess. Cashless claim settlement at network garage. Product UIN - IRDAN115RP0017V01200102';
  const NIC_TEXT = 'Private Car Package Policy Prospectus. Loss of or damage to the vehicle insured by fire, burglary, earthquake, flood. Depreciation for rubber, nylon, plastic parts, tyres, tubes and batteries 50%. Personal accident cover for owner-driver. Constructive Total Loss. Insured Declared Value (IDV). Private Car Package Policy (UIN: IRDAN058RP0034V01100001)\nIRDAN058RP0034V01100001/A0004V01202021';

  it.each([['SBI General', SBI_TEXT], ['HDFC ERGO', HDFC_TEXT], ['ICICI Lombard', ICICI_TEXT], ['National Insurance', NIC_TEXT]])('%s: a clear Motor (private car) call, refused for Home and Health', (_n, text) => {
    expect(detectCategory(text)).toMatchObject({ family: 'MOTOR', form: 'MOTOR_CAR', clear: true });
    expect(categoryMismatch('HOME', text)).toMatchObject({ form: 'MOTOR_CAR' });
    expect(categoryMismatch('HEALTH', text)).toMatchObject({ form: 'MOTOR_CAR' });
    expect(categoryMismatch('MOTOR_CAR', text)).toBeNull();
  });

  it('the product UIN is read; an add-on UIN gives its base product, never the add-on part', () => {
    expect(extractUin(SBI_TEXT)).toBe('SBG-MO-P12-57-VO2-11-12');
    expect(extractUin(HDFC_TEXT)).toBe('IRDAN125RP0001V02201415');
    expect(extractUin(ICICI_TEXT)).toBe('IRDAN115RP0017V01200102');
    expect(extractUin(NIC_TEXT)).toBe('IRDAN058RP0034V01100001');
    expect(extractUin('Consumables Protect Add-on  IRDAN058RP0034V01100001/A0004V01202021')).toBe('IRDAN058RP0034V01100001');
  });
});