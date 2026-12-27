/**
 * Direct unit and route-boundary tests for `listings-edit-save.ts` — the
 * role-gated aggregate parser, multi-group overflow ordering, non-overflowing
 * stay flash, and Edit-tab error rendering.
 *
 * Full end-to-end edit outcomes and switch notices sit in
 * `listings-edit/edit.test.ts`, `changing-how-long-a-stay-lasts.feature`, and
 * `switching-a-listing-to-booked-by-the-day.feature`.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { recomputeListingBookingRanges } from "#db/attendees/update.ts";
import { execute } from "#db/client.ts";
import { assignListingsToGroup } from "#db/groups/membership/package-writes.ts";
import { tables } from "#db/select/tables.ts";
import { update } from "#db/write.ts";
import {
  earliestGroupCapOverflow,
  parseAggregatesForRole,
} from "#features/admin/listings-edit-save.ts";
import { parseFlashCookie } from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { buildUpdateListingForm } from "#test-utils/db-helpers/listing-forms.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { testFormParams } from "#test-utils/form-values.ts";
import { adminMultipartPost } from "#test-utils/session.ts";
import type { AdminSession } from "#types";

const sessionOf = (adminLevel: "owner" | "editor"): AdminSession =>
  ({ adminLevel }) as AdminSession;

const formWithAggregates = (bookedQuantity: string, ticketsCount: string) =>
  testFormParams({ bookedQuantity, ticketsCount });

describe("edit save path > aggregates by role", () => {
  it("an editor's crafted owner-level figures are ignored, never trusted", () => {
    const result = parseAggregatesForRole(
      sessionOf("editor"),
      formWithAggregates("99", "99"),
    );
    expect(result).toEqual({ input: null, ok: true });
  });

  it("staff submissions parse the editable aggregates", () => {
    const result = parseAggregatesForRole(
      sessionOf("owner"),
      formWithAggregates("12", "13"),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.input).toEqual({ bookedQuantity: 12, ticketsCount: 13 });
    }
  });
});

const DAY_1 = "2026-09-01";
const DAY_2 = "2026-09-02";

const capGroup = (id: number) =>
  execute(update(tables.groups, { maxAttendees: 10 }).where({ id }));

describeWithEnv("db > edit save path", { db: true }, () => {
  it("warns with the earliest overflow day across every group", async () => {
    // The day-later group carries the smaller id, so iteration meets its
    // overflow first: the warning must still name the earliest day.
    const dayLaterOverflow = await createTestGroup({ name: "Later overflow" });
    const dayEarlierOverflow = await createTestGroup({
      name: "Earlier overflow",
    });
    const target = await createDailyTestListing({
      groupId: dayLaterOverflow.id,
      maxAttendees: 100,
      maximumDaysAfter: 100,
    });
    await assignListingsToGroup([target.id], dayEarlierOverflow.id);
    const siblingLater = await createDailyTestListing({
      groupId: dayLaterOverflow.id,
      maxAttendees: 100,
      maximumDaysAfter: 100,
    });
    const siblingEarlier = await createDailyTestListing({
      groupId: dayEarlierOverflow.id,
      maxAttendees: 100,
      maximumDaysAfter: 100,
    });
    await bookAttendee(target, { date: DAY_1, quantity: 5 });
    await recomputeListingBookingRanges(target.id, 2);
    await bookAttendee(siblingLater, { date: DAY_2, quantity: 10 });
    await bookAttendee(siblingEarlier, { date: DAY_1, quantity: 10 });
    await capGroup(dayLaterOverflow.id);
    await capGroup(dayEarlierOverflow.id);

    expect(await earliestGroupCapOverflow(target.id)).toBe(DAY_1);
  });

  it("adds no warning to the flash when a longer stay fits every group", async () => {
    const listing = await createDailyTestListing({
      durationDays: 2,
      maxAttendees: 100,
      maximumDaysAfter: 100,
      name: "Retreat",
    });

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ durationDays: 4 }, listing),
    );

    expect(parseFlashCookie(response).success).toBe("Listing updated");
  });

  it("re-opens the Edit tab with the submitted groups when refused", async () => {
    const listing = await createTestListing({ name: "Refused" });
    const group = await createTestGroup({ name: "Chosen" });

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      {
        ...buildUpdateListingForm({}, listing),
        groupIds: String(group.id),
        name: "",
      },
    );

    expect(response.status).toBe(400);
    expectIncludesAll(await response.text(), [
      `<a aria-current="page" class="active" href="/admin/listing/${listing.id}/edit">Edit</a>`,
      "Listing name is required",
      `checked name="groupIds" type="checkbox" value="${group.id}"`,
    ]);
  });
});
