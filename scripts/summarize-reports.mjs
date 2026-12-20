#!/usr/bin/env node
// Summarize KoSIT validator report XML files: acceptance + failed assertions (errors/warnings).
// Usage: node scripts/summarize-reports.mjs out/*-report.xml   (exit 1 if any report is rejected or has errors)
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { XMLParser } from 'fast-xml-parser';

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
let failed = 0;
const results = [];
for (const f of process.argv.slice(2)) {
  const xml = readFileSync(f, 'utf8');
  const doc = parser.parse(xml);
  const rep = doc.report;
  const accept = rep?.assessment?.accept !== undefined;
  const msgs = [];
  // Collect schematron failed-asserts and XSD messages anywhere in the report
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    for (const [k, v] of Object.entries(n)) {
      if (k === 'failed-assert') {
        for (const a of Array.isArray(v) ? v : [v]) {
          msgs.push({ level: a['@_flag'] ?? 'error', id: a['@_id'], text: String(a.text?.['#text'] ?? a.text ?? '').replace(/\s+/g, ' ').trim() });
        }
      } else if (k === 'message' && v && typeof v === 'object') {
        for (const m of Array.isArray(v) ? v : [v]) {
          msgs.push({ level: m['@_level'] ?? 'error', id: m['@_code'] ?? 'xsd', text: String(m['#text'] ?? '').replace(/\s+/g, ' ').trim() });
        }
      } else walk(v);
    }
  };
  walk(rep);
  const errors = msgs.filter((m) => /error|fatal/i.test(m.level));
  const warnings = msgs.filter((m) => /warn/i.test(m.level));
  if (!accept || errors.length) failed++;
  results.push({ file: basename(f), accepted: accept, errors: errors.length, warnings: warnings.length, messages: msgs });
}
for (const r of results) {
  console.log(`${r.accepted ? 'ACCEPT' : 'REJECT'}  ${r.file}  errors=${r.errors} warnings=${r.warnings}`);
  for (const m of r.messages) console.log(`   [${m.level}] ${m.id}: ${m.text.slice(0, 300)}`);
}
process.exit(failed ? 1 : 0);
