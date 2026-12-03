/**
 * Life Savings v2 (Dec 2026, OPEN-QUESTIONS Q174): the Life Savings category asks for the fields common to the Kotak
 * SmartLife (traditional participating), IndusInd Nippon Life Smart Savings (ULIP) and IndiaFirst Life Smart Retirement
 * (ULIP pension) brochures, with the ULIP-only ones in their own sections; it has its own feature list; a live Life
 * Savings template from before gets the new features by the upgrade; and the product's own UIN is read when the
 * brochure quotes another product's UIN first.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, registerAdvisor, resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { Insurer } from '../src/modules/insurers/insurer.model.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { defaultTemplateFor, seedCategoryTemplates, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';
import { productForm } from '../src/modules/catalogue/productForms.js';
import { extractUin, namedProductUin, readDetails } from '../src/modules/catalogue/ocr.service.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const fieldIds = (r: { body: { error?: { fields?: Array<{ field: string; messageId: string }> } } }) => Object.fromEntries((r.body.error?.fields ?? []).map((f) => [f.field, f.messageId]));
const keys = (list: Array<{ key: string }>) => list.map((f) => f.key);
/** As the Kotak SmartLife brochure reads: entry from age 3, cover to age 75. */
const KOTAK = { uin: '107N102V05', launchDate: '01-01-2026', pricingMode: 'MANUAL_ENTRY', taxPercent: 18, name: 'Kotak SmartLife Plan', adultMin: 3, adultMax: 55, sumInsured: { min: 250000, max: 100000000 }, policyTerms: [20, 30, 40, 50, 60, 72] };
const KOTAK_DETAILS = {
  planType: 'Income / cash bonus plan', premiumPaymentOptions: ['Limited pay'], premiumPaymentTerms: [15, 6, 8, 10, 12], premiumFrequencies: ['Yearly', 'Half-yearly', 'Quarterly', 'Monthly'], maxMaturityAge: 75,
  modalLoading: 'Half-yearly 51%, quarterly 26%, monthly 8.8% of the yearly premium', highSaRebate: 'Lower rates from ₹5 lakh, ₹7 lakh and ₹10 lakh', femaleRates: true, minAnnualPremium: 19505,
  policyTermRule: '75 − entry age', participating: true, bonusOptions: ['Cash payout', 'Paid-up additions'], survivalBenefit: 'Cash bonus every year or month from the end of year 1 (not guaranteed)',
  maturityBenefit: 'Basic sum assured + cash bonus + paid-up additions + terminal bonus', maturityPayoutOptions: ['Lump sum'],
};
/** As the IndiaFirst Life Smart Retirement brochure reads (a ULIP pension plan). */
const INDIAFIRST = { ...KOTAK, uin: '143L076V02', name: 'IndiaFirst Life Smart Retirement Plan', adultMin: 18, adultMax: 70, policyTerms: [5, 10, 15, 20] };
const INDIAFIRST_DETAILS = {
  planType: 'ULIP pension', premiumPaymentOptions: ['Single pay', 'Limited pay', 'Regular pay'], premiumPaymentTerms: [5, 7, 8, 10, 15], premiumFrequencies: ['Yearly', 'Half-yearly', 'Quarterly', 'Monthly'], maxMaturityAge: 80,
  minMaturityAge: 40, minAnnualPremium: 36000, minSinglePremium: 150000, topUpAllowed: true, lockInYears: 5,
  maturityPayoutOptions: ['Annuity', 'Commute up to 60% + annuity'], fundCount: 3, investmentStrategies: ['Self-managed', 'Systematic transfer'], fundSwitches: 'Free and unlimited',
  premiumAllocationCharge: 'Nil', policyAdminCharge: 'Nil', fundManagementCharge: 1.35, otherCharges: 'Discontinuance charge as per IRDAI limits',
};

