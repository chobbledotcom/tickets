import { deleteAttendee } from "#db/attendees/delete.ts";
import { records } from "#db/record-table.ts";
import {
  createInvoiceOrNull,
  invoiceCustomerPart,
} from "#features/invoices/db.ts";
import { requireValue } from "#shared/required-value.ts";
import { createReservedAttendee } from "#test-utils/balance.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

export const invoiceInput = async (attendeeId: number, id: number) => {
  const [row] = await readTestPart(invoiceCustomerPart(attendeeId, id));
  const customer = requireValue(row, "Invoice customer missing");
  return {
    amountDue: Number(customer.amountDue),
    attendeeId,
    bodyHtml: "<p>Frozen invoice</p>",
    created: "2026-11-03T09:00:00.000Z",
    id,
    piiBlob: customer.piiBlob,
  };
};

export const storeInvoice = async (attendeeId: number, id = 1) => {
  const input = await invoiceInput(attendeeId, id);
  return requireValue(await createInvoiceOrNull(input), "Invoice refused");
};

/** A legacy create could store its sealed row after the customer delete. */
export const legacyInvoiceWithoutCustomer = async () => {
  const { attendeeId } = await createReservedAttendee(1500);
  const saved = await storeInvoice(attendeeId);
  await deleteAttendee(attendeeId);
  await records.invoices.insert(saved.invoice);
  return saved;
};
