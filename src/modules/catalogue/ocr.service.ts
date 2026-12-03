import type { Request } from 'express';
import { Schema, model, type InferSchemaType } from 'mongoose';
import { cfgBool, cfgNum } from '../../config/cfg.js';
import { clock } from '../../lib/clock.js';
import { AppError } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { msg } from '../../lib/messages.js';
import { audit } from '../audit/audit.service.js';
import { ocrPages, readerEnabled } from '../documents/reader.js';
import { assertOwnFile, open as openFile } from '../files/files.service.js';
import { notify } from '../notifications/notifications.service.js';
import type { AuthContext } from '../rbac/capabilities.js';
import { Product, ProductVersion, type ProductVersionDoc } from './product.model.js';
import { InsuranceType, TemplateVersion, type TemplateDoc } from './types.model.js';
import { categoryMismatch, detectCategory } from './brochureCategory.js';
import { checkCompany, inSentence } from './brochureInsurer.js';
import { Insurer } from '../insurers/insurer.model.js';
import { activeFields, formOfType, productForm, type DetailField, type ProductForm } from './productForms.js';

/**
 * P-23 brochure reading. A job reads the brochure and SUGGESTS a value per template feature; nothing reaches the draft
 * without a reviewer's decision (AC-P23-1). OCR reads features only, never premiums. The raw text and every decision
 * are kept. QUEUED → PROCESSING → REVIEW_REQUIRED → REVIEWED, or FAILED (the draft unchanged, AC-P23-3).
 */
