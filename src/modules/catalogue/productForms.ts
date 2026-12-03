/**
 * Category-specific product details (client requirement, Nov 2026).
 *
 * Every insurance type (category) has a PRODUCT FORM. The form decides which product fields the + Product screens show
 * and check, on top of the fields every product has (name, UIN, launch date, sum insured, policy terms, pricing, tax):
 *
 *  - `entryAges`: ADULT_CHILD (adult band + optional child band, e.g. Health), ADULT (adult band only, e.g. Term Life)
 *    or NONE (no entry ages: the vehicle or the property is insured, e.g. Motor, Home).
 *  - `labels`: what the shared fields are called for this category (Sum insured / Sum assured / IDV, Policy term /
 *    Policy period), and the words used in the CAT-13 "cannot be saved yet" list.
 *  - `fields`: the category's own details, stored on the product version as `data.details` ({ [key]: value }).
 *
 * The feature list (Coverage, Waiting periods…) still comes from the type's feature template (P-21); this registry is
 * the fixed product-details part. GENERIC keeps the behaviour from before this change (adult + child bands, no details),
 * so a category without a known form works exactly as it did.
 *
 * PROVISIONAL (OPEN-QUESTIONS Q141–Q143): the field lists and which of them are required to publish are a first draft
 * from common Indian retail products; the client should confirm them. Change a list here; nothing else needs to change.
 */
import type { MessageId } from '../../lib/messages.js';

export const PRODUCT_FORMS = ['HEALTH', 'TERM_LIFE', 'LIFE_SAVINGS', 'MOTOR_CAR', 'MOTOR_TWO_WHEELER', 'TRAVEL', 'PERSONAL_ACCIDENT', 'HOME', 'GENERIC'] as const;
export type ProductFormCode = (typeof PRODUCT_FORMS)[number];

export const DETAIL_TYPES = ['NUMBER', 'AMOUNT', 'PERCENT', 'YEARS', 'DAYS', 'TEXT', 'YES_NO', 'CHOICE', 'CHOICES', 'NUMBER_LIST'] as const;
export type DetailType = (typeof DETAIL_TYPES)[number];

export interface DetailField {
  key: string;
  label: string;
  type: DetailType;
  section: string;
  required?: boolean;
  options?: readonly string[];
  min?: number;
  max?: number;
  help?: string;
  /** Kept so saved values stay valid, but no longer shown, asked or read from brochures (Motor v2, Q173). */
  retired?: boolean;
}
export interface ProductForm {
  code: ProductFormCode;
  label: string;
  entryAges: 'ADULT_CHILD' | 'ADULT' | 'NONE';
  /** Variants carry Individual / Floater only where the category has family cover. */
  variantCoverTypes: boolean;
  labels: { sumInsured: string; policyTerms: string; adultEntryAge: string };
  /** Words for the CAT-13 list when the shared field is missing. */
  missing: { sumInsured: string; policyTerms: string; adultEntryAge: string };
  sections: string[];
  fields: DetailField[];
  /**
   * Home v2 (Q167): the sum insured is worked out per property (built-up area × construction cost), so brochures give
   * no options or range. Products of such a form may be published without one; quotations then take any amount.
   */
  sumInsuredOptional?: boolean;
  /**
   * Travel v2 (Q168): cover is measured in trip days (longest trip, multi-trip lengths), not policy years, so
   * products of such a form may be published without policy terms; quotations then take the term typed in.
   */
  policyTermsOptional?: boolean;
}

const STD_MISSING = { sumInsured: 'sum insured options or range', policyTerms: 'policy term options', adultEntryAge: 'adult entry ages' };
const STD_LABELS = { sumInsured: 'Sum insured', policyTerms: 'Policy terms (years)', adultEntryAge: 'Adult entry age' };

const PREMIUM_PAYMENT = ['Regular pay', 'Limited pay', 'Single pay'] as const;

