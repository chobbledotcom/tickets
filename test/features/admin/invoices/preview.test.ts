/** Admin invoice preview page: the invoice the text makes and its update. */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settleAttendeeBalance } from "#db/attendees/balance.ts";
import { getDb } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { formatCurrency } from "#shared/currency.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { INVOICE_BODY_TEMPLATE } from "#templates/invoice/defaults.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  createOwing,
  pageText,
  previewedBody,
  previewInvoice,
} from "#test/features/admin/invoice-helpers.ts";
import { createMixedConcealedAttendee } from "#test/integration/balance-helpers.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createHiddenPackageGroup } from "#test-utils/db-helpers/groups.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { settingsAsStored } from "#test-utils/settings.ts";
import { pageRegion } from "#test-utils/test-browser/parsing.ts";

describeWithEnv("server (admin invoice preview)", { db: true }, () => {
  it("the preview shows the rendered invoice and the template it uses", async () => {
    const attendeeId = await createOwing(1500);
    const response = await previewInvoice(attendeeId, 1);
    const html = await pageText(response);

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      "Invoice preview",
      "<h1>Invoice 1</h1>",
      "Guest",
      "guest@example.com",
      `Amount due: ${formatCurrency(1500)}`,
      "{{ customer.name }}",
      "The site will not email this invoice. After you create it, share the link with your customer.",
    ]);
    // The preview stores nothing.
    assertStringIncludes(
      await pageText(await adminGet("/admin/invoices")),
      "No invoices yet.",
    );
  });

  it("previews a mixed order without a separate package read", async () => {
    const group = await createHiddenPackageGroup("Mystery Box");
    const { attendeeId } = await createMixedConcealedAttendee(group);
    const admin = await loggedIn();
    const form = await admin.get(`/admin/invoices/new?attendee=${attendeeId}`);
    const preview = () => admin.submitPage(form, "/admin/invoices/preview");
    const { calls, result } = await measureWarmRequest(preview, preview);
    expect(result.status).toBe(200);
    expectIncludesAll(result.html, ["Mystery Box", "Workshop Ticket"]);
    expect(result.html).not.toContain("Secret Contents");
    expect(calls).toBeLessThanOrEqual(3);
  });

  it("the preview page keeps the invoice in its own box and offers an update", async () => {
    const attendeeId = await createOwing(1500);
    const html = await pageText(await previewInvoice(attendeeId, 1));

    const box = pageRegion(
      html,
      "div.prose.email-preview",
      "the invoice preview box",
    );
    expect(
      Array.from(box.querySelectorAll("h1"), (heading) => heading.textContent),
    ).toContain("Invoice 1");
    expect(box.textContent).toContain(`Amount due: ${formatCurrency(1500)}`);
    assertStringIncludes(
      html,
      '<button class="secondary" formaction="/admin/invoices/preview" type="submit">Update preview</button>',
    );
  });

  it("Update preview shows the edited text and stores nothing", async () => {
    const attendeeId = await createOwing(1500);
    await previewInvoice(attendeeId, 1);
    const body =
      '# Thanks for booking\n\n{{ customer.name }} owes {{ totals.due | currency }}.\n\nTom & Jerry\'s "quote" <tag>';

    const response = await previewInvoice(attendeeId, 1, body);
    const html = await pageText(response);

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      "<h1>Thanks for booking</h1>",
      `owes ${formatCurrency(1500)}`,
    ]);
    expect(previewedBody(html)).toBe(body);
    assertStringIncludes(
      await pageText(await adminGet("/admin/invoices")),
      "No invoices yet.",
    );
    await settingsAsStored();
    expect(settings.invoiceBodyTemplate).toBe("");
  });

  it("Update preview with blank text offers the built-in text again", async () => {
    await settings.update.invoiceBodyTemplate("# Kept\n\n{{ customer.name }}");
    const attendeeId = await createOwing(1500);

    const html = await pageText(await previewInvoice(attendeeId, 1, ""));

    assertStringIncludes(html, "<h1>Invoice 1</h1>");
    expect(html).not.toContain("<h1>Kept</h1>");
    expect(previewedBody(html)).toBe(INVOICE_BODY_TEMPLATE);
    await settingsAsStored();
    expect(settings.invoiceBodyTemplate).toBe("# Kept\n\n{{ customer.name }}");
  });

  it("Update preview takes the longest text the field can carry", async () => {
    const attendeeId = await createOwing(1500);
    const body = "x".repeat(MAX_TEXTAREA_LENGTH);

    const response = await previewInvoice(attendeeId, 1, body);
    const html = await pageText(response);

    expect(response.status).toBe(200);
    expect(previewedBody(html)).toBe(body);
  });

  it("Update preview refuses invoice text that is too long", async () => {
    const attendeeId = await createOwing(1500);
    const response = await previewInvoice(
      attendeeId,
      1,
      "x".repeat(MAX_TEXTAREA_LENGTH + 1),
    );
    await expectFlashRedirect(
      "/admin/invoices/new",
      "The invoice text is too long. Shorten it and try again.",
      false,
    )(response);
  });

  it("refuses an attendee that does not exist", async () => {
    const response = await previewInvoice(999_999, 1);
    await expectFlashRedirect(
      "/admin/invoices/new",
      "That customer does not exist.",
      false,
    )(response);
  });

  it("refuses a servicing attendee", async () => {
    const inserted = await getDb().execute(
      sql`INSERT INTO attendees (created, pii_blob, status_id, kind) VALUES (${new Date().toISOString()}, '', NULL, 'servicing')`,
    );
    const response = await previewInvoice(Number(inserted.lastInsertRowid), 1);
    await expectFlashRedirect(
      "/admin/invoices/new",
      "That customer does not exist.",
      false,
    )(response);
  });

  it("refuses an attendee with nothing owing", async () => {
    const attendeeId = await createOwing(1500);
    await settleAttendeeBalance(attendeeId, 1500, {
      id: "invoice-nothing-due",
      occurredAt: "2026-11-03T00:00:00.000Z",
    });
    const response = await previewInvoice(attendeeId, 1);
    await expectFlashRedirect(
      "/admin/invoices/new",
      "This order has no outstanding balance to invoice.",
      false,
    )(response);
  });

  it("refuses a blank form", async () => {
    const response = await adminFormPost("/admin/invoices/preview", {});
    await expectFlashRedirect(
      "/admin/invoices/new",
      "Enter the customer number.",
      false,
    )(response.response);
  });
});
