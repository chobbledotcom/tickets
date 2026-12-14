/**
 * Admin site-page Items tab: picker gating per target type, listing
 * offerability rules, add/duplicate/ineligible refusals, multi-page isolation,
 * item reordering, removal, and cascade cleanup when targets are deleted.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import {
  addGroup,
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  formToken,
} from "#test/blackbox/settings.ts";
import {
  ADMIN_SITE_PAGES,
  addSitePageApi,
} from "#test/blackbox/site-pages-support.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv("blackbox > admin site page items", { db: true }, () => {
  it("gates the add-item pickers for zero and single-type availability", async () => {
    const app = await loggedInWithFeatures();
    const api = await openApi(app);
    const host = await addSitePageApi(api, { name: "Host", slug: "host" });
    const itemsUrl = `${ADMIN_SITE_PAGES}/${host.id}/items`;

    // 0 listings, 0 groups, 0 other pages -> empty message, no pickers or heading.
    const none = await app.get(itemsUrl);
    expect(none.status).toBe(200);
    expect(none.html).toContain(
      "<p><em>This page has no listings, groups, or sub-pages yet.</em></p>",
    );
    for (const absent of [
      "Add to this page",
      "nothing available",
      '<input name="itemType"',
    ]) {
      expect(none.html).not.toContain(absent);
    }

    // Only a sub-page available (0/0/1).
    const spare = await addSitePageApi(api, { name: "Spare", slug: "spare" });
    const pageOnly = await app.get(itemsUrl);
    expectIncludesAll(pageOnly.html, [
      "<h3>Add to this page</h3>",
      '<input name="itemType" type="hidden" value="page">',
      `<option value="${spare.id}">Spare</option>`,
    ]);
    expect(pageOnly.html).not.toContain('value="listing"');
    expect(pageOnly.html).not.toContain('value="group"');

    // Only a group available once `spare` is parented (0/1/0).
    await app.postRaw(itemsUrl, {
      csrfToken: boxText(pageOnly.html, "csrfToken"),
      itemId: String(spare.id),
      itemType: "page",
    });
    const groupId = await addGroup(api, "Solo Group");
    const groupOnly = await app.get(itemsUrl);
    expectIncludesAll(groupOnly.html, [
      "<h3>Add to this page</h3>",
      '<input name="itemType" type="hidden" value="group">',
      `<option value="${groupId}">Solo Group</option>`,
    ]);
    expect(groupOnly.html).not.toContain('value="listing"');
    expect(groupOnly.html).not.toContain('value="page"');

    // Only a listing available once `Solo Group` is added (1/0/0).
    await app.postRaw(itemsUrl, {
      csrfToken: boxText(groupOnly.html, "csrfToken"),
      itemId: String(groupId),
      itemType: "group",
    });
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Solo Listing",
    });
    const listingOnly = await app.get(itemsUrl);
    expectIncludesAll(listingOnly.html, [
      "<h3>Add to this page</h3>",
      'class="inline-add inline"',
      '<input name="itemType" type="hidden" value="listing">',
      '<label>Listing <select name="itemId">',
      `<option value="${listing.id}">Solo Listing</option>`,
      "</label> <button",
    ]);
    expect(listingOnly.html).not.toContain('value="group"');
    expect(listingOnly.html).not.toContain('value="page"');
  });

  it("manages add, offerability, refusals, isolation, reorder, remove, and cascade delete", async () => {
    const app = await loggedInWithFeatures();
    const api = await openApi(app);

    const pageA = await addSitePageApi(api, { name: "Page A", slug: "page-a" });
    const pageB = await addSitePageApi(api, { name: "Page B", slug: "page-b" });
    const subPage = await addSitePageApi(api, { name: "Child", slug: "child" });
    const itemsA = `${ADMIN_SITE_PAGES}/${pageA.id}/items`;
    const itemsB = `${ADMIN_SITE_PAGES}/${pageB.id}/items`;

    const keptListing = await addListing(api, {
      max_attendees: 10,
      name: "Kept Listing",
    });
    const usedListing = await addListing(api, {
      max_attendees: 10,
      name: "Used Listing",
    });
    const retired = await addListing(api, {
      max_attendees: 10,
      name: "Retired Listing",
    });
    const tier = await (async () => {
      using _builder = withEnv({ CAN_BUILD_SITES: "true" });
      return await addListing(api, {
        hidden: true,
        max_attendees: 10,
        months_per_unit: 1,
        name: "Renewal Tier",
        purchase_only: true,
      });
    })();
    const childListing = await addListing(api, {
      max_attendees: 10,
      name: "Child Listing",
    });
    const parentListing = await addListing(api, {
      child_listing_ids: [childListing.id],
      max_attendees: 10,
      name: "Parent Listing",
    });
    const usedGroupId = await addGroup(api, "UsedG");
    const keptGroupId = await addGroup(api, "KeptG");
    const csrfToken = await formToken(app);

    // Add listing, group, sub-page, and soon-to-be-retired listing to Page A.
    for (const [itemType, itemId] of [
      ["listing", String(usedListing.id)],
      ["group", String(usedGroupId)],
      ["page", String(subPage.id)],
      ["listing", String(retired.id)],
    ] as const) {
      const added = await followed(
        app,
        await app.postRaw(itemsA, { csrfToken, itemId, itemType }),
      );
      expect(added.html).toContain("Added to page");
    }
    expect(
      (await api.post(`/api/admin/listings/${retired.id}/deactivate`, {}))
        .status,
    ).toBe(200);

    // Page A shows all 4 items (including inactive listing's name) and omits already-added from pickers.
    const aHtml = (await app.get(itemsA)).html;
    expectIncludesAll(aHtml, [
      "<th>Type</th><th>Name</th><th></th>",
      "<td>Listing</td><td>Used Listing</td>",
      "<td>Group</td><td>UsedG</td>",
      "<td>Page</td><td>Child</td>",
      "<td>Listing</td><td>Retired Listing</td>",
      `<option value="${keptListing.id}">Kept Listing</option>`,
      `<option value="${parentListing.id}">Parent Listing</option>`,
      `<option value="${keptGroupId}">KeptG</option>`,
    ]);
    for (const omitted of [
      ">Used Listing</option>",
      ">UsedG</option>",
      ">Retired Listing</option>",
      ">Renewal Tier</option>",
      ">Child Listing</option>",
      ">Child</option>",
    ]) {
      expect(aHtml).not.toContain(omitted);
    }

    // Page B is isolated from Page A's items and omits inactive, tier, child, and parented sub-page.
    const bHtml = (await app.get(itemsB)).html;
    expect(bHtml).toContain(
      "<p><em>This page has no listings, groups, or sub-pages yet.</em></p>",
    );
    expect(bHtml).not.toContain("<td>Used Listing</td>");
    expect(bHtml).not.toContain(">Retired Listing</option>");
    expect(bHtml).not.toContain(">Renewal Tier</option>");
    expect(bHtml).not.toContain(">Child Listing</option>");
    expect(bHtml).not.toContain(">Child</option>");

    // Duplicate re-add (hits addPageItem false arm), unofferable targets, missing ids, bad inputs.
    const badAdds: [string, Record<string, string>, string][] = [
      [
        itemsA,
        { itemId: String(usedListing.id), itemType: "listing" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: String(retired.id), itemType: "listing" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: String(tier.id), itemType: "listing" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: String(childListing.id), itemType: "listing" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: String(subPage.id), itemType: "page" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: "9999", itemType: "listing" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: "9999", itemType: "group" },
        "That item can't be added to this page.",
      ],
      [
        itemsB,
        { itemId: "5", itemType: "nonsense" },
        "Please choose something to add.",
      ],
      [
        itemsB,
        { itemId: "", itemType: "listing" },
        "Please choose something to add.",
      ],
    ];
    for (const [target, fields, message] of badAdds) {
      const refused = await followed(
        app,
        await app.postRaw(target, { csrfToken, ...fields }),
      );
      expect(refused.html).toContain(message);
    }
    expect(
      (await app.get(itemsA)).html.match(/<td>Used Listing<\/td>/g) ?? [],
    ).toHaveLength(1);
    expect((await app.get(itemsB)).html).toContain(
      "This page has no listings, groups, or sub-pages yet.",
    );

    // Reorder markup on Page A: first has move-after only, middle has both + composite anchors + sortable attrs, last has move-before only.
    const firstKey = `listing:${usedListing.id}`;
    const midKey = `group:${usedGroupId}`;
    const thirdKey = `page:${subPage.id}`;
    const lastKey = `listing:${retired.id}`;
    expectIncludesAll(aHtml, [
      `action="${itemsA}/listing/${usedListing.id}/move-after"`,
      `action="${itemsA}/group/${usedGroupId}/move-before"`,
      `<input name="anchor" type="hidden" value="${firstKey}">`,
      `action="${itemsA}/group/${usedGroupId}/move-after"`,
      `<input name="anchor" type="hidden" value="${thirdKey}">`,
      `data-sortable-anchor="${midKey}" data-sortable-handle data-sortable-path="${itemsA}/group/${usedGroupId}"`,
      `action="${itemsA}/listing/${retired.id}/move-before"`,
      `action="${itemsA}/listing/${retired.id}/remove"`,
    ]);
    expect(aHtml).not.toContain(
      `action="${itemsA}/listing/${usedListing.id}/move-before"`,
    );
    expect(aHtml).not.toContain(
      `action="${itemsA}/listing/${retired.id}/move-after"`,
    );

    // Move group before first listing, then move first listing after retired listing, then remove retired.
    const movedBefore = await followed(
      app,
      await app.postRaw(`${itemsA}/group/${usedGroupId}/move-before`, {
        anchor: firstKey,
        csrfToken,
      }),
    );
    expect(movedBefore.html).toContain("Order updated");
    expectOrder(movedBefore.html, [
      "<td>UsedG</td>",
      "<td>Used Listing</td>",
      "<td>Child</td>",
      "<td>Retired Listing</td>",
    ]);

    const movedAfter = await followed(
      app,
      await app.postRaw(`${itemsA}/listing/${usedListing.id}/move-after`, {
        anchor: lastKey,
        csrfToken,
      }),
    );
    expect(movedAfter.html).toContain("Order updated");
    expectOrder(movedAfter.html, [
      "<td>UsedG</td>",
      "<td>Child</td>",
      "<td>Retired Listing</td>",
      "<td>Used Listing</td>",
    ]);

    const removed = await followed(
      app,
      await app.postRaw(`${itemsA}/listing/${retired.id}/remove`, {
        csrfToken,
      }),
    );
    expect(removed.html).toContain("Removed from page");
    expect(removed.html).not.toContain("<td>Retired Listing</td>");
    expectOrder(removed.html, [
      "<td>UsedG</td>",
      "<td>Child</td>",
      "<td>Used Listing</td>",
    ]);

    // 404s on bogus item types and missing pages.
    expect(
      (
        await app.postRaw(`${itemsA}/bogus/1/move-before`, {
          anchor: firstKey,
          csrfToken,
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.postRaw(`${itemsA}/bogus/1/remove`, { csrfToken })).status,
    ).toBe(404);
    expect(
      (
        await app.postRaw(`${ADMIN_SITE_PAGES}/9999/items/listing/1/remove`, {
          csrfToken,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.postRaw(`${ADMIN_SITE_PAGES}/9999/items`, {
          csrfToken,
          itemId: "1",
          itemType: "listing",
        })
      ).status,
    ).toBe(404);

    // Deleting a linked listing and group cleans up their page items (no dangling rows).
    await app.postRaw(`${itemsA}/page/${subPage.id}/remove`, { csrfToken });
    expect(
      await api.statusOf("DELETE", `/api/admin/listings/${usedListing.id}`, {
        confirm_identifier: "Used Listing",
      }),
    ).toBe(200);
    expect(
      await api.statusOf("DELETE", `/api/admin/groups/${usedGroupId}`, {
        confirm_identifier: "UsedG",
      }),
    ).toBe(200);
    expect((await app.get(itemsA)).html).toContain(
      "This page has no listings, groups, or sub-pages yet.",
    );

    expectIncludesAll(await activityLog(app), [
      "Item added to page 'Page A'",
      "Item removed from page 'Page A'",
    ]);
  });
});
