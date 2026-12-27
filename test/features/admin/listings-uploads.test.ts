/**
 * A listing's uploaded file: the redirect a save makes after handling it, and
 * what removing one does. Storage is not configured here, so these cover the
 * paths that do not need a storage zone.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { updateListing } from "#db/listings/records.ts";
import { readOneRow } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { processUploadsAndRedirect } from "#features/admin/listings-uploads.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost } from "#test-utils/session.ts";

describe("the redirect after a save that handled uploads", () => {
  it("says plainly that the save worked when nothing else happened", async () => {
    const response = await processUploadsAndRedirect(
      new FormData(),
      1,
      "/admin/listing/1",
      "Listing updated",
    );

    expectRedirectWithFlash("/admin/listing/1", "Listing updated")(response);
  });

  it("carries a caveat rather than an unqualified success", async () => {
    // A partial outcome must never read as a plain success, so the caveat
    // rides along with the message, and the flash stops being a success.
    const response = await processUploadsAndRedirect(
      new FormData(),
      1,
      "/admin/listing/1",
      "Listing duplicated",
      undefined,
      "its required child was left off",
    );

    expectRedirectWithFlash(
      "/admin/listing/1",
      "Listing duplicated but: its required child was left off",
      false,
    )(response);
  });
});

describeWithEnv("removing a listing's attachment", { db: true }, () => {
  const expectStorageOff = async (id: number) => {
    const { response } = await adminFormPost(
      `/admin/listing/${id}/attachment/delete`,
      {},
    );
    expectRedirectWithFlash(
      `/admin/listing/${id}`,
      "File storage is not configured.",
      false,
    )(response);
  };

  it("refuses deletion and keeps the attachment when storage is off", async () => {
    const listing = await createTestListing({ name: "Has A Leaflet" });
    await updateListing(listing.id, {
      attachmentName: "leaflet.pdf",
      attachmentUrl: "https://example.test/leaflet.pdf",
    });

    await expectStorageOff(listing.id);
    expect(
      await readOneRow(
        from(tables.listings)
          .where({ id: listing.id })
          .pick("attachmentName", "attachmentUrl"),
      ),
    ).toEqual({
      attachmentName: "leaflet.pdf",
      attachmentUrl: "https://example.test/leaflet.pdf",
    });
  });

  it("refuses removal even if the listing has no attachment", async () => {
    const listing = await createTestListing({ name: "No Leaflet" });

    await expectStorageOff(listing.id);
  });
});
