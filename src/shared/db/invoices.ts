/** Invoice storage: the frozen body, the status, and the share token. */

import { pick } from "@std/collections/pick";
import { attendeeOwedSubquery } from "#accounting/projection-sql.ts";
import { encryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { encryptWithOwnerKey } from "#crypto/hybrid.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
import { execute } from "#db/client.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { executeChangedRow } from "#db/guarded-writes.ts";
import { readOneRow } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import { type Counted, desc, type Expr, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Matching, Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";
import { update } from "#db/write.ts";
import { invoiceBodyKey } from "#shared/invoices/seal.ts";
import { requireValue } from "#shared/required-value.ts";

/** A stored invoice row. The body is sealed under the share token's derived
 * key, and the share token under the owner public key. */
export type InvoiceRow = DecodedRowOf<"invoices">;

/** The columns a list page needs: no sealed body, and no token. */
export type InvoiceSummary = Pick<
  InvoiceRow,
  "attendeeId" | "created" | "id" | "status"
>;

/** A new invoice to store, in the domain's own words. */
export type NewInvoice = {
  attendeeId: number;
  bodyHtml: string;
  created: string;
  id: number;
};

const summariesStatement = (
  where: Matching<Node<"invoices">>,
): RowsStatement<InvoiceSummary> =>
  typedSql<RowsStatement<InvoiceSummary>>(
    from(tables.invoices)
      .where(where)
      .orderBy((invoice) => [desc(invoice.id)])
      .pick("attendeeId", "created", "id", "status"),
  );

/** Typed statement for one attendee's invoices, newest first. */
export const attendeeInvoicesStatement = (
  attendeeId: number,
): RowsStatement<InvoiceSummary> => summariesStatement({ attendeeId });

const billedCustomers = from(tables.invoices).values(
  (invoice) => invoice.attendeeId,
);

/** A missing customer must not hide an invoice on the list. */
export const getInvoices = () =>
  readPage({
    contacts: pageRows(sealedContactsOf(billedCustomers)),
    invoices: pageRows(summariesStatement({})),
  });

/** The detail page needs both the invoice and its customer. */
export const getAdminInvoiceOrNull = (id: number) => {
  const invoice = from(tables.invoices)
    .where({ id })
    .join("attendee", tables.attendees, (row) =>
      equal(row.attendee.id, row.attendeeId),
    )
    .where((row) => equal(row.attendee.kind, ATTENDEE_KIND));
  return readOneRow(
    invoice.select((row) => ({
      ...pick(row, ["body", "created", "id", "shareToken", "status"]),
      piiBlob: row.attendee.piiBlob,
    })),
  );
};

/** A draft needs the customer's balance and contact, but no invoice body. */
export const invoiceCustomerPart = (attendeeId: number, number: number) => {
  const openInvoice = from(tables.invoices)
    .as("openInvoice")
    .where({ attendeeId, status: "new" });
  const customer = from(tables.attendees).where({
    id: attendeeId,
    kind: ATTENDEE_KIND,
  });
  return pageRows(
    customer.select((row) => ({
      amountDue: attendeeOwedSubquery(row.id),
      hasOpenInvoice: openInvoice.exists(),
      numberTaken: records.invoices.byId(number).exists(),
      piiBlob: row.piiBlob,
    })),
  );
};

/** The invoice a share link names, or null when the token matches none. */
export const getInvoiceByShareToken = async (
  token: string,
): Promise<InvoiceRow | null> =>
  records.invoices.findWhere({ shareTokenIndex: await hmacHash(token) });

/** The next free invoice number, which the create form prefills. */
export const nextInvoiceNumber = async (): Promise<number> => {
  const result = await execute(
    sql`SELECT COALESCE(MAX(id), 0) + 1 AS next_number FROM invoices`,
  );
  return Number(
    requireValue(result.rows[0], "Next invoice number row missing").next_number,
  );
};

export type CreatedInvoice = { invoice: InvoiceRow; shareToken: string };

/** Seal the rendered body under the share token's key, and store the row with
 *  that token sealed under the owner key. */
export const createInvoice = async ({
  attendeeId,
  bodyHtml,
  created,
  id,
}: NewInvoice): Promise<CreatedInvoice> => {
  const shareToken = generateSecureToken();
  const bodyKey = await invoiceBodyKey(shareToken);
  const [body, sealedToken, shareTokenIndex] = await Promise.all([
    encryptWithKey(bodyHtml, bodyKey),
    encryptWithOwnerKey(shareToken, settingsRead.publicKey),
    hmacHash(shareToken),
  ]);
  const invoice = await records.invoices.insert({
    attendeeId: attendeeId,
    body,
    created,
    id,
    shareToken: sealedToken,
    shareTokenIndex: shareTokenIndex,
    status: "new",
  });
  return { invoice, shareToken };
};

/** The statement that moves one new invoice to cancelled, and no other
 *  row. */
export const cancelInvoiceStatement = (id: number): SqlStatement =>
  update(tables.invoices, { status: "cancelled" }).where({ id, status: "new" });

/** Move one new invoice to cancelled. False when it was not new. */
export const cancelInvoice = async (id: number): Promise<boolean> =>
  executeChangedRow(cancelInvoiceStatement(id));

/** Remove one invoice. */

/**
 * The statement that marks an attendee's open invoices paid, guarded on the
 * ledger balance this settle is clearing. The settle runs it in the same
 * transaction, so an invoice never stays new after the balance it billed.
 */
export const markOpenInvoicesPaidStatement = (
  attendeeId: number,
  owed: Expr<Counted>,
  expectedAmount: number,
): SqlStatement =>
  update(tables.invoices, { status: "paid" }).where((invoice) => [
    equal(invoice.attendeeId, attendeeId),
    equal(invoice.status, "new"),
    equal(owed, expectedAmount),
  ]);
