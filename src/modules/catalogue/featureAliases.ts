/**
 * Q172: feature keys of templates made before the defaults → the default key that means the same benefit, per form.
 * The staging Health template was imported with keys made from its names (in_patient_hospitalisation…), and its
 * products' values are saved under those keys, so the template upgrade keeps them instead of adding the defaults
 * beside them; the brochure checks read their ranges through them too.
 */
import type { ProductFormCode } from './productForms.js';

export const FEATURE_ALIASES: Partial<Record<ProductFormCode, Record<string, string>>> = {
  HEALTH: {
    in_patient_hospitalisation: 'inpatient', pre_hospitalisation_cover: 'pre_hosp', post_hospitalisation_cover: 'post_hosp',
    day_care_procedures: 'day_care', ayush_treatment: 'ayush', domiciliary_treatment: 'domiciliary', maternity_cover: 'maternity',
    road_ambulance: 'ambulance', initial_waiting_period: 'initial_wait', pre_existing_disease_waiting_period: 'ped_wait',
    specific_disease_waiting_period: 'specific_illness_wait', maternity_waiting_period: 'maternity_wait', room_rent_limit: 'room_rent',
    co_pay: 'co_payment', restore_recharge_benefit: 'restoration', no_claim_bonus: 'ncb', free_health_check_up: 'health_checkup',
    key_exclusions: 'exclusions',
  },
};

/** "Pre-existing Disease Waiting Period" and "pre existing disease waiting period" are the same name. */
export const sameFeatureName = (a: string, b: string) => {
  const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return n(a) !== '' && n(a) === n(b);
};