// Motor v2 (Dec 2026, OPEN-QUESTIONS Q173): fields from the SBI General, HDFC ERGO, ICICI Lombard and National
// Insurance private car brochures. What the regulator fixes for every insurer (IDV and parts depreciation, NCB steps,
// the 75% total-loss rule) is not asked. Keys and option words of v1 are kept. The add-on Yes/No questions are retired:
// the feature table says each add-on with its cover status and limit, so advisors do not enter them twice.
const MOTOR_COMMON = (vehicle: 'car' | 'two-wheeler'): DetailField[] => [
  { key: 'coverTypes', label: 'Cover types offered', type: 'CHOICES', section: 'Cover', required: true, options: ['Comprehensive', 'Third-party only', 'Standalone own damage', 'Bundled (1 year OD + long-term TP)'] },
  { key: 'paOwnerDriverCover', label: 'PA cover for owner-driver', type: 'AMOUNT', section: 'Cover' },
  { key: 'higherOwnerPa', label: 'Higher owner-driver PA available', type: 'YES_NO', section: 'Cover' },
  { key: 'paPassengerMaxPerPerson', label: vehicle === 'car' ? 'Passenger PA, highest per person' : 'Pillion PA, highest per person', type: 'AMOUNT', section: 'Cover', help: 'e.g. 200000' },
  { key: 'vehicleCategories', label: vehicle === 'car' ? 'Car segments covered' : 'Two-wheeler kinds covered', type: 'CHOICES', section: 'Vehicle', options: vehicle === 'car' ? ['Hatchback', 'Sedan', 'SUV / MUV', 'Luxury'] : ['Scooter', 'Motorcycle', 'Electric two-wheeler'] },
  { key: 'fuelTypes', label: 'Fuel types covered', type: 'CHOICES', section: 'Vehicle', required: true, options: vehicle === 'car' ? ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'] : ['Petrol', 'Electric'] },
  { key: 'engineCcMin', label: 'Smallest engine (cc)', type: 'NUMBER', section: 'Vehicle', min: 0, max: 10000 },
  { key: 'engineCcMax', label: 'Largest engine (cc)', type: 'NUMBER', section: 'Vehicle', min: 0, max: 10000 },
  { key: 'maxVehicleAgeYears', label: 'Oldest vehicle accepted', type: 'YEARS', section: 'Vehicle', required: true, min: 0, max: 50 },
  { key: 'zeroDepMaxVehicleAge', label: 'Zero depreciation up to vehicle age', type: 'YEARS', section: 'Vehicle', min: 0, max: 20 },
  { key: 'maxNcbPercent', label: 'Highest no-claim bonus', type: 'PERCENT', section: 'Discounts' },
  { key: 'ncbTransferable', label: 'NCB transferable from another insurer', type: 'YES_NO', section: 'Discounts' },
  { key: 'ncbRenewalWindowDays', label: 'NCB kept if renewed within', type: 'DAYS', section: 'Discounts', min: 0, max: 365, help: 'Days after the old policy expires, e.g. 90' },
  { key: 'voluntaryDeductibles', label: 'Voluntary deductible options (₹)', type: 'NUMBER_LIST', section: 'Discounts', min: 0, max: 1000000, help: 'e.g. 2500, 5000, 7500, 15000' },
  { key: 'aaiDiscount', label: 'Automobile association member discount', type: 'YES_NO', section: 'Discounts' },
  { key: 'antiTheftDiscount', label: 'Anti-theft device discount', type: 'YES_NO', section: 'Discounts' },
  { key: 'otherDiscounts', label: 'Other discounts', type: 'TEXT', section: 'Discounts', help: 'e.g. Discount for a vehicle used by a person with a disability' },
  { key: 'claimIntimation', label: 'Claim intimation', type: 'TEXT', section: 'Claims', help: 'e.g. Within 3 working days of the damage; theft at once with an FIR' },
  { key: 'claimServices', label: 'Claim services', type: 'TEXT', section: 'Claims', help: 'e.g. Video inspection on the app; overnight repair in 16 cities' },
  { key: 'cancellationRefund', label: 'Cancellation refund', type: 'TEXT', section: 'Policy terms', help: 'e.g. Pro-rata refund if no claim; ₹100 kept' },
  { key: 'cashlessGarages', label: 'Cashless garages', type: 'NUMBER', section: 'Network', min: 0, max: 100000 },
  // Retired in v2 (not shown, not read from brochures; saved values stay valid): the features carry these
  { key: 'ncbProtection', label: 'NCB protection add-on available', type: 'YES_NO', section: 'Add-ons available', retired: true },
  { key: 'zeroDepreciation', label: 'Zero depreciation add-on available', type: 'YES_NO', section: 'Add-ons available', retired: true },
  { key: 'roadsideAssistance', label: 'Roadside assistance available', type: 'YES_NO', section: 'Add-ons available', retired: true },
  ...(vehicle === 'car' ? [
    { key: 'engineProtection', label: 'Engine protection add-on available', type: 'YES_NO', section: 'Add-ons available', retired: true } as DetailField,
    { key: 'returnToInvoice', label: 'Return to invoice add-on available', type: 'YES_NO', section: 'Add-ons available', retired: true } as DetailField,
  ] : []),
];

const LIFE_COMMON: DetailField[] = [
  { key: 'premiumPaymentOptions', label: 'Premium payment options', type: 'CHOICES', section: 'Premium', required: true, options: PREMIUM_PAYMENT },
  { key: 'premiumPaymentTerms', label: 'Premium payment terms (years)', type: 'NUMBER_LIST', section: 'Premium', min: 1, max: 100, help: 'For limited pay, e.g. 5, 10, 12' },
  { key: 'premiumFrequencies', label: 'Premium frequencies', type: 'CHOICES', section: 'Premium', options: ['Yearly', 'Half-yearly', 'Quarterly', 'Monthly'] },
  { key: 'maxMaturityAge', label: 'Highest age at maturity', type: 'YEARS', section: 'Eligibility', required: true, min: 1, max: 120 },
  { key: 'minAnnualIncome', label: 'Lowest annual income accepted', type: 'AMOUNT', section: 'Eligibility' },
  { key: 'medicalTests', label: 'Medical tests', type: 'TEXT', section: 'Eligibility', help: 'e.g. Not needed up to ₹50 lakh below age 45' },
];

const FORMS: Record<ProductFormCode, ProductForm> = {
  // Health v2 (Nov 2026): fields common to the ICICI Health Elite Plus, Care Classic and Corona Kavach brochures
  // (OPEN-QUESTIONS Q162). Grace period is the shared `gracePeriodDays`, so it is not repeated here.
  HEALTH: {
    code: 'HEALTH', label: 'Health', entryAges: 'ADULT_CHILD', variantCoverTypes: true,
    labels: STD_LABELS, missing: STD_MISSING,
    sections: ['Plan', 'Eligibility', 'Members', 'Cost sharing', 'Discounts', 'Renewal', 'Policy terms', 'Network'],
    fields: [
      { key: 'planType', label: 'Plan type', type: 'CHOICE', section: 'Plan', options: ['Comprehensive', 'Individual', 'Family floater', 'Senior citizen', 'Top-up', 'Super top-up', 'Critical illness', 'Disease-specific'] },
      { key: 'zonalPricing', label: 'Premium depends on zone / city', type: 'YES_NO', section: 'Plan' },
      { key: 'pricingZones', label: 'Zones and their cities', type: 'TEXT', section: 'Plan', help: 'e.g. Zone A: Delhi, Mumbai; Zone B: Bangalore, Pune; Zone C: rest of India' },
      { key: 'proposerMinAge', label: 'Proposer minimum age', type: 'YEARS', section: 'Eligibility', min: 0, max: 120 },
      { key: 'noMaxEntryAge', label: 'No upper entry age for adults', type: 'YES_NO', section: 'Eligibility', help: 'Yes sets the adult maximum entry age to the highest age allowed' },
      { key: 'childFloaterOnlyUpTo', label: 'Children up to this age only on a floater', type: 'YEARS', section: 'Eligibility', min: 0, max: 25 },
      { key: 'childExitAge', label: 'Child exit age', type: 'YEARS', section: 'Eligibility', min: 0, max: 35 },
      { key: 'preMedicalCheckup', label: 'Pre-policy medical check-up', type: 'TEXT', section: 'Eligibility', help: 'e.g. Not needed below age 46 and sum insured up to ₹10 lakh' },
      { key: 'relationshipsCovered', label: 'Relationships covered', type: 'CHOICES', section: 'Members', options: ['Self', 'Spouse', 'Children', 'Parents', 'Parents-in-law', 'Siblings', 'Grandparents', 'Grandchildren'] },
      { key: 'maxAdults', label: 'Most adults on one policy', type: 'NUMBER', section: 'Members', min: 1, max: 20 },
      { key: 'maxChildren', label: 'Most children on one policy', type: 'NUMBER', section: 'Members', min: 0, max: 20 },
      { key: 'deductible', label: 'Deductible (top-up / super top-up)', type: 'AMOUNT', section: 'Cost sharing' },
      { key: 'coPaymentPercent', label: 'Co-payment', type: 'PERCENT', section: 'Cost sharing' },
      { key: 'coPaymentFromAge', label: 'Co-payment applies from age', type: 'YEARS', section: 'Cost sharing', min: 0, max: 120 },
      { key: 'voluntaryCoPayOptions', label: 'Voluntary co-payment options (%)', type: 'NUMBER_LIST', section: 'Cost sharing', min: 1, max: 50, help: 'e.g. 5, 10, 15, 20' },
      { key: 'zoneCoPay', label: 'Zone co-payment (treated in a higher zone)', type: 'TEXT', section: 'Cost sharing', help: 'e.g. 8% one zone up, 16% two zones up' },
      { key: 'multiYearDiscount', label: 'Multi-year discount', type: 'TEXT', section: 'Discounts', help: 'e.g. 2 years: 10% on 2nd year; 3 years: 15% on 3rd year' },
      { key: 'otherDiscounts', label: 'Other discounts', type: 'TEXT', section: 'Discounts', help: 'e.g. Pneumococcal vaccine 2.5%; Health care workers 5%' },
      { key: 'lifelongRenewal', label: 'Lifelong renewal', type: 'YES_NO', section: 'Renewal' },
      { key: 'portability', label: 'Portability accepted', type: 'YES_NO', section: 'Renewal' },
      { key: 'freeLookDays', label: 'Free-look period', type: 'DAYS', section: 'Policy terms', min: 0, max: 60 },
      { key: 'taxBenefit80D', label: 'Tax benefit under Section 80D', type: 'YES_NO', section: 'Policy terms' },
      { key: 'claimIntimation', label: 'Claim intimation', type: 'TEXT', section: 'Policy terms', help: 'e.g. 48 hours before a planned admission; 24 hours after an emergency' },
      { key: 'claimSettlementTime', label: 'Claim settlement time', type: 'TEXT', section: 'Policy terms', help: 'e.g. Reimbursement 14 days; cashless reply 2 hours' },
      { key: 'cancellationRefund', label: 'Cancellation refund', type: 'TEXT', section: 'Policy terms', help: 'e.g. 1-year policy: 80% within 1 month, 60% within 3 months…' },
      { key: 'networkHospitals', label: 'Network hospitals', type: 'NUMBER', section: 'Network', min: 0, max: 100000 },
    ],
  },
  // Term Life v2 (Dec 2026, OPEN-QUESTIONS Q170): fields common to the LIC Yuva Term, PNB MetLife Mera Term Plan Plus,
  // SBI Life Smart Shield Plus and HDFC Life Click 2 Protect Life brochures. Term Life has its own copy of the life
  // fields so Life Savings is not changed; keys and option words of v1 are kept, so saved products stay valid.
  TERM_LIFE: {
    code: 'TERM_LIFE', label: 'Term life', entryAges: 'ADULT', variantCoverTypes: false,
    labels: { sumInsured: 'Sum assured', policyTerms: 'Policy terms (years)', adultEntryAge: 'Entry age' },
    missing: { sumInsured: 'sum assured options or range', policyTerms: 'policy term options', adultEntryAge: 'entry ages' },
    sections: ['Premium', 'Eligibility', 'Benefit'],
    fields: [
      ...LIFE_COMMON.map((f) => (f.key === 'premiumPaymentOptions' ? { ...f, options: [...PREMIUM_PAYMENT, 'Pay till age 60'] } : f)),
      { key: 'smokerRatesDiffer', label: 'Separate rates for tobacco users', type: 'YES_NO', section: 'Premium' },
      { key: 'femaleRates', label: 'Lower rates for women', type: 'YES_NO', section: 'Premium' },
      { key: 'highSaRebate', label: 'High sum assured rebate', type: 'TEXT', section: 'Premium', help: 'e.g. 16% to 40% of the premium from ₹1 crore' },
      { key: 'modalLoading', label: 'Non-yearly premium loading', type: 'TEXT', section: 'Premium', help: 'e.g. Half-yearly 51%, monthly 8.5% of the yearly premium' },
      { key: 'minAnnualPremium', label: 'Lowest yearly premium', type: 'AMOUNT', section: 'Premium' },
      { key: 'policyTermRule', label: 'Policy term rule', type: 'TEXT', section: 'Eligibility', help: 'e.g. 10 to (99 − entry age) years; 15 to 40 years' },
      { key: 'coverTypes', label: 'Cover types', type: 'CHOICES', section: 'Benefit', options: ['Level cover', 'Increasing cover', 'Increase at life stages', 'Life and critical illness rebalance', 'Decreasing cover'] },
      { key: 'payoutOptions', label: 'Death benefit payout options', type: 'CHOICES', section: 'Benefit', required: true, options: ['Lump sum', 'Monthly income', 'Lump sum + monthly income', 'Increasing monthly income', 'Instalments', 'Lump sum + instalments'] },
      { key: 'returnOfPremium', label: 'Return of premium variant', type: 'YES_NO', section: 'Benefit' },
      { key: 'spouseCover', label: 'Spouse can be covered', type: 'YES_NO', section: 'Benefit' },
      { key: 'coverTillAge', label: 'Cover up to age (whole life)', type: 'YEARS', section: 'Benefit', min: 1, max: 120 },
    ],
  },
  // Life Savings v2 (Dec 2026, OPEN-QUESTIONS Q174): fields common to the Kotak SmartLife (traditional participating),
  // IndusInd Nippon Life Smart Savings (ULIP) and IndiaFirst Life Smart Retirement (ULIP pension) brochures. ULIP-only
  // fields have their own sections (Investment, Charges); keys and option words of v1 are kept, so saved products stay valid.
  LIFE_SAVINGS: {
    code: 'LIFE_SAVINGS', label: 'Life savings', entryAges: 'ADULT', variantCoverTypes: false,
    labels: { sumInsured: 'Sum assured', policyTerms: 'Policy terms (years)', adultEntryAge: 'Entry age' },
    missing: { sumInsured: 'sum assured options or range', policyTerms: 'policy term options', adultEntryAge: 'entry ages' },
    sections: ['Plan', 'Premium', 'Eligibility', 'Benefit', 'Investment (ULIP)', 'Charges (ULIP)'],
    fields: [
      { key: 'planType', label: 'Plan type', type: 'CHOICE', section: 'Plan', required: true, options: ['Endowment', 'Money-back', 'Guaranteed return', 'Income / cash bonus plan', 'ULIP', 'ULIP pension', 'Pension / annuity', 'Child plan', 'Whole life'] },
      ...LIFE_COMMON,
      { key: 'minAnnualPremium', label: 'Lowest annual premium', type: 'AMOUNT', section: 'Premium' },
      { key: 'minSinglePremium', label: 'Lowest single premium', type: 'AMOUNT', section: 'Premium' },
      { key: 'modalLoading', label: 'Non-yearly premium loading', type: 'TEXT', section: 'Premium', help: 'e.g. Half-yearly 51%, quarterly 26%, monthly 8.8% of the yearly premium' },
      { key: 'highSaRebate', label: 'High sum assured rebate', type: 'TEXT', section: 'Premium', help: 'e.g. Lower rates from ₹5 lakh, ₹7 lakh and ₹10 lakh' },
      { key: 'femaleRates', label: 'Lower rates for women', type: 'YES_NO', section: 'Premium' },
      { key: 'topUpAllowed', label: 'Top-up premiums allowed', type: 'YES_NO', section: 'Premium' },
      { key: 'minMaturityAge', label: 'Lowest age at maturity', type: 'YEARS', section: 'Eligibility', min: 0, max: 120 },
      { key: 'policyTermRule', label: 'Policy term rule', type: 'TEXT', section: 'Eligibility', help: 'e.g. 75 − entry age; 10 and 15 to 30 years' },
      { key: 'participating', label: 'Participating (earns bonuses)', type: 'YES_NO', section: 'Benefit' },
      { key: 'bonusOptions', label: 'Bonus options', type: 'CHOICES', section: 'Benefit', options: ['Cash payout', 'Paid-up additions', 'Reversionary bonus', 'Accumulated at interest'] },
      { key: 'survivalBenefit', label: 'Survival benefit / income', type: 'TEXT', section: 'Benefit', help: 'e.g. Cash bonus every year or month from the end of year 1 (not guaranteed)' },
      { key: 'maturityBenefit', label: 'Maturity benefit', type: 'TEXT', section: 'Benefit', help: 'e.g. Sum assured + bonuses' },
      { key: 'maturityPayoutOptions', label: 'Maturity payout options', type: 'CHOICES', section: 'Benefit', options: ['Lump sum', 'Settlement option (instalments)', 'Annuity', 'Commute up to 60% + annuity'] },
      { key: 'lockInYears', label: 'Lock-in period', type: 'YEARS', section: 'Benefit', min: 0, max: 50 },
      { key: 'fundOptions', label: 'Fund options (ULIP)', type: 'TEXT', section: 'Investment (ULIP)' },
      { key: 'fundCount', label: 'Number of funds', type: 'NUMBER', section: 'Investment (ULIP)', min: 0, max: 100 },
      { key: 'investmentStrategies', label: 'Investment strategies', type: 'CHOICES', section: 'Investment (ULIP)', options: ['Self-managed', 'Life-stage', 'Target maturity', 'Systematic transfer', 'Auto rebalancing'] },
      { key: 'fundSwitches', label: 'Fund switches', type: 'TEXT', section: 'Investment (ULIP)', help: 'e.g. Free and unlimited' },
      { key: 'premiumAllocationCharge', label: 'Premium allocation charge', type: 'TEXT', section: 'Charges (ULIP)', help: 'e.g. 6.5% in year 1, 4.5% from year 2; nil' },
      { key: 'policyAdminCharge', label: 'Policy administration charge', type: 'TEXT', section: 'Charges (ULIP)', help: 'e.g. ₹600 a year, rising 5% a year; nil' },
      { key: 'fundManagementCharge', label: 'Highest fund management charge', type: 'PERCENT', section: 'Charges (ULIP)', help: 'Yearly, e.g. 1.35' },
      { key: 'otherCharges', label: 'Other charges', type: 'TEXT', section: 'Charges (ULIP)', help: 'e.g. Partial withdrawal ₹100 after 2 free a year; discontinuance up to ₹6,000' },
    ],
  },
  MOTOR_CAR: {
    code: 'MOTOR_CAR', label: 'Motor — private car', entryAges: 'NONE', variantCoverTypes: false,
    labels: { sumInsured: 'IDV range', policyTerms: 'Policy periods (years)', adultEntryAge: 'Owner age' },
    missing: { sumInsured: 'IDV options or range', policyTerms: 'policy period options', adultEntryAge: 'owner ages' },
    sections: ['Cover', 'Vehicle', 'Discounts', 'Claims', 'Policy terms', 'Network'],
    fields: MOTOR_COMMON('car'),
  },
  MOTOR_TWO_WHEELER: {
    code: 'MOTOR_TWO_WHEELER', label: 'Motor — two-wheeler', entryAges: 'NONE', variantCoverTypes: false,
    labels: { sumInsured: 'IDV range', policyTerms: 'Policy periods (years)', adultEntryAge: 'Owner age' },
    missing: { sumInsured: 'IDV options or range', policyTerms: 'policy period options', adultEntryAge: 'owner ages' },
    sections: ['Cover', 'Vehicle', 'Discounts', 'Claims', 'Policy terms', 'Network'],
    fields: MOTOR_COMMON('two-wheeler'),
  },
  // Travel v2 (Nov 2026, OPEN-QUESTIONS Q168): fields common to the Niva Bupa TravelAssure, HDFC ERGO Travel,
  // ICICI Lombard TripSecure+ and Tata AIG International Plus brochures. Keys and option words of v1 are kept
  // (the four cover Yes/No fields stay so saved products remain valid; the features say the amounts).
  TRAVEL: {
    code: 'TRAVEL', label: 'Travel', entryAges: 'ADULT_CHILD', variantCoverTypes: true, policyTermsOptional: true,
    labels: { sumInsured: 'Sum insured', policyTerms: 'Policy terms (years)', adultEntryAge: 'Traveller entry age' },
    missing: STD_MISSING,
    sections: ['Trip', 'Eligibility', 'Cover', 'Terms'],
    fields: [
      { key: 'tripTypes', label: 'Trip types', type: 'CHOICES', section: 'Trip', required: true, options: ['Single trip', 'Annual multi-trip', 'Student', 'Domestic', 'Senior citizen'] },
      { key: 'tripPurposes', label: 'Trip purposes covered', type: 'CHOICES', section: 'Trip', options: ['Holiday', 'Business', 'Study', 'Employment', 'Honeymoon', 'Cruise', 'Adventure sports'] },
      { key: 'regions', label: 'Regions covered', type: 'CHOICES', section: 'Trip', required: true, options: ['Worldwide', 'Worldwide excluding USA and Canada', 'Asia', 'Schengen', 'India (domestic)'] },
      { key: 'maxTripDays', label: 'Longest trip', type: 'DAYS', section: 'Trip', required: true, min: 1, max: 3650, help: 'e.g. 360 days for a single trip' },
      { key: 'amtTripDays', label: 'Annual multi-trip: longest trip options (days)', type: 'NUMBER_LIST', section: 'Trip', min: 1, max: 365, help: 'e.g. 30, 45, 60, 90, 120, 150, 180' },
      { key: 'maxTravellers', label: 'Most travellers on one policy', type: 'NUMBER', section: 'Eligibility', min: 1, max: 50 },
      { key: 'familyCover', label: 'Family cover', type: 'TEXT', section: 'Eligibility', help: 'e.g. Self, spouse and up to 2 children; children from 3 months' },
      { key: 'seniorPlans', label: 'Senior traveller plans', type: 'TEXT', section: 'Eligibility', help: 'e.g. Senior plans for 71–80 and 81 onwards' },
      { key: 'whoCanBuy', label: 'Who can buy', type: 'TEXT', section: 'Eligibility', help: 'e.g. Indian residents; foreign nationals paid in INR' },
      { key: 'preMedicalCheckup', label: 'Medical check-up', type: 'TEXT', section: 'Eligibility', help: 'e.g. Health report if there is an adverse medical history' },
      { key: 'currency', label: 'Sum insured currency', type: 'CHOICE', section: 'Cover', options: ['INR', 'USD', 'EUR'] },
      { key: 'medicalCover', label: 'Emergency medical cover', type: 'YES_NO', section: 'Cover' },
      { key: 'baggageCover', label: 'Baggage loss / delay cover', type: 'YES_NO', section: 'Cover' },
      { key: 'tripCancellation', label: 'Trip cancellation cover', type: 'YES_NO', section: 'Cover' },
      { key: 'adventureSports', label: 'Adventure sports covered', type: 'YES_NO', section: 'Cover' },
      { key: 'freeLookDays', label: 'Free-look period', type: 'DAYS', section: 'Terms', min: 0, max: 60 },
      { key: 'cancellationRefund', label: 'Refund on cancellation', type: 'TEXT', section: 'Terms', help: 'e.g. No refund once the journey has started' },
    ],
  },

  // Personal Accident v2 (Dec 2026, OPEN-QUESTIONS Q175): fields common to the SBI General Individual Personal Accident,
  // Niva Bupa Personal Accident Plan, National Insurance Personal Accident (Individual) and HDFC ERGO Individual
  // Personal Accident brochures. Policy terms, entry ages and the grace period are shared fields. Keys and option
  // words of v1 are kept, so saved products stay valid.
  PERSONAL_ACCIDENT: {
    code: 'PERSONAL_ACCIDENT', label: 'Personal accident', entryAges: 'ADULT_CHILD', variantCoverTypes: true,
    labels: STD_LABELS, missing: STD_MISSING,
    sections: ['Cover', 'Eligibility', 'Discounts', 'Policy terms'],
    fields: [
      { key: 'coverages', label: 'Covers', type: 'CHOICES', section: 'Cover', required: true, options: ['Accidental death', 'Permanent total disability', 'Permanent partial disability', 'Temporary total disability'] },
      { key: 'coverOptions', label: 'Cover options / tables', type: 'TEXT', section: 'Cover', help: 'e.g. Table I: death; IA: + PTD; II: + PPD; III: + TTD' },
      { key: 'ttdWeeklyBenefit', label: 'Weekly benefit (temporary disability)', type: 'AMOUNT', section: 'Cover' },
      { key: 'ttdMaxWeeks', label: 'Temporary disability paid for up to (weeks)', type: 'NUMBER', section: 'Cover', min: 1, max: 520 },
      { key: 'ttdRule', label: 'Temporary disability rule', type: 'TEXT', section: 'Cover', help: 'e.g. 1% of sum insured a week, max ₹20,000; earning members only' },
      { key: 'worldwideCover', label: 'Worldwide cover', type: 'YES_NO', section: 'Cover' },
      { key: 'incomeMultiple', label: 'Sum insured up to × annual income', type: 'NUMBER', section: 'Eligibility', min: 1, max: 1000 },
      { key: 'sumInsuredRule', label: 'Sum insured rule', type: 'TEXT', section: 'Eligibility', help: 'e.g. Salaried 20×, self-employed 25× annual income' },
      { key: 'occupationClasses', label: 'Occupation classes accepted', type: 'CHOICES', section: 'Eligibility', options: ['Class I', 'Class II', 'Class III'] },
      { key: 'familyMembers', label: 'Family members covered', type: 'CHOICES', section: 'Eligibility', options: ['Self', 'Spouse', 'Children', 'Parents', 'Parents-in-law'] },
      { key: 'dependantSumInsured', label: "Dependants' sum insured", type: 'TEXT', section: 'Eligibility', help: 'e.g. Non-earning spouse 50%, max ₹1 crore; child 25%, max ₹2.5 lakh' },
      { key: 'childOnlyWithParent', label: 'Children only with a parent', type: 'YES_NO', section: 'Eligibility' },
      { key: 'familyDiscount', label: 'Family discount', type: 'TEXT', section: 'Discounts', help: 'e.g. 10% for 2 or more members' },
      { key: 'multiYearDiscount', label: 'Multi-year discount', type: 'TEXT', section: 'Discounts', help: 'e.g. 2 years 7.5%, 3 years 10%' },
      { key: 'otherDiscounts', label: 'Other discounts', type: 'TEXT', section: 'Discounts', help: 'e.g. Direct 10%; auto-debit 2.5% at renewal' },
      { key: 'freeLookDays', label: 'Free-look period', type: 'DAYS', section: 'Policy terms', min: 0, max: 60 },
    ],
  },
  // Home v2 (Nov 2026, OPEN-QUESTIONS Q167): fields common to the SBI General Simple Home, ICICI Lombard Home,
  // HDFC ERGO Home and Bajaj General My Home All Risk brochures. Keys and option words of v1 are kept, so saved
  // products stay valid (valuationBasis was one choice; a single saved choice is read as a list of one).
  HOME: {
    code: 'HOME', label: 'Home', entryAges: 'NONE', variantCoverTypes: false, sumInsuredOptional: true,
    labels: { sumInsured: 'Sum insured', policyTerms: 'Policy terms (years)', adultEntryAge: 'Owner age' },
    missing: { sumInsured: 'sum insured options or range', policyTerms: 'policy term options', adultEntryAge: 'owner ages' },
    sections: ['Property', 'Cover', 'Valuation', 'Terms'],
    fields: [
      { key: 'propertyTypes', label: 'Property types', type: 'CHOICES', section: 'Property', required: true, options: ['Independent house', 'Apartment / flat', 'Villa', 'Row house'] },
      { key: 'occupancy', label: 'Who can buy', type: 'CHOICES', section: 'Property', options: ['Owner', 'Tenant', 'Organisation / firm'] },
      { key: 'tenantsCanInsure', label: 'What tenants can insure', type: 'TEXT', section: 'Property', help: 'e.g. Contents only' },
      { key: 'constructionAccepted', label: 'Construction accepted', type: 'TEXT', section: 'Property', help: 'e.g. Not kutcha; brick, stone or concrete walls with RCC or tile roof' },
      { key: 'underConstructionCovered', label: 'Property under construction covered', type: 'YES_NO', section: 'Property' },
      { key: 'maxPropertyAgeYears', label: 'Oldest building accepted', type: 'YEARS', section: 'Property', min: 0, max: 200 },
      { key: 'coverFor', label: 'Covers', type: 'CHOICES', section: 'Cover', required: true, options: ['Building structure', 'Home contents', 'Valuables and jewellery', 'Portable equipment', 'Works of art and curios'] },
      { key: 'coverBasis', label: 'Cover basis', type: 'CHOICE', section: 'Cover', options: ['Named perils', 'All risk'] },
      { key: 'coverCombinations', label: 'Buying covers separately', type: 'TEXT', section: 'Cover', help: 'e.g. Building only, contents only or both; burglary not on its own' },
      { key: 'perils', label: 'Perils covered', type: 'CHOICES', section: 'Cover', options: ['Fire', 'Lightning', 'Explosion / implosion', 'Aircraft damage', 'Riot and strike', 'Flood and storm', 'Impact damage', 'Subsidence and landslide', 'Bursting of water tanks and pipes', 'Missile testing', 'Sprinkler leakage', 'Bush fire', 'Earthquake', 'Burglary and theft', 'Terrorism'] },
      { key: 'valuationBasis', label: 'Building valuation', type: 'CHOICES', section: 'Valuation', options: ['Reinstatement value', 'Market value', 'Agreed value', 'Indemnity'] },
      { key: 'contentsValuation', label: 'Contents valuation', type: 'CHOICES', section: 'Valuation', options: ['Market value', 'New for old / replacement', 'Indemnity'] },
      { key: 'jewelleryValuation', label: 'Jewellery valuation', type: 'TEXT', section: 'Valuation', help: 'e.g. Market value, or agreed value with a valuation report' },
      { key: 'sumInsuredMethod', label: 'How the sum insured is worked out', type: 'TEXT', section: 'Valuation', help: 'e.g. Built-up area (sq ft) × construction cost in the area; land not included' },
      { key: 'multiYearDiscount', label: 'Multi-year discount', type: 'TEXT', section: 'Terms', help: 'e.g. 2 years 5%, 3 years 7.5%' },
      { key: 'otherDiscounts', label: 'Other discounts', type: 'TEXT', section: 'Terms', help: 'e.g. Discount for choosing an excess' },
      { key: 'siEscalation', label: 'Sum insured grows each year', type: 'TEXT', section: 'Terms', help: 'e.g. +10% a year on long-term policies' },
      { key: 'claimProcess', label: 'Claim process and time', type: 'TEXT', section: 'Terms', help: 'e.g. Surveyor within 48 hours; documents processed in 7 days' },
    ],
  },
  GENERIC: {
    code: 'GENERIC', label: 'Other (no category details)', entryAges: 'ADULT_CHILD', variantCoverTypes: true,
    labels: STD_LABELS, missing: STD_MISSING, sections: [], fields: [],
  },
};

export const productForm = (code: string | null | undefined): ProductForm => FORMS[(code as ProductFormCode) ?? 'GENERIC'] ?? FORMS.GENERIC;

/**
 * The form a category gets when none is set: from its name. Order matters ("Term Life" is Term, "Motor Two-wheeler" is
 * a two-wheeler). Anything else is GENERIC.
 */
export function guessProductForm(name: string | null | undefined): ProductFormCode {
  const n = (name ?? '').toLowerCase();
  if (/two.?wheeler|\bbike\b|scooter|motorcycle/.test(n)) return 'MOTOR_TWO_WHEELER';
  if (/motor|\bcar\b|vehicle/.test(n)) return 'MOTOR_CAR';
  if (/\bterm\b/.test(n)) return 'TERM_LIFE';
  if (/life|endowment|ulip|saving|pension|annuity|money.?back/.test(n)) return 'LIFE_SAVINGS';
  if (/health|medical|mediclaim|critical|hospital/.test(n)) return 'HEALTH';
  if (/travel/.test(n)) return 'TRAVEL';
  if (/accident/.test(n)) return 'PERSONAL_ACCIDENT';
  if (/home|house|property|householder/.test(n)) return 'HOME';
  return 'GENERIC';
}

/** The type's form: the stored one, else from its name (types made before this change have none stored). */
export const formOfType = (t: { productForm?: string | null; name?: string | null } | null | undefined): ProductForm =>
  productForm(t?.productForm ?? guessProductForm(t?.name));

/** The fields a form shows, asks and reads from brochures (retired ones are only accepted when saved earlier). */
export const activeFields = (f: ProductForm) => f.fields.filter((x) => !x.retired);

/** What the + Product screens need to draw the category's form. */
export const formView = (f: ProductForm) => ({
  code: f.code, label: f.label, entryAges: f.entryAges, variantCoverTypes: f.variantCoverTypes, sumInsuredOptional: !!f.sumInsuredOptional, policyTermsOptional: !!f.policyTermsOptional, labels: f.labels, sections: f.sections,
  fields: activeFields(f).map((x) => ({ key: x.key, label: x.label, type: x.type, section: x.section, required: !!x.required, options: x.options ? [...x.options] : null, min: x.min ?? null, max: x.max ?? null, help: x.help ?? null })),
});
export const formList = () => PRODUCT_FORMS.map((c) => ({ code: c, label: FORMS[c].label, fieldCount: activeFields(FORMS[c]).length }));

type Problem = { field: string; messageId: MessageId; params?: Record<string, string | number> };
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * Format checks on `data.details` for this form. Unknown keys and wrong values are field problems; empty values are
 * dropped from the clean copy. Completeness (required fields) is `missingDetails`, checked on publish only.
 */
export function checkDetails(form: ProductForm, details: Record<string, unknown> | null | undefined): { problems: Problem[]; clean: Record<string, unknown> } {
  const problems: Problem[] = [];
  const clean: Record<string, unknown> = {};
  const byKey = new Map(form.fields.map((f) => [f.key, f]));
  for (const [key, raw] of Object.entries(details ?? {})) {
    const f = byKey.get(key);
    const at = `details.${key}`;
    if (!f) { problems.push({ field: at, messageId: 'VAL-22' }); continue; }
    if (isEmpty(raw)) continue;
    const whole = (lo: number, hi: number) => {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < lo || raw > hi) { problems.push({ field: at, messageId: 'VAL-12', params: { min: lo, max: hi } }); return; }
      clean[key] = raw;
    };
    switch (f.type) {
      case 'NUMBER': whole(f.min ?? 0, f.max ?? 1_000_000); break;
      case 'AMOUNT': whole(f.min ?? 0, f.max ?? 1_000_000_000_000); break;
      case 'YEARS': whole(f.min ?? 0, f.max ?? 120); break;
      case 'DAYS': whole(f.min ?? 0, f.max ?? 3650); break;
      case 'PERCENT':
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100 || Math.round(raw * 100) !== raw * 100) problems.push({ field: at, messageId: 'VAL-11' });
        else clean[key] = raw;
        break;
      case 'YES_NO':
        if (typeof raw !== 'boolean') problems.push({ field: at, messageId: 'VAL-22' }); else clean[key] = raw;
        break;
      case 'TEXT': {
        const s = typeof raw === 'string' ? raw.trim() : null;
        if (s === null || s.length > 500) problems.push({ field: at, messageId: 'VAL-22' }); else if (s) clean[key] = s;
        break;
      }
      case 'CHOICE':
        if (typeof raw !== 'string' || !f.options?.includes(raw)) problems.push({ field: at, messageId: 'VAL-22' }); else clean[key] = raw;
        break;
      case 'CHOICES': {
        // A single choice saved before the field took several (Home valuationBasis, Q167) is a list of one
        const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
        if (!list || list.some((x) => typeof x !== 'string' || !f.options?.includes(x))) problems.push({ field: at, messageId: 'VAL-22' });
        else clean[key] = f.options!.filter((o) => list.includes(o)); // de-duplicated, in the form's order
        break;
      }
      case 'NUMBER_LIST': {
        const lo = f.min ?? 0; const hi = f.max ?? 1_000_000;
        const list = Array.isArray(raw) ? raw : null;
        if (!list || list.some((x) => typeof x !== 'number' || !Number.isInteger(x) || x < lo || x > hi)) problems.push({ field: at, messageId: 'VAL-12', params: { min: lo, max: hi } });
        else clean[key] = [...new Set(list as number[])].sort((a, b) => a - b);
        break;
      }
    }
  }
  // Pairs that must be in order (smallest ≤ largest)
  if (typeof clean.engineCcMin === 'number' && typeof clean.engineCcMax === 'number' && clean.engineCcMin > clean.engineCcMax) problems.push({ field: 'details.engineCcMax', messageId: 'CAT-16' });
  return { problems, clean };
}

/** Required category details that have no value (CAT-13 list entries, in the form's order). */
export const missingDetails = (form: ProductForm, details: Record<string, unknown> | null | undefined) =>
  activeFields(form).filter((f) => f.required && isEmpty((details ?? {})[f.key])).map((f) => f.label.charAt(0).toLowerCase() + f.label.slice(1));