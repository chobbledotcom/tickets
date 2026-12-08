import { expect } from "@std/expect";
import { afterEach, beforeEach, it } from "@std/testing/bdd";
import { configureSite, type SitePlan } from "#scripts/preview/configure.ts";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_HOME,
  PREVIEW_PAGE,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import { seedSite } from "#scripts/preview/seed.ts";
import { createSiteClient } from "#scripts/preview/site-client.ts";
import type { Pace } from "#scripts/preview/steps.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";

const ORIGIN = "http://localhost";

/** The providers that the test app can save. Stripe sets up a webhook at
 * Stripe, and the test Stripe server does not accept that call. */
const PLAN: SitePlan = {
  owner: { password: "a-shared-preview-password", username: "preview-owner" },
  providers: [
    {
      fields: {
        sumupApiKey: "sumup-sandbox-key",
        sumupMerchantCode: "MPREVIEW1",
      },
      id: "sumup",
    },
    {
      fields: {
        squareAccessToken: "EAAAsandboxtoken1234567890",
        squareLocationId: "LPREVIEW1",
        squareSandbox: "on",
      },
      id: "square",
    },
  ],
};

const PACE: Pace = {
  attempts: 3,
  delayMs: 1000,
  sleep: () => Promise.resolve(),
};

const configure = () =>
  configureSite(createSiteClient(ORIGIN, inProcess), PLAN, PACE);

describeWithEnv(
  "preview setup against the app",
  { encryptionKey: true, storage: "local" },
  () => {
    beforeEach(createTestDb);
    afterEach(resetDb);

    it("sets up a new site, signs in, and saves each provider", async () => {
      expect(await configure()).toEqual({
        ok: true,
        value: ["Setup completed.", "sumup configured.", "square configured."],
      });

      const owner = createApp(inProcess);
      await owner.logIn(PLAN.owner.username, PLAN.owner.password);
      const settings = (await owner.get("/admin/settings")).html;
      expect(settings).toContain('id="square-test-btn"');
    });

    it("adds the example records to a set-up site", async () => {
      await configure();

      expect(
        await seedSite(createSiteClient(ORIGIN, inProcess), PLAN.owner, PACE),
      ).toEqual({
        ok: true,
        value: [
          `Enabled all ${ADMIN_FEATURES.length} features.`,
          "Group created.",
          "Listing created in the group.",
          "Listing text set.",
          "About page created.",
          "About page text set.",
          "Home page text set.",
          "Listing linked to the about page.",
          "Image Big Show poster linked.",
          "Image About Us photo linked.",
          ...PREVIEW_ATTENDEES.map(
            (person) => `Customer ${person.name} created.`,
          ),
          ...PREVIEW_REVIEWS.map(
            (review) => `Review ${review.name} created with both links.`,
          ),
        ],
      });

      const visitor = createApp(inProcess);
      const about = (await visitor.get("/page/about-us")).html;
      expectIncludesAll(about, [PREVIEW_PAGE.content, 'href="/ticket/']);
      expect((await visitor.get("/")).html).toContain(PREVIEW_HOME.content);
    });

    it("leaves a site that a person already set up as it is", async () => {
      const person = createApp(inProcess);
      await person.submit("/setup/", {
        acceptAgreement: "yes",
        adminPassword: "another-password-1",
        adminPasswordConfirm: "another-password-1",
        adminUsername: "someone-else",
      });

      expect(await configure()).toEqual({
        ok: true,
        value: ["Setup was already complete, so the site was left as it is."],
      });
      await person.logIn("someone-else", "another-password-1");
      const settings = (await person.get("/admin/settings")).html;
      expect(settings).not.toContain("-test-btn");
    });

    it("leaves a site as it is on a second pass", async () => {
      await configure();

      expect(await configure()).toEqual({
        ok: true,
        value: ["Setup was already complete, so the site was left as it is."],
      });
    });
  },
);
