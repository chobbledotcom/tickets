/**
 * Template-picked new listings inherit listing defaults from their first save:
 * "Use defaults" starts checked when any default is configured, unticking keeps
 * the template's own seed values, and validation errors preserve the operator's
 * tick choice on re-render.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { VALID_DAY_NAMES } from "#shared/dates/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import type { App, Fields } from "#test/blackbox/driver.ts";
import { openBareApiShop } from "#test/blackbox/settings.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const ListingListSchema = v.object({
  listings: v.array(
    v.looseObject({
      bookable_days: v.array(v.string()),
      hidden: v.boolean(),
      name: v.string(),
      use_defaults: v.boolean(),
    }),
  ),
});

const DAY_PASS_URL = "/admin/listing/new?template=day-pass";

const saveDefaults = async (app: App, fields: Fields): Promise<void> => {
  const saved = await app.submit("/admin/listing-defaults", fields);
  expect(saved.status).toBe(302);
};

const listingNamed = async (api: Api, name: string) => {
  const { listings } = expectJson(
    await api.get("/api/admin/listings"),
    200,
    ListingListSchema,
  );
  return requireValue(
    listings.find((listing) => listing.name === name),
    `No listing named ${name}`,
  );
};

describeWithEnv("blackbox > listings > listing defaults", { db: true }, () => {
  it("ticks Use defaults on a template card, inherits defaults live, and preserves template seeds", async () => {
    const { api, app } = await openBareApiShop();
    await saveDefaults(app, {
      defaultBookableDays: ["Monday"],
      defaultBookableDaysEnabled: "1",
      defaultHidden: "1",
    });

    const page = await app.get(DAY_PASS_URL);
    expect(page.status).toBe(200);
    expectIncludesAll(page.html, [
      "listing-form--default-bookable-days",
      "listing-form--default-hidden",
    ]);
    assertStringIncludes(inputNamed(page.html, "useDefaults"), "checked");
    assert(!inputNamed(page.html, "hidden").includes("checked"));

    const created = await app.submitPage(page, "/admin/listing", {
      description: "From the day-pass card",
      maxAttendees: "10",
      maxQuantity: "5",
      name: "Defaults template listing",
      unitPrice: "10.00",
    });
    expect(created.status).toBe(302);

    const inherited = await listingNamed(api, "Defaults template listing");
    expect({
      bookable_days: inherited.bookable_days,
      hidden: inherited.hidden,
      use_defaults: inherited.use_defaults,
    }).toEqual({
      bookable_days: ["Monday"],
      hidden: true,
      use_defaults: true,
    });

    // Clearing all defaults reveals the stored template seed values that the
    // listing kept underneath its inheritance flag.
    await saveDefaults(app, {
      defaultBookableDays: null,
      defaultBookableDaysEnabled: null,
      defaultHidden: "",
    });
    const afterClear = await listingNamed(api, "Defaults template listing");
    expect({
      bookable_days: afterClear.bookable_days,
      hidden: afterClear.hidden,
      use_defaults: afterClear.use_defaults,
    }).toEqual({
      bookable_days: [...VALID_DAY_NAMES],
      hidden: false,
      use_defaults: true,
    });
  });

  it("saves the template's own seed values when Use defaults is unticked", async () => {
    const { api, app } = await openBareApiShop();
    await saveDefaults(app, {
      defaultBookableDays: ["Monday"],
      defaultBookableDaysEnabled: "1",
      defaultHidden: "1",
    });

    const created = await app.submit(
      DAY_PASS_URL,
      {
        description: "Opted out of defaults",
        maxAttendees: "10",
        maxQuantity: "5",
        name: "Unticked template listing",
        unitPrice: "10.00",
        useDefaults: null,
      },
      "/admin/listing",
    );
    expect(created.status).toBe(302);

    const saved = await listingNamed(api, "Unticked template listing");
    expect({
      bookable_days: saved.bookable_days,
      hidden: saved.hidden,
      use_defaults: saved.use_defaults,
    }).toEqual({
      bookable_days: [...VALID_DAY_NAMES],
      hidden: false,
      use_defaults: false,
    });
  });

  it("preserves both ticked and unticked Use defaults state on a template validation error", async () => {
    const { app } = await openBareApiShop();
    await saveDefaults(app, { defaultHidden: "1" });

    const tickedError = await app.submit(
      DAY_PASS_URL,
      { name: "" },
      "/admin/listing",
    );
    expect(tickedError.status).toBe(400);
    assertStringIncludes(
      inputNamed(tickedError.html, "useDefaults"),
      "checked",
    );

    const untickedError = await app.submit(
      DAY_PASS_URL,
      { name: "", useDefaults: null },
      "/admin/listing",
    );
    expect(untickedError.status).toBe(400);
    assert(!inputNamed(untickedError.html, "useDefaults").includes("checked"));
  });

  it("omits the Use defaults switch on Custom and template cards when no defaults exist", async () => {
    const { app } = await openBareApiShop();

    for (const path of ["/admin/listing/new?template=custom", DAY_PASS_URL]) {
      const page = await app.get(path);
      expect(page.status).toBe(200);
      assert(!page.html.includes('id="use-defaults"'));
    }
  });
});
