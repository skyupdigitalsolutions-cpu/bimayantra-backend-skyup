/**
 * Starting feature templates for the starting insurance types (CFG-115), so each category has its features from day one
 * and + Product lists them as soon as the category is chosen.
 *
 * The starting types are created on first use with NO template (types.service ensureStartingTypes), and a type without
 * an ACTIVE template cannot take products (+ Product refuses it with VAL-22; + My product does not list it). This fills
 * that gap: for every SkyUp starting type that has no template version at all, version 1 is created ACTIVE with the
 * features and rating factors below. A type that already has any version (draft, live or retired) is never touched, so
 * running it again is safe and nothing an admin built is overwritten. Admins edit these like any template (P-21).
 *
 * PROVISIONAL (OPEN-QUESTIONS Q143): feature lists, rating factors and bands are a first draft for SkyUp to review.
 */
import { newId } from '../../lib/ids.js';
import { isDuplicateKey, withTx } from '../../lib/mongo.js';
import { audit } from '../audit/audit.service.js';
import { InsuranceType, TemplateVersion, type FACTOR_SOURCES, type FEATURE_GROUPS, type DATA_TYPES, type TemplateDoc } from './types.model.js';
import { formOfType, type ProductFormCode } from './productForms.js';
import { ensureStartingTypes } from './types.service.js';
import { FEATURE_ALIASES, sameFeatureName } from './featureAliases.js';

type Group = (typeof FEATURE_GROUPS)[number];
type DataType = (typeof DATA_TYPES)[number];
type Source = (typeof FACTOR_SOURCES)[number];
interface F { key: string; name: string; group: Group; dataType: DataType; requiredToPublish?: boolean; help?: string }
interface Fa { key: string; name: string; kind: 'BAND' | 'VALUE'; source: Source; bands?: Array<{ from: number; to: number }>; values?: string[] }
interface Q { key: string; label: string; dataType: DataType; required: boolean }
export interface DefaultTemplate { features: F[]; factors: Fa[]; questions: Q[] }

const yes = (key: string, name: string, group: Group, requiredToPublish = false): F => ({ key, name, group, dataType: 'Yes/No', requiredToPublish });

