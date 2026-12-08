import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { withTransaction } from "#db/client.ts";
import { requireRowsTx } from "#routes/admin/catalog-transfer/bundle.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

describeWithEnv("bundle write guards", { db: true }, () => {
  it("requireRowsTx passes for existing rows and throws for a vanished one", async () => {
    const stored = await createTestListing({ name: "Guarded" });
    const storedId = stored.id;
    await withTransaction(async (tx) => {
      await requireRowsTx(
        tx,
        "listings",
        [storedId],
        "catalog_transfer.member_missing",
      );
      await expect(
        requireRowsTx(
          tx,
          "listings",
          [storedId, 999999999],
          "catalog_transfer.member_missing",
        ),
      ).rejects.toThrow("no longer exists");
      // No ids: nothing to check.
      await requireRowsTx(
        tx,
        "listings",
        [],
        "catalog_transfer.member_missing",
      );
    });
  });
});
