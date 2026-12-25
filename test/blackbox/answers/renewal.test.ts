/** A renewal page asks the questions of its tier listings, the same as a
 * booking page. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import {
  addQuestion,
  fieldFor,
  textOf,
} from "#test/blackbox/bookings/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestBuiltSite,
  provisionTestBuiltSite,
} from "#test-utils/db-helpers/built-sites.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

describeWithEnv(
  "questions on a renewal page",
  { db: true, env: { CAN_BUILD_SITES: "true" } },
  () => {
    it("refuses a renewal with no answer to a question that asks once for each listing", async () => {
      const owner = createApp(inProcess);
      await owner.logIn();
      const api = await openApi(owner);
      const tier = await addListing(api, {
        hidden: true,
        max_attendees: 100,
        months_per_unit: 1,
        name: "Monthly Tier",
        purchase_only: true,
        unit_price: 500,
      });
      const question = await addQuestion(owner, "Site note", "listing", tier);
      const site = await createTestBuiltSite({ name: "Renewing Site" });
      const { token } = await provisionTestBuiltSite(site.id);
      const path = `/renew/?t=${token}`;
      const buyer = createApp(inProcess);

      expect((await buyer.get(path)).html).toContain(
        `name="${fieldFor(question, tier)}"`,
      );
      const refused = await buyer.submit(path, {
        email: "owner@example.com",
        name: "Site Owner",
        [`quantity${tier.id}`]: "1",
      });

      const page = await buyer.get(
        requireValue(
          refused.location,
          "The renewal form sent the buyer nowhere",
        ),
      );

      expect(textOf(page.html)).toContain(
        "Please answer: Site note (Monthly Tier)",
      );
    });

    it("renders a renewal page in four calls", async () => {
      const owner = createApp(inProcess);
      await owner.logIn();
      const api = await openApi(owner);
      await addListing(api, {
        hidden: true,
        max_attendees: 100,
        months_per_unit: 1,
        name: "Monthly Tier",
        purchase_only: true,
        unit_price: 500,
      });
      const site = await createTestBuiltSite({ name: "Renewing Site" });
      const { token } = await provisionTestBuiltSite(site.id);
      const buyer = createApp(inProcess);
      const path = `/renew/?t=${token}`;
      const { calls, result } = await measureWarmRequest(
        () => buyer.get(path),
        () => buyer.get(path),
      );
      expect(calls).toBe(4);
      expect(result.html).toContain("Renew Renewing Site");
    });
  },
);
