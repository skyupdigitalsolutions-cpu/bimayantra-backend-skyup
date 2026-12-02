/**
 * Checks on values read from a brochure (client report, Nov 2026, Health Elite Plus read with list numbers, headings
 * and the wrong units as values). Runs on every reading after the AI and pattern values are merged, before anything
 * is shown or accepted (OPEN-QUESTIONS Q165):
 *  - vetRows: a feature value that is a list number ("3" from "3. Ambulance Assistance"), a heading or the feature's
 *    own name is dropped; "2 years" read for a Months feature becomes 24; a value outside the usual range keeps its
 *    value but gets `check` (a short reason shown to the advisor) and a low confidence (SkyUp's review flags it).
 *  - vetVariants: variant names that are words of the product's own name ("Plus", "Elite" for Health Elite Plus) are
 *    dropped; one name left is no variant at all (the product is its single plan).
 *  - vetSuggestions: "other benefits" that are headings, bullets, sentences or the same as a template feature or a
 *    category detail under another name ("Reset Benefit", "In-patient Treatment", "Free Look Period") are dropped.
 */

import { FEATURE_ALIASES } from './featureAliases.js';

type Row = { key: string; name: string; dataType: string; found: boolean; value: string | null; confidence: number; page: number | null; quote?: string | null; printedName?: string | null; check?: string | null };
type NamedRow = { key: string; label?: string | null; value?: string | null };

const NUMERIC = new Set(['Number', 'Amount in ₹', 'Percentage', 'Days', 'Months', 'Years']);
const LOW = 0.5; // below CFG-37 (the review threshold): SkyUp's review flags it

/** The usual range per data type, and tighter ones for Health features (outside → `check`, never dropped). */
const TYPE_RANGE: Record<string, [number, number]> = { Days: [0, 1095], Months: [0, 120], Years: [0, 100], Percentage: [0, 100] };
const KEY_RANGE: Record<string, [number, number]> = {
  pre_hosp: [15, 180], post_hosp: [30, 365], initial_wait: [0, 90], ped_wait: [6, 60], specific_illness_wait: [6, 60],
  lifestyle_wait: [0, 365], critical_illness_wait: [0, 365], maternity_wait: [6, 72], co_payment: [0, 50], ncb: [1, 100], ncb_max: [10, 300],
  // Life (Q170)
  grace_period: [15, 31], free_look: [15, 30], suicide_exclusion: [12, 24], ci_waiting: [0, 180], revival_period: [1, 5],
};

