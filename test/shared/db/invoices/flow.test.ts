import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeOwedSubquery } from "#accounting/projection-sql.ts";
import { execute } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import {
  cancelInvoice,
  createInvoiceOrNull,
  type InvoiceRow,
  markOpenInvoicesPaidStatement,
} from "#features/invoices/db.ts";
import { INVOICE_STATUSES } from "#features/invoices/status.ts";
import { createReservedAttendee } from "#test-utils/balance.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { invoiceInput, storeInvoice } from "#test-utils/invoices.ts";

const statuses = [null, ...INVOICE_STATUSES] as const;
type Status = (typeof statuses)[number];

const seed = async (invoice: InvoiceRow, status: Status) => {
  if (status === null) return null;
  const row = { ...invoice, status };
  await records.invoices.insert(row);
  return row;
};

const checkDraft = async (
  draft: Awaited<ReturnType<typeof invoiceInput>>,
  before: InvoiceRow | null,
  beside: InvoiceRow | null,
  amountDue: number,
) => {
  const { id, attendeeId } = draft;
  const free = before === null && beside?.status !== "new";
  const current = amountDue > 0 && amountDue === draft.amountDue;
  const result = await createInvoiceOrNull({ ...draft, amountDue });
  if (free && current) {
    expect(result?.invoice).toMatchObject({ attendeeId, id, status: "new" });
    expect(await records.invoices.find(id)).toEqual(result?.invoice);
  } else {
    expect(result).toBeNull();
    expect(await records.invoices.find(id)).toEqual(before);
  }
  expect(await records.invoices.find(3 - id)).toEqual(beside);
};

const checkPair = async (
  target: InvoiceRow,
  neighbour: InvoiceRow,
  status: Status,
  other: Status,
  draft: Awaited<ReturnType<typeof invoiceInput>>,
) => {
  const { id, attendeeId } = target;
  await records.invoices.remove(id);
  await records.invoices.remove(neighbour.id);
  const before = await seed(target, status);
  const beside = await seed(neighbour, other);
  const checkRows = async (expected: InvoiceRow | null) => {
    expect(await records.invoices.find(id)).toEqual(expected);
    expect(await records.invoices.find(neighbour.id)).toEqual(beside);
  };
  await checkRows(before);
  if (draft.amountDue === 2) {
    expect(await cancelInvoice(id)).toBe(status === "new");
    if (before?.status === "new") {
      await checkRows({ ...before, status: "cancelled" });
      await records.invoices.remove(id);
      await seed(target, status);
    } else {
      await checkRows(before);
    }
  }
  await checkDraft(draft, before, beside, 2);
  // Settlement starts from the original pair, not a successful draft.
  if (!before) await records.invoices.remove(id);
  // Settlement targets the customer, not a number. Test the open row as the target.
  if (other === "new") return;
  const owed = attendeeOwedSubquery(String(attendeeId));
  const statement = markOpenInvoicesPaidStatement(attendeeId, owed, 2);
  const paid = before?.status === "new" && draft.amountDue === 2;
  expect((await execute(statement)).rowsAffected).toBe(Number(paid));
  const after: InvoiceRow | null = paid
    ? { ...before, status: "paid" }
    : before;
  await checkRows(after);
  if (paid) {
    expect((await execute(statement)).rowsAffected).toBe(0);
    await checkRows(after);
  }
};

const checkStatuses = async (
  draft: Awaited<ReturnType<typeof invoiceInput>>,
) => {
  const { attendeeId, id } = draft;
  const { invoice: target } = await storeInvoice(attendeeId, id);
  await cancelInvoice(id);
  const { invoice: neighbour } = await storeInvoice(attendeeId, 3 - id);
  for (const status of statuses) {
    for (const other of statuses) {
      if (status === "new" && other === "new") continue;
      await checkPair(target, neighbour, status, other, draft);
    }
  }
};

describeWithEnv("invoice writes", { db: true }, () => {
  for (const id of [1, 2]) {
    for (const balance of [1, 2]) {
      it(`checks every status pair at number ${id} with ${balance} due`, async () => {
        const { attendeeId } = await createReservedAttendee(balance);
        const draft = await invoiceInput(attendeeId, id);
        expect(draft.amountDue).toBe(balance);
        await checkStatuses(draft);
      });
    }
    for (const [balance, amount] of [
      [0, 0],
      [0, 2],
      [1, 1],
      [2, 1],
    ] as const) {
      it(`checks first draft ${id} for ${amount} with ${balance} due`, async () => {
        const { attendeeId } = await createReservedAttendee(balance);
        const draft = await invoiceInput(attendeeId, id);
        expect(draft.amountDue).toBe(balance);
        await checkDraft(draft, null, null, amount);
      });
    }
  }
});