const row = new Schema({
  key: String, name: String, dataType: String,
  found: { type: Boolean, default: false }, value: { type: String, default: null }, confidence: { type: Number, default: 0 }, page: { type: Number, default: null },
  decision: { type: String, enum: ['ACCEPT', 'EDIT', 'IGNORE', 'NOT_STATED', null], default: null }, editedValue: { type: String, default: null },
  quote: { type: String, default: null }, printedName: { type: String, default: null }, // the brochure's own words (Nov 2026)
  cover: { type: String, enum: ['BUILT_IN', 'ADD_ON', 'NOT_COVERED', null], default: null }, // Q163: base, add-on or not covered
  check: { type: String, default: null }, // Q165: why the advisor should check this value (unusual for the feature)
}, { _id: false });
/** Change #6: product details read (name, UIN, sum insured, entry ages, terms), variant names, and AI-suggested features. */
const detailRow = new Schema({
  key: String, label: String, value: { type: String, default: null }, confidence: { type: Number, default: 0 }, page: { type: Number, default: null },
  decision: { type: String, enum: ['ACCEPT', 'EDIT', 'IGNORE', 'NOT_STATED', null], default: null }, editedValue: { type: String, default: null },
  quote: { type: String, default: null },
}, { _id: false });
const jobSchema = new Schema(
  {
    _id: { type: String, default: () => newId('ocr') },
    /** SKYUP: reads into a verified product's DRAFT (P-23). ADVISOR: Add my product, before the product exists (change #6). */
    kind: { type: String, enum: ['SKYUP', 'ADVISOR'], default: 'SKYUP' },
    accountId: { type: String, default: null }, // ADVISOR only
    typeId: { type: String, default: null }, // ADVISOR only: the category chosen in step 1
    templateId: { type: String, default: null },
    versionId: { type: String, default: null }, // SKYUP only
    productId: { type: String, default: null }, // SKYUP only
    fileId: { type: String, required: true },
    /**
     * WRONG_CATEGORY: the brochure clearly describes another kind of insurance than the chosen category (OCR-09); nothing
     * is offered for review. Choose the right category, upload the right brochure, or start again with
     * ignoreCategoryCheck if the call is wrong.
     */
    status: { type: String, enum: ['QUEUED', 'PROCESSING', 'REVIEW_REQUIRED', 'REVIEWED', 'FAILED', 'WRONG_CATEGORY', 'WRONG_COMPANY'], default: 'QUEUED' },
    /** Progress while PROCESSING (Nov 2026, for the reading screen): READING_PAGES (OCR), then EXTRACTING (matching / AI). */
    stage: { type: String, enum: ['READING_PAGES', 'EXTRACTING', null], default: null },
    pageCount: { type: Number, default: null },
    /** The company chosen in step 2; WRONG_COMPANY when the brochure is clearly another insurer's (OCR-10, brochureInsurer.ts). */
    insurerId: { type: String, default: null },
    detectedCompany: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
    companyName: { type: String, default: null },
    /** The chosen category's product form and name, when the job started (productForms.ts). */
    form: { type: String, default: null },
    categoryName: { type: String, default: null },
    ignoreCategoryCheck: { type: Boolean, default: false },
    /** What the brochure looks like (brochureCategory.ts), kept on every job. */
    detected: { type: new Schema({ form: String, label: String, scores: Schema.Types.Mixed }, { _id: false }), default: null },
    startedBy: { type: String, required: true },
    startedAt: { type: Date, required: true },
    rows: { type: [row], default: [] },
    details: { type: [detailRow], default: [] },
    variants: { type: [detailRow], default: [] }, // key = label = the variant name read
    suggestions: { type: [detailRow], default: [] }, // key = cf_…, label = feature name; ACCEPT = ticked to add
    rawText: { type: String, default: null, select: false }, // kept for audit
    error: { type: String, default: null },
    reviewedBy: { type: String, default: null },
    applied: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
type JobDoc = InferSchemaType<typeof jobSchema> & { _id: string };
export const OcrJob = model('OcrJob', jobSchema, 'ocr_jobs');

type Feature = TemplateDoc['features'][number];
type Page = { number: number; text: string; confidence: number };

/** Turn found text into the feature's value (as text for review). */
export function extract(dataType: string, rest: string, featureName = ''): string | null {
  const s = rest.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (dataType === 'Yes/No') {
    if (/\b(not covered|excluded|not available|not included|no)\b/i.test(s)) return 'No';
    if (/\b(covered|included|available|yes)\b/i.test(s)) return 'Yes';
    return null;
  }
  if (dataType === 'Amount in ₹') { const m = /(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)/i.exec(s); return m ? m[1]!.replace(/,/g, '') : null; }
  if (dataType === 'Percentage') { const m = /(\d+(?:\.\d+)?)\s*%/.exec(s); return m ? m[1]! : null; }
  if (['Months', 'Days', 'Years'].includes(dataType)) {
    const m = /(\d+(?:\.\d+)?)\s*(months?|days?|years?|yrs?)/i.exec(s);
    if (!m) return null;
    const n = Number(m[1]); const unit = m[2]!.toLowerCase();
    const months = unit.startsWith('y') ? n * 12 : unit.startsWith('d') ? n / 30 : n;
    const out = dataType === 'Months' ? months : dataType === 'Years' ? months / 12 : months * 30;
    return String(Math.round(out * 100) / 100);
  }
  if (dataType === 'Number') { const m = /(\d+(?:\.\d+)?)/.exec(s); return m ? m[1]! : null; }
  void featureName;
  return s.slice(0, 200);
}

/**
 * Brochure wording differs from the template's feature names (client report, Nov 2026: every feature read as "Not
 * stated"). Both sides are normalised the same way before matching: British/American spelling (hospitalisation /
 * hospitalization), hyphens and joined words (in-patient / inpatient, day-care / daycare, new-born / newborn).
 */
export function normFeatureText(s: string) {
  return s.toLowerCase()
    .replace(/[‐-―-]/g, ' ')
    .replace(/i[sz]ation/g, 'isation').replace(/i[sz]ed\b/g, 'ised')
    .replace(/\bin\s+patient/g, 'inpatient').replace(/\bout\s+patient/g, 'outpatient').replace(/\bday\s+care/g, 'daycare')
    .replace(/\bnew\s+born/g, 'newborn').replace(/\bpre\s+existing/g, 'preexisting').replace(/\bco\s+pay(ment)?/g, 'copay')
    .replace(/\s+/g, ' ');
}
/** Words that only describe the kind of feature: a brochure line often leaves them out ("Maternity" for "Maternity cover"). */
const GENERIC = new Set(['cover', 'covers', 'coverage', 'treatment', 'treatments', 'benefit', 'benefits', 'expenses', 'expense', 'procedures', 'procedure', 'charges', 'period', 'medical']);
/** Other names brochures use for a template feature (normalised words). */
const ALIASES: Record<string, string[][]> = {
  'opd cover': [['outpatient'], ['opd']],
  'road ambulance': [['ambulance']],
  // Health v2 (Q162)
  'inpatient hospitalisation': [['inpatient']],
  'organ donor expenses': [['donor']],
  'modern treatments': [['advance', 'technology'], ['advanced', 'technology']],
  'restoration of sum insured': [['reset', 'benefit'], ['automatic', 'recharge'], ['restore']],
  'no claim bonus': [['cumulative', 'bonus'], ['ncb']],
  'tele consultation': [['teleconsultation'], ['consultation']],
  'compassionate visit': [['compassionate']],
  'home care treatment': [['homecare'], ['home', 'care']],
  'newborn cover': [['newborn']],
  'domiciliary treatment': [['domiciliary']],
  'preexisting disease waiting period': [['preexisting', 'disease'], ['ped', 'waiting']],
};
/** Lines a feature must not be taken from unless they name it exactly (Health v2, Q162: "Air ambulance" is its own feature). */
const AVOID: Record<string, RegExp> = {
  'road ambulance': /(^|[^a-z])air\s*ambulance/,
};
/** Find each feature on the pages: the line naming it (or all its main words), value from the rest of that line or the next two. */
/** Words too common to identify a feature on their own ("and", "for"…). */
const FILLER = new Set(['and', 'the', 'for', 'with', 'per', 'any', 'all', 'from', 'into', 'its', 'are', 'not']);
const wordRe = (w: string) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
export function matchFeatures(features: Feature[], pages: Page[]) {
  return features.map((f) => {
    // Every meaningful word of the name must be on the line, short ones included (OPD, ICU, PED, NCB): "OPD cover"
    // matched on "cover" alone used to take any "Covered" line. Words match at a word start (plural endings allowed).
    const name = normFeatureText(f.name).trim();
    const all = name.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !FILLER.has(w));
    const core = all.filter((w) => !GENERIC.has(w));
    const wordSets = [all, ...(core.length && core.length < all.length ? [core] : []), ...(ALIASES[name] ?? [])].map((ws) => ws.map(wordRe));
    let best: { value: string; confidence: number; page: number; quote?: string; printedName?: string | null } | null = null;
    for (const pg of pages) {
      const lines = pg.text.split(/\r?\n/);
      const normed = lines.map(normFeatureText);
      normed.forEach((low, i) => {
        if (best) return;
        const exact = low.includes(name);
        const set = exact ? 0 : wordSets.findIndex((ws) => ws.length > 0 && ws.every((w) => w.test(low)));
        if (!exact && set < 0) return;
        if (!exact && AVOID[name]?.test(low)) return;
        // Values come from the line as printed (normalised text is only for finding the feature: it is lower case).
        const orig = lines[i]!;
        const at = orig.toLowerCase().indexOf(f.name.toLowerCase());
        const sep = orig.search(/[:–]/);
        const after = at >= 0 ? orig.slice(at + f.name.length) : exact && sep >= 0 ? orig.slice(sep + 1) : orig;
        let value = extract(f.dataType, after.replace(/^[\s:–-]+/, ''), f.name) ?? extract(f.dataType, lines[i + 1] ?? '', f.name) ?? extract(f.dataType, lines[i + 2] ?? '', f.name);
        let factor = exact ? 1 : set === 0 ? 0.8 : 0.7;
        // A Yes/No feature named in the brochure with no word either way is offered (it is listed as a benefit),
        // unless the line is about exclusions. Lower confidence, so it is easy to spot and change.
        if (value === null && f.dataType === 'Yes/No' && !/exclu|not covered|not payable/.test(`${low} ${normed[i - 1] ?? ''}`)) { value = 'Yes'; factor *= 0.75; }
        if (value !== null) {
          // The brochure's words: the line(s) the value was read from, and the feature's name as printed there
          const used = [orig, ...(extract(f.dataType, after.replace(/^[\s:–-]+/, ''), f.name) === null ? [lines[i + 1] ?? ''] : [])].map((l) => l.trim()).filter(Boolean);
          const quote = used.join(' ').replace(/\s+/g, ' ').slice(0, 300);
          const cut = orig.split(/\s*(?::|–|\s-\s|\s{2,}|\t)\s*/)[0]!.trim();
          const printedName = cut && cut.length <= 80 && cut.length < orig.trim().length ? cut : null;
          best = { value, confidence: Math.round(pg.confidence * factor * 100) / 100, page: pg.number, quote, printedName };
        }
      });
      if (best) break;
    }
    const b = best as { value: string; confidence: number; page: number; quote?: string; printedName?: string | null } | null;
    return { key: f.key, name: f.name, dataType: f.dataType, found: !!b, value: b?.value ?? null, confidence: b?.confidence ?? 0, page: b?.page ?? null, decision: null, editedValue: null, quote: b?.quote ?? null, printedName: b?.printedName ?? null };
  });
}

const threshold = () => cfgNum('CFG-37') / 100;
const flagged = (r: { found: boolean; confidence: number }) => !r.found || r.confidence < threshold();
const flaggedDetail = (r: { value?: string | null; confidence?: number | null }) => !r.value || (r.confidence ?? 0) < threshold();
const mismatchParams = (j: Pick<JobDoc, 'detected' | 'categoryName'>) => ({ detected: j.detected?.label ?? 'another', chosen: j.categoryName ?? 'the chosen' });
const view = (j: JobDoc) => ({
  id: j._id, kind: j.kind ?? 'SKYUP', versionId: j.versionId, typeId: j.typeId ?? null, fileId: j.fileId, status: j.status, startedAt: j.startedAt, error: j.error, applied: j.applied, threshold: cfgNum('CFG-37'),
  stage: j.status === 'PROCESSING' ? (j as { stage?: string | null }).stage ?? 'READING_PAGES' : null, pageCount: (j as { pageCount?: number | null }).pageCount ?? null,
  category: { form: j.form ?? null, name: j.categoryName ?? null }, detectedCategory: j.detected ? { form: j.detected.form ?? null, label: j.detected.label ?? null } : null,
  ...(j.status === 'WRONG_CATEGORY' ? { messageId: 'OCR-09', message: msg('OCR-09', mismatchParams(j)) } : {}),
  company: j.insurerId ? { id: j.insurerId, name: j.companyName ?? null } : null, detectedCompany: j.detectedCompany ?? null,
  ...(j.status === 'WRONG_COMPANY' ? { messageId: 'OCR-10', message: msg('OCR-10', { detected: inSentence(j.detectedCompany?.name ?? 'another insurer'), chosen: inSentence(j.companyName ?? 'the chosen company') }) } : {}),
  // label: the feature's name (details, variants and suggestions already carry one)
  rows: j.rows.map((r) => ({ ...r, label: r.name ?? r.key, flagged: flagged(r), ...(r.found ? {} : { messageId: 'OCR-08' }) })),
  details: (j.details ?? []).map((r) => ({ ...r, flagged: flaggedDetail(r) })),
  variants: (j.variants ?? []).map((r) => ({ ...r, flagged: flaggedDetail(r) })),
  // AI-suggested features start unticked; Fix is offered for low and medium confidence
  suggestions: (j.suggestions ?? []).map((r) => ({ ...r, ticked: r.decision === 'ACCEPT' || r.decision === 'EDIT', flagged: flaggedDetail(r) })),
});

/** Pages in a PDF (P-23: more than CFG-30 is refused with OCR-04). Images are one page. */
export function pageCount(bytes: Buffer, mime: string) {
  if (mime !== 'application/pdf') return 1;
  return (bytes.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length || 1;
}

async function draftOf(vid: string) {
  const v = await ProductVersion.findById(vid).lean<ProductVersionDoc>();
  if (!v) throw AppError.notFound();
  if (v.status !== 'DRAFT') throw AppError.invalidState('product version', v.status.replace('_', ' '));
  return v;
}

/** Brochure → Read with OCR (OCR-01). Running it again on the same file reuses the open job. */
export async function start(ctx: AuthContext, vid: string, fileId: string, req: Request, opts: { ignoreCategoryCheck?: boolean } = {}) {
  if (!cfgBool('CFG-102') || !readerEnabled()) throw new AppError(409, 'INVALID_STATE', 'OCR-07');
  const v = await draftOf(vid);
  await assertOwnFile(ctx, fileId, 'BROCHURE', 'fileId');
  const open = await OcrJob.findOne({ versionId: vid, fileId, status: { $in: ['QUEUED', 'PROCESSING', 'REVIEW_REQUIRED'] } }).lean<JobDoc>();
  if (open) return view(open);
  const { file, bytes } = await openFile(ctx, fileId, req);
  if (pageCount(bytes, file.mime) > cfgNum('CFG-30')) throw AppError.field('fileId', 'OCR-04', { 'CFG-30': cfgNum('CFG-30') }); // AC-P23-4
  const p = await Product.findById(v.productId, { typeId: 1 }).lean<{ typeId: string }>();
  const cat = await categoryOf(p?.typeId ?? null);
  const pi = await Product.findById(v.productId, { insurerId: 1 }).lean<{ insurerId: string }>();
  const ins = pi ? await Insurer.findById(pi.insurerId, { name: 1 }).lean<{ _id: string; name: string }>() : null;
  const job = await OcrJob.create({ versionId: vid, productId: v.productId, fileId, startedBy: ctx.userId, startedAt: clock.now(), ...cat, ignoreCategoryCheck: !!opts.ignoreCategoryCheck, insurerId: ins?._id ?? null, companyName: ins?.name ?? null });
  await audit({ entity: 'ocrJob', entityId: job._id, action: 'OCR_STARTED', after: { versionId: vid, fileId } }, { req });
  run(job._id, v.templateId, bytes, file.mime, ctx);
  return view(job.toObject() as JobDoc);
}

/** Try again after FAILED: a new job on the same file. */
export async function retry(ctx: AuthContext, jobId: string, req: Request) {
  const j = await OcrJob.findById(jobId).lean<JobDoc>();
  if (!j) throw AppError.notFound();
  // A brochure of another category is not read again as it is: start a new reading (ignoreCategoryCheck to override)
  if (j.status !== 'FAILED') throw AppError.invalidState('OCR job', j.status.replace('_', ' '));
  if (j.kind === 'ADVISOR') { if (j.accountId !== ctx.accountId) throw AppError.notFound(); return advisorStart(ctx, j.typeId!, j.fileId, req); }
  if (ctx.accountId) throw AppError.notFound();
  return start(ctx, j.versionId!, j.fileId, req);
}

/** The background job (GR-26): never awaited by the request; CFG-38 limit; failure leaves the draft unchanged. */
function run(jobId: string, templateId: string, bytes: Buffer, mime: string, ctx: AuthContext) {
  void (async () => {
    const tell = (messageId: 'OCR-02' | 'OCR-03' | 'OCR-09' | 'OCR-10', params = {}) => notify({ userId: ctx.userId, accountId: null, kind: messageId === 'OCR-02' ? 'OCR_DONE' : 'OCR_FAILED', messageId, params, dedupeKey: `${messageId}|${jobId}` }).catch(() => undefined);
    try {
      await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'PROCESSING', stage: 'READING_PAGES' } });
      const limit = new Promise<never>((_, fail) => setTimeout(() => fail(new Error('OCR time limit (CFG-38) reached')), cfgNum('CFG-38') * 60_000).unref());
      const read = await Promise.race([ocrPages(bytes, mime), limit]);
      await OcrJob.updateOne({ _id: jobId }, { $set: { stage: 'EXTRACTING', pageCount: read.pages.length } }); // the reading screen's progress
      // Is this brochure for the chosen category at all? (client requirement: a Motor brochure on a Health product is refused)
      const job = await OcrJob.findById(jobId, { form: 1, categoryName: 1, ignoreCategoryCheck: 1, insurerId: 1, kind: 1, accountId: 1 }).lean<Pick<JobDoc, 'form' | 'categoryName' | 'ignoreCategoryCheck' | 'insurerId' | 'kind' | 'accountId'>>();
      const looks = detectCategory(read.text);
      const detected = looks.family ? { form: looks.form, label: looks.label, scores: looks.scores } : null;
      const wrong = job?.form && !job.ignoreCategoryCheck ? categoryMismatch(job.form as never, read.text) : null;
      if (wrong) {
        const mismatch = { form: wrong.form, label: wrong.label, scores: wrong.scores };
        await OcrJob.updateOne({ _id: jobId }, { $set: { detected: mismatch, rawText: read.text, error: msg('OCR-09', mismatchParams({ detected: mismatch, categoryName: job!.categoryName })) } });
        await tell('OCR-09', mismatchParams({ detected: mismatch, categoryName: job!.categoryName })); // the bell item first, then the status
        await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'WRONG_CATEGORY' } });
        return;
      }
      // Is it from the company chosen in step 2? (client requirement: another insurer's brochure is refused, OCR-10)
      if (job?.insurerId) {
        // A failure inside the check never fails the reading: the brochure is then read as before
        const co = await checkCompany(read.text, job.insurerId, job.accountId ?? null).catch((err) => { logger.warn({ err, jobId }, 'Brochure company check skipped'); return null; });
        if (co?.mismatch) {
          const params = { detected: inSentence(co.detected!.name), chosen: inSentence(co.chosen.name) };
          await OcrJob.updateOne({ _id: jobId }, { $set: { detectedCompany: { id: co.detected!.id, name: co.detected!.name }, rawText: read.text, error: msg('OCR-10', params) } });
          await tell('OCR-10', params);
          await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'WRONG_COMPANY' } });
          return;
        }
      }
      const tpl = await TemplateVersion.findById(templateId, { features: 1 }).lean<TemplateDoc>();
      const form = productForm(job?.form);
      let rows = matchFeatures(tpl?.features ?? [], read.pages);
      let extra = { details: [...readDetails(read.pages, form), ...readFormDetails(form, read.pages)], variants: readVariantNames(read.pages), suggestions: suggestFeatures(read.pages, tpl?.features ?? []), detected };
      // Nov 2026: the AI model reads the same text with the feature list; its values replace the pattern matches.
      const ai = await import('./brochureAi.js');
      if (ai.brochureAiEnabled()) {
        const fields = [...ai.PRODUCT_FIELDS, ...activeFields(form).map((f) => ({ key: `details.${f.key}`, label: f.label, hint: f.options?.length ? `one of: ${f.options.join(' | ')}` : undefined }))];
        const got = await ai.aiExtract(read.pages, (tpl?.features ?? []).map((f) => ({ key: f.key, name: f.name, dataType: f.dataType })), fields, jobId);
        if (got) {
          const merged = ai.mergeAi(rows as never, { details: extra.details as never, variants: extra.variants as never, suggestions: extra.suggestions as never }, got, Object.fromEntries(fields.map((f) => [f.key, f.label])));
          rows = merged.rows as unknown as typeof rows;
          extra = { ...extra, details: merged.details as never, variants: merged.variants as never, suggestions: merged.suggestions as never };
        }
      }
      // Q174: the UIN the brochure gives as the product's own name wins over another product's UIN the AI may take
      {
        const own = read.pages.map((pg) => ({ v: namedProductUin(pg.text), pg })).find((x) => x.v);
        const at = (extra.details as Array<{ key: string; value?: string | null; page?: number | null }>).findIndex((d) => d.key === 'uin');
        if (own && at >= 0 && (extra.details as Array<{ value?: string | null }>)[at]!.value !== own.v) {
          extra = { ...extra, details: (extra.details as Array<Record<string, unknown>>).map((d, i) => (i === at ? { ...d, value: own.v, page: own.pg.number } : d)) as never };
        }
      }
      // Q165: every value checked before anyone sees it: list numbers, headings and wrong units dropped or fixed,
      // unusual values flagged; variant names from the product's own name and junk "other benefits" dropped.
      {
        const vet = await import('./brochureVet.js');
        rows = vet.vetRows(rows as never) as unknown as typeof rows;
        const productName = (extra.details as Array<{ key: string; value?: string | null }>).find((d) => d.key === 'name')?.value ?? null;
        const known = [...(tpl?.features ?? []).map((f) => f.name), ...(rows as Array<{ printedName?: string | null }>).map((r) => r.printedName ?? ''), ...activeFields(form).map((f) => f.label)];
        extra = { ...extra, variants: vet.vetVariants(extra.variants as never, productName) as never, suggestions: vet.vetSuggestions(extra.suggestions as never, known) as never };
      }
      // Advisor readings: every value found is accepted at once (client requirement); the advisor checks and changes
      // them in the form. Values not found stay open. SkyUp's verified readings keep the review (P-23).
      if (job?.kind === 'ADVISOR') {
        rows = rows.map((r) => (r.found ? { ...r, decision: 'ACCEPT' } : r)) as unknown as typeof rows;
        const take = <T extends { value?: string | null }>(list: T[]) => list.map((r) => (r.value ? { ...r, decision: 'ACCEPT' } : r)) as unknown as T[];
        extra = { ...extra, details: take(extra.details), variants: take(extra.variants) };
      }
      // The bell item first, then the status: whoever sees REVIEW_REQUIRED can already find OCR-02 in the bell.
      await OcrJob.updateOne({ _id: jobId }, { $set: { rows, ...extra, rawText: read.text } });
      await tell('OCR-02', { n: rows.filter((r) => r.found).length, m: rows.filter(flagged).length });
      await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'REVIEW_REQUIRED' } });
    } catch (e) {
      logger.warn({ jobId, reason: (e as Error).message }, 'Brochure OCR failed (OCR-03)');
      await tell('OCR-03'); // the bell item first, then FAILED (same reason as above)
      await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'FAILED', error: (e as Error).message } }).catch(() => undefined);
    }
  })();
}

