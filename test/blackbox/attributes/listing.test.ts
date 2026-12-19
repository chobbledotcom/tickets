/**
 * The options that a listing selected: the owner selects them on the listing
 * HTML tab and JSON API, filters the listing list by them, duplicates listings,
 * enforces owner-only API writes, and deletes the records that hold them.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createSessionApi } from "#test/blackbox/api.ts";
import {
  ADMIN_ATTRIBUTES,
  ATTRIBUTES,
  addAttribute,
  boxOf,
  changeAttribute,
  openWalks,
  type SeededAttribute,
  selectionOf,
} from "#test/blackbox/attributes/support.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import { addListing, createdId, openShop } from "#test/blackbox/seed.ts";
import {
  activityLog,
  followed,
  formToken,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

type Walks = Awaited<ReturnType<typeof openWalks>>;

/** The options that Walk, Run, and Hike selected, in that order. */
const selections = ({ api, hike, run, walk }: Walks): Promise<unknown[]> =>
  Promise.all([walk, run, hike].map((listing) => selectionOf(api, listing)));

/** The owner sends the Attributes tab of Walk with the box of one attribute
 *  ticked, or with no box ticked. */
const tick = ({ app, walk }: Walks, attribute?: SeededAttribute) =>
  app.submit(`/admin/listing/${walk.id}/attributes`, {
    optionIds: attribute === undefined ? null : String(attribute.optionId),
  });

/** Which of Walk, Run, and Hike the listing list links to at `query`. */
const listed = async (
  { app, hike, run, walk }: Walks,
  query: string,
): Promise<boolean[]> => {
  const { html } = await app.get(`/admin${query}`);
  return [walk, run, hike].map(({ id }) =>
    html.includes(`href="/admin/listing/${id}"`),
  );
};

/** The address part that filters the listing list by one option. */
const filterOf = ({ id, optionId }: SeededAttribute): string =>
  `attribute_${id}=${optionId}`;

