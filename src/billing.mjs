// Construction billing engine (Bauabrechnung) for XRechnung:
//  - 875 Abschlagsrechnung (Bauleistung), 876 Teilschlussrechnung, 877 Schlussrechnung
//  - cumulative mode: invoice the cumulative Leistungsstand, deduct prior paid gross amounts in BT-113
//  - increment mode ("Restrechnung"): invoice only the quantity delta since the previous invoice
//  - Sicherheitseinbehalt as document-level allowance (875/876) or as payment note only (877)
//  - VAT standard (S) or reverse charge § 13b UStG (AE)
// All amounts are BigInt cents. No floating point.

import { parseDec, cmp, sub, fmtDec, normDec, mulToCents, toCents, percentOfCents, fmtCents, fmtCentsDE } from './decimal.mjs';
import { mapUnit } from './units.mjs';
import { toBase64Utf8 } from './base64.mjs';

export const TYPE_CODES = {
  875: 'Abschlagsrechnung (Bauleistung)',
  876: 'Teilschlussrechnung (Bauleistung)',
  877: 'Schlussrechnung (Bauleistung)',
};

export class BillingError extends Error {
  constructor(errors) {
    super(errors.map((e) => e.message).join('\n'));
    this.errors = errors;
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function req(errors, cond, code, message) {
  if (!cond) errors.push({ code, message });
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csv(rows) {
  return '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

function deQty(str) {
  return String(str).replace('.', ',');
}

/**
 * @param {object} boq  result of parseGaeb()
 * @param {object} job  billing job (see README / samples/jobs/*.json)
 */
export function computeInvoice(boq, job) {
  const errors = [];
  const warnings = [];
  const inv = job.invoice ?? {};
  const typeCode = String(inv.typeCode ?? '875');
  const mode = job.mode ?? 'cumulative';
  const currency = inv.currency ?? boq?.currency ?? 'EUR';

  req(errors, TYPE_CODES[typeCode], 'TYPE', `Rechnungsart ${typeCode} nicht unterstützt (875, 876, 877).`);
  req(errors, ['cumulative', 'increment'].includes(mode), 'MODE', `Abrechnungsmodus "${mode}" unbekannt (cumulative | increment).`);
  req(errors, inv.number, 'BT-1', 'Rechnungsnummer (BT-1) fehlt.');
  req(errors, DATE_RE.test(inv.issueDate ?? ''), 'BT-2', 'Rechnungsdatum (BT-2) fehlt oder nicht im Format JJJJ-MM-TT.');
  req(errors, inv.buyerReference, 'BT-10', 'Käuferreferenz / Leitweg-ID (BT-10) fehlt (Pflicht in XRechnung, BR-DE-15).');
  req(errors, !inv.dueDate || DATE_RE.test(inv.dueDate), 'BT-9', 'Fälligkeitsdatum (BT-9) nicht im Format JJJJ-MM-TT.');
  req(errors, currency === 'EUR', 'BT-5', `Währung ${currency} – nur EUR wird unterstützt.`);
  if (inv.period) {
    req(errors, DATE_RE.test(inv.period.start ?? '') && DATE_RE.test(inv.period.end ?? ''), 'BG-14', 'Leistungszeitraum (BG-14) braucht start und end im Format JJJJ-MM-TT.');
  } else {
    req(errors, false, 'BG-14', 'Leistungszeitraum (period.start / period.end) fehlt – nötig als Leistungszeitpunkt (§ 14 Abs. 4 Nr. 6 UStG).');
  }

  for (const [role, p] of [
    ['seller', job.seller],
    ['buyer', job.buyer],
  ]) {
    const label = role === 'seller' ? 'Verkäufer' : 'Käufer';
    req(errors, p?.name, `${role}.name`, `${label}: Name fehlt.`);
    req(errors, p?.address?.city, `${role}.city`, `${label}: Ort fehlt.`);
    req(errors, p?.address?.postcode, `${role}.postcode`, `${label}: PLZ fehlt.`);
    req(errors, p?.address?.country, `${role}.country`, `${label}: Ländercode fehlt.`);
    req(errors, p?.electronicAddress?.value && p?.electronicAddress?.scheme, `${role}.endpoint`, `${label}: elektronische Adresse (BT-${role === 'seller' ? '34' : '49'}) mit Schema fehlt.`);
  }
  const s = job.seller ?? {};
  req(errors, s.vatId || s.taxNumber, 'BT-31', 'Verkäufer: USt-IdNr. (BT-31) oder Steuernummer (BT-32) fehlt.');
  req(errors, s.contact?.name && s.contact?.phone && s.contact?.email, 'BG-6', 'Verkäufer-Kontakt (Name, Telefon, E-Mail; BR-DE-2) unvollständig.');
  req(errors, job.payment?.iban, 'BT-84', 'IBAN für SEPA-Überweisung (BT-84) fehlt.');

  const vatMode = job.vat?.mode ?? 'standard';
  const vatRate = vatMode === 'reverse-charge' ? '0' : String(job.vat?.rate ?? '19');
  const vatCategory = vatMode === 'reverse-charge' ? 'AE' : 'S';
  req(errors, ['standard', 'reverse-charge'].includes(vatMode), 'VAT', `USt-Modus "${vatMode}" unbekannt (standard | reverse-charge).`);
  if (vatMode === 'reverse-charge') {
    req(errors, s.vatId, 'BT-31', '§ 13b: USt-IdNr. des Verkäufers (BT-31) erforderlich.');
    req(errors, job.buyer?.vatId, 'BT-48', '§ 13b: USt-IdNr. des Leistungsempfängers (BT-48) erforderlich.');
  } else {
    try {
      req(errors, cmp(parseDec(vatRate), parseDec('0')) > 0, 'VAT', 'USt-Satz muss > 0 sein (für 0 % bitte reverse-charge verwenden).');
    } catch {
      errors.push({ code: 'VAT', message: `Ungültiger USt-Satz "${vatRate}".` });
    }
  }
  if (errors.length) throw new BillingError(errors);

  // ---- Lines -------------------------------------------------------------
  const byOz = new Map(boq.items.map((x) => [x.oz, x]));
  const unitOverrides = job.unitOverrides ?? {};
  const cumulative = job.cumulative ?? {};
  const prevCum = job.previousCumulative ?? {};
  if (mode === 'increment') {
    req(errors, Object.keys(prevCum).length > 0 || (job.previousInvoices ?? []).length === 0, 'PREV_CUM', 'Modus increment: previousCumulative (bisher abgerechnete Mengen je OZ) fehlt.');
  }
  const lines = [];
  const progressRows = [];
  for (const [oz, cumQtyRaw] of Object.entries(cumulative)) {
    const item = byOz.get(oz);
    if (!item) {
      errors.push({ code: 'OZ_UNKNOWN', message: `OZ ${oz} nicht im LV vorhanden.` });
      continue;
    }
    if (item.up === null) {
      errors.push({ code: 'UP_MISSING', message: `OZ ${oz}: kein Einheitspreis im LV.` });
      continue;
    }
    let cumQty;
    try {
      cumQty = parseDec(cumQtyRaw);
    } catch {
      errors.push({ code: 'QTY_INVALID', message: `OZ ${oz}: ungültige Menge "${cumQtyRaw}".` });
      continue;
    }
    if (cumQty.i < 0n) {
      errors.push({ code: 'QTY_NEGATIVE', message: `OZ ${oz}: negative kumulierte Menge.` });
      continue;
    }
    const unitCode = mapUnit(item.qu, unitOverrides);
    if (!unitCode) {
      errors.push({ code: 'UNIT_UNKNOWN', message: `OZ ${oz}: Einheit "${item.qu}" nicht zuordenbar – bitte unitOverrides {"${item.qu}": "<UN/ECE-Code>"} setzen.` });
      continue;
    }
    if (item.alternative) warnings.push({ code: 'ALTERNATIVE', message: `OZ ${oz} ist eine Alternativposition – nur abrechnen, wenn beauftragt.` });
    if (item.provisional) warnings.push({ code: 'PROVISIONAL', message: `OZ ${oz} ist eine Bedarfs-/Eventualposition – nur abrechnen, wenn angeordnet.` });
    if (item.qty !== null && cmp(cumQty, parseDec(item.qty)) > 0) {
      const over = sub(cumQty, parseDec(item.qty));
      warnings.push({
        code: 'OVER_QTY',
        message: `OZ ${oz}: kumulierte Menge ${fmtDec(cumQty)} übersteigt LV-Menge ${item.qty} um ${fmtDec(over)} ${item.qu} (VOB/B § 2 Abs. 3 prüfen).`,
      });
    }
    let qty = cumQty;
    let prevQty = null;
    if (mode === 'increment') {
      prevQty = parseDec(prevCum[oz] ?? '0');
      qty = sub(cumQty, prevQty);
      if (qty.i < 0n) {
        errors.push({ code: 'QTY_DECREASE', message: `OZ ${oz}: Leistungsstand ${fmtDec(cumQty)} < bereits abgerechnet ${fmtDec(prevQty)} – Korrektur bitte per Rechnungskorrektur.` });
        continue;
      }
    }
    const cumNet = mulToCents(fmtDec(cumQty), item.up);
    progressRows.push({ oz, item, cumQty, prevQty, cumNet });
    if (qty.i === 0n) continue;
    const qtyStr = normDec(fmtDec(qty));
    lines.push({
      id: oz,
      oz,
      name: (item.shortText || `Position ${oz}`).slice(0, 200),
      quantity: qtyStr,
      unitCode,
      unitGaeb: item.qu,
      price: normDec(item.up, 2),
      netCents: mulToCents(qtyStr, item.up),
    });
  }
  for (const [n, x] of (job.extraLines ?? []).entries()) {
    const unitCode = mapUnit(x.unit, unitOverrides) ?? x.unitCode;
    if (!x.id || !x.name || !unitCode) {
      errors.push({ code: 'EXTRA_LINE', message: `Zusatzposition #${n + 1}: id, name und Einheit erforderlich.` });
      continue;
    }
    try {
      const qtyStr = normDec(x.quantity);
      lines.push({ id: String(x.id), oz: String(x.id), name: String(x.name).slice(0, 200), quantity: qtyStr, unitCode, unitGaeb: x.unit, price: normDec(x.price, 2), netCents: mulToCents(qtyStr, x.price), extra: true });
    } catch (e) {
      errors.push({ code: 'EXTRA_LINE', message: `Zusatzposition ${x.id}: ${e.message}` });
    }
  }
  if (!lines.length && !errors.length) errors.push({ code: 'NO_LINES', message: 'Keine abrechenbaren Positionen (alle Mengen 0 oder keine Mengen angegeben).' });
  if (errors.length) throw new BillingError(errors);

  const lineCents = lines.reduce((a, l) => a + l.netCents, 0n);

  // ---- Retention (Sicherheitseinbehalt) --------------------------------------
  const notes = [];
  const allowances = [];
  const retention = job.retention ?? null;
  let retentionReport = null;
  if (retention && retention.percent) {
    const pct = normDec(retention.percent);
    const retMode = typeCode === '877' ? 'note' : retention.mode ?? 'allowance';
    if (typeCode === '877' && retention.mode === 'allowance') {
      warnings.push({ code: 'RETENTION_877', message: 'Schlussrechnung: Sicherheitseinbehalt mindert nicht das Entgelt – wird als Zahlungshinweis ausgewiesen, nicht als Nachlass.' });
    }
    if (mode === 'increment' && retMode === 'allowance') {
      throw new BillingError([{ code: 'RETENTION_MODE', message: 'Modus increment unterstützt den Sicherheitseinbehalt nur als Zahlungshinweis (retention.mode = "note").' }]);
    }
    if (retMode === 'allowance') {
      const amount = percentOfCents(lineCents, pct);
      allowances.push({ reason: `Sicherheitseinbehalt ${pct.replace('.', ',')} %`, percent: pct, baseCents: lineCents, amountCents: amount });
      retentionReport = { mode: 'allowance', percent: pct, amountCents: amount };
    } else {
      retentionReport = { mode: 'note', percent: pct };
    }
  }
  const allowanceCents = allowances.reduce((a, x) => a + x.amountCents, 0n);
  const taxExclusiveCents = lineCents - allowanceCents;
  const vatCents = vatCategory === 'AE' ? 0n : percentOfCents(taxExclusiveCents, vatRate);
  const taxInclusiveCents = taxExclusiveCents + vatCents;

  // ---- Prior payments (BT-113) and preceding invoices (BG-3) -------------------
  const prev = job.previousPayments ?? [];
  const deductions = [];
  let prepaidCents = 0n;
  if (mode === 'cumulative') {
    for (const [n, p] of prev.entries()) {
      try {
        const net = toCents(p.net);
        const vat = toCents(p.vat ?? '0');
        if (vatCategory === 'AE' && vat !== 0n) throw new Error('bei § 13b muss die USt der Teilzahlung 0 sein');
        if (!p.number || !DATE_RE.test(p.issueDate ?? '')) throw new Error('number und issueDate (JJJJ-MM-TT) erforderlich');
        deductions.push({ number: String(p.number), issueDate: p.issueDate, paidDate: p.paidDate ?? null, netCents: net, vatCents: vat, grossCents: net + vat });
        prepaidCents += net + vat;
      } catch (e) {
        errors.push({ code: 'PREV_PAYMENT', message: `Vorauszahlung #${n + 1}: ${e.message}` });
      }
    }
  } else if (prev.length) {
    warnings.push({ code: 'PREV_IGNORED', message: 'Modus increment: previousPayments werden nicht abgezogen (es wird nur der Zuwachs berechnet).' });
  }
  if (errors.length) throw new BillingError(errors);

  const billingReferences = [
    ...deductions.map((d) => ({ number: d.number, issueDate: d.issueDate })),
    ...(job.previousInvoices ?? []).map((d) => ({ number: String(d.number), issueDate: d.issueDate })),
  ].filter((r, i, arr) => arr.findIndex((x) => x.number === r.number) === i);

  const payableCents = taxInclusiveCents - prepaidCents;
  if (payableCents < 0n) {
    throw new BillingError([{ code: 'NEGATIVE_PAYABLE', message: `Zahlbetrag wäre negativ (${fmtCents(payableCents)}): Vorauszahlungen übersteigen den Rechnungsbetrag – bitte Gutschrift/Rechnungskorrektur verwenden.` }]);
  }

  // ---- Notes (BT-22) -----------------------------------------------------------
  const typeLabel = TYPE_CODES[typeCode];
  const ordinal = inv.sequence ? `${inv.sequence}. ` : '';
  notes.push(`${ordinal}${typeLabel}${mode === 'cumulative' ? ' – kumulierter Leistungsstand' : ' – nur Leistungszuwachs seit der Vorrechnung'}.`);
  if (deductions.length) {
    const sumNet = deductions.reduce((a, d) => a + d.netCents, 0n);
    const sumVat = deductions.reduce((a, d) => a + d.vatCents, 0n);
    const lead = typeCode === '877' ? 'Abzug der vereinnahmten Teilentgelte und der darauf entfallenden Steuerbeträge (§ 14 Abs. 5 S. 2 UStG):' : 'Abzug der bereits vereinnahmten Abschlagszahlungen (Teilentgelte) und der darauf entfallenden Steuerbeträge:';
    const rows = deductions.map((d) => `${d.number} vom ${d.issueDate}: Entgelt ${fmtCentsDE(d.netCents)} EUR, USt ${fmtCentsDE(d.vatCents)} EUR`);
    notes.push(`${lead} ${rows.join('; ')}. Summe: Entgelt ${fmtCentsDE(sumNet)} EUR, USt ${fmtCentsDE(sumVat)} EUR, brutto ${fmtCentsDE(sumNet + sumVat)} EUR = Vorauszahlungsbetrag (BT-113). Aufstellung siehe Anlage "Abzug-Teilentgelte.csv".`);
  }
  if (retentionReport?.mode === 'note') {
    const retAmount = percentOfCents(taxInclusiveCents, retentionReport.percent);
    retentionReport.amountCents = retAmount;
    notes.push(`Vertraglicher Sicherheitseinbehalt ${retentionReport.percent.replace('.', ',')} % der Bruttoabrechnungssumme = ${fmtCentsDE(retAmount)} EUR. Der Einbehalt mindert nicht das Entgelt und nicht die Umsatzsteuer; er betrifft ausschließlich die Zahlung.`);
  }
  if (vatCategory === 'AE') {
    notes.push('Steuerschuldnerschaft des Leistungsempfängers (§ 13b Abs. 2 Nr. 4, Abs. 5 UStG). Die Umsatzsteuer schuldet der Leistungsempfänger.');
  }
  for (const n of job.notes ?? []) notes.push(String(n));

  // ---- Attachments (BG-24) -----------------------------------------------------
  const attachments = [];
  if (deductions.length) {
    const rows = [['Rechnungsnummer', 'Rechnungsdatum', 'Zahlungsdatum', 'Teilentgelt netto EUR', 'USt EUR', 'Brutto EUR']];
    for (const d of deductions) rows.push([d.number, d.issueDate, d.paidDate ?? '', fmtCentsDE(d.netCents), fmtCentsDE(d.vatCents), fmtCentsDE(d.grossCents)]);
    rows.push(['Summe', '', '', fmtCentsDE(deductions.reduce((a, d) => a + d.netCents, 0n)), fmtCentsDE(deductions.reduce((a, d) => a + d.vatCents, 0n)), fmtCentsDE(prepaidCents)]);
    const content = csv(rows);
    attachments.push({ id: 'Anlage-1', description: 'Abzug vereinnahmter Teilentgelte und Steuerbeträge', filename: 'Abzug-Teilentgelte.csv', mimeCode: 'text/csv', content, base64: toBase64Utf8(content) });
  }
  if (job.attachProgressCsv !== false) {
    const rows = [['OZ', 'Kurztext', 'Einheit', 'LV-Menge', 'Menge kumuliert', mode === 'increment' ? 'Menge bisher' : null, 'EP EUR', 'Betrag kumuliert EUR'].filter((x) => x !== null)];
    for (const r of progressRows) {
      const row = [r.oz, r.item.shortText, r.item.qu ?? '', r.item.qty ? deQty(normDec(r.item.qty)) : '', deQty(normDec(fmtDec(r.cumQty)))];
      if (mode === 'increment') row.push(deQty(normDec(fmtDec(r.prevQty))));
      row.push(fmtCentsDE(toCents(r.item.up)), fmtCentsDE(r.cumNet));
      rows.push(row);
    }
    const content = csv(rows);
    attachments.push({ id: `Anlage-${attachments.length + 1}`, description: 'Leistungsstand je LV-Position (kumuliert)', filename: 'Leistungsstand.csv', mimeCode: 'text/csv', content, base64: toBase64Utf8(content) });
  }

  const contractCents = boq.totals?.computedCents ?? null;
  const cumulativeNetCents = progressRows.reduce((a, r) => a + r.cumNet, 0n);

  return {
    typeCode,
    typeLabel,
    mode,
    number: String(inv.number),
    issueDate: inv.issueDate,
    dueDate: inv.dueDate ?? null,
    currency,
    buyerReference: String(inv.buyerReference),
    orderReference: inv.orderReference ?? null,
    contractReference: inv.contractReference ?? null,
    projectReference: inv.projectReference ?? null,
    period: inv.period,
    seller: job.seller,
    buyer: job.buyer,
    payment: { meansCode: '58', iban: job.payment.iban, bic: job.payment.bic ?? null, accountName: job.payment.accountName ?? job.seller.name, terms: job.payment.terms ?? null, remittance: job.payment.remittance ?? inv.number },
    vat: {
      category: vatCategory,
      rate: vatRate,
      exemptionReason: vatCategory === 'AE' ? 'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)' : null,
      exemptionCode: vatCategory === 'AE' ? 'vatex-eu-ae' : null,
    },
    notes,
    billingReferences,
    lines,
    allowances,
    attachments,
    totals: { lineCents, allowanceCents, taxExclusiveCents, vatCents, taxInclusiveCents, prepaidCents, payableCents },
    report: {
      deductions,
      retention: retentionReport,
      contractCents,
      cumulativeNetCents,
      progressPercent: contractCents ? fmtDec({ i: (cumulativeNetCents * 10000n) / (contractCents || 1n), s: 2 }) : null,
    },
    warnings,
  };
}