export async function latest(vid: string) {
  const j = await OcrJob.findOne({ versionId: vid }).sort({ createdAt: -1 }).lean<JobDoc>();
  return j ? view(j) : null;
}

/** Decisions per row: Accept, Edit (with the typed value), Ignore, Not stated. */
export type Decision = { section?: 'FEATURE' | 'DETAIL' | 'VARIANT' | 'SUGGESTION'; key: string; decision: 'ACCEPT' | 'EDIT' | 'IGNORE' | 'NOT_STATED'; value?: string | null };
export async function decide(ctx: AuthContext, jobId: string, decisions: Decision[]) {
  const j = await loadJob(ctx, jobId);
  if (j.status !== 'REVIEW_REQUIRED') throw AppError.invalidState('OCR job', j.status);
  const rows = j.rows.map((r) => {
    const d = decisions.find((x) => (x.section ?? 'FEATURE') === 'FEATURE' && x.key === r.key);
    if (!d) return r;
    if (d.decision === 'ACCEPT' && !r.found) throw AppError.field(`rows.${r.key}`, 'OCR-08');
    if (d.decision === 'EDIT' && !(d.value ?? '').trim()) throw AppError.field(`rows.${r.key}`, 'GEN-01', { 'Field label': String(r.name ?? r.key ?? '') });
    return { ...r, decision: d.decision, editedValue: d.decision === 'EDIT' ? d.value!.trim() : null };
  });
  // Change #6: the same decisions on product details, variant names and suggested features
  const other = (section: 'DETAIL' | 'VARIANT' | 'SUGGESTION', list: JobDoc['details']) => list.map((r) => {
    const d = decisions.find((x) => x.section === section && x.key === r.key);
    if (!d) return r;
    if (d.decision === 'ACCEPT' && !r.value) throw AppError.field(`${section.toLowerCase()}.${r.key}`, 'OCR-08');
    if (d.decision === 'EDIT' && !(d.value ?? '').trim()) throw AppError.field(`${section.toLowerCase()}.${r.key}`, 'GEN-01', { 'Field label': String(r.label ?? r.key ?? '') });
    return { ...r, decision: d.decision, editedValue: d.decision === 'EDIT' ? d.value!.trim() : null };
  });
  const details = other('DETAIL', j.details ?? []); const variants = other('VARIANT', j.variants ?? []); const suggestions = other('SUGGESTION', j.suggestions ?? []);
  // A typed category detail must be a value its field accepts (an option from the list, a number…)
  const form = productForm(j.form);
  for (const r of details) {
    if (r.decision !== 'EDIT' || !r.key?.startsWith('details.')) continue;
    const f = form.fields.find((x) => `details.${x.key}` === r.key);
    if (!f || detailValue(f, r.editedValue ?? '') === undefined) throw AppError.field(`detail.${r.key}`, 'VAL-22');
  }
  await OcrJob.updateOne({ _id: jobId, status: 'REVIEW_REQUIRED' }, { $set: { rows, details, variants, suggestions } });
  return view({ ...j, rows, details, variants, suggestions } as JobDoc);
}

