import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGaeb, computeInvoice, toUbl, BillingError, GaebError } from '../src/index.mjs';
import { roundHalfUp, parseDec, fmtDec, percentOfCents, mulToCents, fmtCentsDE } from '../src/decimal.mjs';

const root = new URL('..', import.meta.url).pathname;
const gaebText = readFileSync(root + 'samples/gaeb/beispiel-rohbau.x86', 'utf8');
const job = (n) => JSON.parse(readFileSync(root + `samples/jobs/${n}.json`, 'utf8'));
const boq = parseGaeb(gaebText);

test('decimal: commercial rounding half away from zero', () => {
  assert.equal(fmtDec(roundHalfUp(parseDec('2.345'), 2)), '2.35');
  assert.equal(fmtDec(roundHalfUp(parseDec('-2.345'), 2)), '-2.35');
  assert.equal(fmtDec(roundHalfUp(parseDec('2.3449'), 2)), '2.34');
  assert.equal(percentOfCents(1751439n, '19'), 332773n); // 3327.7341 -> 3327.73
  assert.equal(percentOfCents(1843620n, '5'), 92181n); // 921.81
  assert.equal(percentOfCents(100n, '7.5'), 8n); // 0.075 -> 0.08
  assert.equal(mulToCents('395.500', '18.40'), 727720n);
  assert.equal(mulToCents('0.333', '0.015'), 0n);
  assert.equal(fmtCentsDE(123456789n), '1.234.567,89');
  assert.throws(() => parseDec('1.234,56'));
});

test('gaeb: parses synthetic X86', () => {
  assert.equal(boq.phase, '86');
  assert.equal(boq.items.length, 9);
  assert.equal(boq.items[2].oz, '01.0030');
  assert.equal(boq.items[2].shortText, 'Baugrube ausheben');
  assert.equal(boq.items[3].provisional, 'WithoutTotal');
  assert.equal(boq.totals.computedCents, 6479125n);
  assert.equal(boq.totals.declaredCents, 6479125n);
  assert.deepEqual(boq.warnings, []);
});

test('gaeb: rejects X83 without prices, GAEB 2000 ASCII and non-GAEB XML', () => {
  const x83 = gaebText.replace(/<UP>[^<]*<\/UP>/g, '').replace(/<IT>[^<]*<\/IT>/g, '').replace('<DP>86</DP>', '<DP>83</DP>');
  assert.throws(() => parseGaeb(x83), (e) => e instanceof GaebError && /X84|X86/.test(e.message));
  assert.throws(() => parseGaeb('00 GAEB 2000\r\n01 xyz\r\n'), /GAEB 2000/);
  assert.throws(() => parseGaeb('<foo/>'), GaebError);
});

test('gaeb: flags IT mismatch and duplicate OZ', () => {
  const bad = gaebText.replace('<IT>1617.00</IT>', '<IT>1617.01</IT>').replace('RNoPart="0050"', 'RNoPart="0040"');
  const r = parseGaeb(bad);
  const codes = r.warnings.map((w) => w.code);
  assert.ok(codes.includes('IT_MISMATCH'));
  assert.ok(codes.includes('OZ_DUPLICATE'));
  assert.ok(!codes.includes('TOTAL_MISMATCH')); // total is computed from Qty × UP, not from IT
  const r2 = parseGaeb(gaebText.replace('<Total>64791.25</Total>', '<Total>64791.26</Total>'));
  assert.deepEqual(r2.warnings.map((w) => w.code), ['TOTAL_MISMATCH']);
});

test('875 #1: cumulative, retention allowance, exact totals', () => {
  const m = computeInvoice(boq, job('01-875-abschlag-1'));
  assert.equal(m.totals.lineCents, 1843620n);
  assert.equal(m.totals.allowanceCents, 92181n);
  assert.equal(m.totals.taxExclusiveCents, 1751439n);
  assert.equal(m.totals.vatCents, 332773n);
  assert.equal(m.totals.taxInclusiveCents, 2084212n);
  assert.equal(m.totals.payableCents, 2084212n);
  assert.ok(m.warnings.some((w) => w.code === 'OVER_QTY'));
  assert.equal(m.attachments.length, 1); // Leistungsstand only, no deductions yet
});

