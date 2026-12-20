/** The listing page toggle handlers' repeat refusals: the transaction reads
 *  the stored row and the page answers with the plain-words copy. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { t } from "#i18n";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestListing,
  racedByListingDelete,
} from "#test-utils/db-helpers/listings.ts";
import { rescuingPageSetup } from "#test-utils/listing-parents/helpers.ts";
import { ownerPagePost } from "./parity/helpers.ts";

describeWithEnv("listing page toggle refusals", { db: true }, () => {
  it("returns 404 when a delete wins the race with deactivation", async () => {
    const listing = await createTestListing({ name: "Vanishing listing" });
    const response = await racedByListingDelete(listing.id, () =>
      ownerPagePost(`/admin/listing/${listing.id}/deactivate`, {
        confirmIdentifier: listing.name,
      }),
    );
    expect(response.status).toBe(404);
    expect(await getListingWithCount(listing.id)).toBeNull();
  });

  it("deactivate refuses an already deactivated listing", async () => {
    const listing = await createTestListing({ name: "Already Off" });
    await ownerPagePost(`/admin/listing/${listing.id}/deactivate`, {
      confirmIdentifier: "Already Off",
    });
    const repeat = await ownerPagePost(
      `/admin/listing/${listing.id}/deactivate`,
      { confirmIdentifier: "Already Off" },
    );
    await expectFormError(repeat, t("error.listing_already_deactivated"), 409);
    expect((await getListingWithCount(listing.id))?.active).toBe(false);
  });

  it("reactivate refuses an already active listing", async () => {
    const listing = await createTestListing({ name: "Already On" });
    const repeat = await ownerPagePost(
      `/admin/listing/${listing.id}/reactivate`,
      { confirmIdentifier: "Already On" },
    );
    await expectFormError(repeat, t("error.listing_already_active"), 409);
    expect((await getListingWithCount(listing.id))?.active).toBe(true);
  });

  it("checks the typed name before running the transactional deactivation guard", async () => {
    const { thatPage } = await rescuingPageSetup();
    const wrong = await ownerPagePost(
      `/admin/listing/${thatPage.id}/deactivate`,
      { confirmIdentifier: "Wrong Name" },
    );
    await expectFormError(
      wrong,
      "Listing name does not match. Please type the exact listing name to confirm deactivateion.",
    );
    expect((await getListingWithCount(thatPage.id))?.active).toBe(true);
  });
});
