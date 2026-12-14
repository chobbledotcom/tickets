import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { BlindIndex } from "#crypto/sealed.ts";
import { resultRows, withTransaction } from "#db/client.ts";
import { getListingWithCount, updateListing } from "#db/listings/records.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { listingInputToEdge } from "#shared/listing-edge.ts";
import {
  keepDailyListingDate,
  performListingDelete,
  refuseUndatedListingSwitch,
  toggleListingActive,
  validateListingInput,
} from "#shared/listings-actions.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { downloadRaw, uploadRaw } from "#shared/storage.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import {
  createHiddenPackageGroup,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  listingWithTwoUndatedBookings,
} from "#test-utils/db-helpers/listings.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";
import { testListingInput } from "#test-utils/factories.ts";
import { withLocalStorageEnabled } from "#test-utils/mocks.ts";
import { makeParent } from "#test-utils/parents-scenario.ts";
import type { ListingWithCount } from "#types";
import { inputFor } from "./listings-actions/helpers.ts";

setupTestEncryptionKey();

describe("keepDailyListingDate", () => {
  const stored = (listingType: "daily" | "standard") => ({
    date: "2027-03-04T10:00",
    listingType,
  });

  it("a typed date always writes", () => {
    expect(
      keepDailyListingDate("2028-01-02T09:00", stored("daily"), "daily"),
    ).toBe("2028-01-02T09:00");
    expect(
      keepDailyListingDate("2028-01-02T09:00", stored("standard"), undefined),
    ).toBe("2028-01-02T09:00");
  });

  it("an empty date keeps the stored one while the listing is or becomes daily", () => {
    expect(keepDailyListingDate("", stored("daily"), undefined)).toBe(
      "2027-03-04T10:00",
    );
    expect(keepDailyListingDate("", stored("daily"), "standard")).toBe(
      "2027-03-04T10:00",
    );
    expect(keepDailyListingDate("", stored("standard"), "daily")).toBe(
      "2027-03-04T10:00",
    );
  });

  it("an empty date stays empty for a listing that is and stays standard", () => {
    expect(keepDailyListingDate("", stored("standard"), undefined)).toBe("");
    expect(keepDailyListingDate("", stored("standard"), "standard")).toBe("");
  });
});

describe("listingInputToEdge", () => {
  it("defaults every optional field for a sparse input", () => {
    expect(listingInputToEdge({ name: "Bare" }, 7)).toEqual({
      assignBuiltSite: false,
      customisableDays: false,
      dayPrices: {},
      durationDays: 1,
      id: 7,
      listingType: "standard",
      minQuantity: 1,
      monthsPerUnit: 0,
      name: "Bare",
    });
  });

  it("carries through populated fields", () => {
    const input = {
      assignBuiltSite: true,
      customisableDays: true,
      dayPrices: { 1: 100, 2: 200 },
      durationDays: 2,
      listingType: "daily" as const,
      monthsPerUnit: 12,
      name: "Full",
    };
    expect(listingInputToEdge(input, 3)).toEqual({
      assignBuiltSite: true,
      customisableDays: true,
      dayPrices: { 1: 100, 2: 200 },
      durationDays: 2,
      id: 3,
      listingType: "daily",
      minQuantity: 1,
      monthsPerUnit: 12,
      name: "Full",
    });
  });
});