// Motor v2 (Dec 2026, OPEN-QUESTIONS Q173): features from the SBI General, HDFC ERGO, ICICI Lombard and National
// Insurance private car brochures. Most covers are add-ons at one insurer and built-in at another: the feature's
// cover status (Q163) says which. Add-ons with limits ("Up to ₹65,000, once a year") are Text. Two-wheelers leave out
// the car-only covers (CNG kit, key replacement, tyre and rim, EMI, belongings, wrong fuel).
const MOTOR = (cc: string[], vehicle: 'car' | 'two-wheeler'): DefaultTemplate => ({
  features: [
    // Base cover
    yes('own_damage', 'Own damage cover', 'Coverage', true),
    yes('third_party', 'Third-party liability', 'Coverage', true),
    { key: 'tp_property_limit', name: 'Third-party property damage limit', group: 'Limits and sub-limits', dataType: 'Amount in ₹' },
    { key: 'zero_dep', name: 'Zero depreciation', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to 5 years old; 2 claims a year' },
    { key: 'ncb_protect', name: 'NCB protection', group: 'Benefits', dataType: 'Text', help: 'e.g. 1 claim a year' },
    { key: 'roadside', name: 'Roadside assistance', group: 'Benefits', dataType: 'Text', help: 'e.g. Within 50 km: towing, flat tyre, battery, keys, fuel' },
    yes('consumables', 'Consumables cover', 'Benefits'),
    yes('engine_protect', 'Engine protection', 'Benefits'),
    yes('return_invoice', 'Return to invoice', 'Benefits'),
    { key: 'pa_owner', name: 'PA cover for owner-driver', group: 'Coverage', dataType: 'Amount in ₹' },
    { key: 'pa_passengers', name: vehicle === 'car' ? 'PA cover for passengers' : 'PA cover for pillion rider', group: 'Coverage', dataType: 'Text', help: 'e.g. Up to ₹2 lakh per person' },
    { key: 'compulsory_deductible', name: 'Compulsory deductible', group: 'Limits and sub-limits', dataType: 'Amount in ₹' },
    { key: 'cashless_garages', name: 'Cashless garages', group: 'Other', dataType: 'Number' },
    { key: 'claim_settlement', name: 'Claim settlement ratio', group: 'Other', dataType: 'Percentage' },
    { key: 'exclusions', name: 'Main exclusions', group: 'Exclusions', dataType: 'Text', help: 'e.g. Drunk driving, no valid licence, wear and tear' },
    // New in v2: covers of the package policy
    { key: 'towing', name: 'Towing charges', group: 'Limits and sub-limits', dataType: 'Text', help: vehicle === 'car' ? 'e.g. Up to ₹1,500 per accident' : 'e.g. Up to ₹300 per accident' },
    yes('electrical_accessories', 'Electrical accessories', 'Coverage'),
    yes('non_electrical_accessories', 'Non-electrical accessories', 'Coverage'),
    ...(vehicle === 'car' ? [yes('cng_kit', 'CNG / LPG kit', 'Coverage')] : []),
    { key: 'pa_paid_driver', name: 'PA cover for paid driver', group: 'Coverage', dataType: 'Text', help: 'e.g. Up to ₹2 lakh' },
    yes('ll_paid_driver', 'Legal liability to paid driver', 'Coverage'),
    yes('ll_employees', 'Legal liability to employees', 'Coverage'),
    // New in v2: add-ons
    ...(vehicle === 'car' ? [
      { key: 'key_replacement', name: 'Key replacement', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to ₹65,000, once a year' } as F,
      { key: 'tyre_rim', name: 'Tyre and rim protection', group: 'Benefits', dataType: 'Text', help: 'e.g. Repair or replacement, deductible ₹500' } as F,
      { key: 'emi_protect', name: 'EMI protection', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to 2 EMIs if the repair takes over 21 days' } as F,
    ] : []),
    { key: 'daily_allowance', name: 'Daily allowance while in the garage', group: 'Benefits', dataType: 'Text', help: 'e.g. ₹500 a day up to 10 days, after 3 days in the garage' },
    ...(vehicle === 'car' ? [{ key: 'personal_belongings', name: 'Loss of personal belongings', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to ₹50,000 from a locked car' } as F] : []),
    { key: 'hospital_cash', name: 'Hospital daily cash', group: 'Benefits', dataType: 'Text', help: 'e.g. ₹1,000 a day up to 30 days, after 24 hours in hospital' },
    yes('loss_of_documents', 'Loss of licence and vehicle documents', 'Benefits'),
    yes('pick_drop', 'Pick-up and drop for repairs', 'Benefits'),
    ...(vehicle === 'car' ? [yes('wrong_fuel', 'Wrong fuel cover', 'Benefits')] : []),
  ],
  factors: [
    { key: 'engine_cc', name: 'Engine capacity', kind: 'VALUE', source: 'Asked in the quotation', values: cc },
    { key: 'vehicle_age', name: 'Vehicle age', kind: 'VALUE', source: 'Asked in the quotation', values: ['Up to 1 year', '1 to 3 years', '3 to 5 years', 'Above 5 years'] },
  ],
  questions: [
    { key: 'engine_cc', label: 'Engine capacity', dataType: 'Text', required: true },
    { key: 'vehicle_age', label: 'Vehicle age', dataType: 'Text', required: true },
  ],
});

export const DEFAULT_TEMPLATES: Partial<Record<ProductFormCode, DefaultTemplate>> = {
  // Health v2 (Nov 2026, OPEN-QUESTIONS Q162): features from the ICICI Health Elite Plus, Care Classic and Corona Kavach
  // brochures. Limits that are formulas ("1% of SI, max ₹10,000") are Text, so the brochure's own words fit.
  // Keys kept from v1 never change meaning; upgradeCategoryTemplates() adds the new ones to a live v1.
  HEALTH: {
    features: [
      // Coverage
      { key: 'inpatient', name: 'In-patient hospitalisation', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. Up to sum insured' },
      yes('day_care', 'Day-care procedures', 'Coverage'),
      { key: 'pre_hosp', name: 'Pre-hospitalisation', group: 'Coverage', dataType: 'Days', requiredToPublish: true },
      { key: 'post_hosp', name: 'Post-hospitalisation', group: 'Coverage', dataType: 'Days', requiredToPublish: true },
      yes('ayush', 'AYUSH treatment', 'Coverage'),
      yes('domiciliary', 'Domiciliary hospitalisation', 'Coverage'),
      { key: 'home_care', name: 'Home care treatment', group: 'Coverage', dataType: 'Text', help: 'e.g. 5% of SI, max ₹25,000' },
      { key: 'modern_treatments', name: 'Modern treatments', group: 'Coverage', dataType: 'Text', help: 'e.g. Up to SI, or sub-limits per treatment' },
      { key: 'ambulance', name: 'Road ambulance', group: 'Coverage', dataType: 'Text', help: 'e.g. ₹2,000 per hospitalisation' },
      { key: 'air_ambulance', name: 'Air ambulance', group: 'Coverage', dataType: 'Text' },
      { key: 'organ_donor', name: 'Organ donor expenses', group: 'Coverage', dataType: 'Text', help: 'e.g. Up to SI, or 10% of SI' },
      yes('maternity', 'Maternity cover', 'Coverage'),
      { key: 'assisted_reproduction', name: 'Assisted reproductive treatment', group: 'Coverage', dataType: 'Text' },
      { key: 'worldwide_cover', name: 'Worldwide cover', group: 'Coverage', dataType: 'Text', help: 'e.g. SI ₹25 lakh and above, 10% co-pay' },
      { key: 'opd_cover', name: 'OPD cover', group: 'Coverage', dataType: 'Text' },
      { key: 'hospital_daily_cash', name: 'Hospital daily cash', group: 'Coverage', dataType: 'Text', help: 'e.g. 0.5% of SI a day, max 15 days' },
      // Waiting periods
      { key: 'initial_wait', name: 'Initial waiting period', group: 'Waiting periods', dataType: 'Days', requiredToPublish: true },
      { key: 'ped_wait', name: 'Pre-existing disease waiting period', group: 'Waiting periods', dataType: 'Months', requiredToPublish: true },
      { key: 'specific_illness_wait', name: 'Specific illness waiting period', group: 'Waiting periods', dataType: 'Months' },
      { key: 'lifestyle_wait', name: 'Diabetes, hypertension and cardiac waiting period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'critical_illness_wait', name: 'Critical illness waiting period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'maternity_wait', name: 'Maternity waiting period', group: 'Waiting periods', dataType: 'Months' },
      // Limits and sub-limits
      { key: 'room_rent', name: 'Room rent limit', group: 'Limits and sub-limits', dataType: 'Text', requiredToPublish: true, help: 'e.g. Single private room, or ₹5,000 a day' },
      { key: 'icu_limit', name: 'ICU limit', group: 'Limits and sub-limits', dataType: 'Text' },
      { key: 'co_payment', name: 'Co-payment', group: 'Limits and sub-limits', dataType: 'Percentage' },
      { key: 'cataract_limit', name: 'Cataract limit', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. 10% of SI, max ₹1 lakh per eye' },
      // Benefits
      { key: 'restoration', name: 'Restoration of sum insured', group: 'Benefits', dataType: 'Text', help: 'e.g. 100% of base SI, unlimited times' },
      { key: 'ncb', name: 'No-claim bonus', group: 'Benefits', dataType: 'Percentage', help: '% added per claim-free year' },
      { key: 'ncb_max', name: 'No-claim bonus maximum', group: 'Benefits', dataType: 'Percentage' },
      yes('ncb_reduces', 'No-claim bonus reduces after a claim', 'Benefits'),
      yes('health_checkup', 'Free health check-up', 'Benefits'),
      yes('consumables', 'Consumables cover', 'Benefits'),
      yes('second_opinion', 'Second opinion', 'Benefits'),
      { key: 'tele_consultation', name: 'Tele-consultation', group: 'Benefits', dataType: 'Text', help: 'e.g. Unlimited' },
      { key: 'compassionate_visit', name: 'Compassionate visit', group: 'Benefits', dataType: 'Text' },
      { key: 'nursing_at_home', name: 'Nursing at home', group: 'Benefits', dataType: 'Text' },
      yes('si_protector', 'Sum insured protector (inflation)', 'Benefits'),
      { key: 'wellness', name: 'Wellness programme', group: 'Benefits', dataType: 'Text' },
      // Exclusions
      { key: 'exclusions', name: 'Main exclusions', group: 'Exclusions', dataType: 'Text' },
    ],
    factors: [
      { key: 'eldest_age', name: 'Age of the eldest member', kind: 'BAND', source: 'Age of the eldest insured person', bands: [{ from: 0, to: 35 }, { from: 36, to: 45 }, { from: 46, to: 55 }, { from: 56, to: 65 }, { from: 66, to: 99 }] },
      { key: 'sum_insured', name: 'Sum insured', kind: 'VALUE', source: 'Sum insured', values: ['300000', '500000', '1000000', '2500000', '5000000'] },
    ],
    questions: [],
  },
  // Term Life v2 (Dec 2026, OPEN-QUESTIONS Q170): its own list (Life Savings has its own since Q174), from the LIC Yuva
  // Term, PNB MetLife Mera Term Plan Plus, SBI Life Smart Shield Plus and HDFC Life Click 2 Protect Life brochures.
  // v1 keys keep their group; death benefit, accidental death and waiver of premium become Text (formulas, options).
  TERM_LIFE: {
    features: [
      // Coverage
      { key: 'death_benefit', name: 'Death benefit', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. Highest of 10 × yearly premium, 105% of premiums paid, or the sum assured' },
      { key: 'payout_instalments', name: 'Death benefit in instalments', group: 'Coverage', dataType: 'Text', help: 'e.g. Over 5, 10 or 15 years; at least ₹5,000 a month' },
      { key: 'increasing_cover', name: 'Increasing cover', group: 'Coverage', dataType: 'Text', help: 'e.g. +5% of the sum assured a year, up to 200%' },
      { key: 'life_stage_increase', name: 'Cover increase at life stages', group: 'Coverage', dataType: 'Text', help: 'e.g. Marriage +50%, child +25%, home loan +50%, no medicals' },
      { key: 'critical_illness_cover', name: 'Critical illness cover (built in)', group: 'Coverage', dataType: 'Text', help: 'e.g. 50 illnesses; paid early from the sum assured' },
      { key: 'disability_cover', name: 'Disability cover', group: 'Coverage', dataType: 'Text', help: 'e.g. Rider: 1% of the sum assured a month for 10 years' },
      { key: 'spouse_cover', name: 'Spouse cover', group: 'Coverage', dataType: 'Text', help: 'e.g. ₹25 lakh or 50% of the sum assured; age gap up to 10 years' },
      { key: 'child_education', name: 'Child education benefit', group: 'Coverage', dataType: 'Text' },
      { key: 'income_payout', name: 'Income from age 60', group: 'Coverage', dataType: 'Text', help: 'e.g. 0.1% of the sum assured a month' },
      // Benefits
      yes('terminal_illness', 'Terminal illness benefit', 'Benefits'),
      { key: 'accidental_death_rider', name: 'Accidental death benefit', group: 'Benefits', dataType: 'Text', help: 'e.g. Option: +100% of the sum assured' },
      yes('critical_illness_rider', 'Critical illness rider', 'Benefits'),
      { key: 'waiver_of_premium', name: 'Waiver of premium', group: 'Benefits', dataType: 'Text', help: 'e.g. On critical illness or accidental total disability' },
      { key: 'riders_available', name: 'Riders available', group: 'Benefits', dataType: 'Text' },
      // Waiting periods and policy terms
      { key: 'grace_period', name: 'Grace period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'free_look', name: 'Free-look period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'ci_waiting', name: 'Critical illness waiting period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'revival_period', name: 'Revival period', group: 'Other', dataType: 'Years' },
      { key: 'surrender_value', name: 'Surrender value', group: 'Other', dataType: 'Text', help: 'e.g. Unexpired risk premium on single and limited pay only' },
      yes('loan_facility', 'Loan against policy', 'Other'),
      { key: 'claim_settlement', name: 'Claim settlement ratio', group: 'Other', dataType: 'Percentage' },
      yes('tax_benefit', 'Tax benefit (80C / 10(10D))', 'Other'),
      // Exclusions
      { key: 'suicide_exclusion', name: 'Suicide exclusion period', group: 'Exclusions', dataType: 'Months' },
      { key: 'exclusions', name: 'Main exclusions', group: 'Exclusions', dataType: 'Text', requiredToPublish: true },
    ],
    factors: [
      { key: 'proposer_age', name: 'Age of the proposer', kind: 'BAND', source: 'Age of the proposer', bands: [{ from: 18, to: 30 }, { from: 31, to: 40 }, { from: 41, to: 50 }, { from: 51, to: 65 }] },
      { key: 'sum_assured', name: 'Sum assured', kind: 'VALUE', source: 'Sum insured', values: ['5000000', '10000000', '20000000'] },
      { key: 'tobacco', name: 'Tobacco user', kind: 'VALUE', source: 'Asked in the quotation', values: ['Yes', 'No'] },
    ],
    questions: [{ key: 'tobacco', label: 'Does the person use tobacco?', dataType: 'Text', required: true }],
  },
  // Life Savings v2 (Dec 2026, OPEN-QUESTIONS Q174): its own list, from the Kotak SmartLife, IndusInd Nippon Life Smart
  // Savings and IndiaFirst Life Smart Retirement brochures (traditional, ULIP and ULIP pension). Formulas and options
  // (death benefit, loans) are Text; v1 keys are kept and the upgrade retypes them on a live v1.
  LIFE_SAVINGS: {
    features: [
      { key: 'death_benefit', name: 'Death benefit', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. Higher of 11× annual premium, sum assured, 105% of premiums paid' },
      yes('terminal_illness', 'Terminal illness benefit', 'Benefits'),
      { key: 'accidental_death_rider', name: 'Accidental death rider', group: 'Benefits', dataType: 'Text', help: 'e.g. Extra lump sum, up to the base sum assured' },
      yes('critical_illness_rider', 'Critical illness rider', 'Benefits'),
      { key: 'waiver_of_premium', name: 'Waiver of premium', group: 'Benefits', dataType: 'Text', help: 'e.g. Built-in on death under Retire Secure; rider on disability' },
      { key: 'grace_period', name: 'Grace period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'free_look', name: 'Free-look period', group: 'Waiting periods', dataType: 'Days' },
      { key: 'suicide_exclusion', name: 'Suicide exclusion period', group: 'Exclusions', dataType: 'Months' },
      { key: 'claim_settlement', name: 'Claim settlement ratio', group: 'Other', dataType: 'Percentage' },
      yes('tax_benefit', 'Tax benefit (80C / 10(10D))', 'Other'),
      { key: 'guaranteed_additions', name: 'Guaranteed additions', group: 'Benefits', dataType: 'Text' },
      { key: 'loan_facility', name: 'Loan against policy', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to 50% of surrender value; 9.4% interest' },
      { key: 'surrender_after', name: 'Surrender allowed after', group: 'Waiting periods', dataType: 'Years' },
      // New in v2
      { key: 'cash_bonus', name: 'Cash bonus / income payout', group: 'Benefits', dataType: 'Text', help: 'e.g. Yearly or monthly from the end of year 1 (not guaranteed)' },
      { key: 'paid_up_additions', name: 'Paid-up additions', group: 'Benefits', dataType: 'Text', help: 'e.g. Bonus buys extra cover; cash it up to 6 times a year' },
      yes('terminal_bonus', 'Terminal bonus', 'Benefits'),
      { key: 'loyalty_additions', name: 'Loyalty additions', group: 'Benefits', dataType: 'Text', help: 'e.g. Every 5 years from year 10, % of the yearly premium' },
      { key: 'wealth_boosters', name: 'Wealth boosters', group: 'Benefits', dataType: 'Text', help: 'e.g. % of the average fund value, from year 6' },
      yes('return_of_mortality', 'Return of mortality charges', 'Benefits'),
      { key: 'partial_withdrawal', name: 'Partial withdrawals', group: 'Benefits', dataType: 'Text', help: 'e.g. From year 6; 2 free a year' },
      yes('reduced_paid_up', 'Reduced paid-up on stopping premiums', 'Other'),
      { key: 'revival_period', name: 'Revival period', group: 'Waiting periods', dataType: 'Years' },
      { key: 'surrender_value', name: 'Surrender value', group: 'Other', dataType: 'Text', help: 'e.g. 30% of premiums in year 2, rising to 90%' },
    ],
    factors: [
      { key: 'proposer_age', name: 'Age of the proposer', kind: 'BAND', source: 'Age of the proposer', bands: [{ from: 0, to: 30 }, { from: 31, to: 45 }, { from: 46, to: 65 }] },
      { key: 'policy_term', name: 'Policy term', kind: 'VALUE', source: 'Policy term', values: ['10', '15', '20', '25'] },
    ],
    questions: [],
  },
  MOTOR_CAR: MOTOR(['Up to 1000 cc', '1001 to 1500 cc', 'Above 1500 cc'], 'car'),
  MOTOR_TWO_WHEELER: MOTOR(['Up to 75 cc', '76 to 150 cc', '151 to 350 cc', 'Above 350 cc'], 'two-wheeler'),
  // Travel v2 (Nov 2026, OPEN-QUESTIONS Q168): features from the Niva Bupa TravelAssure, HDFC ERGO Travel, ICICI
  // Lombard TripSecure+ and Tata AIG International Plus brochures, and the student items from Care Student Explore.
  // Amounts are in USD and nearly every benefit has its own deductible or waiting hours, so they are Text
  // ("USD 1,000, deductible USD 100"; "after 6 hours: USD 100").
  TRAVEL: {
    features: [
      // Medical and accident
      { key: 'medical_emergency', name: 'Emergency medical expenses', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. USD 100,000, deductible USD 100' },
      { key: 'outpatient', name: 'Out-patient treatment', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 5,000, deductible USD 100' },
      { key: 'evacuation', name: 'Medical evacuation', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. Up to the medical sum insured' },
      { key: 'repatriation', name: 'Repatriation of remains', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. 25% of the medical sum insured' },
      { key: 'dental', name: 'Emergency dental treatment', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 500, deductible USD 50' },
      { key: 'ped_covered', name: 'Pre-existing diseases in emergencies', group: 'Coverage', dataType: 'Text', help: 'e.g. Life-threatening conditions, up to USD 10,000' },
      { key: 'hospital_cash', name: 'Hospital daily cash', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 75 a day, up to 10 days' },
      { key: 'road_ambulance', name: 'Road ambulance', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 1,000' },
      { key: 'compassionate_visit', name: 'Compassionate visit', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 2,500 for a family member to visit' },
      { key: 'personal_accident', name: 'Personal accident (overseas)', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. Death and disablement USD 25,000' },
      { key: 'common_carrier', name: 'Accidental death in a common carrier', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 5,000' },
      { key: 'adventure_sports', name: 'Adventure sports', group: 'Coverage', dataType: 'Text', help: 'e.g. Add-on, up to USD 500,000' },
      // Baggage and documents
      { key: 'baggage_loss', name: 'Checked baggage loss', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. USD 1,000; 50% per bag, 10% per item' },
      { key: 'baggage_delay', name: 'Baggage delay', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. After 6 hours: USD 100' },
      { key: 'passport_loss', name: 'Loss of passport / driving licence', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. USD 250, deductible USD 25' },
      { key: 'electronics_loss', name: 'Laptop, phone and electronics', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 500' },
      { key: 'card_fraud', name: 'Card fraud', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 250 per occurrence, USD 500 in all' },
      // Trip
      { key: 'trip_cancellation', name: 'Trip cancellation', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 500, deductible USD 50' },
      { key: 'trip_curtailment', name: 'Trip interruption / curtailment', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 1,000' },
      { key: 'flight_delay', name: 'Flight delay', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. After 4 hours: USD 50' },
      { key: 'flight_cancellation', name: 'Flight cancellation', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 150' },
      { key: 'missed_connection', name: 'Missed connection', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 500' },
      { key: 'hijack', name: 'Hijack allowance', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. USD 75 per 12 hours, up to 10 days' },
      { key: 'stay_extension', name: 'Hotel / stay extension', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 250 a day, up to 10 days' },
      { key: 'bounced_booking', name: 'Bounced booking', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 750' },
      { key: 'visa_rejection', name: 'Visa rejection', group: 'Coverage', dataType: 'Text' },
      { key: 'emergency_cash', name: 'Emergency cash', group: 'Coverage', dataType: 'Text', help: 'e.g. USD 1,000' },
      // Other
      { key: 'personal_liability', name: 'Personal liability', group: 'Coverage', dataType: 'Text', requiredToPublish: true, help: 'e.g. USD 100,000, deductible USD 200' },
      { key: 'home_burglary', name: 'Home burglary while away', group: 'Coverage', dataType: 'Text', help: 'e.g. ₹1,00,000, deductible ₹5,000' },
      { key: 'cruise', name: 'Cruise cover', group: 'Coverage', dataType: 'Text' },
      { key: 'auto_extension', name: 'Automatic policy extension', group: 'Benefits', dataType: 'Text', help: 'e.g. 7 or 15 days if the return is delayed' },
      { key: 'deductible', name: 'Deductible', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. USD 100 per claim, or per benefit' },
      { key: 'medical_sublimits', name: 'Medical sub-limits (room, ICU, surgery)', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. Room USD 1,500 a day up to 30 days; ICU USD 3,000 a day up to 7 days' },
      // Student plans
      yes('university_requirements', 'Meets university requirements', 'Other'),
      { key: 'coinsurance', name: 'Coinsurance (in / out of network)', group: 'Other', dataType: 'Text', help: 'e.g. 90% in network, 60% out of network' },
      { key: 'out_of_pocket_max', name: 'Out-of-pocket maximum', group: 'Other', dataType: 'Text', help: 'e.g. USD 6,350 a year in network' },
      { key: 'sponsor_protection', name: 'Sponsor protection', group: 'Other', dataType: 'Text', help: 'e.g. USD 15,000' },
      { key: 'study_interruption', name: 'Study interruption', group: 'Other', dataType: 'Text', help: 'e.g. USD 10,000' },
      { key: 'bail_bond', name: 'Bail bond', group: 'Other', dataType: 'Text', help: 'e.g. USD 5,000' },
      { key: 'university_insolvency', name: 'University insolvency', group: 'Other', dataType: 'Text', help: 'e.g. USD 7,500' },
      // Exclusions
      { key: 'exclusions', name: 'Main exclusions', group: 'Exclusions', dataType: 'Text', requiredToPublish: true },
    ],
    factors: [
      { key: 'eldest_age', name: 'Age of the eldest traveller', kind: 'BAND', source: 'Age of the eldest insured person', bands: [{ from: 0, to: 40 }, { from: 41, to: 60 }, { from: 61, to: 70 }, { from: 71, to: 99 }] },
      { key: 'trip_days', name: 'Trip length', kind: 'VALUE', source: 'Asked in the quotation', values: ['Up to 7 days', '8 to 15 days', '16 to 30 days', '31 to 60 days', '61 to 180 days'] },
    ],
    questions: [{ key: 'trip_days', label: 'Trip length', dataType: 'Text', required: true }],
  },
  // Personal Accident v2 (Dec 2026, OPEN-QUESTIONS Q175): features from the SBI General, Niva Bupa, National Insurance
  // and HDFC ERGO personal accident brochures (each new one is in at least two). Benefits are "x% of sum insured,
  // max ₹y", so they are Text; PPD, TTD and children's education become Text too, and the upgrade retypes them on a v1.
  PERSONAL_ACCIDENT: {
    features: [
      { key: 'accidental_death', name: 'Accidental death', group: 'Coverage', dataType: 'Percentage', requiredToPublish: true, help: '% of sum insured' },
      { key: 'ptd', name: 'Permanent total disability', group: 'Coverage', dataType: 'Percentage' },
      { key: 'ppd', name: 'Permanent partial disability', group: 'Coverage', dataType: 'Text', help: 'e.g. % of sum insured as per the table' },
      { key: 'ttd', name: 'Temporary total disability', group: 'Coverage', dataType: 'Text', help: 'e.g. 1% of sum insured a week, max ₹20,000, up to 100 weeks' },
      { key: 'medical_expenses', name: 'Accident medical expenses', group: 'Limits and sub-limits', dataType: 'Text' },
      { key: 'child_education', name: "Children's education benefit", group: 'Benefits', dataType: 'Text', help: 'e.g. 10% of sum insured, max ₹5 lakh' },
      { key: 'cumulative_bonus', name: 'Cumulative bonus', group: 'Benefits', dataType: 'Percentage' },
      { key: 'exclusions', name: 'Main exclusions', group: 'Exclusions', dataType: 'Text' },
      // New in v2
      { key: 'adventure_sports', name: 'Adventure sports', group: 'Coverage', dataType: 'Text', help: 'e.g. Death and PTD, non-professional only' },
      { key: 'hospital_cash', name: 'Hospital daily cash', group: 'Benefits', dataType: 'Text', help: 'e.g. 0.25% of sum insured a day, max ₹5,000, 30 days' },
      { key: 'accidental_opd', name: 'Accidental OPD', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to 1% of sum insured, max ₹25,000' },
      { key: 'road_ambulance', name: 'Road ambulance', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. Up to ₹25,000' },
      { key: 'air_ambulance', name: 'Air ambulance', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. 20% of sum insured, max ₹5 lakh' },
      { key: 'mortal_remains', name: 'Transport of mortal remains', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. 1% of sum insured, max ₹1 lakh' },
      { key: 'funeral_expenses', name: 'Funeral / cremation expenses', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. 1% of sum insured, max ₹1 lakh' },
      { key: 'loan_protector', name: 'Loan protector', group: 'Benefits', dataType: 'Text', help: 'e.g. Outstanding loan, up to the sum insured' },
      { key: 'broken_bones', name: 'Broken bones', group: 'Benefits', dataType: 'Text', help: 'e.g. % of sum insured by fracture, max ₹10 lakh' },
      { key: 'burns', name: 'Burns', group: 'Benefits', dataType: 'Text', help: 'e.g. % of sum insured by degree, max ₹10 lakh' },
      { key: 'coma', name: 'Coma', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to the sum insured, max ₹50 lakh' },
      { key: 'home_vehicle_modification', name: 'Home / vehicle modification', group: 'Benefits', dataType: 'Text', help: 'e.g. 1% of sum insured, max ₹25,000' },
      { key: 'prosthetics', name: 'Prosthetics', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to ₹1 lakh' },
      { key: 'marriage_expenses', name: "Children's marriage", group: 'Benefits', dataType: 'Text', help: 'e.g. 20% of sum insured, max ₹10 lakh' },
      { key: 'elderly_care', name: 'Elderly care', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to ₹10 lakh for dependent parents' },
      { key: 'family_transport', name: 'Family transport / compassionate visit', group: 'Benefits', dataType: 'Text', help: 'e.g. 2% of sum insured, max ₹50,000' },
      { key: 'head_spinal_injury', name: 'Head and spinal injury', group: 'Benefits', dataType: 'Text', help: 'e.g. Scans within 3 months, up to ₹50,000' },
    ],
    factors: [
      { key: 'sum_insured', name: 'Sum insured', kind: 'VALUE', source: 'Sum insured', values: ['500000', '1000000', '2500000', '5000000'] },
      { key: 'occupation_class', name: 'Occupation class', kind: 'VALUE', source: 'Asked in the quotation', values: ['Class I', 'Class II', 'Class III'] },
    ],
    questions: [{ key: 'occupation_class', label: 'Occupation class', dataType: 'Text', required: true }],
  },
  // Home v2 (Nov 2026, OPEN-QUESTIONS Q167): features from the SBI General, ICICI Lombard, HDFC ERGO and Bajaj
  // General home brochures. Most covers are add-ons in one brochure and built-in in another: the feature's cover
  // status (Q163) says which. Limits that are formulas ("0.5% of SI, max ₹50,000 a month") are Text.
  HOME: {
    features: [
      // Coverage
      yes('fire', 'Fire and allied perils', 'Coverage', true),
      yes('earthquake', 'Earthquake', 'Coverage'),
      yes('flood', 'Flood and storm', 'Coverage'),
      { key: 'burglary', name: 'Burglary and theft', group: 'Coverage', dataType: 'Yes/No', requiredToPublish: true },
      yes('terrorism', 'Terrorism', 'Coverage'),
      { key: 'appliance_breakdown', name: 'Appliance breakdown', group: 'Coverage', dataType: 'Text', help: 'e.g. Repair of electrical and electronic appliances' },
      { key: 'portable_equipment', name: 'Portable equipment', group: 'Coverage', dataType: 'Text', help: 'e.g. All risk, anywhere in India' },
      { key: 'art_curios', name: 'Works of art, curios and paintings', group: 'Coverage', dataType: 'Text' },
      yes('plate_glass', 'Plate glass', 'Coverage'),
      { key: 'public_liability', name: 'Public liability', group: 'Coverage', dataType: 'Text' },
      { key: 'personal_accident', name: 'Personal accident', group: 'Coverage', dataType: 'Text', help: 'e.g. Self and family, ages 3 months to 65 years' },
      yes('baggage', 'Baggage', 'Coverage'),
      { key: 'cash_in_transit', name: 'Cash in transit / ATM robbery', group: 'Coverage', dataType: 'Text', help: 'e.g. Within 6 hours of withdrawal' },
      yes('key_replacement', 'Key and lock replacement', 'Coverage'),
      { key: 'domestic_staff', name: 'Domestic staff cover', group: 'Coverage', dataType: 'Text', help: 'e.g. Liability to staff, staff property, employee compensation' },
      { key: 'valuables_worldwide', name: 'Valuables covered worldwide', group: 'Coverage', dataType: 'Text' },
      // Limits and sub-limits
      { key: 'contents_limit', name: 'Contents limit', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. No list needed above ₹5 lakh' },
      { key: 'jewellery_limit', name: 'Jewellery and valuables limit', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. 25% or 40% of the sum insured' },
      { key: 'deductible', name: 'Deductible / excess', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. 5% of each claim, minimum ₹2,500' },
      { key: 'architect_fees', name: 'Architect and surveyor fees', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. Up to 3% of the claim' },
      { key: 'debris_removal', name: 'Debris removal', group: 'Limits and sub-limits', dataType: 'Text', help: 'e.g. Up to 1% of the claim' },
      // Benefits
      { key: 'alternate_accommodation', name: 'Alternate accommodation', group: 'Benefits', dataType: 'Text', help: 'e.g. 0.5% of SI, max ₹50,000 a month, up to 24 months' },
      yes('rent_loss', 'Loss of rent', 'Benefits'),
      yes('temporary_resettlement', 'Temporary resettlement', 'Benefits'),
      { key: 'emergency_purchases', name: 'Emergency purchases', group: 'Benefits', dataType: 'Text', help: 'e.g. Up to ₹20,000' },
      yes('si_reinstatement', 'Automatic reinstatement of sum insured', 'Benefits'),
      yes('average_waived', 'Average clause waived', 'Benefits'),
      // Exclusions
      { key: 'unoccupied_limit', name: 'Unoccupied home limit', group: 'Exclusions', dataType: 'Days', help: 'Days a home can stay empty and still be covered' },
      { key: 'exclusions', name: 'Main exclusions', group: 'Exclusions', dataType: 'Text', requiredToPublish: true },
    ],
    factors: [
      { key: 'sum_insured', name: 'Sum insured', kind: 'VALUE', source: 'Sum insured', values: ['1000000', '2500000', '5000000', '10000000'] },
      { key: 'cover_for', name: 'Cover for', kind: 'VALUE', source: 'Asked in the quotation', values: ['Building', 'Contents', 'Building and contents'] },
    ],
    questions: [{ key: 'cover_for', label: 'Cover for', dataType: 'Text', required: true }],
  },
};

/** The default template for a form, with display order filled in (none for GENERIC). */
export function defaultTemplateFor(code: ProductFormCode) {
  const t = DEFAULT_TEMPLATES[code];
  if (!t) return null;
  return {
    features: t.features.map((f, i) => ({ key: f.key, name: f.name, group: f.group, dataType: f.dataType, requiredToPublish: !!f.requiredToPublish, order: i + 1, help: f.help ?? null })),
    factors: t.factors.map((f) => ({ key: f.key, name: f.name, kind: f.kind, source: f.source, bands: f.kind === 'BAND' ? f.bands ?? [] : [], values: f.kind === 'VALUE' ? f.values ?? [] : [] })),
    questions: t.questions.map((q) => ({ ...q })),
  };
}

/**
 * Seed (dry run unless `apply`): for every SkyUp type with no template version, version 1 ACTIVE from its form's
 * default. Returns what was (or would be) created and what was skipped and why.
 */
export async function seedCategoryTemplates(opts: { apply: boolean; makerId?: string }) {
  await ensureStartingTypes();
  const report: { apply: boolean; created: Array<{ type: string; form: string; features: number }>; skipped: Array<{ type: string; reason: string }> } = { apply: opts.apply, created: [], skipped: [] };
  const types = await InsuranceType.find({ ownerAccountId: null }, { name: 1, productForm: 1 }).sort({ name: 1 }).lean<Array<{ _id: string; name: string; productForm?: string | null }>>();
  for (const t of types) {
    const form = formOfType(t);
    if (await TemplateVersion.exists({ typeId: t._id })) { report.skipped.push({ type: t.name, reason: 'already has a template' }); continue; }
    const tpl = defaultTemplateFor(form.code);
    if (!tpl) { report.skipped.push({ type: t.name, reason: `no default for form ${form.code}` }); continue; }
    if (opts.apply) {
      try {
        await TemplateVersion.create({
          _id: newId('tpl'), typeId: t._id, number: 1, status: 'ACTIVE', isOpen: null, ...tpl,
          makerId: opts.makerId ?? 'system:seed', approvedBy: opts.makerId ?? 'system:seed', approvedAt: new Date(),
        });
        if (!t.productForm) await InsuranceType.updateOne({ _id: t._id, productForm: null }, { $set: { productForm: form.code } });
      } catch (e) {
        if (isDuplicateKey(e)) { report.skipped.push({ type: t.name, reason: 'a template was created at the same time' }); continue; }
        throw e;
      }
    }
    report.created.push({ type: t.name, form: form.code, features: tpl.features.length });
  }
  return report;
}

/**
 * Features of a v1 default whose data type changed in the newer default (Health v2, Q162): a live template that still
 * has the v1 type gets the new one. A type an admin changed is left as it is. Values already saved on products are
 * never rewritten (a number or Yes/No still shows in a Text feature).
 */
const RETYPED: Partial<Record<ProductFormCode, Record<string, DataType>>> = {
  HEALTH: { ambulance: 'Amount in ₹', restoration: 'Yes/No' },
  HOME: { contents_limit: 'Amount in ₹', jewellery_limit: 'Amount in ₹', alternate_accommodation: 'Yes/No' }, // Q167
  TRAVEL: { // Q168: amounts are in USD with their own deductibles
    medical_emergency: 'Amount in ₹', evacuation: 'Yes/No', baggage_loss: 'Amount in ₹', baggage_delay: 'Amount in ₹', passport_loss: 'Amount in ₹',
    trip_cancellation: 'Yes/No', flight_delay: 'Yes/No', personal_liability: 'Amount in ₹', deductible: 'Amount in ₹', ped_covered: 'Yes/No',
  },
  TERM_LIFE: { death_benefit: 'Yes/No', accidental_death_rider: 'Yes/No', waiver_of_premium: 'Yes/No' }, // Q170: formulas and options
  MOTOR_CAR: { zero_dep: 'Yes/No', ncb_protect: 'Yes/No', roadside: 'Yes/No', pa_passengers: 'Yes/No' }, // Q173: add-on limits
  MOTOR_TWO_WHEELER: { zero_dep: 'Yes/No', ncb_protect: 'Yes/No', roadside: 'Yes/No', pa_passengers: 'Yes/No' },
  LIFE_SAVINGS: { death_benefit: 'Yes/No', accidental_death_rider: 'Yes/No', waiver_of_premium: 'Yes/No', loan_facility: 'Yes/No' }, // Q174
  PERSONAL_ACCIDENT: { ppd: 'Yes/No', ttd: 'Yes/No', child_education: 'Yes/No' }, // Q175: formulas
};

type TplFeature = { key: string; name: string; group: Group; dataType: DataType; requiredToPublish: boolean; help: string | null };

/**
 * Upgrade (dry run unless `apply`): for every SkyUp type of the given forms with a live template, a new template
 * version (ACTIVE; the earlier one RETIRED, as an approval does) that has every feature of the newer default.
 *  - Features already in the live template keep their key, name, group and required flag (admin edits are kept).
 *  - Features missing from it are added; RETYPED v1 features get the new data type.
 *  - Features an admin added that are not in the default stay, at the end.
 *  - Rating factors and quotation questions are copied unchanged.
 * Types with nothing to add, no live template, or an open draft are skipped (reported). Products keep the version they
 * were built on until their next edit (AC-P21-1); published versions are never changed.
 */
export async function upgradeCategoryTemplates(opts: { apply: boolean; forms?: ProductFormCode[]; makerId?: string }) {
  const forms = opts.forms ?? ['HEALTH', 'HOME', 'TRAVEL', 'TERM_LIFE', 'MOTOR_CAR', 'MOTOR_TWO_WHEELER', 'LIFE_SAVINGS', 'PERSONAL_ACCIDENT'];
  const report: { apply: boolean; upgraded: Array<{ type: string; form: string; from: number; to: number; added: string[]; retyped: string[]; matched: Array<{ default: string; keptAs: string }> }>; skipped: Array<{ type: string; reason: string }> } = { apply: opts.apply, upgraded: [], skipped: [] };
  const types = await InsuranceType.find({ ownerAccountId: null }, { name: 1, productForm: 1 }).sort({ name: 1 }).lean<Array<{ _id: string; name: string; productForm?: string | null }>>();
  for (const t of types) {
    const form = formOfType(t);
    if (!forms.includes(form.code)) continue;
    const def = defaultTemplateFor(form.code);
    if (!def) continue;
    const live = await TemplateVersion.findOne({ typeId: t._id, status: 'ACTIVE' }).lean<TemplateDoc>();
    if (!live) { report.skipped.push({ type: t.name, reason: 'no live template (run catalogue:seed-templates first)' }); continue; }
    if (await TemplateVersion.exists({ typeId: t._id, isOpen: true })) { report.skipped.push({ type: t.name, reason: 'a template draft is open: publish or discard it first' }); continue; }
    const have = new Map<string, TplFeature>(live.features.map((f) => [f.key, { key: f.key, name: f.name, group: f.group as Group, dataType: f.dataType as DataType, requiredToPublish: !!f.requiredToPublish, help: f.help ?? null }]));
    const retype = RETYPED[form.code] ?? {};
    const aliases = FEATURE_ALIASES[form.code] ?? {};
    const added: string[] = []; const retyped: string[] = []; const matched: Array<{ default: string; keptAs: string }> = [];
    const merged: TplFeature[] = [];
    const used = new Set<string>();
    for (const d of def.features) {
      const sameKey = have.get(d.key);
      if (sameKey && !used.has(d.key)) {
        used.add(d.key);
        const change = retype[d.key] !== undefined && sameKey.dataType === retype[d.key] && sameKey.dataType !== d.dataType;
        if (change) retyped.push(d.key);
        merged.push({ ...sameKey, ...(change ? { name: d.name, dataType: d.dataType as DataType, help: d.help } : {}) });
        continue;
      }
      // Q172: the same benefit under another key (an imported template): keep its key, name and flags, so products'
      // values still show; a limit kept as a number or Yes/No becomes Text when the default is Text (always shows)
      const other = [...have.values()].find((f) => !used.has(f.key) && !def.features.some((x) => x.key === f.key) && (aliases[f.key] === d.key || sameFeatureName(f.name, d.name)));
      if (other) {
        used.add(other.key);
        matched.push({ default: d.key, keptAs: other.key });
        const widen = d.dataType === 'Text' && other.dataType !== 'Text';
        if (widen) retyped.push(other.key);
        merged.push({ ...other, ...(widen ? { dataType: 'Text' as DataType } : {}), help: other.help ?? d.help });
        continue;
      }
      added.push(d.key);
      merged.push({ key: d.key, name: d.name, group: d.group as Group, dataType: d.dataType as DataType, requiredToPublish: d.requiredToPublish, help: d.help });
    }
    for (const f of [...live.features].sort((a, b) => a.order - b.order)) if (!used.has(f.key)) merged.push(have.get(f.key)!);
    if (!added.length && !retyped.length) { report.skipped.push({ type: t.name, reason: 'already up to date' }); continue; }
    const last = await TemplateVersion.findOne({ typeId: t._id }, { number: 1 }).sort({ number: -1 }).lean<{ number: number }>();
    const to = (last?.number ?? live.number) + 1;
    if (opts.apply) {
      const maker = opts.makerId ?? 'system:upgrade';
      try {
        await withTx(async (session) => {
          const s = session ?? undefined;
          await TemplateVersion.updateOne({ _id: live._id, status: 'ACTIVE' }, { $set: { status: 'RETIRED', isOpen: null } }, { session: s });
          const [made] = await TemplateVersion.create([{
            _id: newId('tpl'), typeId: t._id, number: to, status: 'ACTIVE', isOpen: null,
            features: merged.map((f, i) => ({ ...f, order: i + 1 })),
            factors: live.factors, questions: live.questions,
            makerId: maker, approvedBy: maker, approvedAt: new Date(),
          }], { session: s });
          await audit({ entity: 'templateVersion', entityId: made!._id, action: 'TEMPLATE_UPGRADED', after: { typeId: t._id, from: live.number, number: to, added, retyped }, actor: { userId: maker, role: null, accountId: null, label: 'Template upgrade' } }, { session });
        });
      } catch (e) {
        if (isDuplicateKey(e)) { report.skipped.push({ type: t.name, reason: 'the template changed at the same time: run again' }); continue; }
        throw e;
      }
    }
    report.upgraded.push({ type: t.name, form: form.code, from: live.number, to, added, retyped, matched });
  }
  return report;
}
type DraftFeature = { key: string; name: string; group: string; dataType: string; requiredToPublish?: boolean | null };
/** What an open draft changes against the live template: features added, removed, or with another name, group, type or flag. */
function draftChanges(draft: DraftFeature[], live: DraftFeature[]) {
  const was = new Map(live.map((f) => [f.key, f]));
  const now = new Map(draft.map((f) => [f.key, f]));
  const changed: string[] = [];
  for (const f of draft) {
    const l = was.get(f.key);
    if (l && (l.name !== f.name || l.group !== f.group || l.dataType !== f.dataType || !!l.requiredToPublish !== !!f.requiredToPublish)) changed.push(f.key);
  }
  return { added: draft.filter((f) => !was.has(f.key)).map((f) => f.key), removed: live.filter((f) => !now.has(f.key)).map((f) => f.key), changed };
}

/**
 * Q171: the open feature-template drafts of SkyUp types. The admin panel has no screen for them, and an open draft
 * stops the template upgrade for its type. For each: who started it, when, and what it changes against the live version.
 */
export async function openTemplateDrafts() {
  const types = await InsuranceType.find({ ownerAccountId: null }, { name: 1 }).sort({ name: 1 }).lean<Array<{ _id: string; name: string }>>();
  const out = [];
  for (const t of types) {
    const d = await TemplateVersion.findOne({ typeId: t._id, isOpen: true }).lean<TemplateDoc & { updatedAt?: Date }>();
    if (!d) continue;
    const live = await TemplateVersion.findOne({ typeId: t._id, status: 'ACTIVE' }, { number: 1, features: 1 }).lean<{ number: number; features?: DraftFeature[] }>();
    // drafts saved by older code can lack a list (no factors, no questions): read as empty
    const features = (d.features ?? []) as DraftFeature[];
    out.push({
      type: t.name, draft: { id: d._id, number: d.number, status: d.status, startedBy: d.makerId, startedAt: d.createdAt, lastSaved: d.updatedAt ?? null, rejectReason: d.rejectReason ?? null },
      live: live ? { number: live.number, features: (live.features ?? []).length } : null,
      features: features.length, factors: (d.factors ?? []).length, questions: (d.questions ?? []).length,
      changes: live ? draftChanges(features, live.features ?? []) : null,
    });
  }
  return out;
}

/**
 * Q171: discard the open feature-template draft of one SkyUp type (dry run unless `apply`). The draft is deleted; the
 * whole draft (features, factors, questions) is kept in the audit log (TEMPLATE_DRAFT_DISCARDED), so it can be
 * looked up later. The live version is not touched.
 */
export async function discardTemplateDraft(opts: { type: string; apply: boolean; actorId?: string }) {
  const t = await InsuranceType.findOne({ ownerAccountId: null, name: new RegExp(`^${opts.type.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }, { name: 1 }).lean<{ _id: string; name: string }>();
  if (!t) return { apply: opts.apply, discarded: null, reason: `No SkyUp type named "${opts.type}"` };
  const d = await TemplateVersion.findOne({ typeId: t._id, isOpen: true, status: { $in: ['DRAFT', 'PENDING_APPROVAL'] } }).lean<TemplateDoc>();
  if (!d) return { apply: opts.apply, discarded: null, reason: `${t.name} has no open template draft` };
  const summary = { type: t.name, id: d._id, number: d.number, status: d.status, startedBy: d.makerId, startedAt: d.createdAt };
  if (opts.apply) {
    const actor = opts.actorId ?? 'system:template-drafts';
    await withTx(async (session) => {
      const gone = await TemplateVersion.deleteOne({ _id: d._id, isOpen: true, status: { $in: ['DRAFT', 'PENDING_APPROVAL'] } }, { session: session ?? undefined });
      if (gone.deletedCount !== 1) throw new Error('The draft changed while it was being discarded: run again');
      await audit({ entity: 'templateVersion', entityId: d._id, action: 'TEMPLATE_DRAFT_DISCARDED', before: { typeId: t._id, number: d.number, status: d.status, makerId: d.makerId, createdAt: d.createdAt, features: d.features ?? [], factors: d.factors ?? [], questions: d.questions ?? [] }, actor: { userId: actor, role: null, accountId: null, label: 'Template drafts script' } }, { session });
    });
  }
  return { apply: opts.apply, discarded: summary, reason: null };
}