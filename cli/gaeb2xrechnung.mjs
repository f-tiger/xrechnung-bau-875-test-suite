#!/usr/bin/env node
// Usage: node cli/gaeb2xrechnung.mjs <lv.x86> <job.json> [-o out.xml] [--json]
import { readFileSync, writeFileSync } from 'node:fs';
import { gaebToXRechnung, GaebError, BillingError } from '../src/index.mjs';
import { fmtCents } from '../src/decimal.mjs';

const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const out = outIdx >= 0 ? args[outIdx + 1] : null;
const positional = args.filter((a, i) => !a.startsWith('-') && (outIdx < 0 || i !== outIdx + 1));
if (positional.length < 2) {
  console.error('Usage: gaeb2xrechnung <lv.x86|x84> <job.json> [-o rechnung.xml] [--json]');
  process.exit(2);
}
try {
  const { xml, model, boq } = gaebToXRechnung(readFileSync(positional[0], 'utf8'), JSON.parse(readFileSync(positional[1], 'utf8')));
  if (out) writeFileSync(out, xml);
  else if (!args.includes('--json')) process.stdout.write(xml);
  const t = model.totals;
  const summary = {
    invoice: model.number,
    type: `${model.typeCode} ${model.typeLabel}`,
    mode: model.mode,
    lines: model.lines.length,
    net: fmtCents(t.lineCents),
    allowance: fmtCents(t.allowanceCents),
    taxExclusive: fmtCents(t.taxExclusiveCents),
    vat: fmtCents(t.vatCents),
    gross: fmtCents(t.taxInclusiveCents),
    prepaid: fmtCents(t.prepaidCents),
    payable: fmtCents(t.payableCents),
    progressPercent: model.report.progressPercent,
    warnings: [...boq.warnings, ...model.warnings].map((w) => w.message),
  };
  if (args.includes('--json')) console.log(JSON.stringify(summary, null, 2));
  else console.error(JSON.stringify(summary, null, 2));
} catch (e) {
  if (e instanceof GaebError || e instanceof BillingError) {
    console.error(`FEHLER:\n${e.message}`);
    process.exit(1);
  }
  throw e;
}