// validateListingInput now reads the catalog (for cross-entity name
// uniqueness), so these cases run against an empty test DB — no listing/group
// shares these names, so the uniqueness check passes and each case exercises
// the specific rule it names.
describeWithEnv("validateListingInput", { db: true }, () => {
  /** A listing input with the slug fields every validation case needs; the
   * fixture index is a hand-crafted stand-in for the blind index (test cast). */
  const sluggedInput = (
    overrides: Partial<Parameters<typeof testListingInput>[0]> = {},
  ): ListingInput => ({
    ...testListingInput(overrides),
    slug: "test-listing",
    slugIndex: "test-index" as BlindIndex,
  });

  it("rejects assignBuiltSite with initialSiteMonths <= 0", async () => {
    const input: ListingInput = sluggedInput({
      assignBuiltSite: true,
      hidden: true,
      initialSiteMonths: 0,
      monthsPerUnit: 1,
      purchaseOnly: true,
    });
    const error = await validateListingInput(input);
    expect(error).toBe(
      "Initial site months is required when a site is assigned.",
    );
  });

  it("rejects assignBuiltSite without initial site months", async () => {
    const input: ListingInput = sluggedInput({
      assignBuiltSite: true,
      hidden: true,
      monthsPerUnit: 1,
      purchaseOnly: true,
    });
    const error = await validateListingInput(input);
    expect(error).toBe(
      "Initial site months is required when a site is assigned.",
    );
  });

  it("rejects a built-site plan that is also a renewal tier", async () => {
    const input: ListingInput = sluggedInput({
      assignBuiltSite: true,
      hidden: true,
      initialSiteMonths: 1,
      monthsPerUnit: 1,
      purchaseOnly: true,
    });
    const error = await validateListingInput(input);
    expect(error).toBe(
      "A listing that assigns a site cannot also be a renewal tier. Turn off months per unit or stop assigning a site.",
    );
  });

  it("accepts assignBuiltSite when its only selling rule is the plan", async () => {
    // monthsPerUnit stays unstated: a plan is not a renewal tier.
    const input: ListingInput = sluggedInput({
      assignBuiltSite: true,
      hidden: false,
      initialSiteMonths: 1,
      purchaseOnly: false,
    });
    await expect(validateListingInput(input)).resolves.toBeNull();
  });

  it("rejects unsafe thank_you_url before webhook validation", async () => {
    const input: ListingInput = sluggedInput({
      thankYouUrl: "https://127.0.0.1/thanks",
      webhookUrl: "https://example.com/webhook",
    });
    await expect(validateListingInput(input)).resolves.toBe(
      "Thank you URL must be a public https:// domain",
    );
  });

  it("rejects unsafe webhook_url", async () => {
    const input: ListingInput = sluggedInput({
      thankYouUrl: "https://example.com/thanks",
      webhookUrl: "https://127.0.0.1/webhook",
    });
    await expect(validateListingInput(input)).resolves.toBe(
      "Webhook URL must be a public https:// domain",
    );
  });

  const customisableInput = (
    overrides: Parameters<typeof testListingInput>[0],
  ): ListingInput => sluggedInput({ customisableDays: true, ...overrides });

  it("rejects customisable days combined with pay-more", async () => {
    const input = customisableInput({
      canPayMore: true,
      dayPrices: { 1: 1000 },
      durationDays: 1,
    });
    await expect(validateListingInput(input)).resolves.toBe(
      t("error.customisable_days_with_pay_more"),
    );
  });

  it("rejects customisable days when neither prices nor a duration are set", async () => {
    const input = customisableInput({});
    await expect(validateListingInput(input)).resolves.toBe(
      "Set a price for at least one day count (1 up to the maximum days)",
    );
  });

  it("rejects customisable days with no priced day counts", async () => {
    const input = customisableInput({ dayPrices: {}, durationDays: 3 });
    await expect(validateListingInput(input)).resolves.toBe(
      "Set a price for at least one day count (1 up to the maximum days)",
    );
  });

  it("rejects customisable days when prices only exceed the maximum", async () => {
    const input = customisableInput({
      dayPrices: { 5: 4000 },
      durationDays: 3,
    });
    await expect(validateListingInput(input)).resolves.toBe(
      "Set a price for at least one day count (1 up to the maximum days)",
    );
  });

  it("accepts customisable days with at least one in-range price", async () => {
    const input = customisableInput({
      dayPrices: { 1: 1000, 2: 1800 },
      durationDays: 3,
    });
    await expect(validateListingInput(input)).resolves.toBeNull();
  });

  const NAME_IN_USE = "Name is already in use by another listing or group";

  const namedInput = (name: string): ListingInput => ({
    ...testListingInput({ name }),
    slug: "some-slug",
    // Hand-crafted fixture stand-in for the blind index — test cast.
    slugIndex: "some-index" as BlindIndex,
  });

  it("rejects a create whose name is used by an existing listing", async () => {
    await createTestListing({ name: "Taken Name" });
    await expect(validateListingInput(namedInput("Taken Name"))).resolves.toBe(
      NAME_IN_USE,
    );
  });

  it("rejects a create whose name is used by a group", async () => {
    await createTestGroup({ name: "Group Name" });
    await expect(validateListingInput(namedInput("Group Name"))).resolves.toBe(
      NAME_IN_USE,
    );
  });

  it("lets a listing keep its own name on edit", async () => {
    const listing = await createTestListing({ name: "Mine" });
    await expect(
      validateListingInput(namedInput("Mine"), listing.id),
    ).resolves.toBeNull();
  });

  it("rejects renaming a listing to another listing's name", async () => {
    const first = await createTestListing({ name: "First" });
    const second = await createTestListing({ name: "Second" });
    await expect(
      validateListingInput(namedInput(first.name), second.id),
    ).resolves.toBe(NAME_IN_USE);
  });
});

