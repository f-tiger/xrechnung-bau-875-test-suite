// UBL 2.1 Invoice serializer for XRechnung 3.0 (CIUS of EN 16931).
// Element order follows the UBL 2.1 XSD sequence.

import { fmtCents } from './decimal.mjs';

export const CUSTOMIZATION_ID = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
export const PROFILE_ID = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

function esc(v) {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class W {
  constructor() {
    this.out = [];
    this.depth = 0;
  }
  open(tag, attrs = {}) {
    this.out.push(`${'  '.repeat(this.depth)}<${tag}${this.attrs(attrs)}>`);
    this.depth++;
  }
  close(tag) {
    this.depth--;
    this.out.push(`${'  '.repeat(this.depth)}</${tag}>`);
  }
  el(tag, value, attrs = {}) {
    if (value === null || value === undefined || value === '') return;
    this.out.push(`${'  '.repeat(this.depth)}<${tag}${this.attrs(attrs)}>${esc(value)}</${tag}>`);
  }
  attrs(a) {
    return Object.entries(a)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => ` ${k}="${esc(v)}"`)
      .join('');
  }
  toString() {
    return this.out.join('\n') + '\n';
  }
}

function amount(w, tag, cents, currency) {
  w.el(tag, fmtCents(cents), { currencyID: currency });
}

function taxCategory(w, tag, vat) {
  w.open(tag);
  w.el('cbc:ID', vat.category);
  w.el('cbc:Percent', vat.rate);
  if (tag === 'cac:TaxCategory') {
    w.el('cbc:TaxExemptionReasonCode', vat.exemptionCode);
    w.el('cbc:TaxExemptionReason', vat.exemptionReason);
  }
  w.open('cac:TaxScheme');
  w.el('cbc:ID', 'VAT');
  w.close('cac:TaxScheme');
  w.close(tag);
}

function party(w, wrapper, p, { isSeller }) {
  w.open(wrapper);
  w.open('cac:Party');
  w.el('cbc:EndpointID', p.electronicAddress.value, { schemeID: p.electronicAddress.scheme });
  if (p.id) {
    w.open('cac:PartyIdentification');
    w.el('cbc:ID', p.id.value ?? p.id, { schemeID: p.id.scheme });
    w.close('cac:PartyIdentification');
  }
  if (p.tradingName) {
    w.open('cac:PartyName');
    w.el('cbc:Name', p.tradingName);
    w.close('cac:PartyName');
  }
  const a = p.address;
  w.open('cac:PostalAddress');
  w.el('cbc:StreetName', a.street);
  w.el('cbc:AdditionalStreetName', a.additional);
  w.el('cbc:CityName', a.city);
  w.el('cbc:PostalZone', a.postcode);
  w.open('cac:Country');
  w.el('cbc:IdentificationCode', a.country);
  w.close('cac:Country');
  w.close('cac:PostalAddress');
  if (p.vatId) {
    w.open('cac:PartyTaxScheme');
    w.el('cbc:CompanyID', p.vatId);
    w.open('cac:TaxScheme');
    w.el('cbc:ID', 'VAT');
    w.close('cac:TaxScheme');
    w.close('cac:PartyTaxScheme');
  }
  if (isSeller && p.taxNumber) {
    w.open('cac:PartyTaxScheme');
    w.el('cbc:CompanyID', p.taxNumber);
    w.open('cac:TaxScheme');
    w.el('cbc:ID', 'FC');
    w.close('cac:TaxScheme');
    w.close('cac:PartyTaxScheme');
  }
  w.open('cac:PartyLegalEntity');
  w.el('cbc:RegistrationName', p.name);
  w.el('cbc:CompanyID', p.registrationId);
  w.el('cbc:CompanyLegalForm', isSeller ? p.legalInfo : null);
  w.close('cac:PartyLegalEntity');
  if (p.contact && (p.contact.name || p.contact.phone || p.contact.email)) {
    w.open('cac:Contact');
    w.el('cbc:Name', p.contact.name);
    w.el('cbc:Telephone', p.contact.phone);
    w.el('cbc:ElectronicMail', p.contact.email);
    w.close('cac:Contact');
  }
  w.close('cac:Party');
  w.close(wrapper);
}

