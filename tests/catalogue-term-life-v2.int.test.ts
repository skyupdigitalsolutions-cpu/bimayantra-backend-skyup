/**
 * Term Life v2 (Dec 2026, OPEN-QUESTIONS Q170): the Term Life category asks for the fields common to the LIC Yuva Term,
 * PNB MetLife Mera Term Plan Plus, SBI Life Smart Shield Plus and HDFC Life Click 2 Protect Life brochures, has its own
 * feature list (Life Savings is not changed), a live Term Life template from before gets the new features by the
 * upgrade, life UINs (512N355V01) are read and riders' (117B022V03) never are, and a life UIN's insurer number tells the
 * brochure company check which company it is.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, err, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';
import { extractUin, readDetails } from '../src/modules/catalogue/ocr.service.js';
import { checkCompany } from '../src/modules/catalogue/brochureInsurer.js';
import { productForm } from '../src/modules/catalogue/productForms.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
/** As the SBI Life Smart Shield Plus brochure reads. */
const SBI = { uin: '111N150V01', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 18, name: 'Smart Shield Plus', adultMin: 18, adultMax: 65, sumInsured: { min: 2500000, max: 500000000 }, policyTerms: [10, 15, 20, 25, 30] };
const SBI_DETAILS = {
  premiumPaymentOptions: ['Single pay', 'Regular pay', 'Limited pay'], premiumPaymentTerms: [25, 10, 15, 20], premiumFrequencies: ['Yearly', 'Half-yearly', 'Monthly'], maxMaturityAge: 79,
  smokerRatesDiffer: true, femaleRates: true, highSaRebate: 'Lower rates for higher sum assured', modalLoading: 'Half-yearly 51%, monthly 8.5% of the yearly premium', minAnnualPremium: 2500,
  policyTermRule: '5 to (79 − entry age) years; whole life to 100 on limited pay', coverTypes: ['Increase at life stages', 'Level cover', 'Increasing cover'],
  payoutOptions: ['Lump sum', 'Instalments', 'Lump sum + instalments'], spouseCover: true, coverTillAge: 100,
};

async function world() {
  await seedCategoryTemplates({ apply: true });
  const ins = await Insurer.create({ name: 'SBI Life', nameKey: 'sbi life', shortCode: 'SBIL', category: 'Life', irdaiRegNo: '111', paymentDomains: ['sbilife.co.in'], status: 'ACTIVE' });
  const types = Object.fromEntries((await InsuranceType.find({ ownerAccountId: null }).lean<Array<{ _id: string; name: string }>>()).map((t) => [t.name, t._id])) as Record<string, string>;
  const adv = await registerAdvisor();
  return { insurerId: ins._id as string, types, adv, A: as(adv.token) };
}

describe('Term Life product details (Q170)', () => {
  it('the Term Life form has the new fields; required ones are unchanged; Life Savings keeps its own payment options', async () => {
    const w = await world();
    const form = (await w.A.get(`/my-products/types/${w.types['Term Life']}/template`)).body.data.form;
    expect(form.sections).toEqual(['Premium', 'Eligibility', 'Benefit']);
    expect(form.fields.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['femaleRates', 'highSaRebate', 'modalLoading', 'minAnnualPremium', 'policyTermRule', 'coverTypes', 'spouseCover']));
    expect(form.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key).sort()).toEqual(['maxMaturityAge', 'payoutOptions', 'premiumPaymentOptions']);
    expect(form.fields.find((f: { key: string }) => f.key === 'premiumPaymentOptions').options).toEqual(['Regular pay', 'Limited pay', 'Single pay', 'Pay till age 60']);
    expect(form.fields.find((f: { key: string }) => f.key === 'payoutOptions').options).toEqual(expect.arrayContaining(['Instalments', 'Lump sum + instalments']));
    const savings = productForm('LIFE_SAVINGS');
    expect(savings.fields.find((f) => f.key === 'premiumPaymentOptions')!.options).toEqual(['Regular pay', 'Limited pay', 'Single pay']);
    expect(savings.fields.map((f) => f.key)).not.toContain('payoutOptions'); // Life Savings has its own fields (Q174)
  });

  it('an SBI-like term product publishes with its details, in the form\'s order', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Term Life'], code: 'SSP', data: { ...SBI, details: SBI_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.status).toBe(201);
    const d = ok.body.data.publishedVersion.entered.details;
    expect(d.premiumPaymentOptions).toEqual(['Regular pay', 'Limited pay', 'Single pay']);
    expect(d.premiumPaymentTerms).toEqual([10, 15, 20, 25]);
    expect(d.coverTypes).toEqual(['Level cover', 'Increasing cover', 'Increase at life stages']);
    expect(d.payoutOptions).toEqual(['Lump sum', 'Instalments', 'Lump sum + instalments']);
    expect(d).toMatchObject({ femaleRates: true, spouseCover: true, minAnnualPremium: 2500, coverTillAge: 100 });
  });

  it('wrong values are field errors; the CAT-13 list of what is missing is as before', async () => {
    const w = await world();
    const post = (details: object) => w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Term Life'], code: 'T-2', data: { ...SBI, details: { ...SBI_DETAILS, ...details } } });
    expect(fieldIds(await post({ coverTypes: ['Level cover', 'Endowment'] }))).toEqual({ 'details.coverTypes': 'VAL-22' });
    expect(fieldIds(await post({ femaleRates: 'yes' }))).toEqual({ 'details.femaleRates': 'VAL-22' });
    expect(fieldIds(await post({ minAnnualPremium: -5 }))).toEqual({ 'details.minAnnualPremium': 'VAL-12' });
    const thin = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Term Life'], code: 'T-0', data: { ...SBI, details: {} } });
    expect(err(thin)).toMatchObject({ status: 400, messageId: 'CAT-13' });
    expect(thin.body.error.message).toBe('This product cannot be saved yet: premium payment options, highest age at maturity, death benefit payout options.');
  });
});