async function world() {
  await seedCategoryTemplates({ apply: true });
  const ins = await Insurer.create({ name: 'Kotak Life', nameKey: 'kotak life', shortCode: 'KOTAKL', category: 'Life', irdaiRegNo: '107', paymentDomains: ['kotaklife.com'], status: 'ACTIVE' });
  const types = Object.fromEntries((await InsuranceType.find({ ownerAccountId: null }).lean<Array<{ _id: string; name: string }>>()).map((t) => [t.name, t._id])) as Record<string, string>;
  const adv = await registerAdvisor();
  return { insurerId: ins._id as string, types, adv, A: as(adv.token) };
}

describe('Life Savings product details (Q174)', () => {
  it('the form has the new sections and fields; ULIP-only ones have their own sections; required ones are unchanged', async () => {
    const w = await world();
    const form = (await w.A.get(`/my-products/types/${w.types['Life Savings']}/template`)).body.data.form;
    expect(form.sections).toEqual(['Plan', 'Premium', 'Eligibility', 'Benefit', 'Investment (ULIP)', 'Charges (ULIP)']);
    expect(keys(form.fields)).toEqual(expect.arrayContaining(['minSinglePremium', 'modalLoading', 'highSaRebate', 'femaleRates', 'topUpAllowed', 'minMaturityAge', 'policyTermRule', 'bonusOptions', 'survivalBenefit',
      'maturityPayoutOptions', 'fundCount', 'investmentStrategies', 'fundSwitches', 'premiumAllocationCharge', 'policyAdminCharge', 'fundManagementCharge', 'otherCharges']));
    expect(new Set(form.fields.map((f: { section: string }) => f.section))).toEqual(new Set(form.sections));
    expect(form.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key).sort()).toEqual(['maxMaturityAge', 'planType', 'premiumPaymentOptions']);
    // v1 plan types are kept (saved products stay valid); two are new
    expect(form.fields.find((f: { key: string }) => f.key === 'planType').options).toEqual(['Endowment', 'Money-back', 'Guaranteed return', 'Income / cash bonus plan', 'ULIP', 'ULIP pension', 'Pension / annuity', 'Child plan', 'Whole life']);
    expect(form.fields.find((f: { key: string }) => f.key === 'fundOptions')).toMatchObject({ section: 'Investment (ULIP)' });
  });

  it('a Kotak-like traditional plan publishes, with entry from age 3 and its bonus options', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Life Savings'], code: 'KSL', data: { ...KOTAK, details: KOTAK_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.status).toBe(201);
    const v = ok.body.data.publishedVersion.entered;
    expect(v.adultMin).toBe(3);
    expect(v.details).toMatchObject({ planType: 'Income / cash bonus plan', bonusOptions: ['Cash payout', 'Paid-up additions'], premiumPaymentTerms: [6, 8, 10, 12, 15], femaleRates: true });
  });

  it('an IndiaFirst-like ULIP pension plan publishes with its investment and charges', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Life Savings'], code: 'ISRP', data: { ...INDIAFIRST, details: INDIAFIRST_DETAILS } });
    expect(ok.body.error ?? null).toBeNull();
    expect(ok.body.data.publishedVersion.entered.details).toMatchObject({ planType: 'ULIP pension', minMaturityAge: 40, minSinglePremium: 150000, fundManagementCharge: 1.35, maturityPayoutOptions: ['Annuity', 'Commute up to 60% + annuity'] });
  });

  it('a product saved before with the v1 details still saves', async () => {
    const w = await world();
    const v1 = { planType: 'ULIP', premiumPaymentOptions: ['Regular pay'], maxMaturityAge: 70, minAnnualPremium: 48000, lockInYears: 5, maturityBenefit: 'Fund value', participating: false, fundOptions: '8 funds' };
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Life Savings'], code: 'OLD', data: { ...KOTAK, uin: '121L117V02', details: v1 } });
    expect(ok.status).toBe(201);
  });

  it('wrong values are field errors', async () => {
    const w = await world();
    const post = (details: object) => w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Life Savings'], code: 'ISRP-2', data: { ...INDIAFIRST, details: { ...INDIAFIRST_DETAILS, ...details } } });
    expect(fieldIds(await post({ bonusOptions: ['Dividend'] }))).toEqual({ 'details.bonusOptions': 'VAL-22' });
    expect(fieldIds(await post({ fundManagementCharge: 1.355 }))).toEqual({ 'details.fundManagementCharge': 'VAL-11' });
    expect(fieldIds(await post({ minMaturityAge: 130 }))).toEqual({ 'details.minMaturityAge': 'VAL-12' });
    expect(fieldIds(await post({ planType: 'Mutual fund' }))).toEqual({ 'details.planType': 'VAL-22' });
  });

  it('Term Life keeps its own form: no ULIP sections there', () => {
    expect(productForm('TERM_LIFE').sections).toEqual(['Premium', 'Eligibility', 'Benefit']);
    expect(keys(productForm('TERM_LIFE').fields)).not.toContain('bonusOptions');
  });
});

