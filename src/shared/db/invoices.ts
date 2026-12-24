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
import {
  type Counted,
  desc,
  type Expr,
  equal,
  not,
} from "#db/select/expression.ts";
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

/** The balance and sealed contact that supplied the invoice text. */
export type InvoiceSnapshot = {
  amountDue: number;
  piiBlob: DecodedRowOf<"attendees">["piiBlob"];
};

type NewInvoice = InvoiceSnapshot & {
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

/** A legacy invoice can outlive its customer. */
export const getInvoices = () =>
  readPage({
    contacts: pageRows(sealedContactsOf(billedCustomers)),
    invoices: pageRows(summariesStatement({})),
  });

/** Neither detail page can show a legacy invoice without its customer. */
const invoiceWithCustomer = (where: Matching<Node<"invoices">>) =>
  from(tables.invoices)
    .where(where)
    .join("attendee", tables.attendees, (row) =>
      equal(row.attendee.id, row.attendeeId),
    )
    .where((row) => equal(row.attendee.kind, ATTENDEE_KIND));

export const getAdminInvoiceOrNull = (id: number) =>
  readOneRow(
    invoiceWithCustomer({ id }).select((row) => ({
      ...pick(row, ["body", "created", "id", "shareToken", "status"]),
      piiBlob: row.attendee.piiBlob,
    })),
  );

/** The draft and the insert must check the same customer and conflicts. */
const invoiceChecks = (attendeeId: number, number: number) => ({
  customer: from(tables.attendees).where({
    id: attendeeId,
    kind: ATTENDEE_KIND,
  }),
  hasOpenInvoice: from(tables.invoices)
    .where({ attendeeId, status: "new" })
    .exists(),
  numberTaken: records.invoices.byId(number).exists(),
});

export const invoiceCustomerPart = (attendeeId: number, number: number) => {
  const { customer, hasOpenInvoice, numberTaken } = invoiceChecks(
    attendeeId,
    number,
  );
  return pageRows(
    customer.select((row) => ({
      amountDue: attendeeOwedSubquery(row.id),
      hasOpenInvoice,
      numberTaken,
      piiBlob: row.piiBlob,
    })),
  );
};

/** The share link shows a frozen body but offers only the live balance. */
export const getSharedInvoiceOrNull = async (token: string) => {
  const shareTokenIndex = await hmacHash(token);
  return readOneRow(
    invoiceWithCustomer({ shareTokenIndex }).select((row) => ({
      ...pick(row, ["attendeeId", "body", "id", "status"]),
      amountDue: attendeeOwedSubquery(row.attendee.id),
    })),
  );
};

/** The next free invoice number, which the create form prefills. */
export const nextInvoiceNumber = async (): Promise<number> => {
  const result = await execute(
    sql`SELECT COALESCE(MAX(id), 0) + 1 AS next_number FROM invoices`,
  );
  return Number(
    requireValue(result.rows[0], "Next invoice number row missing").next_number,
  );
};

/** A payment or customer edit can land while the site renders and seals the body. */
export const createInvoiceStatement = (
  row: Omit<InvoiceRow, "status">,
  expected: InvoiceSnapshot,
) => {
  const { customer, hasOpenInvoice, numberTaken } = invoiceChecks(
    row.attendeeId,
    row.id,
  );
  const current = customer.where((attendee) => [
    expected.amountDue > 0,
    equal(attendeeOwedSubquery(attendee.id), expected.amountDue),
    equal(attendee.piiBlob, expected.piiBlob),
    not(hasOpenInvoice),
    not(numberTaken),
  ]);
  return records.invoices.insertStatement(
    { ...row, status: "new" },
    { when: current.exists() },
  );
};

type CreatedInvoice = { invoice: InvoiceRow; shareToken: string };

/** Null when the draft lost the race. Only the winner can send its share link. */
export const createInvoiceOrNull = async (
  input: NewInvoice,
): Promise<CreatedInvoice | null> => {
  const { attendeeId, bodyHtml, created, id } = input;
  const shareToken = generateSecureToken();
  const bodyKey = await invoiceBodyKey(shareToken);
  const [body, sealedToken, shareTokenIndex] = await Promise.all([
    encryptWithKey(bodyHtml, bodyKey),
    encryptWithOwnerKey(shareToken, settingsRead.publicKey),
    hmacHash(shareToken),
  ]);
  const statement = await createInvoiceStatement(
    { attendeeId, body, created, id, shareToken: sealedToken, shareTokenIndex },
    input,
  );
  const invoice = await readOneRow(statement);
  return invoice === null ? null : { invoice, shareToken };
};

/** The statement that moves one new invoice to cancelled, and no other
 *  row. */
export const cancelInvoiceStatement = (id: number): SqlStatement =>
  update(tables.invoices, { status: "cancelled" }).where({ id, status: "new" });

/** Move one new invoice to cancelled. False when it was not new. */
export const cancelInvoice = async (id: number): Promise<boolean> =>
  executeChangedRow(cancelInvoiceStatement(id));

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
