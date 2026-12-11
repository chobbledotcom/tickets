import { createHmac } from "node:crypto";
import type { ResultSet } from "@libsql/client";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { resultsOf, type TxScope } from "#db/client.ts";
import { insertRefundConfirmation } from "#db/refund-confirmations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { TEST_ENCRYPTION_KEY } from "#test-utils/internal.ts";

const transactionReturning = (results: ResultSet[]): TxScope => ({
  batch: () => Promise.resolve(resultsOf(results)),
  execute: () => {
    throw new Error("A refund confirmation does not execute single statements");
  },
});

describeWithEnv(
  "db > refund confirmation boundary",
  { encryptionKey: true },
  () => {
    it("keeps the version 1 identity for a reordered charge set", async () => {
      const key = Uint8Array.fromBase64(TEST_ENCRYPTION_KEY);
      const legacyIdentity = createHmac("sha256", key)
        .update('refund-confirmation:1:[7,["a","Z"]]')
        .digest("base64");
      const written = await insertRefundConfirmation(
        transactionReturning([emptyResultSet()]),
        { attendeeId: 7, referenceIndexes: ["Z", "a", "Z"] },
      );
      expect(written.identity).toBe(legacyIdentity);
    });

    it("refuses an empty provider-reference set before writing", async () => {
      await expect(
        insertRefundConfirmation(transactionReturning([]), {
          attendeeId: 7,
          referenceIndexes: [],
        }),
      ).rejects.toThrow(
        "A refund confirmation needs indexed payment references",
      );
    });

    it("fails when libsql omits the confirmation result", async () => {
      await expect(
        insertRefundConfirmation(transactionReturning([]), {
          attendeeId: 7,
          referenceIndexes: ["reference-index"],
        }),
      ).rejects.toThrow("Refund confirmation write returned no result");
    });
  },
);
