/**
 * Stage H (change #1 items 9–13): campaign list and detail, leads per campaign, and platform status and spend.
 * Meta and Google leads are grouped by platform campaign; website and LinkedIn leads by form. Spend and cost per lead
 * are for the advisor only (assistants see leads, not money: Q81).
 */
import { clock, istToday } from '../../lib/clock.js';
import { AppError } from '../../lib/errors.js';
import { decryptField } from '../../lib/crypto.js';
import { isDuplicateKey } from '../../lib/mongo.js';
import { Lead } from '../leads/lead.model.js';
import { Customer } from '../customers/customer.model.js';
import type { AuthContext } from '../rbac/capabilities.js';
import { can } from '../rbac/capabilities.js';
import { AdCampaign, AdCreative, Connection, LeadForm, Submission, type AdCampaignDoc, type ConnectionDoc, type FormDoc, type SubmissionDoc } from './campaign.model.js';
import { google, googleStatus, metaCampaigns, metaStatus } from './platforms.js';

const LEAD_STATES = ['IMPORTED', 'LINKED'];
const dayStartIst = (iso = istToday()) => new Date(`${iso}T00:00:00+05:30`);

/** Link a stored submission to its platform campaign and ad (created on first sight). Called inside the import. */
export async function linkCampaign(s: SubmissionDoc) {
  if (s.adCampaignId || !['META', 'GOOGLE'].includes(s.channel)) return;
  const m = (s.meta ?? {}) as { campaignId?: string | number | null; campaignName?: string | null; adId?: string | number | null; creativeId?: string | number | null; adName?: string | null; adSetName?: string | null };
  if (!m.campaignId) return;
  const ext = String(m.campaignId);
  let camp = await AdCampaign.findOne({ connectionId: s.connectionId, externalCampaignId: ext }).lean<AdCampaignDoc>();
  if (!camp) {
    try { camp = (await AdCampaign.create({ accountId: s.accountId, connectionId: s.connectionId, channel: s.channel, externalCampaignId: ext, name: m.campaignName ?? null })).toObject() as AdCampaignDoc; }
    catch (e) { if (!isDuplicateKey(e)) throw e; camp = (await AdCampaign.findOne({ connectionId: s.connectionId, externalCampaignId: ext }).lean<AdCampaignDoc>())!; }
  } else if (!camp.name && m.campaignName) await AdCampaign.updateOne({ _id: camp._id }, { $set: { name: m.campaignName } });
  let creativeId: string | null = null;
  const adExt = m.adId ?? m.creativeId;
  if (adExt) {
    const set = { ...(m.adName ? { name: m.adName } : {}), ...(m.adSetName ? { adSetName: m.adSetName } : {}) };
    const ad = await AdCreative.findOneAndUpdate({ campaignId: camp._id, externalAdId: String(adExt) }, { $setOnInsert: { accountId: s.accountId }, ...(Object.keys(set).length ? { $set: set } : {}) }, { upsert: true, new: true }).lean<{ _id: string }>();
    creativeId = ad!._id;
  }
  await Submission.updateOne({ _id: s._id }, { $set: { adCampaignId: camp._id, adCreativeId: creativeId } });
}

type Row = { id: string; kind: 'CAMPAIGN' | 'FORM'; channel: string; name: string; category?: string | null; status: string; statusReason: string | null; connectionId: string; leads: number; newToday: number; converted: number; lastLeadAt: Date | null; spend?: number | null; currency?: string | null; costPerLead?: number | null; spendSyncedAt?: Date | null; startedOn?: string | null };

/**
 * One entry per PERSON a campaign or form brought in. The KPIs, the per-day chart and the leads list all come from here,
 * so they always agree:
 *  - the same person submitting again (linked to their open lead) counts once;
 *  - a submission whose lead was deleted afterwards is not counted;
 *  - a submission linked to an existing customer counts and is listed as that customer.
 */
