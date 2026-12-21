/**
 * An import runs the same listing and group validators the admin forms do, so
 * the route must load their message catalogs or a refusal becomes a 500.
 */

import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { handleRequest } from "#routes";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import { loginAsAdmin } from "#test-utils/session.ts";

describeWithEnv("catalog import refusal messages", { db: true }, () => {
  const submitImport = async (payload: unknown): Promise<Response> => {
    const { cookie, csrfToken } = await loginAsAdmin();
    return handleRequest(
      mockMultipartRequest("/admin/catalog/import", { csrfToken }, cookie, {
        contentType: "application/json",
        data: new TextEncoder().encode(JSON.stringify(payload)),
        fieldName: "catalogFile",
        name: "catalog.json",
      }),
    );
  };

  it("a customisable-days and pay-more clash is explained, not a server error", async () => {
    const response = await submitImport({
      kind: "listing",
      listing: {
        canPayMore: true,
        customisableDays: true,
        dayPrices: { 1: 1000 },
        durationDays: 1,
        maxAttendees: 5,
        maxPrice: 2000,
        name: "Clashing Import",
        unitPrice: 1000,
      },
      parents: [],
      version: 1,
    });

    await expectFormError(response, t("error.customisable_days_with_pay_more"));
  });

  it("a group type clash is explained, not a server error", async () => {
    const group = await createTestGroup({ name: "Import Type Group" });
    await createTestListing({
      groupId: group.id,
      listingType: "daily",
      name: "Daily Member",
    });

    const response = await submitImport({
      groups: [{ group: "Import Type Group" }],
      kind: "listing",
      listing: {
        listingType: "standard",
        maxAttendees: 5,
        name: "Standard Import",
        unitPrice: 1000,
      },
      parents: [],
      version: 1,
    });

    await expectFormError(
      response,
      t("error.group_listing_type_mismatch", { type: "daily" }),
    );
  });
});