describe('Life Savings features (Q174)', () => {
  it('a new template has the savings benefits; formulas and options are Text; only the death benefit is required', () => {
    const t = defaultTemplateFor('LIFE_SAVINGS')!;
    const by = Object.fromEntries(t.features.map((f) => [f.key, f]));
    expect(t.features).toHaveLength(23);
    expect(new Set(keys(t.features)).size).toBe(23);
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['cash_bonus', 'paid_up_additions', 'terminal_bonus', 'loyalty_additions', 'wealth_boosters', 'return_of_mortality', 'partial_withdrawal', 'reduced_paid_up', 'revival_period', 'surrender_value']));
    for (const k of ['death_benefit', 'accidental_death_rider', 'waiver_of_premium', 'loan_facility', 'cash_bonus']) expect(by[k]!.dataType).toBe('Text');
    expect(t.features.filter((f) => f.requiredToPublish).map((f) => f.key)).toEqual(['death_benefit']);
    expect(by.revival_period!.dataType).toBe('Years');
  });

  it('a benefit is saved with how it is offered (return of mortality built in, loyalty additions not offered)', async () => {
    const w = await world();
    const ok = await w.A.post('/my-products', { insurerId: w.insurerId, typeId: w.types['Life Savings'], code: 'ISRP', data: { ...INDIAFIRST, details: INDIAFIRST_DETAILS,
      features: { death_benefit: { value: 'Higher of 105% of premiums paid and the fund value', cover: 'BUILT_IN' }, return_of_mortality: { value: true, cover: 'BUILT_IN' }, loyalty_additions: { cover: 'NOT_COVERED' }, revival_period: { value: 3 } } } });
    expect(ok.status).toBe(201);
    const f = ok.body.data.publishedVersion.entered.features;
    expect(f.return_of_mortality).toMatchObject({ value: true, cover: 'BUILT_IN' });
    expect(f.loyalty_additions).toMatchObject({ cover: 'NOT_COVERED' });
    expect(f.revival_period.value).toBe(3);
  });
});