describeWithEnv("listing attributes", { db: true }, () => {
  it("omits dashboard filters that only inactive listings use", async () => {
    const { api, app, hike, level, pace, walk } = await openWalks();
    for (const { id } of [hike, walk]) {
      const saved = await api.put(`/api/admin/listings/${id}`, {
        active: false,
      });
      expect(saved.status).toBe(200);
    }
    const dashboard = await app.get("/admin");
    expect(dashboard.html).toContain(filterOf(level));
    expect(dashboard.html).not.toContain(filterOf(pace));
    const catalogue = await app.get("/admin/listings");
    expectIncludesAll(catalogue.html, [filterOf(level), filterOf(pace)]);
  });

  it("stores the box that the owner ticks on the Attributes tab, and no other", async () => {
    const shop = await openWalks();
    const { level, pace } = shop;

    const saved = await tick(shop, level);
    expect(redirectOf(saved)).toContain(
      `/admin/listing/${shop.walk.id}/attributes?`,
    );
    expect((await followed(shop.app, saved)).html).toContain(
      "Attributes updated",
    );

    expect(await selections(shop)).toEqual([
      [level.optionId],
      [level.optionId],
      [pace.optionId, level.optionId],
    ]);
    expect([
      await boxOf(shop.app, shop.walk, level),
      await boxOf(shop.app, shop.walk, pace),
    ]).toEqual(["ticked", "empty"]);
    expect(await activityLog(shop.app)).toContain(
      "Attributes updated for 'Walk' (1 option)",
    );
  });

  it("clears the selection of one listing when the owner ticks no box", async () => {
    const shop = await openWalks();
    await tick(shop);
    expect(await selections(shop)).toEqual([
      [],
      [shop.level.optionId],
      [shop.pace.optionId, shop.level.optionId],
    ]);
  });

  it("shows only the listings that selected every option in the address", async () => {
    const shop = await openWalks();
    const pace = filterOf(shop.pace);
    const level = filterOf(shop.level);
    expect([
      await listed(shop, ""),
      await listed(shop, `?${pace}`),
      await listed(shop, `?${level}`),
      await listed(shop, `?${pace}&${level}`),
    ]).toEqual([
      [true, true, true],
      [true, false, true],
      [false, true, true],
      [false, false, true],
    ]);
  });

  it("removes the selection of a listing with the listing, so the attribute is free to change scope", async () => {
    const shop = await openWalks();
    const toStock = () =>
      changeAttribute(shop.api, shop.pace, { scope: "stock" });
    const statuses = [(await toStock()).status];
    for (const listing of [shop.walk, shop.hike]) {
      const address = `/admin/listing/${listing.id}/delete`;
      const name = listing === shop.walk ? "Walk" : "Hike";
      await shop.app.submit(address, { confirmIdentifier: name }, address);
      // single-assignment-ignore: one request after another
      statuses.push((await toStock()).status);
    }
    expect(statuses).toEqual([400, 400, 200]);
    expect(await selectionOf(shop.api, shop.run)).toEqual([
      shop.level.optionId,
    ]);
  });

  it("removes the options of an attribute from every listing with the attribute", async () => {
    const shop = await openWalks();
    const answer = await shop.api.del(`${ATTRIBUTES}/${shop.pace.id}`, {
      confirm_identifier: "Pace",
    });
    expect(answer.status).toBe(200);
    expect(await selections(shop)).toEqual([
      [],
      [shop.level.optionId],
      [shop.level.optionId],
    ]);
  });

  it("renders empty, 0-option, 1-option, and multi-option tabs, deduplicates POST ids, and copies selections on duplicate", async () => {
    const { api, app } = await openShop();
    const listing = await addListing(api, {
      max_attendees: 5,
      name: "Climbing",
    });
    const tabUrl = `/admin/listing/${listing.id}/attributes`;

    // Empty state: 0 attributes created yet.
    const emptyTab = await app.get(tabUrl);
    expectIncludesAll(emptyTab.html, [
      "Attributes for Climbing",
      `No attributes created yet. <a href="${ADMIN_ATTRIBUTES}">Create attributes</a>.`,
      `<a class="btn small" href="${ADMIN_ATTRIBUTES}">`,
      "<span>Manage attributes</span>",
    ]);
    expect(emptyTab.html).not.toContain("[object Object]");
    expect(emptyTab.html).not.toContain('class="error"');

    // 0-option attribute shows empty-options note without checkboxes.
    await createdId(api, ATTRIBUTES, "attribute", { name: "Audience" });
    const noOptsTab = await app.get(tabUrl);
    expectIncludesAll(noOptsTab.html, [
      "Audience",
      "<em>No options for this attribute yet.</em>",
    ]);
    expect(noOptsTab.html).not.toContain('name="optionIds"');

    // 1-option attribute renders a checkbox (boundary 0 vs 1) with section fieldset, Save, and no revision input.
    const oneOpt = await addAttribute(api, "Format", "Outdoor");
    const oneOptTab = await app.get(tabUrl);
    expectIncludesAll(oneOptTab.html, [
      "Format",
      "Outdoor",
      '<fieldset class="checkboxes admin-form-section">',
      `<input name="optionIds" type="checkbox" value="${oneOpt.optionId}">`,
      "Save",
    ]);
    expect(oneOptTab.html).not.toContain('name="revision"');

    // Add a second option and POST repeated + nonexistent option IDs -> deduped & unknown dropped.
    const secondOptRes = await api.post(`${ATTRIBUTES}/${oneOpt.id}/options`, {
      text: "Indoor",
    });
    const secondOptId = (
      secondOptRes.body as { attribute: { options: { id: number }[] } }
    ).attribute.options[1]!.id;
    const deduped = await followed(
      app,
      await app.postRaw(tabUrl, {
        csrfToken: await formToken(app),
        optionIds: [
          String(oneOpt.optionId),
          String(oneOpt.optionId),
          "999999",
          String(secondOptId),
        ],
      }),
    );
    expect(deduped.html).toContain("Attributes updated");
    expect(await selectionOf(api, listing)).toEqual([
      oneOpt.optionId,
      secondOptId,
    ]);
    expect(await activityLog(app)).toContain(
      "Attributes updated for 'Climbing' (3 options)",
    );

    // Duplicating the listing copies its selected attribute options.
    const dupSent = await app.submit(
      `/admin/listing/${listing.id}/duplicate`,
      { name: "Climbing Copy", slug: "climbing-copy" },
      "/admin/listing",
    );
    expect(dupSent.status).toBe(302);
    const allListings = (await api.get("/api/admin/listings")).body as {
      listings: { attribute_option_ids: number[]; name: string }[];
    };
    expect(
      allListings.listings.find((l) => l.name === "Climbing Copy")
        ?.attribute_option_ids,
    ).toEqual([oneOpt.optionId, secondOptId]);
  });

  it("supports listing JSON API attribute_option_ids CRUD, validation, and owner-only role lock", async () => {
    const { api, app } = await openShop();
    const first = await addAttribute(api, "Difficulty", "Easy");
    const second = await addAttribute(api, "Format", "Online");

    // Create listing with attribute_option_ids -> echoed on create, single GET, and list GET.
    const created = await api.post("/api/admin/listings", {
      attribute_option_ids: [first.optionId],
      max_attendees: 5,
      name: "API Listing",
    });
    expect(created.status).toBe(201);
    const listing = (
      created.body as {
        listing: { attribute_option_ids: number[]; id: number; slug: string };
      }
    ).listing;
    expect(listing.attribute_option_ids).toEqual([first.optionId]);
    expect(await selectionOf(api, listing)).toEqual([first.optionId]);
    const listBody = (await api.get("/api/admin/listings")).body as {
      listings: { attribute_option_ids: number[]; id: number }[];
    };
    expect(
      listBody.listings.find((l) => l.id === listing.id)?.attribute_option_ids,
    ).toEqual([first.optionId]);

    // Refusals on POST and PUT write nothing.
    const badIds: readonly (readonly [Record<string, unknown>, string])[] = [
      [
        { attribute_option_ids: [424_242] },
        "attribute_option_ids must name options that a listing can select",
      ],
      [
        { attribute_option_ids: [first.optionId, 424_242] },
        "attribute_option_ids must name options that a listing can select",
      ],
      [
        { attribute_option_ids: ["3"] },
        "attribute_option_ids must contain only positive integer ids",
      ],
      [
        { attribute_option_ids: [0] },
        "attribute_option_ids must contain only positive integer ids",
      ],
      [
        { attribute_option_ids: [1.5] },
        "attribute_option_ids must contain only positive integer ids",
      ],
      [{ attribute_option_ids: "3" }, "attribute_option_ids must be an array"],
    ];
    await expectRefusedApiWrites(
      api,
      "POST",
      "/api/admin/listings",
      badIds.map(([patch, err]) => [
        { max_attendees: 5, name: "Bad", ...patch },
        err,
      ]),
      "/api/admin/listings",
    );
    await expectRefusedApiWrites(
      api,
      "PUT",
      `/api/admin/listings/${listing.id}`,
      badIds,
      `/api/admin/listings/${listing.id}`,
    );

    // PUT replace, dedup+sort, omit preserves, empty clears.
    const updates: readonly (readonly [Record<string, unknown>, number[]])[] = [
      [{ attribute_option_ids: [second.optionId] }, [second.optionId]],
      [
        {
          attribute_option_ids: [
            second.optionId,
            second.optionId,
            first.optionId,
          ],
        },
        [first.optionId, second.optionId],
      ],
      [{ description: "Unrelated edit" }, [first.optionId, second.optionId]],
      [{ attribute_option_ids: [] }, []],
    ];
    for (const [body, expected] of updates) {
      const updated = await api.put(`/api/admin/listings/${listing.id}`, body);
      expect(updated.status).toBe(200);
      expect(
        (updated.body as { listing: { attribute_option_ids: number[] } })
          .listing.attribute_option_ids,
      ).toEqual(expected);
      expect(await selectionOf(api, listing)).toEqual(expected);
    }

    // Field-level role lock: manager and editor cookie+CSRF cannot send attribute_option_ids; owner can.
    const csrfToken = await formToken(app);
    const managerApi = createSessionApi(
      inProcess,
      await createTestManagerSession(),
      csrfToken,
    );
    const editorApi = createSessionApi(
      inProcess,
      (await createTestEditorSession()).cookie,
      csrfToken,
    );
    for (const restricted of [managerApi, editorApi]) {
      expect(
        await restricted.post("/api/admin/listings", {
          attribute_option_ids: [first.optionId],
          max_attendees: 5,
          name: "Denied",
        }),
      ).toEqual({
        body: { error: "attribute_option_ids is owner-only" },
        status: 400,
      });
      expect(
        await restricted.put(`/api/admin/listings/${listing.id}`, {
          attribute_option_ids: [first.optionId],
        }),
      ).toEqual({
        body: { error: "attribute_option_ids is owner-only" },
        status: 400,
      });
    }
    expect(await selectionOf(api, listing)).toEqual([]);
    const afterDenied = (await api.get("/api/admin/listings")).body as {
      listings: { name: string }[];
    };
    expect(afterDenied.listings.map((l) => l.name)).not.toContain("Denied");

    const ownerApi = createSessionApi(inProcess, app.cookieHeader(), csrfToken);
    expect(
      (
        await ownerApi.post("/api/admin/listings", {
          attribute_option_ids: [first.optionId],
          max_attendees: 5,
          name: "Owner Cookie Listing",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await ownerApi.put(`/api/admin/listings/${listing.id}`, {
          attribute_option_ids: [first.optionId],
        })
      ).status,
    ).toBe(200);
    expect(await selectionOf(api, listing)).toEqual([first.optionId]);
  });
});