type Person = {
  key: string; leadId: string | null; customerId: string | null;
  firstAt: Date; lastAt: Date; submissions: number; latestSubmissionId: string; firstStatus: string; firstAdCreativeId: string | null;
  lead?: { _id: string; name: string; mobile: string; status: string; number: string };
  customer?: { _id: string; name: string; mobile: string; number: string };
};
async function people(accountId: string, match: Record<string, unknown>, since?: Date): Promise<Person[]> {
  const subs = await Submission.find({ accountId, status: { $in: LEAD_STATES }, ...match }, { leadId: 1, customerId: 1, createdAt: 1, status: 1, adCreativeId: 1 })
    .sort({ createdAt: 1 }).lean<Array<{ _id: string; leadId: string | null; customerId: string | null; createdAt: Date; status: string; adCreativeId?: string | null }>>();
  const leadIds = [...new Set(subs.map((x) => x.leadId).filter(Boolean))] as string[];
  const customerIds = [...new Set(subs.map((x) => x.customerId).filter(Boolean))] as string[];
  const [leads, customers] = await Promise.all([
    leadIds.length ? Lead.find({ accountId, _id: { $in: leadIds } }, { name: 1, mobile: 1, status: 1, number: 1 }).lean<NonNullable<Person['lead']>[]>() : [],
    customerIds.length ? Customer.find({ accountId, _id: { $in: customerIds } }, { name: 1, mobile: 1, number: 1 }).lean<NonNullable<Person['customer']>[]>() : [],
  ]);
  const leadMap = new Map(leads.map((l) => [l._id, l]));
  const customerMap = new Map(customers.map((c) => [c._id, c]));
  const byKey = new Map<string, Person>();
  for (const s of subs) {
    const leadId = s.leadId && leadMap.has(s.leadId) ? s.leadId : null;
    const customerId = !leadId && s.customerId && customerMap.has(s.customerId) ? s.customerId : null;
    if (!leadId && !customerId) continue; // the lead was deleted (or nothing was created): not counted, not listed
    const key = leadId ? `L:${leadId}` : `C:${customerId}`;
    const p = byKey.get(key);
    if (p) { p.lastAt = s.createdAt; p.submissions++; p.latestSubmissionId = s._id; continue; }
    byKey.set(key, { key, leadId, customerId, firstAt: s.createdAt, lastAt: s.createdAt, submissions: 1, latestSubmissionId: s._id, firstStatus: s.status, firstAdCreativeId: s.adCreativeId ?? null,
      lead: leadId ? leadMap.get(leadId) : undefined, customer: customerId ? customerMap.get(customerId) : undefined });
  }
  const all = [...byKey.values()];
  return since ? all.filter((x) => x.firstAt >= since) : all;
}

async function counts(accountId: string, match: Record<string, unknown>) {
  const ps = await people(accountId, match);
  const start = dayStartIst();
  return {
    leads: ps.length,
    newToday: ps.filter((x) => x.firstAt >= start).length,
    converted: ps.filter((x) => x.lead?.status === 'CONVERTED').length,
    lastLeadAt: ps.length ? new Date(Math.max(...ps.map((x) => x.lastAt.getTime()))) : null,
  };
}
const connStatus = (c: ConnectionDoc | undefined) => (c && c.status === 'CONNECTED' ? null : 'NOT_SYNCING');