/** @param {ReturnType<import('./billing.mjs').computeInvoice>} m */
export function toUbl(m) {
  const c = m.currency;
  const w = new W();
  w.out.push('<?xml version="1.0" encoding="UTF-8"?>');
  w.open('ubl:Invoice', {
    'xmlns:ubl': 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
    'xmlns:cac': 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
    'xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  });
  w.el('cbc:CustomizationID', CUSTOMIZATION_ID);
  w.el('cbc:ProfileID', PROFILE_ID);
  w.el('cbc:ID', m.number);
  w.el('cbc:IssueDate', m.issueDate);
  w.el('cbc:DueDate', m.dueDate);
  w.el('cbc:InvoiceTypeCode', m.typeCode);
  for (const n of m.notes) w.el('cbc:Note', n);
  w.el('cbc:DocumentCurrencyCode', c);
  w.el('cbc:BuyerReference', m.buyerReference);
  if (m.period) {
    w.open('cac:InvoicePeriod');
    w.el('cbc:StartDate', m.period.start);
    w.el('cbc:EndDate', m.period.end);
    w.close('cac:InvoicePeriod');
  }
  if (m.orderReference) {
    w.open('cac:OrderReference');
    w.el('cbc:ID', m.orderReference);
    w.close('cac:OrderReference');
  }
  for (const r of m.billingReferences) {
    w.open('cac:BillingReference');
    w.open('cac:InvoiceDocumentReference');
    w.el('cbc:ID', r.number);
    w.el('cbc:IssueDate', r.issueDate);
    w.close('cac:InvoiceDocumentReference');
    w.close('cac:BillingReference');
  }
  if (m.contractReference) {
    w.open('cac:ContractDocumentReference');
    w.el('cbc:ID', m.contractReference);
    w.close('cac:ContractDocumentReference');
  }
  for (const a of m.attachments) {
    w.open('cac:AdditionalDocumentReference');
    w.el('cbc:ID', a.id);
    w.el('cbc:DocumentDescription', a.description);
    w.open('cac:Attachment');
    w.el('cbc:EmbeddedDocumentBinaryObject', a.base64, { mimeCode: a.mimeCode, filename: a.filename });
    w.close('cac:Attachment');
    w.close('cac:AdditionalDocumentReference');
  }
  if (m.projectReference) {
    w.open('cac:ProjectReference');
    w.el('cbc:ID', m.projectReference);
    w.close('cac:ProjectReference');
  }
  party(w, 'cac:AccountingSupplierParty', m.seller, { isSeller: true });
  party(w, 'cac:AccountingCustomerParty', m.buyer, { isSeller: false });

  w.open('cac:PaymentMeans');
  w.el('cbc:PaymentMeansCode', m.payment.meansCode);
  w.el('cbc:PaymentID', m.payment.remittance);
  w.open('cac:PayeeFinancialAccount');
  w.el('cbc:ID', m.payment.iban.replace(/\s+/g, ''));
  w.el('cbc:Name', m.payment.accountName);
  if (m.payment.bic) {
    w.open('cac:FinancialInstitutionBranch');
    w.el('cbc:ID', m.payment.bic);
    w.close('cac:FinancialInstitutionBranch');
  }
  w.close('cac:PayeeFinancialAccount');
  w.close('cac:PaymentMeans');
  if (m.payment.terms) {
    w.open('cac:PaymentTerms');
    w.el('cbc:Note', m.payment.terms);
    w.close('cac:PaymentTerms');
  }

  for (const al of m.allowances) {
    w.open('cac:AllowanceCharge');
    w.el('cbc:ChargeIndicator', 'false');
    w.el('cbc:AllowanceChargeReason', al.reason);
    w.el('cbc:MultiplierFactorNumeric', al.percent);
    amount(w, 'cbc:Amount', al.amountCents, c);
    amount(w, 'cbc:BaseAmount', al.baseCents, c);
    taxCategory(w, 'cac:TaxCategory', { ...m.vat, exemptionCode: null, exemptionReason: null });
    w.close('cac:AllowanceCharge');
  }

  const t = m.totals;
  w.open('cac:TaxTotal');
  amount(w, 'cbc:TaxAmount', t.vatCents, c);
  w.open('cac:TaxSubtotal');
  amount(w, 'cbc:TaxableAmount', t.taxExclusiveCents, c);
  amount(w, 'cbc:TaxAmount', t.vatCents, c);
  taxCategory(w, 'cac:TaxCategory', m.vat);
  w.close('cac:TaxSubtotal');
  w.close('cac:TaxTotal');

  w.open('cac:LegalMonetaryTotal');
  amount(w, 'cbc:LineExtensionAmount', t.lineCents, c);
  amount(w, 'cbc:TaxExclusiveAmount', t.taxExclusiveCents, c);
  amount(w, 'cbc:TaxInclusiveAmount', t.taxInclusiveCents, c);
  if (t.allowanceCents > 0n) amount(w, 'cbc:AllowanceTotalAmount', t.allowanceCents, c);
  if (t.prepaidCents > 0n) amount(w, 'cbc:PrepaidAmount', t.prepaidCents, c);
  amount(w, 'cbc:PayableAmount', t.payableCents, c);
  w.close('cac:LegalMonetaryTotal');

  for (const l of m.lines) {
    w.open('cac:InvoiceLine');
    w.el('cbc:ID', l.id);
    w.el('cbc:InvoicedQuantity', l.quantity, { unitCode: l.unitCode });
    amount(w, 'cbc:LineExtensionAmount', l.netCents, c);
    w.open('cac:Item');
    w.el('cbc:Name', l.name);
    w.open('cac:SellersItemIdentification');
    w.el('cbc:ID', l.oz);
    w.close('cac:SellersItemIdentification');
    w.open('cac:ClassifiedTaxCategory');
    w.el('cbc:ID', m.vat.category);
    w.el('cbc:Percent', m.vat.rate);
    w.open('cac:TaxScheme');
    w.el('cbc:ID', 'VAT');
    w.close('cac:TaxScheme');
    w.close('cac:ClassifiedTaxCategory');
    w.close('cac:Item');
    w.open('cac:Price');
    w.el('cbc:PriceAmount', l.price, { currencyID: c });
    w.close('cac:Price');
    w.close('cac:InvoiceLine');
  }
  w.close('ubl:Invoice');
  return w.toString();
}