describe('upgrade of a live Life Savings template from before (catalogue:upgrade-templates)', () => {
  it('v1 becomes version 2; four Yes/No benefits become Text; the admin\'s own feature stays; running again changes nothing', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Life Savings' }).lean<{ _id: string }>())!._id;
    const f = (key: string, name: string, group: string, dataType: string, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish });
    const v1Features = [f('death_benefit', 'Death benefit', 'Coverage', 'Yes/No', true), f('terminal_illness', 'Terminal illness benefit', 'Benefits', 'Yes/No'), f('accidental_death_rider', 'Accidental death rider', 'Benefits', 'Yes/No'),
      f('critical_illness_rider', 'Critical illness rider', 'Benefits', 'Yes/No'), f('waiver_of_premium', 'Waiver of premium', 'Benefits', 'Yes/No'), f('grace_period', 'Grace period', 'Waiting periods', 'Days'),
      f('free_look', 'Free-look period', 'Waiting periods', 'Days'), f('suicide_exclusion', 'Suicide exclusion period', 'Exclusions', 'Months'), f('claim_settlement', 'Claim settlement ratio', 'Other', 'Percentage'),
      f('tax_benefit', 'Tax benefit (80C / 10(10D))', 'Other', 'Yes/No'), f('guaranteed_additions', 'Guaranteed additions', 'Benefits', 'Text'), f('loan_facility', 'Loan against policy', 'Benefits', 'Yes/No'),
      f('surrender_after', 'Surrender allowed after', 'Waiting periods', 'Years'), f('maturity_age_option', 'Maturity age option', 'Other', 'Text')].map((x, i) => ({ ...x, order: i + 1 }));
    const factors = [{ key: 'policy_term', name: 'Policy term', kind: 'VALUE', source: 'Policy term', values: ['10', '15', '20', '25'] }];
    const v1 = await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, makerId: 'system:seed', questions: [], factors, features: v1Features });

    const r = await upgradeCategoryTemplates({ apply: true }); // the default run includes Life Savings
    expect(r.upgraded.map((u) => u.type)).toEqual(['Life Savings']);
    expect(r.upgraded[0]).toMatchObject({ form: 'LIFE_SAVINGS', from: 1, to: 2, matched: [] });
    expect([...r.upgraded[0]!.retyped].sort()).toEqual(['accidental_death_rider', 'death_benefit', 'loan_facility', 'waiver_of_premium']);
    expect(r.upgraded[0]!.added).toHaveLength(10);
    expect((await TemplateVersion.findById(v1._id).lean())!.status).toBe('RETIRED');

    const v2 = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean();
    expect(v2!.features).toHaveLength(24); // 23 defaults + the admin's own, at the end
    expect(v2!.features.at(-1)!.key).toBe('maturity_age_option');
    expect(v2!.features.find((x) => x.key === 'death_benefit')).toMatchObject({ dataType: 'Text', requiredToPublish: true });
    expect(v2!.features.find((x) => x.key === 'loan_facility')).toMatchObject({ dataType: 'Text', help: expect.stringContaining('surrender value') });
    expect(v2!.factors.map((x) => x.key)).toEqual(['policy_term']);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['LIFE_SAVINGS'] })).skipped).toEqual([{ type: 'Life Savings', reason: 'already up to date' }]);
  });
});

describe('the product\'s own UIN (Q174)', () => {
  const ANNUITY = 'The annuity amounts shown are as per existing rates of our product IndiaFirst Life Guaranteed Annuity Plan (UIN:\n143N050V08). These rates are subject to change from time to time.';
  const DISCLAIMER = 'IndiaFirst Life Insurance Company Limited is only the name of the Life Insurance Company and IndiaFirst Life Smart Retirement Plan\n(UIN: 143L076V02) is only the name of the Life Insurance Product and does not in any way indicate the quality of the contract.';

  it('the UIN in "… is only the name of the … product" wins over another product\'s UIN quoted first', () => {
    expect(extractUin(`${ANNUITY}\n${DISCLAIMER}`)).toBe('143L076V02');
    expect(namedProductUin(DISCLAIMER)).toBe('143L076V02');
    expect(namedProductUin(ANNUITY)).toBeNull();
    const pages = [{ number: 21, confidence: 0.95, text: ANNUITY }, { number: 22, confidence: 0.95, text: DISCLAIMER }];
    expect(readDetails(pages).find((r) => r.key === 'uin')).toMatchObject({ value: '143L076V02', page: 22 });
  });

  it('without that line, the first product UIN is read as before; riders are still never taken', () => {
    expect(extractUin('Kotak SmartLife Plan UIN: 107N102V05, Kotak Term Benefit Rider, UIN: 107B003V03 are only the names of the products')).toBe('107N102V05');
    expect(extractUin('UIN for IndusInd Nippon Life Smart Savings Insurance Plan 121L117V02')).toBe('121L117V02');
    expect(extractUin(ANNUITY)).toBe('143N050V08');
    expect(extractUin('Kotak Critical Illness Plus Benefit Rider (UIN: 107B020V02) is only the name of the rider')).toBeNull();
  });
});