import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { KIND } from "#accounting/kinds.ts";
import { MANUAL_ATTENDEE_PAYMENT } from "#accounting/manual-entries.ts";
import { account } from "#shared/ledger/account.ts";
import type { TransferInput } from "#shared/ledger/types.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { postListingSale, tx } from "#test-utils/ledger.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import { pageRegion } from "#test-utils/test-browser/parsing.ts";

export const entryExpectations = (
  html: string,
  action: string,
): Record<string, string> => {
  const form = pageRegion(html, `form[action="${action}"]`, "money change");
  return Object.fromEntries(
    extractFormEntries(form).filter(
      ([name]) => name === "entryVersion" || name === "taxRevision",
    ),
  );
};

export const openEntry = async (id: number, action = "edit") => {
  const base = `/admin/ledger/entries/${id}`;
  const page = await adminGet(`${base}/edit`);
  expect(page.status).toBe(200);
  return entryExpectations(await page.text(), `${base}/${action}`);
};

/** Correct an invalid amount on an old page. Neither refusal can update its versions. */
export const expectStaleEntryDraft = async (
  path: string,
  original: Record<string, string>,
) => {
  const occurredAt = "2026-06-25T09:30";
  const invalid = await adminFormPost(path, {
    ...original,
    amount: "0",
    occurredAt,
  });
  const html = await expectFormError(invalid.response, "Enter a valid amount.");
  const retry = entryExpectations(html, path);
  expect(retry).toEqual(original);
  const corrected = await adminFormPost(path, {
    ...retry,
    amount: "30.00",
    occurredAt,
  });
  const draft = await expectFormError(corrected.response, "changed", 409);
  expectIncludesAll(draft, ['value="30.00"', `value="${occurredAt}"`]);
  expect(entryExpectations(draft, path)).toEqual(original);
};

/** GET an admin ledger page, assert it loads (200) with the "Money" heading and
 *  not the old "Money history" name, and return its HTML for further checks. */
export const ledgerPageHtml = async (path: string): Promise<string> => {
  const response = await adminGet(path);
  expect(response.status).toBe(200);
  const html = await response.text();
  assertStringIncludes(html, "Money");
  assert(!html.includes("Money history"));
  return html;
};

/** Check the sale in the Activity cell, not the filter options or debug log. */
export const saleActivity = (
  { attendeeId, listingId }: { attendeeId: number; listingId: number },
  name: string,
) =>
  `<td><a href="/admin/attendees/${attendeeId}">Ada Lovelace</a> ordered <a href="/admin/listing/${listingId}">${name}</a>.</td>`;

/** Seed a listing and registered attendee, then post a fully paid sale. */
export const seededSale = async (
  name = "Summer Concert",
  gross = 2500,
): Promise<{ attendeeId: number; listingId: number }> => {
  const listing = await createTestListing({
    maxAttendees: 10,
    name,
    thankYouUrl: "https://example.com",
  });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Ada Lovelace",
    "ada@example.com",
  );
  await postListingSale({
    attendeeId: attendee.id,
    gross,
    listingId: listing.id,
  });
  return { attendeeId: attendee.id, listingId: listing.id };
};

export const listingMoneyLegs = ({
  listingId,
  prefix,
  occurredAt,
  income,
  cost,
}: {
  listingId: number;
  prefix: string;
  occurredAt: string;
  income: number;
  cost: number;
}): TransferInput[] => [
  tx({
    amount: income,
    destination: account("revenue", listingId),
    eventGroup: `${prefix}-income`,
    kind: KIND.sale,
    occurredAt,
    reference: `${prefix}-income`,
    source: account("attendee", listingId),
  }),
  tx({
    amount: cost,
    destination: account("external", "world"),
    eventGroup: `${prefix}-cost`,
    kind: KIND.serviceCost,
    occurredAt,
    reference: `${prefix}-cost`,
    source: account("cost", listingId),
  }),
];

export const seededAttendee = async (): Promise<{
  attendeeId: number;
  listingId: number;
}> => {
  const listing = await createTestListing({
    maxAttendees: 10,
    name: "Manual listing",
    thankYouUrl: "https://example.com",
  });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Ada Lovelace",
    "ada@example.com",
  );
  return { attendeeId: attendee.id, listingId: listing.id };
};

export const postAttendeePayment = async (
  attendeeId: number,
  amount = "12.34",
  entryType = MANUAL_ATTENDEE_PAYMENT,
): Promise<void> => {
  const returnUrl = `/admin/attendees/${attendeeId}`;
  const { response } = await adminFormPost(
    `/admin/ledger/attendee/${attendeeId}/add`,
    {
      amount,
      entryType,
      occurredAt: "2026-06-22T09:30",
      returnUrl,
    },
  );
  await expectFlashRedirect(returnUrl, "Money change added.")(response);
  const [entry] = await getAllActivityLog(1);
  expect(entry?.message).toBe("Manual ledger entry added");
};
