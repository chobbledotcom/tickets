import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import {
  reserveSession,
  STALE_RESERVATION_MS,
} from "#db/processed-payments.ts";
import { sql } from "#db/sql.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getProcessedPayment } from "#test-utils/processed-payments.ts";
import { setupListingAndLogin } from "#test-utils/session.ts";

describeWithEnv(
  "server listings > stale reservation cleanup",
  { db: true },
  () => {
    it("opening Overview removes abandoned reservations but keeps fresh ones", async () => {
      const { listing, cookie } = await setupListingAndLogin({
        name: "Cleanup",
      });
      const stale = "cs_stale_admin_test";
      const fresh = "cs_fresh_admin_test";
      await reserveSession(stale);
      await reserveSession(fresh);
      const expired = new Date(
        Date.now() - STALE_RESERVATION_MS - 1000,
      ).toISOString();
      await getDb().execute(
        sql`UPDATE processed_payments SET processed_at = ${expired} WHERE payment_session_id = ${stale}`,
      );
      expect((await getProcessedPayment(stale))?.processedAt).toBe(expired);
      const response = await awaitTestRequest(`/admin/listing/${listing.id}`, {
        cookie,
      });
      expect(response.status).toBe(200);
      expect(await getProcessedPayment(stale)).toBeNull();
      expect((await getProcessedPayment(fresh))?.paymentSessionId).toBe(fresh);
    });
  },
);