describeWithEnv("validateListingInput package membership", { db: true }, () => {
  it("rejects a package group when the listing is a child of another", async () => {
    const { child } = await makeParent({
      children: [{ name: "Edge Child" }],
      parent: { name: "Edge Parent" },
    });
    const pkg = await createTestGroup({ isPackage: true, name: "Edge Pkg" });

    // A package member may never itself be another listing's child, and the
    // error names the offending listing and that specific reason.
    const error = await validateListingInput(
      inputFor({ groupIds: [pkg.id], name: "Edge Child" }),
      child.id,
    );
    expect(error).toBe(
      t("error.package_member_is_addon", { name: "Edge Child" }),
    );
  });

  it("rejects a hidden package when the listing gates its own children", async () => {
    const { parent: gp } = await makeParent({
      children: [{ name: "Gate Child" }],
      parent: { name: "Gate Parent" },
    });
    const hidden = await createHiddenPackageGroup("Hidden Pkg");

    // A hidden package collapses members to the package name, so a member that
    // gates children (would render a child selector) leaks them.
    const error = await validateListingInput(
      inputFor({ groupIds: [hidden.id], name: "Gate Parent" }),
      gp.id,
    );
    expect(error).toBe(
      t("error.package_member_gates_children_hidden", { name: "Gate Parent" }),
    );
  });
});

describeWithEnv("validateListingInput renewal config", { db: true }, () => {
  it("rejects months-per-unit without No check-in and Hidden", async () => {
    const error = await validateListingInput(
      inputFor({ monthsPerUnit: 1, name: "Renewal One" }),
    );
    expect(error).toBe(
      "Months per unit requires No check-in and Hidden listing to be enabled.",
    );
  });

  it("accepts months-per-unit with No check-in and Hidden", async () => {
    const error = await validateListingInput(
      inputFor({
        hidden: true,
        monthsPerUnit: 1,
        name: "Renewal Two",
        purchaseOnly: true,
      }),
    );
    expect(error).toBeNull();
  });
});

describeWithEnv("toggleListingActive", { db: true }, () => {
  it("is a no-op when already in the target state", async () => {
    const listing = await createTestListing({ name: "Toggle Noop" });
    const withCount = (await getListingWithCount(listing.id))!;
    expect(await toggleListingActive(listing.id, withCount, true)).toEqual({
      noChange: true,
    });
  });

  /** Toggle `listing` to `active`, assert the row it wrote, and assert the
   *  activity row that names the listing and the direction. */
  const expectToggled = async (
    listing: { id: number; name: string },
    active: boolean,
    verb: "deactivated" | "reactivated",
  ): Promise<void> => {
    const withCount = (await getListingWithCount(listing.id))!;
    const result = await toggleListingActive(listing.id, withCount, active);
    expect(result).toMatchObject({ updated: { active } });
    const log = await getAllActivityLog();
    expect(
      log.some(
        (e) => e.message.includes(listing.name) && e.message.includes(verb),
      ),
    ).toBe(true);
  };

  it("deactivates, persists, and logs the deactivation", async () => {
    const listing = await createTestListing({ name: "Toggle Off" });
    await expectToggled(listing, false, "deactivated");
  });

  it("reactivates and logs the reactivation", async () => {
    const listing = await createTestListing({ name: "Toggle On" });
    await updateListing(listing.id, { active: false });
    await expectToggled(listing, true, "reactivated");
  });
});

