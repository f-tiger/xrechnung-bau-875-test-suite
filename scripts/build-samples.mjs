#!/usr/bin/env node
// Regenerates samples/xrechnung/*.xml from samples/gaeb/*.x86 + samples/jobs/*.json
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { gaebToXRechnung } from '../src/index.mjs';
import { fmtCents } from '../src/decimal.mjs';

const root = new URL('..', import.meta.url).pathname;
const gaeb = readFileSync(join(root, 'samples/gaeb/beispiel-rohbau.x86'), 'utf8');
const outDir = join(root, 'samples/xrechnung');
mkdirSync(outDir, { recursive: true });
const rows = [];
for (const f of readdirSync(join(root, 'samples/jobs')).filter((x) => x.endsWith('.json')).sort()) {
  const job = JSON.parse(readFileSync(join(root, 'samples/jobs', f), 'utf8'));
  const { xml, model } = gaebToXRechnung(gaeb, job);
  const name = basename(f, '.json') + '.xml';
  writeFileSync(join(outDir, name), xml);
  const t = model.totals;
  rows.push({ file: name, type: model.typeCode, mode: model.mode, vat: model.vat.category, lines: model.lines.length, net: fmtCents(t.lineCents), allowance: fmtCents(t.allowanceCents), vatAmount: fmtCents(t.vatCents), gross: fmtCents(t.taxInclusiveCents), prepaid: fmtCents(t.prepaidCents), payable: fmtCents(t.payableCents) });
}
console.table(rows);