describe('Term Life features (Q170)', () => {
  it('a new Term Life template has the brochure features; Life Savings has its own list', async () => {
    await seedCategoryTemplates({ apply: true });
    const tplOf = async (name: string) => {
      const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name }).lean<{ _id: string }>())!._id;
      return (await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean())!;
    };
    const term = await tplOf('Term Life');
    const by = Object.fromEntries(term.features.map((f) => [f.key, f]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['payout_instalments', 'increasing_cover', 'life_stage_increase', 'critical_illness_cover', 'disability_cover', 'spouse_cover', 'child_education', 'income_payout', 'riders_available', 'ci_waiting', 'revival_period', 'surrender_value', 'loan_facility', 'exclusions']));
    expect(by.death_benefit).toMatchObject({ dataType: 'Text', requiredToPublish: true });
    expect(by.accidental_death_rider).toMatchObject({ name: 'Accidental death benefit', dataType: 'Text', group: 'Benefits' });
    expect(by.waiver_of_premium!.dataType).toBe('Text');
    expect(term.features.filter((f) => f.requiredToPublish).map((f) => f.key).sort()).toEqual(['death_benefit', 'exclusions']);
    const savings = await tplOf('Life Savings');
    const sv = Object.fromEntries(savings.features.map((f) => [f.key, f]));
    expect(sv.death_benefit!.dataType).toBe('Text'); // Life Savings v2 (Q174)
    expect(Object.keys(sv)).not.toContain('ci_waiting');
  });

  it('an option is saved with how it is offered (accidental death as an add-on, return of premium not covered)', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Term Life'], code: 'SSP', data: { ...SBI, details: SBI_DETAILS,
      features: { death_benefit: { value: 'Highest of 11 × yearly premium, 105% of premiums paid, or the sum assured', cover: 'BUILT_IN' }, accidental_death_rider: { value: 'Accident Benefit Rider', cover: 'ADD_ON' }, revival_period: { value: 5 }, loan_facility: { value: false } } } });
    expect(ok.status).toBe(201);
    const f = ok.body.data.publishedVersion.entered.features;
    expect(f.accidental_death_rider).toMatchObject({ cover: 'ADD_ON' });
    expect(f.revival_period.value).toBe(5);
  });
});

