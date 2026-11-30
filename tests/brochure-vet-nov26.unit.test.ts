/**
 * Q165: values read from the Health Elite Plus brochure that were wrong on the product page (client report, Nov 2026),
 * and what the checks now do with each.
 */
import { describe, expect, it } from 'vitest';
import { sameBenefit, vetRows, vetSuggestions, vetValue, vetVariants } from '../src/modules/catalogue/brochureVet.js';
import { rupeesIn } from '../src/modules/catalogue/ocr.service.js';

const f = (key: string, name: string, dataType: string) => ({ key, name, dataType });

describe('feature values', () => {
  it('a list number is not a value: "3" from "3. Ambulance Assistance" is dropped', () => {
    expect(vetValue(f('ambulance', 'Road ambulance', 'Amount in ₹'), '3', '3. Ambulance Assistance: We will facilitate ground medical transportation')).toEqual({ value: null, check: null });
    // a real number on a numbered line stays
    expect(vetValue(f('pre_hosp', 'Pre-hospitalisation', 'Days'), '60', '2. Pre-hospitalisation: 60 days')).toEqual({ value: '60', check: null });
  });

  it('years read for a Months feature are converted: PED "2" (2 years) is 24 months', () => {
    expect(vetValue(f('ped_wait', 'Pre-existing disease waiting period', 'Months'), '2', 'covered immediately after 2 years of continuous coverage')).toEqual({ value: '24', check: null });
    expect(vetValue(f('specific_illness_wait', 'Specific illness waiting period', 'Months'), '2 years', null)).toEqual({ value: '24', check: null });
    expect(vetValue(f('ped_wait', 'Pre-existing disease waiting period', 'Months'), '36', '36 months of continuous coverage')).toEqual({ value: '36', check: null });
  });

  it('an unusual number keeps its value but asks the advisor to check it: post-hospitalisation "5"', () => {
    const v = vetValue(f('post_hosp', 'Post-hospitalisation', 'Days'), '5', 'In the event of hospitalisation exceeding 5 days, the cost of economy');
    expect(v.value).toBe('5');
    expect(v.check).toBe('5 days is unusual for post-hospitalisation: check it against the brochure');
    expect(vetValue(f('post_hosp', 'Post-hospitalisation', 'Days'), '180', 'Post Hospitalisation 180 days').check).toBeNull();
  });

  it('a heading or the feature\'s own name is not a Text value; a sentence fragment is flagged', () => {
    expect(vetValue(f('room_rent', 'Room rent limit', 'Text'), 'Waiting Periods / Sub-Limits / Co-payments/ Room Rent capping').value).toBeNull();
    expect(vetValue(f('room_rent', 'Room rent limit', 'Text'), 'Room rent capping', null, 'Room rent capping').value).toBeNull();
    expect(vetValue(f('room_rent', 'Room rent limit', 'Text'), 'Up to SI 20L Single Pvt AC room; no capping for SI >20L')).toEqual({ value: 'Up to SI 20L Single Pvt AC room; no capping for SI >20L', check: null });
    expect(vetValue(f('ncb', 'No-claim bonus', 'Text'), 'in case the Sum Insured including accrued Guaranteed Cumulative Bonus (if any)').check).toMatch(/part of a sentence/);
  });

  it('rows: dropped values become not found; flagged ones get a low confidence', () => {
    const row = (key: string, name: string, dataType: string, value: string, quote: string) => ({ key, name, dataType, found: true, value, confidence: 0.9, page: 4, quote, printedName: null });
    const out = vetRows([
      row('ambulance', 'Road ambulance', 'Text', 'Waiting Periods / Sub-Limits / Room Rent capping', 'x'),
      row('post_hosp', 'Post-hospitalisation', 'Days', '5', 'exceeding 5 days'),
      row('ped_wait', 'PED waiting period', 'Months', '2', 'after 2 years of continuous coverage'),
    ]);
    expect(out[0]).toMatchObject({ found: false, value: null, page: null });
    expect(out[1]).toMatchObject({ found: true, value: '5', confidence: 0.5 });
    expect(out[1]!.check).toMatch(/unusual/);
    expect(out[2]).toMatchObject({ found: true, value: '24', confidence: 0.9, check: null });
  });
});

describe('variants and other benefits', () => {
  it('"Plus" and "Elite" from "Health Elite Plus" are not variants; real plan names stay; one name alone is no variant', () => {
    const v = (n: string) => ({ key: n.toLowerCase(), label: n, value: n });
    expect(vetVariants([v('Plus'), v('Elite')], 'Health Elite Plus')).toEqual([]);
    expect(vetVariants([v('Silver'), v('Gold'), v('Plus')], 'Care Plus').map((x) => x.value)).toEqual(['Silver', 'Gold']);
    expect(vetVariants([v('Gold')], 'Optima Secure')).toEqual([]);
  });

  it('headings, bullets and duplicates of template features or details are dropped; real extra benefits stay', () => {
    const s = (label: string, value: string) => ({ key: `cf_${label}`, label, value });
    const known = ['In-patient hospitalisation', 'Pre-hospitalisation', 'Post-hospitalisation', 'Day-care procedures', 'AYUSH treatment', 'Restoration of sum insured', 'Room rent limit', 'No-claim bonus', 'Free health check-up', 'Modern treatments', 'Home care treatment', 'Free-look period', 'Lifelong renewal', 'Tax benefit under Section 80D', 'Pre-policy medical check-up'];
    const out = vetSuggestions([
      s('In-patient Treatment', 'Up to Sum Insured'), s('Day Care Procedures/ Treatments', 'All procedures covered'), s('Pre and Post Hospitalisation Medical Expenses', 'As per plan'),
      s('In Patient AYUSH Hospitalisation', 'Up to SI'), s('Reset Benefit', 'Unlimited times'), s('Preventive Health Check-up', 'Available'), s('o Room rent capping', 'As per plan'),
      s('Presenting Complete Health Insurance', 'Health Elite Plus plans'), s('Incase of every claim free year', '20%'), s('Eligibility', 'Minimum entry age 6 years'),
      s('Life Long Renewability', 'Yes'), s('Free Look Period', '15 days'), s('Pre-Policy Medical Check-up', 'Not below 46'),
      s('Air Ambulance Cover', 'Up to Sum Insured'), s('Pneumococcal vaccine discount', '2.5% discount on premium'), s('Cashless treatment', 'Yes'), s('Air ambulance', 'Up to SI'),
    ], known);
    expect(out.map((x) => x.label)).toEqual(['Air Ambulance Cover', 'Pneumococcal vaccine discount', 'Cashless treatment']);
    expect(sameBenefit('Guaranteed Cumulative Bonus', 'No-claim bonus')).toBe(true);
  });
});

describe('sum insured options', () => {
  it('a list with one unit at its end is a list of lakhs ("5,7.5,10 … 300 Lacs"); Indian grouping stays one number', () => {
    expect(rupeesIn('5,7.5,10,15,20,25,50,75,100,200,300 Lacs')).toEqual([500000, 750000, 1000000, 1500000, 2000000, 2500000, 5000000, 7500000, 10000000, 20000000, 30000000]);
    expect(rupeesIn('5, 7, 10 lakh')).toEqual([500000, 700000, 1000000]);
    expect(rupeesIn('Rs. 5,00,000 and Rs. 10,00,000')).toEqual([500000, 1000000]);
    expect(rupeesIn('500000, 750000, 1000000')).toEqual([500000, 750000, 1000000]);
  });
});