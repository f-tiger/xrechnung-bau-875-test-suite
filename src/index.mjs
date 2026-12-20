export { parseGaeb, detectGaebFormat, GaebError } from './gaeb.mjs';
export { computeInvoice, BillingError, TYPE_CODES } from './billing.mjs';
export { toUbl, CUSTOMIZATION_ID, PROFILE_ID } from './ubl.mjs';
export { mapUnit } from './units.mjs';
export * as decimal from './decimal.mjs';

import { parseGaeb } from './gaeb.mjs';
import { computeInvoice } from './billing.mjs';
import { toUbl } from './ubl.mjs';

/** One-shot: GAEB DA XML text + billing job -> { xml, model, boq } */
export function gaebToXRechnung(gaebText, job) {
  const boq = parseGaeb(gaebText);
  const model = computeInvoice(boq, job);
  return { xml: toUbl(model), model, boq };
}