/** "Accept all above CFG-37": only found, high-confidence rows without a decision (AC-P23-2). */
export async function acceptHigh(ctx: AuthContext, jobId: string) {
  const j = await loadJob(ctx, jobId);
  if (j.status !== 'REVIEW_REQUIRED') throw AppError.invalidState('OCR job', j.status);
  const rows = j.rows.map((r) => (!r.decision && !flagged(r) ? { ...r, decision: 'ACCEPT' as const } : r));
  // Suggested features are never ticked for the advisor (each starts unticked); details and variant names are accepted
  const hi = (list: JobDoc['details']) => list.map((r) => (!r.decision && !flaggedDetail(r) ? { ...r, decision: 'ACCEPT' as const } : r));
  const details = hi(j.details ?? []); const variants = hi(j.variants ?? []);
  await OcrJob.updateOne({ _id: jobId }, { $set: { rows, details, variants } });
  return view({ ...j, rows, details, variants } as JobDoc);
}

function typedValue(dataType: string, text: string): unknown {
  if (dataType === 'Yes/No') return /^(yes|y|true|covered)$/i.test(text.trim());
  if (dataType === 'Text') return text.trim();
  const n = Number(text.replace(/[₹,%\s]/g, ''));
  return Number.isFinite(n) ? n : text.trim();
}

/**
 * Apply to draft (OCR-06): accepted and edited values, and Not stated, go into the DRAFT's features, each marked as
 * read by OCR and checked by the reviewer. Every highlighted row needs a decision first (OCR-05).
 */
export async function apply(ctx: AuthContext, jobId: string, req: Request) {
  const j = await loadJob(ctx, jobId);
  if (j.kind === 'ADVISOR') throw AppError.notFound(); // advisors take the result into + My product instead
  if (j.status !== 'REVIEW_REQUIRED') throw AppError.invalidState('OCR job', j.status);
  // Only template features need a decision (P-23); details, variant names and suggestions not decided are just not used
  if (j.rows.some((r) => flagged(r) && !r.decision)) throw new AppError(400, 'VALIDATION_FAILED', 'OCR-05');
  const v = await draftOf(j.versionId!);
  const set: Record<string, unknown> = {};
  let n = 0;
  for (const r of j.rows) {
    if (!r.decision || r.decision === 'IGNORE') continue;
    const value = r.decision === 'NOT_STATED' ? { notStated: true } : { value: typedValue(r.dataType ?? 'Text', (r.decision === 'EDIT' ? r.editedValue : r.value) ?? ''), page: r.page ?? null };
    set[`data.features.${r.key}`] = value;
    set[`ocrMarks.${r.key}`] = { jobId, checkedBy: ctx.name };
    n++;
  }
  // Change #6: accepted product details and ticked suggested features go into the draft too
  const out = decidedResult(j);
  for (const [k, val] of Object.entries(out.data)) {
    if (k === 'features') continue;
    if (k === 'details') { for (const [dk, dv] of Object.entries(val as Record<string, unknown>)) { set[`data.details.${dk}`] = dv; n++; } continue; } // merged, not replaced
    set[`data.${k}`] = val; n++;
  }
  if (out.customFeatures.length) {
    const existing = ((v.data as { customFeatures?: Array<{ key: string }> }).customFeatures ?? []);
    set['data.customFeatures'] = [...existing, ...out.customFeatures.filter((c) => !existing.some((e) => e.key === c.key))];
    for (const c of out.customFeatures) { set[`data.features.${c.key}`] = out.data.features[c.key]; n++; }
  }
  const u = await ProductVersion.updateOne({ _id: v._id, status: 'DRAFT', rev: v.rev }, { $set: set, $inc: { rev: 1 } });
  if (!u.modifiedCount && n) throw AppError.versionConflict('product version', null);
  await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'REVIEWED', reviewedBy: ctx.userId, applied: n } });
  await audit({ entity: 'ocrJob', entityId: jobId, action: 'OCR_APPLIED', after: { versionId: v._id, applied: n, decisions: j.rows.map((r) => ({ key: r.key, decision: r.decision })) } }, { req });
  return { job: view((await OcrJob.findById(jobId).lean<JobDoc>())!), params: { n } };
}
// ════════ Change #6: product details, variant names, suggested features; the advisor flow (Q6 default) ════════
import { Account } from '../accounts/account.model.js';
import { allowsBrochureReading, effectiveStatus as subStatus } from '../accounts/subscription.js';
import { assertVisibleType } from './private.service.js';
import { UIN_MAX, UIN_MIN, UIN_RE } from '../../lib/fields.js';

