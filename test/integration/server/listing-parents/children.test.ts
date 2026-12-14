import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { getListingActivityLog } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  linkedParentChild,
  parentAndChild,
} from "#test-utils/listing-parents/helpers.ts";
import {
  listingEditPageHtml,
  listingRosterPageHtml,
  postChildren,
} from "#test-utils/parents.ts";
import { beforeNextTransaction } from "#test-utils/record-queries.ts";

/** The rendered edit-page HTML for the first attendee of a booking result. */
const attendeeEditHtml = async (result: unknown): Promise<string> => {
  const { adminGet } = await import("#test-utils/session.ts");
  const attendee = (result as { success: true; attendees: { id: number }[] })
    .attendees[0]!;
  const response = await adminGet(`/admin/attendees/${attendee.id}/edit`);
  return response.text();
};

/** Save a child list through the form and read its refusal. A refused save
 *  stores no edge. */
const expectChildrenRefused = async (
  parent: { id: number },
  ids: number[],
  message: string,
): Promise<void> => {
  const response = await postChildren(parent.id, ids);
  expectFlash(response, message, false);
  expect(await listingChildren.getIds(parent.id)).toEqual([]);
};

describeWithEnv("server > listing parents > children", { db: true }, () => {
  it("saves the chosen children and redirects", async () => {
    const { parent, child } = await parentAndChild();
    const res = await postChildren(parent.id, [child.id]);
    assertStringIncludes(
      res.headers.get("location") ?? "",
      `/admin/listing/${parent.id}/edit`,
    );
    // A success flash, not an error one.
    expectFlash(res, "Required children updated");
    expect(await listingChildren.getIds(parent.id)).toEqual([child.id]);
    // The save is recorded in the listing's activity log, with the count
    // singularised ("1 listing", not "1 listings").
    const logs = await getListingActivityLog(parent.id);
    const entry = logs.find((l) =>
      l.message.includes("required children set to"),
    );
    expect(entry?.message).toBe(
      "Listing 'Base unit' required children set to 1 listing",
    );
  });

  it("shows a validation error when a child vanishes before the write", async () => {
    const { parent, child } = await parentAndChild();
    const restore = beforeNextTransaction(async () => {
      await execute(sql`DELETE FROM listings WHERE id = ${child.id}`);
    });

    let response: Response;
    try {
      response = await postChildren(parent.id, [child.id]);
    } finally {
      restore();
    }

    assertStringIncludes(
      response.headers.get("location") ?? "",
      "/admin/listings",
    );
    expectFlash(response, t("error.child_listing_deleted"), false);
    expect(await listingChildren.getIds(parent.id)).toEqual([]);
  });

  it("refuses a child list the form cannot save", async () => {
    const { parent, child } = await parentAndChild();
    const cases: readonly (readonly [number[], string])[] = [
      [
        [parent.id, child.id],
        t("listings_table.children_err_self", { name: parent.name }),
      ],
      [[child.id, parent.id + 9999], t("listings_table.children_err_missing")],
      [
        [child.id, 0],
        t("fields.validation.pick_from_list", {
          label: t("listings_table.children_legend"),
        }),
      ],
    ];
    for (const [ids, message] of cases) {
      await expectChildrenRefused(parent, ids, message);
    }
  });

  it("saves one edge for a child id the form repeats", async () => {
    const { parent, child } = await parentAndChild();
    const response = await postChildren(parent.id, [child.id, child.id]);
    expectFlash(response, "Required children updated");
    expect(await listingChildren.getIds(parent.id)).toEqual([child.id]);
  });

  it("renders the section with the chosen child checked", async () => {
    const { parent, child } = await linkedParentChild();
    const html = await listingEditPageHtml(parent.id);
    expectIncludesAll(html, [
      "Required child listings",
      `<input checked name="childListingIds" type="checkbox" value="${child.id}">`,
    ]);
  });

  it("saves multiple children", async () => {
    const parent = await createTestListing({ name: "Base unit" });
    const childA = await createTestListing({ name: "Add-on A" });
    const childB = await createTestListing({ name: "Add-on B" });
    const response = await postChildren(parent.id, [childA.id, childB.id]);
    expectFlash(response, "Required children updated");
    expect(await listingChildren.getIds(parent.id)).toEqual(
      [childA.id, childB.id].sort((a, b) => a - b),
    );
    const logs = await getListingActivityLog(parent.id);
    expect(
      logs
        .filter((entry) => entry.message.includes("required children set to"))
        .map((entry) => entry.message),
    ).toEqual(["Listing 'Base unit' required children set to 2 listings"]);
  });

  it("renders unticked siblings without the checked attribute", async () => {
    const parent = await createTestListing({ name: "Base unit" });
    const child = await createTestListing({ name: "Add-on" });
    const other = await createTestListing({ name: "Unrelated" });
    await postChildren(parent.id, [child.id]);
    const html = await listingEditPageHtml(parent.id);
    expectIncludesAll(html, [
      `<input checked name="childListingIds" type="checkbox" value="${child.id}">`,
      `<input name="childListingIds" type="checkbox" value="${other.id}">`,
    ]);
  });

  it("shows what a child is offered under", async () => {
    const { child } = await linkedParentChild();
    const html = await listingEditPageHtml(child.id);
    assertStringIncludes(
      html,
      "This listing is itself offered under: Base unit.",
    );
  });

  it("pre-disables a candidate that is itself a parent (usability #4)", async () => {
    // `child` already has its own child `grandchild`, so it can't also be a
    // child of `parent` — its candidate checkbox is disabled with the reason,
    // so the operator can't tick an edge the save would reject.
    const parent = await createTestListing({ name: "Base unit" });
    const child = await createTestListing({ name: "Mid" });
    const grandchild = await createTestListing({ name: "Leaf" });
    await postChildren(child.id, [grandchild.id]);
    const html = await listingEditPageHtml(parent.id);
    expectIncludesAll(html, [
      `<input disabled name="childListingIds" type="checkbox" value="${child.id}">`,
      "already has its own child listings",
    ]);
  });

  it("pre-disables a daily candidate under a non-daily parent (usability #4)", async () => {
    const parent = await createTestListing({ name: "Base unit" });
    const daily = await createTestListing({
      listingType: "daily",
      name: "Daily add-on",
    });
    const html = await listingEditPageHtml(parent.id);
    assertStringIncludes(
      html,
      `<input disabled name="childListingIds" type="checkbox" value="${daily.id}">`,
    );
  });

  it("a child listing's edit page shows the inherited-fields banner (usability #3)", async () => {
    const { child } = await linkedParentChild();
    const html = await listingEditPageHtml(child.id);
    expectIncludesAll(html, [
      "This listing is offered as a child of Base unit",
      "Inherited from the parent when this listing is chosen as a child",
    ]);
  });

  it("a non-child listing's edit page shows no inherited-fields banner", async () => {
    const standalone = await createTestListing({ name: "Standalone" });
    const html = await listingEditPageHtml(standalone.id);
    assert(!html.includes("This listing is offered as a child of"));
    assert(
      !html.includes(
        "Inherited from the parent when this listing is chosen as a child",
      ),
    );
  });

  it("a parent's detail page warns when manually adding an attendee (usability #2b)", async () => {
    const { parent } = await linkedParentChild();
    const html = await listingRosterPageHtml(parent.id);
    assertStringIncludes(
      html,
      "This listing requires a child listing (Add-on)",
    );
  });

  it("a non-parent's detail page shows no manual-add child warning", async () => {
    const standalone = await createTestListing({ name: "Standalone" });
    const html = await listingRosterPageHtml(standalone.id);
    assert(!html.includes("requires a child listing"));
  });

  it("the edit tab of an attendee who booked only a parent names both missing children (usability #6)", async () => {
    const { bookAttendee } = await import(
      "#test-utils/db-helpers/attendee-payments.ts"
    );
    const { parent, child } = await parentAndChild();
    const second = await createTestListing({ name: "Extra" });
    await postChildren(parent.id, [child.id, second.id]);
    // bookAttendee writes through the atomic path (no gate), creating exactly the
    // lone-parent state an admin manual add would.
    const result = await bookAttendee(parent, { name: "Ada" });
    const html = await attendeeEditHtml(result);
    assertStringIncludes(
      html,
      "Base unit needs one of its child listings booked too (Add-on, Extra). Add one on the customer's Edit tab.",
    );
  });

  it("the edit tab of an attendee who booked both parent and child shows no missing-child warning", async () => {
    const { attendeesApi } = await import("#db/attendees/api.ts");
    const { parent, child } = await linkedParentChild();
    // Both lines booked on the one attendee — the gate is satisfied.
    const result = await attendeesApi.createAttendeeAtomic({
      bookings: [{ listingId: parent.id }, { listingId: child.id }],
      email: "a@b.com",
      name: "Ada",
    });
    const html = await attendeeEditHtml(result);
    assert(!html.includes("needs one of its child listings"));
  });

  it("notes when there are no other listings to choose from", async () => {
    const only = await createTestListing({ name: "Solo" });
    const html = await listingEditPageHtml(only.id);
    assertStringIncludes(html, "No other listings to choose from yet.");
  });
});