async function campaignRow(ctx: AuthContext, c: AdCampaignDoc, conn: ConnectionDoc | undefined): Promise<Row> {
  const k = await counts(c.accountId, { adCampaignId: c._id });
  const row: Row = { id: c._id, kind: 'CAMPAIGN', channel: c.channel, name: c.name ?? `Campaign ${c.externalCampaignId}`, status: connStatus(conn) ?? c.platformStatus ?? 'NOT_SYNCED_YET', statusReason: connStatus(conn) ? (conn?.status === 'RECONNECT_NEEDED' ? 'Sign in again to sync' : 'Disconnected') : (c.statusReason ?? null), connectionId: c.connectionId, ...k, startedOn: c.startedOn ?? null };
  row.category = (conn as { category?: string | null } | undefined)?.category ?? null;
  if (can(ctx.role, 'campaigns.spend')) Object.assign(row, { spend: c.spendAmount ?? null, currency: c.spendCurrency ?? null, costPerLead: c.spendAmount !== null && c.spendAmount !== undefined && k.leads ? Math.round((c.spendAmount / k.leads) * 100) / 100 : null, spendSyncedAt: c.spendSyncedAt ?? null });
  return row;
}
async function formRow(f: FormDoc, conn: ConnectionDoc | undefined): Promise<Row> {
  const k = await counts(f.accountId, { formId: f._id });
  return { id: f._id, kind: 'FORM', channel: f.channel, name: f.campaignName ?? f.name, category: (conn as { category?: string | null } | undefined)?.category ?? null, status: connStatus(conn) ?? (f.active ? 'ACTIVE' : 'TURNED_OFF'), statusReason: null, connectionId: f.connectionId, ...k };
}

/** GET /campaigns: one row per platform campaign (Meta, Google) or form (website, LinkedIn); filter by channel and status. */
export async function list(ctx: AuthContext, q: { channel?: string; status?: string }) {
  const conns = new Map((await Connection.find({ accountId: ctx.accountId }).lean<ConnectionDoc[]>()).map((c) => [c._id, c]));
  const camps = await AdCampaign.find({ accountId: ctx.accountId, ...(q.channel ? { channel: q.channel } : {}) }).lean<AdCampaignDoc[]>();
  const forms = await LeadForm.find({ accountId: ctx.accountId, channel: { $in: ['WEBSITE', 'LINKEDIN'] }, ...(q.channel ? { channel: q.channel } : {}) }).lean<FormDoc[]>();
  const rows = [...await Promise.all(camps.map((c) => campaignRow(ctx, c, conns.get(c.connectionId)))), ...await Promise.all(forms.map((f) => formRow(f, conns.get(f.connectionId))))];
  return rows.filter((r) => !q.status || r.status === q.status).sort((a, b) => (b.lastLeadAt?.getTime() ?? 0) - (a.lastLeadAt?.getTime() ?? 0) || a.name.localeCompare(b.name));
}
async function load(ctx: AuthContext, id: string) {
  if (id.startsWith('adc_')) { const c = await AdCampaign.findOne({ _id: id, accountId: ctx.accountId }).lean<AdCampaignDoc>(); if (c) return { c, f: null }; }
  if (id.startsWith('lfm_')) { const f = await LeadForm.findOne({ _id: id, accountId: ctx.accountId }).lean<FormDoc>(); if (f) return { c: null, f }; }
  throw AppError.notFound();
}
/** GET /campaigns/:id: the row's KPIs, leads per day for 14 days (IST), and leads per ad. */
export async function detail(ctx: AuthContext, id: string) {
  const { c, f } = await load(ctx, id);
  const conn = await Connection.findById(c?.connectionId ?? f!.connectionId).lean<ConnectionDoc>() ?? undefined;
  const row = c ? await campaignRow(ctx, c, conn) : await formRow(f!, conn);
  const match = c ? { adCampaignId: c._id } : { formId: f!._id };
  const from = new Date(dayStartIst().getTime() - 13 * 86_400_000);
  // Same people as the KPIs: each person on the day they first came in
  const everyone = await people(ctx.accountId!, match);
  const perDay = Array.from({ length: 14 }, (_, i) => { const d = new Date(from.getTime() + i * 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10); return { date: d, leads: 0 }; });
  for (const x of everyone.filter((y) => y.firstAt >= from)) { const d = new Date(x.firstAt.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10); const day = perDay.find((p) => p.date === d); if (day) day.leads++; }
  let byAd: Array<{ adId: string; name: string | null; adSetName: string | null; leads: number }> = [];
  if (c) {
    const perAd = new Map<string, number>();
    for (const x of everyone) if (x.firstAdCreativeId) perAd.set(x.firstAdCreativeId, (perAd.get(x.firstAdCreativeId) ?? 0) + 1);
    const ads = new Map((await AdCreative.find({ campaignId: c._id }).lean<Array<{ _id: string; externalAdId: string; name: string | null; adSetName: string | null }>>()).map((a) => [a._id, a]));
    byAd = [...perAd.entries()].map(([id, n]) => { const a = ads.get(id); return { adId: a?.externalAdId ?? id, name: a?.name ?? null, adSetName: a?.adSetName ?? null, leads: n }; }).sort((a, b) => b.leads - a.leads);
  }
  return { ...row, conversionRate: row.leads ? Math.round((row.converted * 1000) / row.leads) / 10 : 0, leadsPerDay: perDay, leadsByAd: byAd };
}
/**
 * GET /campaigns/:id/leads: one row per person, newest first. kind LEAD links to the lead; kind CUSTOMER is a submission
 * whose mobile already belonged to a customer (shown so the list matches the Leads count). submissions = how many times
 * this person sent the form or ad.
 */
