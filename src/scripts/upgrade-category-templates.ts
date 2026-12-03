/**
 * Health v2, Home v2, Travel v2, Term Life v2, Motor v2, Life Savings v2 and Personal Accident v2 (OPEN-QUESTIONS
 * Q162, Q167, Q168, Q170, Q173, Q174, Q175): give the live Health, Home, Travel, Term Life, Motor (car and two-wheeler),
 * Life Savings and Personal Accident templates the new default features. For each, a new template version is made ACTIVE
 * with every feature it already has (admin edits kept) plus the missing ones; the earlier version is RETIRED, as an
 * approval does.
 * Published products are not changed; drafts move on their next edit.
 * Dry run unless --apply is given. Safe to run again (types already up to date are skipped).
 *   npm run catalogue:upgrade-templates             # report only
 *   npm run catalogue:upgrade-templates -- --apply  # write  (PowerShell: '--' in quotes)
 */
import { connectMongo, disconnectMongo } from '../lib/mongo.js';
import { upgradeCategoryTemplates } from '../modules/catalogue/defaultTemplates.js';

// npm_config_apply: PowerShell can drop the `--`, and npm then keeps --apply for itself
const apply = process.argv.includes('--apply') || process.env.npm_config_apply === 'true';
await connectMongo();
const report = await upgradeCategoryTemplates({ apply, forms: ['HEALTH', 'HOME', 'TRAVEL', 'TERM_LIFE', 'MOTOR_CAR', 'MOTOR_TWO_WHEELER', 'LIFE_SAVINGS', 'PERSONAL_ACCIDENT'] });
console.log(JSON.stringify(report, null, 2));
if (!apply) console.log('\nDry run: nothing was written. Run again with --apply to write.');
await disconnectMongo();