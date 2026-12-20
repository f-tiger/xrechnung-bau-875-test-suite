// GAEB DA XML 3.x parser (X83 / X84 / X86 and compatible phases).
// Extracts the bill of quantities (Leistungsverzeichnis) as a flat item list with
// ordinal numbers (OZ), short texts, quantities, units and unit prices.
// Runs in Node and in the browser (no Node-only APIs).

import { XMLParser } from 'fast-xml-parser';
import { parseDec, mulToCents, toCents, fmtCents } from './decimal.mjs';

const ARRAY_TAGS = new Set(['BoQCtgy', 'Item', 'Itemlist', 'BoQBkdn', 'p', 'span', 'Total', 'Remark', 'MarkupItem']);

function asArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function textOf(node) {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  let out = '';
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('@_')) continue;
    if (k === 'br') {
      out += '\n';
      continue;
    }
    const t = textOf(v);
    if (!t) continue;
    out += (k === 'p' && out ? '\n' : out && !out.endsWith(' ') && !out.endsWith('\n') ? ' ' : '') + t;
  }
  return out;
}

function clean(s) {
  return s
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function shortTextOf(item) {
  const ct = item?.Description?.CompleteText;
  const outline = ct?.OutlineText?.OutlTxt?.TextOutlTxt ?? ct?.OutlineText?.OutlTxt ?? ct?.OutlineText;
  let t = clean(textOf(outline));
  if (!t) t = clean(textOf(item?.Description?.OutlineText ?? item?.Description?.CompleteText?.DetailTxt)).split('\n')[0] ?? '';
  return t;
}

function longTextOf(item) {
  const d = item?.Description?.CompleteText?.DetailTxt;
  return clean(textOf(d?.Text ?? d));
}

function strVal(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') return v['#text'] !== undefined ? String(v['#text']).trim() : null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

export class GaebError extends Error {}

export function detectGaebFormat(text) {
  const head = text.slice(0, 4000);
  if (/<GAEB[\s>]/.test(head)) {
    const ns = /xmlns(?::\w+)?="(http:\/\/www\.gaeb\.de\/GAEB_DA_XML\/DA(\d{2})\/([\d.]+))"/.exec(head);
    return { kind: 'gaeb-xml', namespace: ns?.[1] ?? null, nsPhase: ns?.[2] ?? null, nsVersion: ns?.[3] ?? null };
  }
  if (/^\s*00/.test(head) && /\r?\n/.test(head) && !head.includes('<')) return { kind: 'gaeb-90-2000-ascii' };
  return { kind: 'unknown' };
}

export function parseGaeb(text, { requirePrices = true } = {}) {
  if (typeof text !== 'string') throw new GaebError('GAEB input must be a string');
  const fmt = detectGaebFormat(text);
  if (fmt.kind === 'gaeb-90-2000-ascii') {
    throw new GaebError('GAEB 90 / GAEB 2000 (ASCII D8x/P8x) wird nicht unterstützt. Bitte als GAEB DA XML (X84/X86) exportieren.');
  }
  if (fmt.kind !== 'gaeb-xml') throw new GaebError('Keine GAEB-DA-XML-Datei erkannt (Wurzelelement <GAEB> fehlt).');

  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    isArray: (name) => ARRAY_TAGS.has(name),
  });
  let doc;
  try {
    doc = parser.parse(text);
  } catch (e) {
    throw new GaebError(`XML nicht lesbar: ${e.message}`);
  }
  const gaeb = doc.GAEB;
  if (!gaeb) throw new GaebError('Wurzelelement <GAEB> fehlt.');
  const award = gaeb.Award;
  if (!award) throw new GaebError('Element <Award> fehlt – keine LV-Datei (X8x).');
  const dp = strVal(award.DP) ?? fmt.nsPhase;
  const boq = award.BoQ;
  if (!boq) throw new GaebError('Element <BoQ> (Leistungsverzeichnis) fehlt.');

  const warnings = [];
  const items = [];
  const seen = new Set();

  const currency =
    strVal(award.AwardInfo?.Cur) ?? strVal(gaeb.PrjInfo?.Cur) ?? strVal(boq.BoQInfo?.Cur) ?? null;

  function walk(body, ozParts, path) {
    if (!body) return;
    for (const ctgy of asArray(body.BoQCtgy)) {
      const part = String(ctgy['@_RNoPart'] ?? '').trim();
      const label = clean(textOf(ctgy.LblTx));
      walk(ctgy.BoQBody, part ? [...ozParts, part] : ozParts, [...path, label]);
    }
    for (const list of asArray(body.Itemlist)) {
      for (const item of asArray(list.Item)) {
        const part = String(item['@_RNoPart'] ?? '').trim();
        const parts = part ? [...ozParts, part] : ozParts;
        const oz = parts.join('.');
        const idx = items.length;
        const qty = strVal(item.Qty);
        const qu = strVal(item.QU);
        const up = strVal(item.UP);
        const it = strVal(item.IT);
        const provis = strVal(item.Provis);
        const alternative = item.ALNSerNo !== undefined || item.ALNGroupNo !== undefined;
        const lumpSum = /^yes$/i.test(strVal(item.LumpSumItem) ?? '');
        const notAppl = /^yes$/i.test(strVal(item.NotAppl) ?? '');
        const qtyTbd = /^yes$/i.test(strVal(item.QtyTBD) ?? '');
        const rec = {
          index: idx,
          oz,
          ozParts: parts,
          shortText: shortTextOf(item),
          longText: longTextOf(item),
          path,
          qty,
          qu,
          up,
          it,
          provisional: provis ? provis : null,
          alternative,
          lumpSum,
          notApplicable: notAppl,
          qtyToBeDetermined: qtyTbd,
          computedTotalCents: null,
        };
        if (!oz) warnings.push({ code: 'OZ_MISSING', index: idx, message: `Position #${idx + 1} ohne Ordnungszahl (RNoPart).` });
        if (seen.has(oz)) warnings.push({ code: 'OZ_DUPLICATE', oz, message: `Ordnungszahl ${oz} kommt mehrfach vor.` });
        seen.add(oz);
        for (const [k, v] of [
          ['qty', qty],
          ['up', up],
          ['it', it],
        ]) {
          if (v !== null) {
            try {
              parseDec(v);
            } catch {
              warnings.push({ code: 'NUMBER_INVALID', oz, message: `${oz}: ungültige Zahl in ${k}: "${v}"` });
              rec[k] = null;
            }
          }
        }
        if (rec.qty !== null && rec.up !== null) {
          rec.computedTotalCents = mulToCents(rec.qty, rec.up);
          if (rec.it !== null && toCents(rec.it) !== rec.computedTotalCents) {
            warnings.push({
              code: 'IT_MISMATCH',
              oz,
              message: `${oz}: Gesamtbetrag ${rec.it} ≠ Menge × EP = ${fmtCents(rec.computedTotalCents)}`,
            });
          }
        }
        items.push(rec);
      }
    }
  }
  walk(boq.BoQBody, [], []);

  if (items.length === 0) throw new GaebError('Das Leistungsverzeichnis enthält keine Positionen.');
  const priced = items.filter((x) => x.up !== null);
  if (requirePrices && priced.length === 0) {
    throw new GaebError(
      `Keine Einheitspreise gefunden (Datenaustauschphase ${dp ?? '?'}). Für die Abrechnung wird ein bepreistes LV benötigt: X84 (Angebot) oder X86 (Auftrag).`,
    );
  }

  // Contract total = sum of normal items (excluding Bedarfs-/Eventual- and Alternativpositionen).
  let computed = 0n;
  for (const x of items) {
    if (x.computedTotalCents === null) continue;
    if (x.alternative || x.notApplicable) continue;
    if (x.provisional && !/withtotal/i.test(x.provisional)) continue;
    computed += x.computedTotalCents;
  }
  const declaredRaw = strVal(asArray(boq.BoQInfo?.Totals?.Total)[0]) ?? strVal(asArray(boq.BoQBody?.Totals?.Total)[0]);
  let declaredCents = null;
  if (declaredRaw !== null) {
    try {
      declaredCents = toCents(declaredRaw);
      if (declaredCents !== computed) {
        warnings.push({
          code: 'TOTAL_MISMATCH',
          message: `LV-Summe laut Datei ${fmtCents(declaredCents)} ≠ berechnet ${fmtCents(computed)} (Nachlässe/Zuschläge werden nicht ausgewertet).`,
        });
      }
    } catch {
      warnings.push({ code: 'NUMBER_INVALID', message: `Ungültige LV-Summe "${declaredRaw}"` });
    }
  }

  return {
    format: fmt,
    phase: dp,
    version: strVal(gaeb.GAEBInfo?.Version) ?? fmt.nsVersion,
    project: {
      name: strVal(gaeb.PrjInfo?.NamePrj),
      label: clean(textOf(gaeb.PrjInfo?.LblPrj)),
    },
    boqName: clean(textOf(boq.BoQInfo?.LblTx ?? boq.BoQInfo?.Name)),
    currency,
    items,
    totals: { computedCents: computed, declaredCents },
    warnings,
  };
}