test('875 #2: BT-115 = BT-112 - BT-113, BG-3 references, deduction attachment', () => {
  const m = computeInvoice(boq, job('02-875-abschlag-2'));
  const t = m.totals;
  assert.equal(t.taxInclusiveCents, 4770422n);
  assert.equal(t.prepaidCents, 2084212n);
  assert.equal(t.payableCents, t.taxInclusiveCents - t.prepaidCents);
  assert.equal(t.payableCents, 2686210n);
  assert.deepEqual(m.billingReferences, [{ number: 'AR-2026-117-01', issueDate: '2026-04-02' }]);
  assert.equal(m.attachments[0].filename, 'Abzug-Teilentgelte.csv');
  assert.match(m.attachments[0].content, /AR-2026-117-01;2026-04-02;2026-04-20;17\.514,39;3\.327,73;20\.842,12/);
  assert.ok(m.notes.some((n) => n.includes('Vorauszahlungsbetrag (BT-113)')));
  const xml = toUbl(m);
  assert.match(xml, /<cbc:InvoiceTypeCode>875<\/cbc:InvoiceTypeCode>/);
  assert.match(xml, /<cbc:PrepaidAmount currencyID="EUR">20842.12<\/cbc:PrepaidAmount>/);
});

test('877: retention is a payment note only and does not reduce BT-109/BT-115', () => {
  const m = computeInvoice(boq, job('03-877-schlussrechnung'));
  assert.equal(m.allowances.length, 0);
  assert.equal(m.totals.allowanceCents, 0n);
  assert.equal(m.report.retention.mode, 'note');
  assert.equal(m.report.retention.amountCents, percentOfCents(m.totals.taxInclusiveCents, '5'));
  assert.ok(m.notes.some((n) => n.includes('§ 14 Abs. 5 S. 2 UStG')));
  assert.equal(m.billingReferences.length, 2);
  assert.ok(m.warnings.some((w) => w.code === 'PROVISIONAL'));
  assert.equal(m.totals.payableCents, m.totals.taxInclusiveCents - m.totals.prepaidCents);
});

test('§ 13b: category AE, 0 %, vatex-eu-ae, buyer VAT ID required', () => {
  const j = job('04-875-paragraph-13b');
  const m = computeInvoice(boq, j);
  assert.equal(m.vat.category, 'AE');
  assert.equal(m.totals.vatCents, 0n);
  const xml = toUbl(m);
  assert.match(xml, /<cbc:TaxExemptionReasonCode>vatex-eu-ae<\/cbc:TaxExemptionReasonCode>/);
  delete j.buyer.vatId;
  assert.throws(() => computeInvoice(boq, j), (e) => e instanceof BillingError && e.errors.some((x) => x.code === 'BT-48'));
});

test('increment (Restrechnung): only quantity deltas are invoiced', () => {
  const m = computeInvoice(boq, job('05-877-restrechnung-increment'));
  const ids = m.lines.map((l) => [l.id, l.quantity]);
  assert.deepEqual(ids, [
    ['02.0030', '2.08'],
    ['02.0040', '198.4'],
    ['02.0050', '55'],
  ]);
  assert.equal(m.totals.prepaidCents, 0n);
  assert.equal(m.totals.lineCents, 307840n + 1919520n + 131450n);
});

test('errors: unknown OZ, missing BT-10, unknown unit, negative payable', () => {
  const j1 = job('01-875-abschlag-1');
  j1.cumulative['99.9999'] = '1';
  assert.throws(() => computeInvoice(boq, j1), (e) => e.errors.some((x) => x.code === 'OZ_UNKNOWN'));
  const j2 = job('01-875-abschlag-1');
  delete j2.invoice.buyerReference;
  assert.throws(() => computeInvoice(boq, j2), (e) => e.errors.some((x) => x.code === 'BT-10'));
  const strange = parseGaeb(gaebText.replace('<QU>psch</QU>', '<QU>Fuhre</QU>'));
  assert.throws(() => computeInvoice(strange, job('01-875-abschlag-1')), (e) => e.errors.some((x) => x.code === 'UNIT_UNKNOWN'));
  const j3 = job('01-875-abschlag-1');
  j3.unitOverrides = {};
  j3.previousPayments = [{ number: 'X', issueDate: '2026-01-01', net: '99999', vat: '0' }];
  assert.throws(() => computeInvoice(boq, j3), (e) => e.errors.some((x) => x.code === 'NEGATIVE_PAYABLE'));
});

test('ubl: XML escaping of special characters', () => {
  const j = job('01-875-abschlag-1');
  j.buyer.name = 'Bau & Söhne <GmbH> "Test"';
  const xml = toUbl(computeInvoice(boq, j));
  assert.match(xml, /Bau &amp; Söhne &lt;GmbH&gt; &quot;Test&quot;/);
});