describeWithEnv("performListingDelete", { db: true }, () => {
  it("removes the row, deletes its storage files, and logs it", async () => {
    await withLocalStorageEnabled(async () => {
      const listing = await createTestListing({ name: "Delete Me" });
      await uploadRaw(new Uint8Array([1, 2, 3]), "delete-me.pdf");
      await updateListing(listing.id, {
        attachmentName: "delete-me.pdf",
        attachmentUrl: "delete-me.pdf",
      });
      expect(await downloadRaw("delete-me.pdf")).not.toBeNull();

      const withCount = (await getListingWithCount(listing.id))!;
      await performListingDelete(withCount);

      expect(await getListingWithCount(listing.id)).toBeNull();
      expect(await downloadRaw("delete-me.pdf")).toBeNull();
      const log = await getAllActivityLog();
      expect(log.some((e) => e.message.includes("Delete Me"))).toBe(true);
    });
  });

  it("keeps the attachment file when the database delete fails", async () => {
    await withLocalStorageEnabled(async () => {
      const listing = await createTestListing({ name: "Delete Blocked" });
      await uploadRaw(new Uint8Array([4, 5, 6]), "delete-blocked.pdf");
      await updateListing(listing.id, {
        attachmentName: "delete-blocked.pdf",
        attachmentUrl: "delete-blocked.pdf",
      });
      const withCount = (await getListingWithCount(listing.id))!;

      await withDbFault(
        sql`CREATE TRIGGER test_listing_delete_fault
          BEFORE DELETE ON listings
          BEGIN
            SELECT RAISE(ABORT, 'listing delete unavailable');
          END`,
        "test_listing_delete_fault",
        async () => {
          await expect(performListingDelete(withCount)).rejects.toThrow(
            "listing delete unavailable",
          );
        },
      );

      expect(await getListingWithCount(listing.id)).not.toBeNull();
      expect(await downloadRaw("delete-blocked.pdf")).not.toBeNull();
    });
  });
});

/** The guard's verdict for one listing's would-be daily save. */
const guardVerdict = (listing: ListingWithCount): Promise<string | null> =>
  withTransaction((tx) =>
    refuseUndatedListingSwitch(
      tx,
      listing.id,
      inputFor({ groupIds: [], listingType: "daily" }),
    ),
  );

describeWithEnv("refuseUndatedListingSwitch", { db: true }, () => {
  it("names the undated bookings a bare switch would strand", async () => {
    const listing = await listingWithTwoUndatedBookings();
    expect(await guardVerdict(listing)).toBe(
      t("listings_table.switch_daily_undated_guard", { count: 2 }),
    );
  });

  it("lets a save through when nothing would be stranded", async () => {
    const listing = await createTestListing({ maxAttendees: 10 });
    expect(await guardVerdict(listing)).toBe(null);
  });

  it("reads a missing listing type as the ordinary kind it stays", async () => {
    const listing = await listingWithTwoUndatedBookings();
    await withTransaction(async (tx) => {
      const refusal = await refuseUndatedListingSwitch(
        tx,
        listing.id,
        inputFor({ groupIds: [] }),
      );
      expect(refusal).toBeNull();
    });
  });

  it("refuses a confirmed undated switch inside the transaction when active stock is assigned", async () => {
    const listing = await listingWithTwoUndatedBookings();
    await withTransaction(async (tx) => {
      const [firstLine] = resultRows<{ id: number }>(
        await tx.execute(
          sql`SELECT id FROM listing_attendees WHERE listing_id = ${listing.id} LIMIT 1`,
        ),
      );
      if (firstLine === undefined) throw new Error("Expected booking line");
      const lineId = firstLine.id;
      await tx.execute(
        sql`INSERT INTO stock_allocations (listing_attendee_id, stock_item_id, quantity, status, created, updated_at)
            VALUES (${lineId}, 1, 1, 'reserved', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z')`,
      );
      const refusal = await refuseUndatedListingSwitch(
        tx,
        listing.id,
        inputFor({ groupIds: [], listingType: "daily" }),
        true,
      );
      expect(refusal).toBe(t("error.listing_date_has_stock_allocations"));
    });
  });
});
