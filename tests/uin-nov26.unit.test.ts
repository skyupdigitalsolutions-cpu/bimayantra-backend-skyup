/**
 * Q169 (client report, Nov 2026: HDFC ERGO Travel read as UIN "TRAVELINSURANCE-IRDA/NL-HLT/…", then refused): the UIN
 * is read without the product name in front, in the current style and in IRDA's older style, and the UIN rule accepts
 * the older style. Lines are as printed on the brochures the client sent.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { extractUin, readDetails } from '../src/modules/catalogue/ocr.service.js';
import { uin } from '../src/lib/fields.js';

describe('reading the UIN from a brochure line', () => {
  it.each([
    ['HDFC Ltd and ERGO International AG and used by the Company under license. UIN: Travel Insurance - IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14. UID No. 2899.', 'IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14'],
    ['Product Name: TravelAssure | Product UIN: NBHTIOP26043V022526', 'NBHTIOP26043V022526'],
    ['TATA AIG Travel Insurance - International Plus UIN: TATTIOP25045V022425', 'TATTIOP25045V022425'],
    ['IRDAI Reg. No. 115. Product Name: TripSecure+ UIN : ICITIOP27060V032627. CIN L67200MH2000PLC129408.', 'ICITIOP27060V032627'],
    ['CIN:U66000DL2007PLC161503 UAN:26077638 UIN:CHIHLIP26048V022526', 'CHIHLIP26048V022526'],
    ['CORONA KAVACH POLICY-CARE HEALTH INSURANCE - UIN: RHIHLIP21087V012021', 'RHIHLIP21087V012021'],
    ['My Home Insurance All Risk Policy • UIN: IRDAN113RP0002V03201415', 'IRDAN113RP0002V03201415'],
    ['UIN: IRDAN144RP0002V01201617', 'IRDAN144RP0002V01201617'],
    ['UIN 2427II. Website : www.icicilombard.com.', '2427II'],
    ['Old print with spaces: IRDA / NL-HLT / HDFC-ERGOGI / PT / V.I / 124 / 13-14.', 'IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14'],
  ])('%s', (line, expected) => {
    expect(extractUin(line)).toBe(expected);
  });

  it('lines without a UIN give nothing (a CIN, a registration number or a product name is not a UIN)', () => {
    expect(extractUin('CIN: U66030MH2007PLC177117. Registered & Corporate Office')).toBeNull();
    expect(extractUin('IRDAI Reg. No.146.')).toBeNull();
    expect(extractUin('UIN: Home Insurance')).toBeNull(); // the code is on the next line
    expect(extractUin('Travel Insurance - International Plus')).toBeNull();
  });
});

describe('cleaning the AI\'s answer for the UIN', () => {
  it.each([
    ['Travel Insurance - IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14', 'IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14'],
    ['Home Insurance (Revision) - Multi Year Policy - HDE-OT-P14-70-V02-13-14. UID No. 7428.', 'HDE-OT-P14-70-V02-13-14'],
    ['ICIHLIP23144V072223', 'ICIHLIP23144V072223'],
    ['UIN: 2427II', '2427II'],
    ['2427II', '2427II'],
  ])('%s', (answer, expected) => {
    expect(extractUin(answer, true)).toBe(expected);
  });

  it('a product name alone is not taken as a UIN', () => {
    expect(extractUin('Travel Insurance', true)).toBeNull();
    expect(extractUin('Health Elite Plus', true)).toBeNull();
  });
});

describe('the UIN rule (FLD-31)', () => {
  const check = (v: string) => { const r = z.object({ uin: uin() }).safeParse({ uin: v }); return r.success ? r.data.uin : (r.error.issues[0]!.message); };
  it('accepts the current style, the older IRDA style and short codes, uppercased without spaces', () => {
    expect(check('icihlip23144v072223')).toBe('ICIHLIP23144V072223');
    expect(check('IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14')).toBe('IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14'); // 40 characters
    expect(check('IRDA / NL-HLT / HDFC-ERGOGI / PT / V.I / 124 / 13-14')).toBe('IRDA/NL-HLT/HDFC-ERGOGI/PT/V.I/124/13-14');
    expect(check('HDE-OT-P14-70-V02-13-14')).toBe('HDE-OT-P14-70-V02-13-14');
    expect(check('2427II')).toBe('2427II');
  });
  it('refuses other characters, a leading or trailing / - ., and lengths outside 3–60', () => {
    for (const bad of ['UIN#123', '/IRDA/NL', 'ICIHLIP23144V072223.', 'AB', 'X'.repeat(61), 'Travel Insurance, IRDA']) expect(check(bad), bad).toBe('VAL-37');
  });
});

describe('reading the UIN from whole brochure pages (line breaks as the PDFs print them)', () => {
  const uinOf = (text: string) => readDetails([{ number: 7, text, confidence: 0.95 }]).find((r) => r.key === 'uin')?.value ?? null;
  it('HDFC ERGO Travel: the UIN broken after "P-" is joined: IRDA/NL-HLT/HDFC-ERGOGI/P-T/V.I/124/13-14', () => {
    expect(uinOf([
      'HDFC ERGO General Insurance Company Limited. IRDAI Reg. No.146. CIN: U66030MH2007PLC177117. Registered & Corporate Office: 1st',
      'HDFC Ltd and ERGO International AG and used by the Company under license. UIN: Travel Insurance - IRDA/NL-HLT/HDFC-ERGOGI/P-',
      'T/V.I/124/13-14. UID No. 2899.',
    ].join('\n'))).toBe('IRDA/NL-HLT/HDFC-ERGOGI/P-T/V.I/124/13-14');
  });
  it('HDFC ERGO Home: "UIN: Home Insurance" with the code on the next line', () => {
    expect(uinOf([
      'ERGO International AG and used by the Company under license. UIN: Home Insurance',
      '(Revision) - Multi Year Policy - HDE-OT-P14-70-V02-13-14. UID No. 7428.',
    ].join('\n'))).toBe('HDE-OT-P14-70-V02-13-14');
  });
  it('a current-style UIN on its own line is read as before', () => {
    expect(uinOf('Product Name: TravelAssure | Product UIN: NBHTIOP26043V022526')).toBe('NBHTIOP26043V022526');
  });
});