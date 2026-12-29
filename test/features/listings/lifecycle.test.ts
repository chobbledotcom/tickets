/** The listing page toggle handlers' repeat refusals: the transaction reads
 *  the stored row and the page answers with the plain-words copy. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { t } from "#i18n";
import { ownerPagePost } from "#test/features/admin/parity/helpers.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { rescuingPageSetup } from "#test-utils/listing-parents/helpers.ts";

describeWithEnv("listing page toggle refusals", { db: true }, () => {
  it("deactivate refuses an already deactivated listing", async () => {
    const listing = await createTestListing({ name: "Already Off" });
    await ownerPagePost(`/admin/listing/${listing.id}/deactivate`, {
      confirmIdentifier: "Already Off",
    });
    const repeat = await ownerPagePost(
      `/admin/listing/${listing.id}/deactivate`,
      { confirmIdentifier: "Already Off" },
    );
    await expectFlashRedirect(
      `/admin/listing/${listing.id}/deactivate`,
      t("error.listing_already_deactivated"),
      false,
    )(repeat);
    expect((await getListingWithCount(listing.id))?.active).toBe(false);
  });

  it("reactivate refuses an already active listing", async () => {
    const listing = await createTestListing({ name: "Already On" });
    const repeat = await ownerPagePost(
      `/admin/listing/${listing.id}/reactivate`,
      { confirmIdentifier: "Already On" },
    );
    await expectFlashRedirect(
      `/admin/listing/${listing.id}/reactivate`,
      t("error.listing_already_active"),
      false,
    )(repeat);
    expect((await getListingWithCount(listing.id))?.active).toBe(true);
  });

  it("checks the typed name before running the transactional deactivation guard", async () => {
    const { thatPage } = await rescuingPageSetup();
    const wrong = await ownerPagePost(
      `/admin/listing/${thatPage.id}/deactivate`,
      { confirmIdentifier: "Wrong Name" },
    );
    await expectFlashRedirect(
      `/admin/listing/${thatPage.id}/deactivate`,
      "Listing name does not match. Please type the exact listing name to confirm deactivateion.",
      false,
    )(wrong);
    expect((await getListingWithCount(thatPage.id))?.active).toBe(true);
  });
});