describe('upgrade of a live Term Life template from before (catalogue:upgrade-templates)', () => {
  it('Term Life v1 becomes version 2; its three Yes/No benefits become Text; Life Savings is left alone', async () => {
    await ensureStartingTypes();
    const typeOf = async (name: string) => (await InsuranceType.findOne({ ownerAccountId: null, name }).lean<{ _id: string }>())!._id;
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const v1Features = [f('death_benefit', 'Death benefit', 'Coverage', 'Yes/No', true), f('terminal_illness', 'Terminal illness benefit', 'Benefits', 'Yes/No'), f('accidental_death_rider', 'Accidental death rider', 'Benefits', 'Yes/No'),
      f('critical_illness_rider', 'Critical illness rider', 'Benefits', 'Yes/No'), f('waiver_of_premium', 'Waiver of premium', 'Benefits', 'Yes/No'), f('grace_period', 'Grace period', 'Waiting periods', 'Days'),
      f('free_look', 'Free-look period', 'Waiting periods', 'Days'), f('suicide_exclusion', 'Suicide exclusion period', 'Exclusions', 'Months'), f('claim_settlement', 'Claim settlement ratio', 'Other', 'Percentage'),
      f('tax_benefit', 'Tax benefit (80C / 10(10D))', 'Other', 'Yes/No')].map((x, i) => ({ ...x, order: i + 1 }));
    const termId = await typeOf('Term Life');
    const savingsId = await typeOf('Life Savings');
    const tobacco = { key: 'tobacco', label: 'Does the person use tobacco?', dataType: 'Text', required: true };
    const v1 = await TemplateVersion.create({ typeId: termId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions: [tobacco], factors: [], features: v1Features });
    const sav = await TemplateVersion.create({ typeId: savingsId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions: [], factors: [], features: v1Features });
    const r = await upgradeCategoryTemplates({ apply: true, forms: ['TERM_LIFE'] }); // Term Life only (the default run also upgrades Life Savings since Q174)
    expect(r.upgraded.map((u) => u.type)).toEqual(['Term Life']);
    expect(r.upgraded[0]).toMatchObject({ form: 'TERM_LIFE', from: 1, to: 2 });
    expect([...r.upgraded[0]!.retyped].sort()).toEqual(['accidental_death_rider', 'death_benefit', 'waiver_of_premium']);
    expect(r.upgraded[0]!.added).toEqual(expect.arrayContaining(['increasing_cover', 'spouse_cover', 'revival_period', 'loan_facility', 'exclusions']));
    expect((await TemplateVersion.findById(v1._id).lean())!.status).toBe('RETIRED');
    const v2 = await TemplateVersion.findOne({ typeId: termId, status: 'ACTIVE' }).lean();
    expect(v2!.features.find((x) => x.key === 'death_benefit')).toMatchObject({ dataType: 'Text', requiredToPublish: true });
    expect(v2!.features.find((x) => x.key === 'accidental_death_rider')).toMatchObject({ name: 'Accidental death benefit', dataType: 'Text' });
    expect(v2!.questions.map((q) => q.key)).toEqual(['tobacco']);
    expect((await TemplateVersion.findById(sav._id).lean())!.status).toBe('ACTIVE'); // Life Savings untouched
    expect(await TemplateVersion.countDocuments({ typeId: savingsId })).toBe(1);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['TERM_LIFE'] })).skipped).toEqual([{ type: 'Term Life', reason: 'already up to date' }]);
  });
});

describe('life UINs (Q170)', () => {
  it.each([
    [' LIC’s Yuva Term (UIN: 512N355V01)', '512N355V01'],
    ['UIN: 117N126V04', '117N126V04'],
    [' UIN: 111N150V01', '111N150V01'],
    ['HDFC Life Click 2 Protect Life (UIN: 101N139V02) is a non linked, non participating, individual, pure risk premium', '101N139V02'],
  ])('%s', (line, expected) => {
    expect(extractUin(line)).toBe(expected);
  });

  it('a rider\'s UIN is never the product\'s, on its own line or when the AI gives it', () => {
    expect(extractUin('PNB MetLife Accidental Disability Benefit Rider (UIN: 117B022V03)')).toBeNull();
    expect(extractUin('SBI Life – Accident Benefit Rider (UIN: 111B041V01), Option A: Accidental Death Benefit (ADB),')).toBeNull();
    expect(extractUin('101B013V03 10 years, in case of an Accidental Total Permanent Disability.')).toBeNull();
    expect(extractUin('117B022V03', true)).toBeNull();
  });

  it('a brochure that lists a rider before the product: the product\'s UIN is read', () => {
    const pages = [
      { number: 1, confidence: 0.95, text: 'Enhance your cover with riders\nPNB MetLife Critical Illness Rider (UIN: 117B023V03)\nPNB MetLife Serious Illness Rider (117B021V04)' },
      { number: 2, confidence: 0.95, text: 'Mera Term Plan Plus\nIndividual, Non-Linked, Non-Par, Pure Risk Premium, Life Insurance Product\nUIN: 117N126V04' },
    ];
    expect(readDetails(pages).find((r) => r.key === 'uin')).toMatchObject({ value: '117N126V04', page: 2 });
  });

  it('the brochure company check knows a life insurer by the number its UINs start with', async () => {
    const w = await world();
    const hdfc = await Insurer.create({ name: 'HDFC Life', nameKey: 'hdfc life', shortCode: 'HDFCL', category: 'Life', irdaiRegNo: '101', paymentDomains: ['hdfclife.com'], status: 'ACTIVE' });
    // HDFC Life already has a product with a 101… UIN in the catalogue
    const p = await w.A.post('/my-products', { insurerId: hdfc._id, typeId: w.types['Term Life'], code: 'C2PL', data: { ...SBI, uin: '101N139V02', name: 'Click 2 Protect Life', details: SBI_DETAILS } });
    expect(p.status).toBe(201);
    // A brochure that names no company, only a 101… UIN, uploaded for SBI Life
    const text = 'A non linked, non participating, individual, pure risk premium life insurance plan.\nUIN: 101N140V01';
    const c = await checkCompany(text, w.insurerId, w.adv.user.accountId);
    expect(c).toMatchObject({ mismatch: true, detected: { name: 'HDFC Life' } });
    expect(await checkCompany(text, hdfc._id as string, w.adv.user.accountId)).toMatchObject({ mismatch: false });
  });
});