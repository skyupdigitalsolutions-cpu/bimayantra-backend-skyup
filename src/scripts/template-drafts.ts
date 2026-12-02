/**
 * Q171: open feature-template drafts of SkyUp types (the admin panel has no screen for them; an open draft stops
 * catalogue:upgrade-templates for its type).
 *   npm run catalogue:template-drafts                                   # list the open drafts and what they change
 *   npm run catalogue:template-drafts -- --discard Health               # dry run: what would be discarded
 *   npm run catalogue:template-drafts -- --discard Health --apply       # discard it (kept in the audit log)
 */
import { connectMongo, disconnectMongo } from '../lib/mongo.js';
import { discardTemplateDraft, openTemplateDrafts } from '../modules/catalogue/defaultTemplates.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply') || process.env.npm_config_apply === 'true';
const at = args.indexOf('--discard');
const type = at >= 0 ? args.slice(at + 1).filter((a) => !a.startsWith('--')).join(' ') : null;
await connectMongo();
if (type) {
  const r = await discardTemplateDraft({ type, apply });
  console.log(JSON.stringify(r, null, 2));
  if (r.discarded && !apply) console.log('\nDry run: nothing was written. Run again with --apply to discard it.');
} else {
  const drafts = await openTemplateDrafts();
  console.log(JSON.stringify(drafts, null, 2));
  if (!drafts.length) console.log('\nNo open template drafts.');
}
await disconnectMongo();