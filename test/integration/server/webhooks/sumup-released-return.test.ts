/** A SumUp checkout that the released build made sends the buyer back with
 * the raw checkout reference as the session id. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/mocks.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import {
  expectBookedExactlyOnce,
  stageSignedSumupCheckout,
  withSumupCheckoutStatus,
} from "#test-utils/sumup.ts";

describeWithEnv(
  "server webhooks > SumUp return from the released build",
  { db: true },
  () => {
    test("a buyer who returns twice with the raw reference gets the booking, and the ticket link only once", async () => {
      const { reference } =
        await stageSignedSumupCheckout("co_released_return");
      using _read = withSumupCheckoutStatus(reference, "PAID", "txn_return");
      const returnWithReference = () =>
        handleRequest(
          mockRequest(
            `/payment/success?session_id=${encodeURIComponent(reference)}`,
          ),
        );

      const returned = await returnWithReference();
      const again = await returnWithReference();

      expect(returned.status).toBe(302);
      expect(returned.headers.get("location")).toContain(
        "/payment/success?tokens=",
      );
      expect([again.status, again.headers.get("location")]).toEqual([
        200,
        null,
      ]);
      await expectQueryRows(sql`SELECT ticket_tokens FROM processed_payments`, [
        { ticket_tokens: "" },
      ]);
      await expectBookedExactlyOnce();
    });
  },
);
