/** A SumUp checkout that the released build made sends the buyer back with
 * the raw checkout reference as the session id. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/mocks.ts";
import {
  expectBookedExactlyOnce,
  stageSignedSumupCheckout,
  withSumupCheckoutStatus,
} from "#test-utils/sumup.ts";

describeWithEnv(
  "server webhooks > SumUp return from the released build",
  { db: true },
  () => {
    test("a buyer who returns with the raw reference gets the booking", async () => {
      const { reference } =
        await stageSignedSumupCheckout("co_released_return");
      using _read = withSumupCheckoutStatus(reference, "PAID", "txn_return");

      const returned = await handleRequest(
        mockRequest(
          `/payment/success?session_id=${encodeURIComponent(reference)}`,
        ),
      );

      expect(returned.status).toBe(302);
      expect(returned.headers.get("location")).toContain(
        "/payment/success?tokens=",
      );
      await expectBookedExactlyOnce();
    });
  },
);