export async function leads(ctx: AuthContext, id: string) {
  const { c, f } = await load(ctx, id);
  const ps = await people(ctx.accountId!, c ? { adCampaignId: c._id } : { formId: f!._id });
  return ps.sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime()).slice(0, 300).map((x) => (x.lead
    ? { submissionId: x.latestSubmissionId, kind: 'LEAD', leadId: x.leadId, customerId: null, number: x.lead.number, name: x.lead.name, mobile: x.lead.mobile, leadStatus: x.lead.status, linkedToExisting: x.firstStatus === 'LINKED', submissions: x.submissions, at: x.lastAt }
    : { submissionId: x.latestSubmissionId, kind: 'CUSTOMER', leadId: null, customerId: x.customerId, number: x.customer!.number, name: x.customer!.name, mobile: x.customer!.mobile, leadStatus: null, linkedToExisting: true, submissions: x.submissions, at: x.lastAt }));
}

/**
 * Status and spend for one connection (from the 15-minute job and Sync now). Meta: the campaigns its leads came from,
 * read with the signed-in person's token. Google: every campaign in the chosen ad accounts (needs the Google sign-in).
 * Token errors are raised (the caller sets Reconnect needed); other errors are stored on the campaign.
 */
export async function syncCampaigns(conn: ConnectionDoc) {
  const now = clock.now();
  let updated = 0;
  if (conn.channel === 'META' && conn.tokenEnc) {
    const token = decryptField(conn.tokenEnc);
    for (const c of await AdCampaign.find({ connectionId: conn._id }).lean<AdCampaignDoc[]>()) {
      const r = await metaCampaigns.get(c.externalCampaignId, token);
      const st = metaStatus(r);
      const ins = (r.insights?.data ?? [])[0] as { spend?: string; account_currency?: string } | undefined;
      await AdCampaign.updateOne({ _id: c._id }, { $set: { name: r.name ?? c.name, platformStatus: st.status, statusReason: st.reason, startedOn: r.start_time ? String(r.start_time).slice(0, 10) : c.startedOn,
        spendAmount: ins?.spend !== undefined ? Number(ins.spend) : 0, spendCurrency: ins?.account_currency ?? c.spendCurrency ?? null, spendSyncedAt: now, lastSyncedAt: now, lastSyncError: null } });
      updated++;
    }
  } else if (conn.channel === 'GOOGLE' && conn.tokenEnc) {
    const access = await google.access(decryptField(conn.tokenEnc));
    for (const src of conn.sources.filter((x) => x.subscribed)) {
      for (const g of await google.campaigns(src.id, access)) {
        const st = googleStatus(g);
        await AdCampaign.updateOne({ connectionId: conn._id, externalCampaignId: g.id }, { $set: { name: g.name, platformStatus: st.status, statusReason: st.reason, startedOn: g.startDate, spendAmount: g.spend, spendCurrency: g.currency, spendSyncedAt: now, lastSyncedAt: now, lastSyncError: null }, $setOnInsert: { accountId: conn.accountId, channel: 'GOOGLE' } }, { upsert: true });
        updated++;
      }
    }
  }
  return updated;
}