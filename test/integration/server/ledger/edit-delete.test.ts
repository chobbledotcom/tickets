import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MANUAL_ATTENDEE_CHARGE } from "#accounting/manual-entries.ts";
import { allTransfers } from "#accounting/queries.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import {
  entryRevisionFor,
  postAttendeePayment,
  seededAttendee,
  seededSale,
} from "#test/integration/server/ledger/helpers.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

describeWithEnv("server (admin ledger edit and delete)", { db: true }, () => {
  it("renders the edit page with the editable amount, timestamp, and delete confirmation", async () => {
    const { attendeeId } = await seededAttendee();
    await postAttendeePayment(attendeeId);
    const [entry] = await allTransfers();
    const response = await adminGet(
      `/admin/ledger/entries/${entry!.id}/edit?return_url=%2Fadmin%2Fattendees%2F${attendeeId}`,
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "Edit money change",
      'name="amount"',
      'value="12.34"',
      'name="occurredAt"',
      'value="2026-06-22T09:30"',
      "Delete money change",
      "Warning: This permanently deletes this money change.",
      `Type the exact amount &quot;${formatCurrency(1234)}&quot; to confirm.`,
      formatCurrency(1234),
      'name="confirmIdentifier"',
    ]);
  });

  it("edit pages without a return_url fall back to the ledger", async () => {
    const { attendeeId } = await seededAttendee();
    await postAttendeePayment(attendeeId);
    const [entry] = await allTransfers();
    const response = await adminGet(`/admin/ledger/entries/${entry!.id}/edit`);
    expect(response.status).toBe(200);
    const html = await response.text();
    assertStringIncludes(
      html,
      'name="returnUrl" type="hidden" value="/admin/ledger"',
    );
    assert(!html.includes('value="/null"'));
  });

  it("404s edit and delete maintenance routes for checkout-event transfers", async () => {
    await seededSale("Immutable sale", 2500);
    const sale = (await allTransfers()).find(
      (transfer) => transfer.kind === "sale",
    );
    expect(sale?.amount).toBe(2500);

    const edit = await adminGet(`/admin/ledger/entries/${sale!.id}/edit`);
    expect(edit.status).toBe(404);

    const postEdit = await adminFormPost(
      `/admin/ledger/entries/${sale!.id}/edit`,
      {
        amount: "99.99",
        occurredAt: "2026-06-23T10:15",
        returnUrl: "/admin/ledger?view=dual",
      },
    );
    expect(postEdit.response.status).toBe(404);

    const postDelete = await adminFormPost(
      `/admin/ledger/entries/${sale!.id}/delete`,
      {
        confirmIdentifier: formatCurrency(sale!.amount),
        returnUrl: "/admin/ledger?view=dual",
      },
    );
    expect(postDelete.response.status).toBe(404);

    const unchanged = (await allTransfers()).find(
      (transfer) => transfer.id === sale!.id,
    );
    expect(unchanged?.amount).toBe(sale!.amount);
    expect(unchanged?.occurredAt).toBe(sale!.occurredAt);
  });

  it("updates a ledger entry amount and business timestamp", async () => {
    const { attendeeId } = await seededAttendee();
    await postAttendeePayment(attendeeId);
    const [entry] = await allTransfers();
    const { response } = await adminFormPost(
      `/admin/ledger/entries/${entry!.id}/edit`,
      {
        amount: "7.89",
        entryRevision: await entryRevisionFor(entry!.id),
        occurredAt: "2026-06-23T10:15",
        returnUrl: "/admin/ledger?view=dual",
      },
    );
    await expectFlashRedirect(
      "/admin/ledger?view=dual",
      "Money change updated.",
    )(response);
    const [updated] = await allTransfers();
    expect(updated?.amount).toBe(789);
    expect(updated?.occurredAt).toBe("2026-06-23T10:15:00.000Z");
    expect(updated?.source).toEqual(entry?.source);
    expect(updated?.destination).toEqual(entry?.destination);
    const [log] = await getAllActivityLog(1);
    expect(log?.message).toBe(`Ledger entry #${entry!.id} updated`);
  });

  it("rejects invalid edit-entry forms without changing the transfer", async () => {
    const { attendeeId } = await seededAttendee();
    await postAttendeePayment(attendeeId);
    const [entry] = await allTransfers();
    const entryRevision = await entryRevisionFor(entry!.id);
    for (const amount of ["0", "12abc", "1,000", "1e2", "12.345"]) {
      const { response } = await adminFormPost(
        `/admin/ledger/entries/${entry!.id}/edit`,
        {
          amount,
          entryRevision,
          occurredAt: "2026-06-23T10:15",
          returnUrl: "/admin/ledger",
        },
      );
      expectRedirectWithFlash(
        `/admin/ledger/entries/${entry!.id}/edit?return_url=%2Fadmin%2Fledger`,
        "Enter a valid amount.",
        false,
      )(response);
      const [unchanged] = await allTransfers();
      expect(unchanged?.amount).toBe(entry?.amount);
      expect(unchanged?.occurredAt).toBe(entry?.occurredAt);
    }
  });

  it("404s edit and delete routes for a missing transfer", async () => {
    const edit = await adminGet("/admin/ledger/entries/999999/edit");
    expect(edit.status).toBe(404);

    const postEdit = await adminFormPost("/admin/ledger/entries/999999/edit", {
      amount: "1.00",
      occurredAt: "2026-06-23T10:15",
      returnUrl: "/admin/ledger",
    });
    expect(postEdit.response.status).toBe(404);

    const postDelete = await adminFormPost(
      "/admin/ledger/entries/999999/delete",
      {
        confirmIdentifier: "£1.00",
        returnUrl: "/admin/ledger",
      },
    );
    expect(postDelete.response.status).toBe(404);
  });

  it("deletes a ledger entry only after the exact formatted amount is confirmed", async () => {
    const { attendeeId } = await seededAttendee();
    await postAttendeePayment(attendeeId);
    const [entry] = await allTransfers();
    const deletePath = `/admin/ledger/entries/${entry!.id}/delete`;
    const fields = {
      entryRevision: await entryRevisionFor(entry!.id),
      returnUrl: `/admin/attendees/${attendeeId}`,
    };
    const wrong = await adminFormPost(deletePath, {
      ...fields,
      confirmIdentifier: "£0.01",
    });
    expectRedirectWithFlash(
      `/admin/ledger/entries/${entry!.id}/edit?return_url=%2Fadmin%2Fattendees%2F${attendeeId}`,
      "Amount does not match. Type the exact amount to confirm deletion.",
      false,
    )(wrong.response);
    expect(await allTransfers()).toHaveLength(1);

    const correct = await adminFormPost(deletePath, {
      ...fields,
      confirmIdentifier: formatCurrency(entry!.amount),
    });
    await expectFlashRedirect(
      `/admin/attendees/${attendeeId}`,
      "Money change deleted.",
    )(correct.response);
    expect(await allTransfers()).toEqual([]);
    const [log] = await getAllActivityLog(1);
    expect(log?.message).toBe(`Ledger entry #${entry!.id} deleted`);
  });

  it("ledger row edit links preserve the full filtered return URL", async () => {
    const { attendeeId } = await seededAttendee();
    const { response: postResponse } = await adminFormPost(
      `/admin/ledger/attendee/${attendeeId}/add`,
      {
        amount: "5.00",
        entryType: MANUAL_ATTENDEE_CHARGE,
        occurredAt: "2026-06-22T09:30",
        returnUrl: "/admin/ledger",
      },
    );
    await expectFlashRedirect(
      "/admin/ledger",
      "Money change added.",
    )(postResponse);
    const [entry] = await allTransfers();
    const filteredPath =
      "/admin/ledger?view=dual&from=2026-06-01&fromCal=2026-05";
    const response = await adminGet(filteredPath);
    expect(response.status).toBe(200);
    const html = await response.text();
    assertStringIncludes(
      html,
      `/admin/ledger/entries/${entry!.id}/edit?return_url=${encodeURIComponent(
        filteredPath,
      )}`,
    );
    assert(!html.includes("return_url=NaN"));
  });
});
