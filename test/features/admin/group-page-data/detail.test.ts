import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { MANUAL_LISTING_COST } from "#accounting/manual-entries.ts";
import { postTransfers } from "#accounting/store.ts";
import { setGroupPackageMembers } from "#db/groups.ts";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { account } from "#shared/ledger/account.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectStatus,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { tx } from "#test-utils/ledger.ts";
import { adminGet, createTestManagerSession } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";
import { usableInputsOfKind } from "#test-utils/test-browser/forms.ts";
import { theWayToPost } from "#test-utils/test-browser/pressing.ts";

describeWithEnv(
  "server (admin groups) — detail & sharing",
  { db: true },
  () => {
    beforeEach(() => {
      setDemoModeForTest(false);
    });

    afterEach(() => {
      setDemoModeForTest(false);
    });

    describe("GET /admin/groups/:id — detail & sharing", () => {
      it("accessible to managers", async () => {
        await enableFeature("money");
        const group = await createTestGroup({
          name: "Detail Allow",
          slug: "detail-allow",
        });
        await createTestListing({
          groupId: group.id,
          name: "Paid manager listing",
          unitPrice: 1000,
        });
        const response = await awaitTestRequest(`/admin/groups/${group.id}`, {
          cookie: await createTestManagerSession("mgr-detail"),
        });
        expectStatus(200)(response);
        assert(
          !(await response.text()).includes(`/admin/ledger?group=${group.id}`),
        );
      });

      it("shows group detail with listings and embed options", async () => {
        await enableFeature("money");
        const group = await createTestGroup({
          name: "Detail Group",
          slug: "detail-group",
        });
        await createTestListing({
          groupId: group.id,
          name: "Grouped Listing",
          unitPrice: 1000,
        });

        const response = await adminGet(`/admin/groups/${group.id}`);
        // Edit/delete moved to the Edit and Actions tabs; the Overview tab keeps
        // the info table, membership checkboxes, and share/embed affordances.
        await expectHtmlResponse(
          response,
          200,
          "Detail Group",
          "detail-group",
          "Grouped Listing",
          "Public URL",
          "/ticket/detail-group",
          "QR Code",
          "/ticket/detail-group/qr",
          "Embed Script",
          "data-listings=",
          "Embed Iframe",
          "iframe",
          `href="/admin/ledger?group=${group.id}"`,
        );
      });

      it("a regular group with a sold-out but visible member stays shareable", async () => {
        // A non-package group is shareable whenever it has a visible member, even
        // if that member is sold out — bookability only gates PACKAGE groups.
        const group = await createTestGroup({
          name: "Sold Out Group",
          slug: "sold-out-group",
        });
        const listing = await createTestListing({
          groupId: group.id,
          maxAttendees: 1,
          name: "Sold Out Member",
        });
        await createTestAttendee(
          listing.id,
          listing.slug,
          "Buyer",
          "buyer@test.com",
        );

        const response = await adminGet(`/admin/groups/${group.id}`);
        const html = await response.text();
        // The embed/share affordances render despite the member being sold out.
        expectIncludesAll(html, ["Embed Script", "/ticket/sold-out-group"]);
      });

      it("a bookable package is shareable — public URL, QR, and embed render", async () => {
        // A package (unlike a regular group) gates its share affordances on the
        // whole bundle being bookable. A priced, uncapped member makes it so.
        const group = await createTestGroup({
          isPackage: true,
          name: "Bookable Pkg",
          slug: "bookable-pkg",
        });
        const member = await createTestListing({
          groupId: group.id,
          maxAttendees: 10,
          name: "Bookable Member",
          unitPrice: 1000,
        });
        await setGroupPackageMembers(group.id, [
          { listingId: member.id, price: 1000 },
        ]);

        const html = await (await adminGet(`/admin/groups/${group.id}`)).text();
        expectIncludesAll(html, [
          "/ticket/bookable-pkg",
          `embed-script-${group.id}`,
        ]);
      });

      it("a sold-out package hides its share affordances", async () => {
        // The bundle can't be booked once its only member is full, so the package
        // (unlike a regular group) drops the public URL / QR / embed.
        const group = await createTestGroup({
          isPackage: true,
          name: "Sold Out Pkg",
          slug: "sold-out-pkg",
        });
        const member = await createTestListing({
          groupId: group.id,
          maxAttendees: 1,
          name: "Sold Package Member",
          unitPrice: 1000,
        });
        await setGroupPackageMembers(group.id, [
          { listingId: member.id, price: 1000 },
        ]);
        await createTestAttendee(
          member.id,
          member.slug,
          "Buyer",
          "pkgbuyer@test.com",
        );

        const html = await (await adminGet(`/admin/groups/${group.id}`)).text();
        assertStringIncludes(html, "isn't currently for sale");
        assert(!html.includes("/ticket/sold-out-pkg"));
      });

      it("the save form checks this group's members and leaves other listings unchecked", async () => {
        // Membership is many-to-many, so a listing already in another group is
        // still offered here. The one save sets the whole membership.
        const groupA = await createTestGroup({
          name: "Group A",
          slug: "group-a",
        });
        const inOtherGroup = await createTestListing({
          groupId: groupA.id,
          name: "Other Group Member",
        });
        const target = await createTestGroup({
          name: "Target",
          slug: "target-g",
        });
        const ownMember = await createTestListing({
          groupId: target.id,
          name: "Target Member",
        });

        const html = await (
          await adminGet(`/admin/groups/${target.id}`)
        ).text();
        const { form } = theWayToPost(
          html,
          `/admin/groups/${target.id}/set-listings`,
        );
        const memberships = new Map(
          usableInputsOfKind(form, "checkbox")
            .filter((input) => input.name === "listingIds")
            .map((input) => [input.value, input.hasAttribute("checked")]),
        );
        assertEquals(memberships.get(String(ownMember.id)), true);
        assertEquals(memberships.get(String(inOtherGroup.id)), false);
        assert(!html.includes("<th>Listing name</th>"));
      });

      it("group revenue comes from the ledger and survives attendee deletion", async () => {
        const { bookAttendee } = await import(
          "#test-utils/db-helpers/attendee-payments.ts"
        );
        const { deleteAttendee } = await import("#db/attendees/delete.ts");
        const group = await createTestGroup({ name: "Rev", slug: "rev-group" });
        const listing = await createTestListing({
          groupId: group.id,
          name: "Paid Listing",
          unitPrice: 2500,
        });
        const result = await bookAttendee(listing, { pricePaid: 2500 });
        if (!result.success) throw new Error("booking failed");
        const attendeeId = result.attendees[0]!.id;

        const before = await adminGet(`/admin/groups/${group.id}`);
        await expectHtmlResponse(before, 200, "Total income earned", "£25");

        // Deleting the attendee purges its rows but not the ledger sale leg, so the
        // ledger-projected revenue still counts it — an attendee-sum would not.
        await deleteAttendee(attendeeId);
        const after = await adminGet(`/admin/groups/${group.id}`);
        await expectHtmlResponse(after, 200, "Total income earned", "£25");
      });

      it("shows an outside cost and ledger link for an otherwise-free group", async () => {
        const group = await createTestGroup({
          name: "Cost",
          slug: "cost-group",
        });
        const listing = await createTestListing({
          groupId: group.id,
          name: "Free Listing",
        });
        await postTransfers([
          tx({
            amount: 3000,
            destination: account("external", "world"),
            kind: MANUAL_LISTING_COST,
            reference: "group-outside-cost",
            source: account("revenue", listing.id),
          }),
        ]);

        const path = `/admin/groups/${group.id}`;
        const ledger = `href="/admin/ledger?group=${group.id}"`;
        const html = await expectHtmlResponse(
          await adminGet(path),
          200,
          "Costs paid outside checkout",
          "−£30",
        );
        assert(!html.includes(ledger));
        await enableFeature("money");
        await expectHtmlResponse(await adminGet(path), 200, ledger, "−£30");
      });

      it("shows hidden status on detail page when group is hidden", async () => {
        const group = await createTestGroup({
          hidden: true,
          name: "Hidden Detail",
          slug: "hidden-detail",
        });
        const response = await adminGet(`/admin/groups/${group.id}`);
        await expectHtmlResponse(
          response,
          200,
          "Hidden",
          "not shown in public listings list",
        );
      });

      it("does not show hidden status when group is visible", async () => {
        const group = await createTestGroup({
          name: "Visible Detail",
          slug: "visible-detail",
        });
        const response = await adminGet(`/admin/groups/${group.id}`);
        const html = await response.text();
        assert(!html.includes("not shown in public listings list"));
      });

      it("shows the share-unavailable note when group has no listings", async () => {
        const group = await createTestGroup({
          name: "Empty Group",
          slug: "empty-group",
        });
        const response = await adminGet(`/admin/groups/${group.id}`);
        // A group with no visible members has no live /ticket page, so the Overview
        // shows the share-unavailable note instead of a public URL / embed / QR.
        const html = await expectHtmlResponse(
          response,
          200,
          "isn't currently for sale",
        );
        assert(!html.includes(`/ticket/${group.slug}`));
        assert(!html.includes(`embed-script-${group.id}`));
      });

      it("shows an ungrouped listing unchecked in the save form", async () => {
        const group = await createTestGroup({
          name: "Target Group",
          slug: "target-group",
        });
        const ungrouped = await createTestListing({
          name: "Ungrouped Listing",
        });

        const response = await adminGet(`/admin/groups/${group.id}`);
        await expectHtmlResponse(
          response,
          200,
          "<legend>Listings</legend>",
          "Ungrouped Listing",
          `<input name="listingIds" type="checkbox" value="${ungrouped.id}"`,
          `/admin/groups/${group.id}/set-listings`,
        );
      });

      it("keeps the save form when the group has a member", async () => {
        const group = await createTestGroup({
          name: "Solo Group",
          slug: "solo-group",
        });
        await createTestListing({ groupId: group.id, name: "Already Grouped" });

        const response = await adminGet(`/admin/groups/${group.id}`);
        expectStatus(200)(response);
        const html = await response.text();
        assertStringIncludes(html, `/admin/groups/${group.id}/set-listings`);
        assertStringIncludes(html, "<span>Save</span>");
      });

      it("hides the save form when the group has no listings at all", async () => {
        const group = await createTestGroup({
          name: "Empty Group",
          slug: "empty-group",
        });

        const response = await adminGet(`/admin/groups/${group.id}`);
        expectStatus(200)(response);
        const html = await response.text();
        assert(!html.includes(`/admin/groups/${group.id}/set-listings`));
      });
    });
  },
);
