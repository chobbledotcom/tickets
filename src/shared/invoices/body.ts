// effects: pure
/** The data an invoice body renders from, and the one render into HTML. */

import { t } from "#i18n";
import { datetimeDayLabel } from "#shared/date-labels.ts";
import type { LineItem } from "#shared/line-item.ts";
import { plainLiquidEngine } from "#shared/liquid-engine.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { INVOICE_BODY_TEMPLATE } from "#templates/invoice/defaults.ts";

/**
 * @unread-fields dynamic-read: renderInvoiceText reads each invoice body field by its Liquid
 * template name.
 */
export type InvoiceBodyData = {
  customer: { email: string; name: string };
  invoice: { date: string; number: number };
  labels: {
    due: string;
    heading: string;
    item: string;
    paid: string;
    quantity: string;
    total: string;
  };
  lines: LineItem[];
  totals: { due: number; paid: number; total: number };
};

export type InvoiceBodyFacts = {
  created: string;
  customer: InvoiceBodyData["customer"];
  lines: LineItem[];
  number: number;
  totals: InvoiceBodyData["totals"];
};

/** Build the Liquid data from the facts the buyer sees. */
export const buildInvoiceBodyData = ({
  created,
  customer,
  lines,
  number,
  totals,
}: InvoiceBodyFacts): InvoiceBodyData => ({
  customer,
  invoice: {
    date: datetimeDayLabel(created),
    number,
  },
  labels: {
    due: t("invoices.body.due"),
    heading: t("invoices.body.heading", { number }),
    item: t("invoices.body.item"),
    paid: t("invoices.body.paid"),
    quantity: t("invoices.body.quantity"),
    total: t("invoices.body.total"),
  },
  lines,
  totals,
});

/** Fill an invoice template with the buyer's facts. The preview page offers the
 *  site's saved template, or the built-in one, and the create step fills the
 *  same text. */
export const renderInvoiceText = async (
  data: InvoiceBodyData,
  template: string = INVOICE_BODY_TEMPLATE,
): Promise<string> =>
  (await plainLiquidEngine().parseAndRender(template, data)).trim();

/** Render the frozen HTML body from the operator's Markdown text. */
export const renderInvoiceBody = (text: string): string =>
  renderMarkdown(text).trim();