type Row = { key: string; label: string; value: string | null; confidence: number; page: number | null; decision: null; editedValue: null; quote?: string | null };
const mk = (key: string, label: string, value: string | null, confidence: number, page: number | null): Row => ({ key, label, value, confidence: Math.round(confidence * 100) / 100, page, decision: null, editedValue: null });

/** Rupees in Indian wording: "5 lakh" = 500000, "1 crore" = 10000000, "₹3,00,000" = 300000. */
/**
 * The UIN in a piece of brochure text (Q169), or null. Brochures print it after the product name or "UIN:", e.g.
 * "UIN: Travel Insurance - IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14. UID No. 2899." → IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14.
 * Current style first (HDFHLIP21467V022021, IRDAN144RP0002V01201617), then IRDA's older style (IRDA/… or IRDAI/…, spaces
 * around the slashes closed up); `loose` (text known to be a UIN, as the AI's answer) also takes the code after "UIN",
 * after the last " - ", or the whole text when it has the shape of a UIN (2427II). Never the product name.
 */
/**
 * Q174: the IRDAI line "<Plan> (UIN: 143L076V02) is only the name of the … product" names the product itself. An
 * earlier UIN can be another product's: IndiaFirst Smart Retirement quotes its annuity plan (143N050V08) first.
 */
export function namedProductUin(text: string): string | null {
  const s = (text ?? '').toUpperCase().replace(/\s+/g, ' ');
  const m = /\b([A-Z]{3,8}[A-Z0-9]{2,}V\d{5,8}|\d{3}[NL]\d{3}V\d{2})\b[\s)\]]*,?\s*(?:IS|ARE) ONLY THE NAMES? OF\b/.exec(s);
  return m ? m[1]! : null;
}

export function extractUin(text: string, loose = false): string | null {
  const s = (text ?? '').toUpperCase().replace(/[\u2010-\u2015]/g, '-');
  // Q170: a rider's UIN (B after the insurer's number: 117B022V03) is never the product's
  const rider = (u: string) => /^\d{3}B\d{3}V\d{2}$/.test(u);
  const ok = (v: string | undefined) => { const u = (v ?? '').replace(/\s+/g, ''); return u.length >= UIN_MIN && u.length <= UIN_MAX && UIN_RE.test(u) && !rider(u) ? u : null; };
  const named = namedProductUin(s);
  if (named) return named;
  const modern = /\b([A-Z]{3,8}[A-Z0-9]{2,}V\d{5,8})\b/.exec(s);
  if (modern) return modern[1]!;
  // Life products: the insurer's 3-digit number, N (non-linked) or L (linked), 3 digits, V and the version (512N355V01)
  const life = /\b(\d{3}[NL]\d{3}V\d{2})\b/.exec(s);
  if (life) return life[1]!;
  const old = /\bIRDAI?\s*\/(?:\s*[A-Z0-9.-]+\s*\/)*\s*[A-Z0-9.-]*[A-Z0-9]/.exec(s);
  if (old) return ok(old[0]);
  const after = /\bUIN\b\s*(?:NO\.?|NUMBER)?\s*[:.-]?\s*([A-Z0-9][A-Z0-9/.-]*[A-Z0-9])/.exec(s); // a code with a digit (not a word)
  if (!loose) return after && /\d/.test(after[1]!) ? ok(after[1]) : null;
  if (after && /\d/.test(after[1]!)) return ok(after[1]);
  // "Home Insurance (Revision) - Multi Year Policy - HDE-OT-P14-70-V02-13-14. UID No. 7428": the code after the last " - "
  const tail = (s.includes(' - ') ? s.slice(s.lastIndexOf(' - ') + 3) : s).replace(/^\s*UIN\s*[:.-]?\s*/, '').trim();
  const word = (tail.split(/\s+/)[0] ?? '').replace(/[.,;:]+$/, '');
  return /\d/.test(word) ? ok(word) : null;
}

export function rupeesIn(text: string): number[] {
  const out: number[] = [];
  // Q165: a list with one unit at its end ("5,7.5,10,15 … 300 Lacs") is a list of lakhs, not one number "57.5"
  const grouped = /^\d{1,3}(?:,\d{2})*,\d{3}$|^\d{1,3}(?:,\d{3})+$/; // 5,00,000 or 500,000: one number
  text = text.replace(/(\d+(?:\.\d+)?(?:\s*,\s*\d+(?:\.\d+)?)+)\s*(lakhs?|lacs?|crores?|cr\b)/gi, (all, list: string, unit: string) => {
    if (grouped.test(list.replace(/\s+/g, ''))) return all;
    return list.split(/\s*,\s*/).map((x) => `${x} ${unit}`).join('; ');
  });
  const re = /(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|l\b|crores?|cr\b)?/gi;
  for (const m of text.matchAll(re)) {
    const n = Number(m[1]!.replace(/,/g, ''));
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] ?? '').toLowerCase();
    const v = unit.startsWith('c') ? n * 10_000_000 : unit.startsWith('l') ? n * 100_000 : n;
    if (v >= 10_000) out.push(Math.round(v));
  }
  return [...new Set(out)];
}

/** A launch date written YYYY-MM-DD or DD/MM/YYYY (also DD-MM-YYYY, DD.MM.YYYY), as YYYY-MM-DD; else null. */
export function launchDateOf(v: string): string | null {
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(v);
  const dmy = iso ? null : /\b(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(20\d{2})\b/.exec(v);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2]!.padStart(2, '0'), dmy[1]!.padStart(2, '0')] : [];
  if (!y || Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return null;
  return `${y}-${m}-${d}`;
}

