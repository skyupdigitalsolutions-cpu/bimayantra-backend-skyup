/**
 * Q171 (client report, Dec 2026: the Health template upgrade kept skipping "a template draft is open", and the admin
 * panel has no screen for template drafts): catalogue:template-drafts lists open drafts and what they change, and
 * discards one on request, keeping the whole draft in the audit log; the upgrade then goes through.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetState, startTestEnv, stopTestEnv } from './helpers.js';
import { InsuranceType, TemplateVersion } from '../src/modules/catalogue/types.model.js';
import { AuditLog } from '../src/modules/audit/audit.model.js';
import { ensureStartingTypes } from '../src/modules/catalogue/types.service.js';
import { discardTemplateDraft, openTemplateDrafts, upgradeCategoryTemplates } from '../src/modules/catalogue/defaultTemplates.js';

beforeAll(startTestEnv);
afterAll(stopTestEnv);
beforeEach(resetState);

const f = (key: string, name: string, group: string, dataType: string, order: number, requiredToPublish = false) => ({ key, name, group, dataType, requiredToPublish, order });

/** Health v1 live, and an open v2 draft someone started: one feature renamed, one added, one removed. */
async function healthWithDraft(status: 'DRAFT' | 'PENDING_APPROVAL' = 'DRAFT') {
  await ensureStartingTypes();
  const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Health' }).lean<{ _id: string }>())!._id;
  const live = [f('room_rent', 'Room rent limit', 'Limits and sub-limits', 'Text', 1, true), f('ped_wait', 'Pre-existing disease waiting period', 'Waiting periods', 'Months', 2, true), f('ayush', 'AYUSH treatment', 'Coverage', 'Yes/No', 3)];
  await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, features: live, factors: [], questions: [], makerId: 'system:seed' });
  const draft = await TemplateVersion.create({ typeId, number: 2, status, isOpen: true, makerId: 'usr_admin1', factors: [], questions: [],
    features: [f('room_rent', 'Room rent cap', 'Limits and sub-limits', 'Text', 1, true), f('ped_wait', 'Pre-existing disease waiting period', 'Waiting periods', 'Months', 2, true), f('wellness', 'Wellness programme', 'Benefits', 'Text', 3)] });
  return { typeId, draftId: draft._id as string };
}

describe('open template drafts (Q171)', () => {
  it('lists the open draft: who started it, when, and what it changes against the live version', async () => {
    const { draftId } = await healthWithDraft();
    const list = await openTemplateDrafts();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ type: 'Health', draft: { id: draftId, number: 2, status: 'DRAFT', startedBy: 'usr_admin1' }, live: { number: 1, features: 3 }, features: 3,
      changes: { added: ['wellness'], removed: ['ayush'], changed: ['room_rent'] } });
    expect(list[0]!.draft.startedAt).toBeInstanceOf(Date);
  });

  it('discard: a dry run writes nothing; with apply the draft goes, is kept in the audit log, and the upgrade then runs', async () => {
    const { typeId, draftId } = await healthWithDraft();
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] })).skipped).toEqual([{ type: 'Health', reason: 'a template draft is open: publish or discard it first' }]);

    const dry = await discardTemplateDraft({ type: 'health', apply: false }); // any letter case
    expect(dry).toMatchObject({ apply: false, discarded: { type: 'Health', id: draftId, number: 2 }, reason: null });
    expect(await TemplateVersion.exists({ _id: draftId })).toBeTruthy();

    const r = await discardTemplateDraft({ type: 'Health', apply: true });
    expect(r.discarded).toMatchObject({ id: draftId });
    expect(await TemplateVersion.exists({ _id: draftId })).toBeNull();
    expect((await TemplateVersion.findOne({ typeId, status: 'ACTIVE' }).lean())!.number).toBe(1); // the live version is not touched
    const log = await AuditLog.findOne({ entityId: draftId, action: 'TEMPLATE_DRAFT_DISCARDED' }).lean<{ before: { features: Array<{ key: string }>; makerId: string } }>();
    expect(log!.before.makerId).toBe('usr_admin1');
    expect(log!.before.features.map((x) => x.key)).toEqual(['room_rent', 'ped_wait', 'wellness']);

    const up = await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] });
    expect(up.upgraded[0]).toMatchObject({ type: 'Health', from: 1, to: 2 });
    expect(await openTemplateDrafts()).toEqual([]);
  });

  it('a draft waiting for approval can be discarded too; a type without a draft, or an unknown type, says so', async () => {
    await healthWithDraft('PENDING_APPROVAL');
    expect((await discardTemplateDraft({ type: 'Health', apply: true })).discarded).toMatchObject({ status: 'PENDING_APPROVAL' });
    expect(await discardTemplateDraft({ type: 'Health', apply: true })).toMatchObject({ discarded: null, reason: 'Health has no open template draft' });
    expect(await discardTemplateDraft({ type: 'Pet insurance', apply: true })).toMatchObject({ discarded: null, reason: 'No SkyUp type named "Pet insurance"' });
  });

  it('a draft saved by older code without factors or questions is listed and discarded (server report, Dec 2026)', async () => {
    await ensureStartingTypes();
    const typeId = (await InsuranceType.findOne({ ownerAccountId: null, name: 'Health' }).lean<{ _id: string }>())!._id;
    await TemplateVersion.create({ typeId, number: 1, status: 'ACTIVE', isOpen: null, features: [f('room_rent', 'Room rent limit', 'Limits and sub-limits', 'Text', 1, true)], factors: [], questions: [], makerId: 'system:seed' });
    // written straight to the collection, as older code left it: no factors, no questions
    await TemplateVersion.collection.insertOne({ _id: 'tpl_old_draft' as never, typeId, number: 2, status: 'DRAFT', isOpen: true, makerId: 'usr_admin1', createdAt: new Date('2026-10-01T10:00:00Z'),
      features: [f('room_rent', 'Room rent limit', 'Limits and sub-limits', 'Text', 1, true), f('wellness', 'Wellness programme', 'Benefits', 'Text', 2)] });
    expect((await openTemplateDrafts())[0]).toMatchObject({ type: 'Health', features: 2, factors: 0, questions: 0, changes: { added: ['wellness'], removed: [], changed: [] } });
    expect((await discardTemplateDraft({ type: 'Health', apply: true })).discarded).toMatchObject({ id: 'tpl_old_draft' });
    expect((await AuditLog.findOne({ entityId: 'tpl_old_draft', action: 'TEMPLATE_DRAFT_DISCARDED' }).lean<{ before: { factors: unknown[] } }>())!.before.factors).toEqual([]);
    expect((await upgradeCategoryTemplates({ apply: true, forms: ['HEALTH'] })).upgraded[0]).toMatchObject({ type: 'Health', from: 1 });
  });
});