const firstNumber = (s: string) => { const m = s.replace(/,/g, '').match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One value: { value } kept or changed, { value: null } dropped, or { value, check } kept with a reason to look. */
export function vetValue(f: { key: string; name: string; dataType: string }, raw: string | null | undefined, quote?: string | null, printedName?: string | null): { value: string | null; check: string | null } {
  const value = (raw ?? '').trim();
  if (!value) return { value: null, check: null };
  const q = (quote ?? '').trim();
  const same = (a?: string | null) => !!a && a.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (NUMERIC.has(f.dataType)) {
    let n = firstNumber(value);
    if (n === null) return { value: null, check: null };
    // "3. Ambulance Assistance": the list number, not a value
    const listNo = q.match(/^\s*\(?(\d{1,2})[.)]\s+[A-Za-z]/);
    if (listNo && Number(listNo[1]) === n && !new RegExp(`\\b${esc(num(n))}\\s*(%|days?|months?|years?|yrs?|lakh|lac|rs|₹)`, 'i').test(q.slice(listNo[0].length))) return { value: null, check: null };
    // Durations in the unit asked: "2 years" for a Months feature is 24, for a Days feature 730
    const inYears = new RegExp(`\\b${esc(num(n))}\\s*(years?|yrs?)\\b`, 'i').test(`${value} ${q}`);
    const inMonths = new RegExp(`\\b${esc(num(n))}\\s*months?\\b`, 'i').test(`${value} ${q}`);
    if (f.dataType === 'Months' && inYears && !inMonths) n *= 12;
    else if (f.dataType === 'Days' && inYears && !/\bdays?\b/i.test(value)) n *= 365;
    else if (f.dataType === 'Days' && inMonths && !/\bdays?\b/i.test(value)) n *= 30;
    const range = KEY_RANGE[f.key] ?? KEY_RANGE[FEATURE_ALIASES.HEALTH?.[f.key] ?? ''] ?? TYPE_RANGE[f.dataType]; // Q172: imported keys too
    const unit = f.dataType === 'Days' ? ' days' : f.dataType === 'Months' ? ' months' : f.dataType === 'Years' ? ' years' : f.dataType === 'Percentage' ? '%' : '';
    if (range && (n < range[0] || n > range[1])) return { value: num(n), check: `${num(n)}${unit} is unusual for ${f.name.toLowerCase()}: check it against the brochure` };
    return { value: num(n), check: null };
  }
  if (f.dataType === 'Yes/No') return { value, check: null };
  // Text: a heading or the feature's own name is not a value
  if (same(f.name) || same(printedName)) return { value: null, check: null };
  if (!/\d/.test(value) && value.split('/').length >= 3) return { value: null, check: null }; // "Waiting Periods / Sub-Limits / Co-payments"
  if (/^[a-z]/.test(value) && value.length > 40) return { value, check: 'Looks like part of a sentence: check the wording' };
  return { value, check: null };
}

/** Every feature row of a reading, vetted (rows not found stay as they are). */
export function vetRows<T extends Row>(rows: T[]): Array<T & { check?: string | null }> {
  return rows.map((r) => {
    if (!r.found || r.value === null) return r;
    const v = vetValue(r, r.value, r.quote, r.printedName);
    if (v.value === null) return { ...r, found: false, value: null, confidence: 0, page: null, quote: null, printedName: null, check: null };
    return { ...r, value: v.value, check: v.check, confidence: v.check ? Math.min(r.confidence, LOW) : r.confidence };
  });
}

/** Lower-case words of a name, for comparing names (spelling and joined words as normFeatureText). */
function words(s: string) {
  const SYN: Record<string, string> = { reset: 'restoration', restore: 'restoration', recharge: 'restoration', reinstatement: 'restoration', cumulative: 'bonus', guaranteed: 'bonus', ncb: 'bonus', preventive: 'checkup', inpatient: 'inpatient', treatments: 'treatment', renewability: 'renewal', renewable: 'renewal', lifelong: 'lifelong' };
  const GENERIC = new Set(['treatment', 'treatments', 'procedure', 'procedures', 'cover', 'covers', 'coverage', 'benefit', 'benefits', 'expenses', 'expense', 'medical', 'charges', 'period', 'the', 'and', 'for', 'with', 'of', 'any', 'all', 'plan', 'policy', 'insurance']);
  return s.toLowerCase().replace(/[‐-―-]/g, ' ').replace(/i[sz]ation/g, 'isation').replace(/\bin\s+patient/g, 'inpatient').replace(/\bday\s+care/g, 'daycare').replace(/\bcheck\s*up/g, 'checkup').replace(/\blife\s+long/g, 'lifelong').replace(/\bfree\s+look/g, 'freelook')
    .split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC.has(w)).map((w) => SYN[w] ?? w);
}
/** True when two names mean the same benefit: one's words are all in the other's, or they share most words. */
export function sameBenefit(a: string, b: string) {
  const x = new Set(words(a)); const y = new Set(words(b));
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared === x.size || shared === y.size || shared / new Set([...x, ...y]).size >= 0.5;
}

const HEADING = /^(presenting|introducing|eligibility|key (points|features)|plan (name|details)|policy (period|wordings?)|incase|in case|how |what |why |when |who |table|note|disclaimer|terms|faq|upgrade|about|statutory|claim (process|procedure)|standard list|major permanent|cancellation)/i;

/** The "other benefits" worth offering as own features: real benefits not already in the template or the details. */
export function vetSuggestions<T extends NamedRow>(suggestions: T[], known: string[]): T[] {
  const out: T[] = [];
  for (const s of suggestions) {
    const name = (s.label ?? '').replace(/^\s*(?:[o•▪◦\-–*]|\(?[0-9ivx]{1,3}[.)])\s+/i, '').trim();
    const value = (s.value ?? '').trim();
    if (!name || !value || /^[a-z]/.test(name) || HEADING.test(name) || name.split(/\s+/).length > 6) continue;
    if (value.toLowerCase() === name.toLowerCase() || value.length < 2) continue;
    if (known.some((k) => k && sameBenefit(name, k))) continue;
    if (out.some((o) => sameBenefit(name, o.label ?? ''))) continue;
    out.push({ ...s, label: name });
  }
  return out;
}

/** Variant names that are not words of the product's own name; a single name left is no variant (the product itself). */
export function vetVariants<T extends NamedRow>(variants: T[], productName?: string | null): T[] {
  const own = new Set((productName ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const kept = variants.filter((v) => {
    const w = (v.value ?? v.label ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return w.length && !w.every((x) => own.has(x));
  });
  return kept.length >= 2 ? kept : [];
}