/** Product details on the brochure. Each value is a suggestion with the page and a confidence; nothing is trusted. */
export function readDetails(pages: Page[], form?: ProductForm): Row[] {
  const rows: Row[] = [];
  const first = <T>(fn: (line: string, pg: Page) => T | null) => { for (const pg of pages) for (const line of pg.text.split(/\r?\n/)) { const v = fn(line, pg); if (v !== null) return { v, pg }; } return null; };
  // Q169: current and older IRDA styles, never the product name. A UIN broken across lines ("…/HDFC-ERGOGI/P-" then
  // "T/V.I/124/13-14") is joined first, and a "UIN:" line whose code is on the next line is read with that line.
  const uin = (() => {
    for (const pg of pages) { const v = namedProductUin(pg.text); if (v) return { v, pg }; } // Q174: the product's own UIN first
    for (const pg of pages) {
      const lines = pg.text.replace(/([/-])[ \t]*\r?\n[ \t]*(?=[A-Za-z0-9])/g, '$1').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const v = extractUin(lines[i]!) ?? (/\bUIN\b/i.test(lines[i]!) ? extractUin(`${lines[i]} ${lines[i + 1] ?? ''}`, true) : null);
        if (v) return { v, pg };
      }
    }
    return null;
  })();
  if (uin) rows.push(mk('uin', 'IRDAI product UIN', uin.v, uin.pg.confidence, uin.pg.number));
  // Nov 2026: the launch date, when the brochure prints one ("launched on", "effective from", "w.e.f.")
  for (const pg of pages) {
    const m = /(?:launch(?:ed)?(?:\s+(?:on|date))?|effective\s+(?:from|date)|w\.?\s?e\.?\s?f\.?)\s*[:\-]?\s*(\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*20\d{2})/i.exec(pg.text);
    const iso = m ? launchDateOf(m[1]!) : null;
    if (iso) { rows.push(mk('launchDate', 'Launch date', iso, pg.confidence * 0.8, pg.number)); break; }
  }
  const name = first((l) => { const t = l.trim(); return t.length >= 4 && t.length <= 80 && /\b(plan|policy|insurance|shield|care|health|cover|protect|secure|assure|guard|raksha|suraksha|kavach|jeevan|bima)\b/i.test(t) && !/[:₹%]|\d{4,}/.test(t) ? t.replace(/\s+/g, ' ') : null; });
  if (name) rows.push(mk('name', 'Product name', name.v, name.pg.confidence * 0.6, name.pg.number)); // a guess from a heading: always checked
  const si = (() => {
    // Try same-line match first (multiple phrasings)
    const sameLine = first((l) => (/sum (?:insured|assured)|cover(?:age)? (?:amount|limit)|(?:insured|declared) (?:value|amount)|\bidv\b|capital sum|benefit amount|si[:\s]/i.test(l) && rupeesIn(l).length ? rupeesIn(l) : null));
    if (sameLine) return sameLine;
    // Try next-line match: label on one line, values on the next
    for (const pg of pages) { const lines = pg.text.split(/\r?\n/); for (let i = 0; i < lines.length - 1; i++) {
      if (/sum (?:insured|assured)|cover(?:age)? (?:amount|limit)|\bidv\b/i.test(lines[i]!) && rupeesIn(lines[i + 1]!).length) return { v: rupeesIn(lines[i + 1]!), pg };
    }} return null;
  })();
  if (si) rows.push(mk('sumInsuredOptions', `${form?.labels.sumInsured ?? 'Sum insured'} options`, si.v.sort((a, b) => a - b).join(', '), si.pg.confidence * 0.9, si.pg.number));
  if (form?.entryAges === 'NONE') { // a vehicle or a property is insured: no entry ages to read
    const t = first((l) => { const m = /policy (?:term|tenure|period)[^\d]*((?:\d{1,2}\s*(?:,|or|and|\/|-|–)?\s*)+)\s*years?/i.exec(l); return m ? [...new Set(m[1]!.match(/\d{1,2}/g)!.map(Number))].filter((n) => n >= 1 && n <= 30) : null; });
    if (t?.v.length) rows.push(mk('policyTerms', form.labels.policyTerms, t.v.join(', '), t.pg.confidence * 0.85, t.pg.number));
    return rows;
  }
  const ages = first((l) => {
      const m = /(?:entry age|eligib(?:le|ility)|age (?:at entry|limit|band|criteria|range)|minimum[:\s]+\d|proposer age|member age)[^\d]*(\d{1,2})\s*(?:days?|months?|years?|yrs?)?\s*(?:to|-|–|—|and|&)\s*(\d{2,3})/i.exec(l);
      if (m) return [m[1]!, m[2]!];
      // "Minimum age: 18 years / Maximum age: 65 years" on separate lines or same line
      const mn = /(?:min(?:imum)?\s*(?:entry\s*)?age|age\s*(?:from|min))[:\s]*(\d{1,2})/i.exec(l);
      const mx = /(?:max(?:imum)?\s*(?:entry\s*)?age|age\s*(?:to|up\s*to|max))[:\s]*(\d{2,3})/i.exec(l);
      if (mn && mx) return [mn[1]!, mx[1]!];
      return null;
    });
    // If only min found on one line, search for max on another
    if (!ages) {
      let minAge: { v: string; pg: Page } | null = null;
      let maxAge: { v: string; pg: Page } | null = null;
      for (const pg of pages) for (const line of pg.text.split(/\r?\n/)) {
        if (!minAge) { const mn = /(?:min(?:imum)?\s*(?:entry\s*)?age|age\s*(?:from|min))[:\s]*(\d{1,2})/i.exec(line); if (mn) minAge = { v: mn[1]!, pg }; }
        if (!maxAge) { const mx = /(?:max(?:imum)?\s*(?:entry\s*)?age|age\s*(?:to|up\s*to|max))[:\s]*(\d{2,3})/i.exec(line); if (mx) maxAge = { v: mx[1]!, pg }; }
      }
      if (minAge && maxAge) { rows.push(mk('adultMin', 'Adult minimum entry age', minAge.v, minAge.pg.confidence * 0.85, minAge.pg.number)); rows.push(mk('adultMax', 'Adult maximum entry age', maxAge.v, maxAge.pg.confidence * 0.85, maxAge.pg.number)); }
    }
  if (ages) { rows.push(mk('adultMin', 'Adult minimum entry age', ages.v[0]!, ages.pg.confidence * 0.9, ages.pg.number)); rows.push(mk('adultMax', 'Adult maximum entry age', ages.v[1]!, ages.pg.confidence * 0.9, ages.pg.number)); }
  const terms = first((l) => {
      const m = /(?:policy\s*)?(?:term|tenure|period|duration)[^\d]*((?:\d{1,2}\s*(?:,|or|and|\/|-|–|&)?\s*)+)\s*(?:years?|yrs?)/i.exec(l);
      if (m) return [...new Set(m[1]!.match(/\d{1,2}/g)!.map(Number))].filter((n) => n >= 1 && n <= 30);
      // "1 year / 2 years / 3 years" without label
      const m2 = /(\d{1,2})\s*(?:years?|yrs?)\s*(?:[,\/&]|or|and)\s*(\d{1,2})\s*(?:years?|yrs?)/i.exec(l);
      return m2 ? [...new Set([Number(m2[1]!), Number(m2[2]!)])].filter((n) => n >= 1 && n <= 30) : null;
    });
  if (terms?.v.length) rows.push(mk('policyTerms', 'Policy terms (years)', terms.v.join(', '), terms.pg.confidence * 0.85, terms.pg.number));
  return rows;
}

const TIERS = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Titanium', 'Basic', 'Essential', 'Classic', 'Plus', 'Premier', 'Elite', 'Supreme', 'Advantage', 'Value', 'Optima', 'Signature', 'Standard', 'Superior', 'Exclusive', 'Max', 'Pro', 'Lite', 'Ultra', 'Infinity', 'Prime', 'Royal', 'Super', 'Advanced'];
// Nov 2026: 'Family', 'Individual', 'Floater' and 'Comprehensive' are cover types, not plan names: "CareFirst Family
// Health Plan" gave a "Family" variant. A tier word now counts only on a line about plans / variants / options, or in
// a list with another tier word, and never from the product's own name (the first heading or the UIN line).
/** Variant names: plan tiers ("Silver", "Gold") or lettered plans ("Plan A") in lines about plans or variants. */
export function readVariantNames(pages: Page[]): Row[] {
  const found: Row[] = [];
  const heading = (pages[0]?.text.split(/\r?\n/).find((l) => l.trim()) ?? '').toLowerCase();
  for (const pg of pages) for (const line of pg.text.split(/\r?\n/)) {
    const ctx = /\b(plans?|variants?|options?|tiers?|available as|available in)\b/i.test(line);
    const here = TIERS.filter((t) => new RegExp(`\\b${t}\\b`, 'i').test(line) && !new RegExp(`\\b${t}\\b`, 'i').test(heading));
    if (/\buin\b/i.test(line) || line.trim().toLowerCase() === heading || (!ctx && here.length < 2)) continue;
    for (const t of here) if (!found.some((f) => f.key === t.toLowerCase())) found.push(mk(t.toLowerCase(), t, t, pg.confidence * (ctx ? 0.9 : 0.7), pg.number));
    for (const m of line.matchAll(/\b(?:plan|variant|option)\s+([A-E1-5])\b/gi)) {
      const label = `Plan ${m[1]!.toUpperCase()}`;
      if (!found.some((f) => f.key === label.toLowerCase())) found.push(mk(label.toLowerCase(), label, label, pg.confidence * 0.85, pg.number));
    }
  }
  return found.slice(0, 10);
}

