/** Storage rules for invoices: the seal, the number, and the status. */

import { assertRejects } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { importAesKeyBytes } from "#crypto/aes-gcm.ts";
import { decryptWithKey } from "#crypto/encryption.ts";
import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import { fromBase64Url, generateSecureToken } from "#crypto/utils.ts";
import { records } from "#db/record-table.ts";
import {
  cancelInvoice,
  createInvoiceOrNull,
  getInvoices,
  getSharedInvoiceOrNull,
  nextInvoiceNumber,
} from "#features/invoices/db.ts";
import { openInvoiceBody } from "#features/invoices/seal.ts";
import { createReservedAttendee } from "#test-utils/balance.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { invoiceInput, storeInvoice } from "#test-utils/invoices.ts";

describeWithEnv("db > invoices", { db: true }, () => {
  it("seals the body under its share token and finds the row", async () => {
    const privateKey = await getTestPrivateKey();
    const { attendeeId } = await createReservedAttendee(1500);
    const { invoice, shareToken } = await storeInvoice(attendeeId, 1);

    expect(invoice.id).toBe(1);
    expect(invoice.attendeeId).toBe(attendeeId);
    expect(invoice.status).toBe("new");
    expect(invoice.created).toBe("2026-11-03T09:00:00.000Z");
    expect(invoice.body.startsWith("enc:1:")).toBe(true);
    expect(invoice.shareToken.startsWith("hyb:1:")).toBe(true);

    expect(await openInvoiceBody(invoice.body, shareToken)).toBe(
      "<p>Frozen invoice</p>",
    );
    expect(await decryptWithOwnerKey(invoice.shareToken, privateKey)).toBe(
      shareToken,
    );
    expect((await getSharedInvoiceOrNull(shareToken))?.id).toBe(1);
  });

  it("a different token cannot open the body", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const { invoice } = await storeInvoice(attendeeId, 1);

    await assertRejects(() =>
      openInvoiceBody(invoice.body, generateSecureToken()),
    );
  });

  it("the raw token bytes cannot open the body", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const { invoice, shareToken } = await storeInvoice(attendeeId, 1);
    const rawTokenKey = await importAesKeyBytes(fromBase64Url(shareToken));

    await assertRejects(() => decryptWithKey(invoice.body, rawTokenKey));
  });

  it("a token that never sealed a row matches no invoice", async () => {
    expect(await getSharedInvoiceOrNull("not-a-real-token")).toBe(null);
  });

  it("lists invoices newest first, without their bodies", async () => {
    const first = await createReservedAttendee(1500);
    const second = await createReservedAttendee(1500);
    await storeInvoice(first.attendeeId, 1);
    await storeInvoice(second.attendeeId, 2);

    const { invoices, contacts } = await getInvoices();
    expect(invoices.map((invoice) => invoice.id)).toEqual([2, 1]);
    expect(Object.hasOwn(invoices[0]!, "body")).toBe(false);
    expect(Object.hasOwn(invoices[0]!, "shareToken")).toBe(false);
    expect(new Set(contacts.map(({ id }) => id))).toEqual(
      new Set([first.attendeeId, second.attendeeId]),
    );
  });

  it("keeps one contact and one open invoice after a replacement", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await createReservedAttendee(500);
    await storeInvoice(attendeeId, 1);
    expect(await cancelInvoice(1)).toBe(true);
    const closed = await records.invoices.find(1);
    const { invoice: replacement } = await storeInvoice(attendeeId, 2);
    const third = await invoiceInput(attendeeId, 3);
    expect(await createInvoiceOrNull(third)).toBeNull();
    expect(await records.invoices.find(3)).toBeNull();
    expect(await records.invoices.find(2)).toEqual(replacement);
    const { contacts, invoices } = await getInvoices();
    expect(contacts.map(({ id }) => id)).toEqual([attendeeId]);
    expect(invoices.map(({ status }) => status)).toEqual(["new", "cancelled"]);
    expect(await cancelInvoice(2)).toBe(true);
    expect((await records.invoices.find(2))?.status).toBe("cancelled");
    expect(await records.invoices.find(1)).toEqual(closed);
  });

  it("the next number follows the highest stored number", async () => {
    expect(await nextInvoiceNumber()).toBe(1);
    const { attendeeId } = await createReservedAttendee(1500);
    await storeInvoice(attendeeId, 1);
    expect(await nextInvoiceNumber()).toBe(2);
    const other = await createReservedAttendee(1500);
    await storeInvoice(other.attendeeId, 7);
    expect(await nextInvoiceNumber()).toBe(8);
  });

  it("stores a free number lower than the highest", async () => {
    const first = await createReservedAttendee(1500);
    const second = await createReservedAttendee(1500);
    await storeInvoice(first.attendeeId, 7);

    const { invoice } = await storeInvoice(second.attendeeId, 2);

    expect(invoice.id).toBe(2);
    expect((await records.invoices.find(2))?.id).toBe(2);
    expect((await getInvoices()).invoices.map((row) => row.id)).toEqual([7, 2]);
  });

  it("cancels a new invoice only once", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await storeInvoice(attendeeId, 1);

    expect((await records.invoices.find(1))?.status).toBe("new");
    expect(await cancelInvoice(1)).toBe(true);
    expect((await records.invoices.find(1))?.status).toBe("cancelled");
    expect(await cancelInvoice(1)).toBe(false);
  });

  it("a second new invoice for one attendee is refused", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const second = await invoiceInput(attendeeId, 2);
    await storeInvoice(attendeeId, 1);

    expect(await createInvoiceOrNull(second)).toBeNull();
    expect((await getInvoices()).invoices.map((invoice) => invoice.id)).toEqual(
      [1],
    );
  });

  it("refuses a matching zero balance even with a free number", async () => {
    const { attendeeId } = await createReservedAttendee(0);
    const input = await invoiceInput(attendeeId, 1);
    expect(input.amountDue).toBe(0);
    expect(await createInvoiceOrNull(input)).toBeNull();
    expect(await nextInvoiceNumber()).toBe(1);
  });

  it("deletes one invoice", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await storeInvoice(attendeeId, 3);

    await records.invoices.remove(3);
    expect(await records.invoices.find(3)).toBe(null);
    expect(await getInvoices()).toEqual({ contacts: [], invoices: [] });
  });
});