/** "Name: value" lines that are not template features: offered as features to add (each starts unticked). */
export function suggestFeatures(pages: Page[], features: Feature[]): Row[] {
  const known = features.map((f) => f.name.toLowerCase());
  const covered = (label: string) => known.some((k) => k === label || label.includes(k) || k.includes(label) || k.split(/\s+/).filter((w) => w.length > 3).every((w) => label.includes(w)));
  const out: Row[] = [];
  for (const pg of pages) for (const line of pg.text.split(/\r?\n/)) {
    // "Name: value" or "Name – value" (a dash with spaces; "Pre-authorise", "Anti-rebating" are words, not a split)
    const m = /^\s*([A-Za-z][A-Za-z ()/&'’-]{3,60}?)\s*(?::|\s[–-]\s|–)\s*(.{1,200})$/.exec(line);
    if (!m) continue;
    const label = m[1]!.replace(/\s+/g, ' ').trim();
    const low = label.toLowerCase();
    const printed = m[2]!.replace(/\s+/g, ' ').trim();
    if (covered(low) || /sum (?:insured|assured)|entry age|policy (?:term|tenure)|uin|premium/i.test(low)) continue;
    // Nov 2026: brochure small print is not a benefit ("Disclaimer", "Printing code", sentence fragments)
    if (/disclaimer|printing|warning|note\b|terms|conditions|subject matter|registration|irdai|cin\b|toll.?free|website|e-?mail|address|call us|visit/i.test(low)) continue;
    if (label.split(' ').length > 6 || !/^[A-Z0-9₹(]|^rs\.?\s/i.test(printed) || /^[a-z]/.test(printed)) continue;
    const yes = extract('Yes/No', printed);
    const key = `cf_${low.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 50)}`;
    if (out.some((o) => o.key === key)) continue;
    // the brochure's own words: the name as printed and the value as printed (Yes/No kept for comparisons)
    out.push({ ...mk(key, label, yes ?? printed.slice(0, 200), pg.confidence * (yes ? 0.8 : 0.6), pg.number), quote: printed.slice(0, 300) } as Row);
  }
  return out.slice(0, 20);
}

/** Only values with a decision (Accept, Edit, Not stated) become product values (AC-P23-1). */
export function decidedResult(j: Pick<JobDoc, 'rows' | 'details' | 'variants' | 'suggestions'> & { form?: string | null }) {
  const form = productForm(j.form);
  const val = (r: { decision?: string | null; value?: string | null; editedValue?: string | null }) => (r.decision === 'EDIT' ? r.editedValue : r.value) ?? '';
  const taken = (r: { decision?: string | null }) => r.decision === 'ACCEPT' || r.decision === 'EDIT';
  const nums = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const data: Record<string, unknown> & { features: Record<string, unknown> } = { features: {} };
  for (const r of j.details ?? []) {
    if (!taken(r)) continue;
    const v = val(r);
    if (r.key === 'name') data.name = v;
    else if (r.key === 'uin') data.uin = extractUin(v, true) ?? v.toUpperCase().replace(/\s+/g, ''); // Q169
    else if (r.key === 'adultMin' || r.key === 'adultMax') { const n = nums(v)[0]; if (n !== undefined) data[r.key] = n; }
    else if (r.key === 'policyTerms') data.policyTerms = nums(v).filter((n) => Number.isInteger(n));
    else if (r.key === 'sumInsuredOptions') data.sumInsured = { options: rupeesIn(v).length ? rupeesIn(v) : nums(v.replace(/,/g, '')) };
    else if (r.key === 'launchDate') { const iso = launchDateOf(v); if (iso) data.launchDate = iso; } // Nov 2026: read from the brochure
    else if (r.key === 'gracePeriodDays') { const n = nums(v)[0]; if (n !== undefined && Number.isInteger(n)) data.gracePeriodDays = n; }
    else if (r.key?.startsWith('details.')) { // category details (productForms.ts), typed for their field
      const f = form.fields.find((x) => `details.${x.key}` === r.key);
      const typed = f ? detailValue(f, v) : undefined;
      if (f && typed !== undefined) ((data.details ??= {}) as Record<string, unknown>)[f.key] = typed;
    }
  }
  for (const r of j.rows) {
    if (!r.decision || r.decision === 'IGNORE') continue;
    // An edited value is the advisor's; an accepted one keeps the brochure's own words beside the value used for comparisons
    const words = r.decision === 'ACCEPT' ? { ...((r as { quote?: string | null }).quote ? { asPrinted: (r as { quote: string }).quote } : {}), ...((r as { printedName?: string | null }).printedName ? { printedName: (r as { printedName: string }).printedName } : {}) } : {};
    const cover = (r as { cover?: string | null }).cover; // Q163: kept on Accept and Edit (the advisor changes it in the form)
    data.features[r.key!] = r.decision === 'NOT_STATED' ? { notStated: true } : { value: typedValue(r.dataType ?? 'Text', val(r)), page: r.page ?? null, ...words, ...(cover ? { cover } : {}) };
  }
  const customFeatures: Array<{ key: string; name: string; origin: 'AI_SUGGESTED'; dataType: string }> = [];
  for (const r of j.suggestions ?? []) {
    if (!taken(r)) continue;
    const v = val(r); const yn = /^(yes|no)$/i.test(v);
    customFeatures.push({ key: r.key!, name: r.label ?? r.key!, origin: 'AI_SUGGESTED', dataType: yn ? 'Yes/No' : 'Text' });
    const q = (r as { quote?: string | null }).quote;
    data.features[r.key!] = { value: typedValue(yn ? 'Yes/No' : 'Text', v), page: r.page ?? null, ...(q && r.decision !== 'EDIT' ? { asPrinted: q } : {}) };
  }
  const variants = (j.variants ?? []).filter(taken).map((r) => ({ name: val(r) }));
  return { data, customFeatures, variants };
}

/** A job is SkyUp's (STF/ADM, verified drafts) or one advisor account's; nobody else can open it. */
async function loadJob(ctx: AuthContext, jobId: string) {
  const j = await OcrJob.findById(jobId).lean<JobDoc>();
  if (!j) throw AppError.notFound();
  const advisorJob = j.kind === 'ADVISOR';
  if (advisorJob ? j.accountId !== ctx.accountId : !!ctx.accountId) throw AppError.notFound();
  return j;
}

/** Add my product step 3: read the brochure for the chosen category (Premium, or the trial; Normal → CAT-45). */
export async function advisorStart(ctx: AuthContext, typeId: string, fileId: string, req: Request, opts: { ignoreCategoryCheck?: boolean; insurerId?: string | null } = {}) {
  const acc = await Account.findById(ctx.accountId, { subscription: 1 }).lean<{ subscription: Parameters<typeof subStatus>[0] & { plan: string | null } }>();
  if (!acc || !allowsBrochureReading(subStatus(acc.subscription, clock.now()), acc.subscription.plan)) throw new AppError(403, 'PLAN_REQUIRED', 'CAT-45');
  if (!cfgBool('CFG-102') || !readerEnabled()) throw new AppError(409, 'INVALID_STATE', 'OCR-07');
  await assertVisibleType(ctx.accountId, typeId);
  const tpl = await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }, { _id: 1 }).lean<{ _id: string }>();
  if (!tpl) throw AppError.field('typeId', 'VAL-22');
  await assertOwnFile(ctx, fileId, 'BROCHURE', 'fileId');
  // The company chosen in step 2 (SkyUp's or the advisor's own): the brochure is checked against it (OCR-10)
  const co = opts.insurerId ? await Insurer.findOne({ _id: opts.insurerId, $or: [{ ownerAccountId: null, status: 'ACTIVE' }, { ownerAccountId: ctx.accountId }] }, { name: 1 }).lean<{ _id: string; name: string }>() : null;
  if (opts.insurerId && !co) throw AppError.field('insurerId', 'VAL-22');
  const open = await OcrJob.findOne({ kind: 'ADVISOR', accountId: ctx.accountId, typeId, fileId, insurerId: co?._id ?? null, status: { $in: ['QUEUED', 'PROCESSING', 'REVIEW_REQUIRED'] } }).lean<JobDoc>();
  if (open) return view(open);
  const { file, bytes } = await openFile(ctx, fileId, req);
  if (pageCount(bytes, file.mime) > cfgNum('CFG-30')) throw AppError.field('fileId', 'OCR-04', { 'CFG-30': cfgNum('CFG-30') });
  const job = await OcrJob.create({ kind: 'ADVISOR', accountId: ctx.accountId, typeId, templateId: tpl._id, fileId, startedBy: ctx.userId, startedAt: clock.now(), ...(await categoryOf(typeId)), ignoreCategoryCheck: !!opts.ignoreCategoryCheck, insurerId: co?._id ?? null, companyName: co?.name ?? null });
  await audit({ entity: 'ocrJob', entityId: job._id, action: 'OCR_STARTED', after: { typeId, fileId, by: 'ADVISOR' } }, { req });
  run(job._id, tpl._id, bytes, file.mime, ctx);
  return view(job.toObject() as JobDoc);
}
export async function advisorJob(ctx: AuthContext, jobId: string) { return view(await loadJob(ctx, jobId)); }
export const decideAny = decide;
export const acceptHighAny = acceptHigh;

/**
 * "Use these values": the decided values as a + My product payload (data, variants, own features). Nothing is saved:
 * the advisor reviews the form and publishes it, sending ocrJobId so the version records what was read and checked.
 */
export async function advisorResult(ctx: AuthContext, jobId: string) {
  const j = await loadJob(ctx, jobId);
  if (j.kind !== 'ADVISOR') throw AppError.notFound();
  if (!['REVIEW_REQUIRED', 'REVIEWED'].includes(j.status)) throw AppError.invalidState('OCR job', j.status);
  // Auto-accept ALL extracted values so no manual review is needed. Every found value — high or low confidence —
  // is accepted and pre-filled into the form. The advisor checks by editing the form fields directly.
  // Suggestions (non-template features) are also auto-accepted so they appear as add-on features.
  const auto = { ...j,
    // Nov 2026 fix: a feature the brochure does not mention is left to type (listed in `left`), not marked "Not stated".
    rows: j.rows.map((r) => (r.found && !r.decision ? { ...r, decision: 'ACCEPT' as const } : r)),
    details: (j.details ?? []).map((r) => (!r.decision && r.value ? { ...r, decision: 'ACCEPT' as const } : r)),
    variants: (j.variants ?? []).map((r) => (!r.decision && r.value ? { ...r, decision: 'ACCEPT' as const } : r)),
    suggestions: (j.suggestions ?? []).map((r) => (!r.decision && r.value ? { ...r, decision: 'ACCEPT' as const } : r)),
  };
  const out = decidedResult(auto as unknown as JobDoc);
  const left = {
    features: auto.rows.filter((r) => !r.decision).map((r) => r.name ?? r.key), // not found or not sure: to type
    details: auto.details.filter((r) => !r.decision).map((r) => r.label ?? r.key),
  };
  return { ocrJobId: j._id, typeId: j.typeId, data: { ...out.data, ...(out.customFeatures.length ? { customFeatures: out.customFeatures } : {}) }, variants: out.variants, left };
}

/** On publish with ocrJobId: which values were read and checked (kept on the version), and the job is closed. */
export async function ocrMarksFor(ctx: AuthContext, jobId: string, typeId: string) {
  const j = await OcrJob.findOne({ _id: jobId, kind: 'ADVISOR', accountId: ctx.accountId, typeId, status: { $in: ['REVIEW_REQUIRED', 'REVIEWED'] } }).lean<JobDoc>();
  if (!j) throw AppError.field('ocrJobId', 'VAL-22');
  const marks: Record<string, { jobId: string; checkedBy: string }> = {};
  for (const r of [...j.rows, ...(j.suggestions ?? [])]) if (r.decision && r.decision !== 'IGNORE') marks[r.key!] = { jobId, checkedBy: ctx.name };
  await OcrJob.updateOne({ _id: jobId }, { $set: { status: 'REVIEWED', reviewedBy: ctx.userId, applied: Object.keys(marks).length } });
  return marks;
}

// ════════ Category check and category details (client requirement, Nov 2026) ════════

/** The chosen category's product form and name, stored on the job so the reading can be checked against it. */
async function categoryOf(typeId: string | null) {
  if (!typeId) return { form: null, categoryName: null };
  const t = await InsuranceType.findById(typeId, { name: 1, productForm: 1 }).lean<{ name: string; productForm?: string | null }>();
  return t ? { form: formOfType(t).code, categoryName: t.name } : { form: null, categoryName: null };
}

const DATA_TYPE: Record<DetailField['type'], string> = { NUMBER: 'Number', AMOUNT: 'Amount in ₹', PERCENT: 'Percentage', YEARS: 'Years', DAYS: 'Days', YES_NO: 'Yes/No', TEXT: 'Text', CHOICE: 'Text', CHOICES: 'Text', NUMBER_LIST: 'Text' };

/** An option as it is written in brochures: the words before any bracket, "only" dropped, spaces or hyphens alike. */
function optionPattern(option: string) {
  const core = option.split('(')[0]!.split(' / ')[0]!.replace(/\bonly\b/i, '').trim();
  const body = core.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+');
  return new RegExp(`\\b${body}\\b`, 'i');
}

/**
 * The category's own details on the brochure (rows keyed `details.<field>`): options named in the text for list fields
 * (cover types, fuel types, payout options, regions…), and for the other fields the line naming the field. Each is a
 * suggestion with a page and a confidence; list values are always checked by a person.
 */
export function readFormDetails(form: ProductForm, pages: Page[]): Row[] {
  const rows: Row[] = [];
  for (const f of activeFields(form)) {
    if (f.type === 'CHOICE' || f.type === 'CHOICES') {
      const seen: Array<{ option: string; page: Page }> = [];
      for (const o of f.options ?? []) {
        const re = optionPattern(o);
        const pg = pages.find((p) => re.test(p.text.replace(/\s+/g, ' ')));
        if (pg) seen.push({ option: o, page: pg });
      }
      if (!seen.length) continue;
      const value = f.type === 'CHOICES' ? seen.map((x) => x.option).join(', ') : seen[0]!.option;
      const conf = Math.min(...seen.map((x) => x.page.confidence)) * (f.type === 'CHOICE' && seen.length > 1 ? 0.5 : 0.75); // several for one choice: unsure
      rows.push(mk(`details.${f.key}`, f.label, value, conf, seen[0]!.page.number));
      continue;
    }
    const [m] = matchFeatures([{ key: f.key, name: f.label, group: 'Other', dataType: DATA_TYPE[f.type], requiredToPublish: false, order: 1 } as Feature], pages);
    if (m?.found && m.value !== null && detailValue(f, m.value) !== undefined) rows.push(mk(`details.${f.key}`, f.label, m.value, m.confidence * 0.8, m.page));
  }
  return rows;
}

/** A reviewed text value as the field's value (what data.details stores), or undefined when it does not fit the field. */
export function detailValue(f: DetailField, text: string): unknown {
  const s = (text ?? '').trim();
  if (!s) return undefined;
  const opts = f.options ?? [];
  const pick = (part: string) => opts.find((o) => o.toLowerCase() === part.trim().toLowerCase()) ?? opts.find((o) => optionPattern(o).test(part));
  switch (f.type) {
    case 'CHOICE': return pick(s);
    case 'CHOICES': {
      const parts = s.split(/\s*[,;]\s*/).filter(Boolean);
      const out = parts.map(pick);
      if (out.some((x) => x === undefined)) return undefined;
      return opts.filter((o) => out.includes(o));
    }
    case 'YES_NO': return /^(yes|y|true|covered|available|included)$/i.test(s) ? true : /^(no|n|false|not covered|not available|excluded)$/i.test(s) ? false : undefined;
    case 'TEXT': return s.slice(0, 500);
    case 'NUMBER_LIST': { const ns = (s.match(/\d+/g) ?? []).map(Number); return ns.length ? [...new Set(ns)].sort((a, b) => a - b) : undefined; }
    case 'PERCENT': { const n = Number(s.replace(/[%\s]/g, '')); return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : undefined; }
    default: { const n = Number(s.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '')); return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined; }
  }
}