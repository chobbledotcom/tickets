/**
 * Admin attribute options HTML surface: add/edit/reorder/delete options,
 * option-scoped vs attribute-scoped listing usage tables, inactive muted links,
 * and option-delete cascade cleanup.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  ADMIN_ATTRIBUTES,
  ATTRIBUTES,
  attributeIdFrom,
  selectionOf,
} from "#test/blackbox/attributes.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import {
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import {
  activityLog,
  followed,
  formToken,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > admin attribute options", { db: true }, () => {
  it("manages HTML option CRUD, reorder, delete, and listing usage tables", async () => {
    const app = await loggedInWithFeatures();
    const api = await openApi(app);

    const createdSent = await app.submit(
      `${ADMIN_ATTRIBUTES}/new`,
      { name: "Difficulty" },
      ADMIN_ATTRIBUTES,
    );
    const attrId = attributeIdFrom(redirectOf(createdSent));
    const detailUrl = `${ADMIN_ATTRIBUTES}/${attrId}`;
    const csrfToken = await formToken(app);

    // Add options via HTML form; blank text flashes error on detail page; missing attribute 404s.
    for (const text of ["Easy", "Hard", "Expert"]) {
      const addSent = await app.submit(
        detailUrl,
        { text },
        `${detailUrl}/options`,
      );
      expect(redirectOf(addSent)).toContain(`${detailUrl}?`);
      const added = await followed(app, addSent);
      expect(added.html).toContain("Option added");
      expect(added.html).toContain(text);
    }
    const blankOpt = await app.submit(
      detailUrl,
      { text: "" },
      `${detailUrl}/options`,
    );
    expect(redirectOf(blankOpt)).toContain(`${detailUrl}?`);
    expect((await followed(app, blankOpt)).html).toContain(
      "Option text is required",
    );
    expect(
      (
        await app.postRaw(`${ADMIN_ATTRIBUTES}/999999/options`, {
          csrfToken,
          text: "Ghost",
        })
      ).status,
    ).toBe(404);

    const options = (
      (await api.get(`${ATTRIBUTES}/${attrId}`)).body as {
        attribute: { options: { id: number; text: string }[] };
      }
    ).attribute.options;
    expect(options).toHaveLength(3);
    const [easy, hard, expert] = [options[0]!, options[1]!, options[2]!];

    // Detail page option table headers, counts, and boundary move arrows.
    const detailHtml = (await app.get(detailUrl)).html;
    expectIncludesAll(detailHtml, [
      "<th>Option</th>",
      '<th class="col-quantity">Listings</th>',
      '<th class="col-reorder"></th>',
      `action="${detailUrl}/options/${easy.id}/move-after"`,
      `action="${detailUrl}/options/${expert.id}/move-before"`,
    ]);
    expect(detailHtml).not.toContain(
      `action="${detailUrl}/options/${easy.id}/move-before"`,
    );
    expect(detailHtml).not.toContain(
      `action="${detailUrl}/options/${expert.id}/move-after"`,
    );

    // Option edit page: 404s, empty usage state, rename, blank refusal, and reorder.
    expect(
      (await app.get(`${ADMIN_ATTRIBUTES}/999999/options/${easy.id}/edit`))
        .status,
    ).toBe(404);
    expect((await app.get(`${detailUrl}/options/999999/edit`)).status).toBe(
      404,
    );
    const easyEditUrl = `${detailUrl}/options/${easy.id}/edit`;
    const easyEdit = await app.get(easyEditUrl);
    expectIncludesAll(easyEdit.html, [
      'class="active" href="/admin/settings"',
      "Edit option",
      "Save option",
      "Option for: Difficulty",
      'value="Easy"',
      '<div class="prose"><h2>',
      "Listings using this option",
      "Set on 0 listings.",
      "No listings have this option set yet.",
      `<a class="danger" href="${detailUrl}/options/${easy.id}/delete">Delete option</a>`,
    ]);

    const blankEdit = await app.submit(easyEditUrl, { text: "" });
    expect(redirectOf(blankEdit)).toContain(`${easyEditUrl}?`);
    const afterBlankEdit = await followed(app, blankEdit);
    expect(afterBlankEdit.html).toContain("Option text is required");
    expect(afterBlankEdit.html).toContain('value="Easy"');
    expect(
      (
        await app.postRaw(`${detailUrl}/options/999999/edit`, {
          csrfToken,
          text: "Ghost",
        })
      ).status,
    ).toBe(404);

    const renameSent = await app.submit(easyEditUrl, { text: "Beginner" });
    expect(redirectOf(renameSent)).toContain(`${detailUrl}?`);
    const renamedOpt = await followed(app, renameSent);
    expect(renamedOpt.html).toContain("Option updated");
    expect(renamedOpt.html).toContain(">Beginner</a>");

    // Option reorder: move-before then move-after.
    const moveBeforeSent = await app.submit(
      detailUrl,
      { anchor: String(easy.id) },
      `${detailUrl}/options/${hard.id}/move-before`,
    );
    expect(redirectOf(moveBeforeSent)).toContain(`${detailUrl}?`);
    const optMovedBefore = await followed(app, moveBeforeSent);
    expect(optMovedBefore.html).toContain("Option moved");
    expectOrder(optMovedBefore.html, [
      ">Hard</a>",
      ">Beginner</a>",
      ">Expert</a>",
    ]);

    const moveAfterSent = await app.submit(
      detailUrl,
      { anchor: String(easy.id) },
      `${detailUrl}/options/${hard.id}/move-after`,
    );
    expect(redirectOf(moveAfterSent)).toContain(`${detailUrl}?`);
    const optMovedAfter = await followed(app, moveAfterSent);
    expect(optMovedAfter.html).toContain("Option moved");
    expectOrder(optMovedAfter.html, [
      ">Beginner</a>",
      ">Hard</a>",
      ">Expert</a>",
    ]);

    // Listing usage tables on detail + option edit (Alpha chooses Hard only so listing ID sort != option sort;
    // Beginner has 1 listing for singular pluralization, Hard has 3, Expert has 0).
    const alpha = await addListing(api, {
      attribute_option_ids: [hard.id],
      max_attendees: 5,
      name: "Alpha",
    });
    const beta = await addListing(api, {
      attribute_option_ids: [easy.id, hard.id],
      max_attendees: 5,
      name: "Beta",
    });
    const retired = await addListing(api, {
      attribute_option_ids: [hard.id],
      max_attendees: 5,
      name: "Retired",
    });
    const untagged = await addListing(api, {
      max_attendees: 5,
      name: "Untagged",
    });
    expect(
      (await api.post(`/api/admin/listings/${retired.id}/deactivate`, {}))
        .status,
    ).toBe(200);

    const usedDetail = (await app.get(detailUrl)).html;
    expectIncludesAll(usedDetail, [
      "Listings using this attribute",
      "<th>Listing</th><th>Options</th>",
      `<a href="${detailUrl}/options/${easy.id}/edit">Beginner</a></td><td class="col-quantity">1</td>`,
      `<a href="${detailUrl}/options/${hard.id}/edit">Hard</a></td><td class="col-quantity">3</td>`,
      `<a href="${detailUrl}/options/${expert.id}/edit">Expert</a></td><td class="col-quantity">0</td>`,
      `<td><a href="/admin/listing/${alpha.id}">Alpha</a></td>`,
      `<td><a href="/admin/listing/${beta.id}">Beta</a></td>`,
      "<td>Beginner, Hard</td>",
      `<a class="muted" href="/admin/listing/${retired.id}">Retired</a>`,
    ]);
    expectOrder(usedDetail, [
      `href="/admin/listing/${alpha.id}"`,
      `href="/admin/listing/${beta.id}"`,
      `href="/admin/listing/${retired.id}"`,
    ]);
    expect(usedDetail).not.toContain(
      "No listings have this attribute set yet.",
    );
    expect(usedDetail).not.toContain(`href="/admin/listing/${untagged.id}"`);

    // Option edit pages scope strictly to THIS option (singular "1 listing" on Beginner; plural "3 listings" on Hard).
    const beginnerEditHtml = (await app.get(easyEditUrl)).html;
    expectIncludesAll(beginnerEditHtml, [
      "Listings using this option",
      "Set on 1 listing.",
      "<thead><tr><th>Listing</th></tr></thead>",
      `<tr><td><a href="/admin/listing/${beta.id}">Beta</a></td></tr>`,
    ]);
    for (const absent of [
      `href="/admin/listing/${alpha.id}"`,
      `href="/admin/listing/${retired.id}"`,
      "<th>Options</th>",
      "<td>Beginner</td>",
    ]) {
      expect(beginnerEditHtml).not.toContain(absent);
    }

    const hardEditHtml = (await app.get(`${detailUrl}/options/${hard.id}/edit`))
      .html;
    expectIncludesAll(hardEditHtml, [
      "Listings using this option",
      "Set on 3 listings.",
      `<tr><td><a href="/admin/listing/${alpha.id}">Alpha</a></td></tr>`,
      `<tr><td><a href="/admin/listing/${beta.id}">Beta</a></td></tr>`,
    ]);

    // Option delete page, 404, wrong confirm, exact confirm cascades only deleted option's links.
    expect((await app.get(`${detailUrl}/options/999999/delete`)).status).toBe(
      404,
    );
    const optDelUrl = `${detailUrl}/options/${easy.id}/delete`;
    const optDelPage = await app.get(optDelUrl);
    expectIncludesAll(optDelPage.html, [
      'class="active" href="/admin/settings"',
      `action="${optDelUrl}"`,
      "Delete option",
      "This will remove &quot;Beginner&quot; from Difficulty",
    ]);
    const badOptDel = await app.submit(optDelUrl, {
      confirmIdentifier: "Nope",
    });
    expect(redirectOf(badOptDel)).toContain(`${optDelUrl}?`);
    expect((await followed(app, badOptDel)).html).toContain(
      "Option text does not match. Please type the exact option text to confirm deletion.",
    );

    const optDelSent = await app.submit(optDelUrl, {
      confirmIdentifier: "Beginner",
    });
    expect(redirectOf(optDelSent)).toContain(`${detailUrl}?`);
    const optDeleted = await followed(app, optDelSent);
    expect(optDeleted.html).toContain("Option deleted");
    expect(optDeleted.html).not.toContain(`options/${easy.id}/edit`);
    expect(optDeleted.html).toContain(">Hard</a>");
    expect(optDeleted.html).toContain(
      `<td><a href="/admin/listing/${beta.id}">Beta</a></td><td>Hard</td>`,
    );
    expect(await selectionOf(api, beta)).toEqual([hard.id]);

    expectIncludesAll(await activityLog(app), [
      "Attribute option 'Easy' added to Difficulty",
      "Attribute option 'Beginner' updated in Difficulty",
      "Attribute option 'Beginner' deleted from Difficulty",
    ]);
  });
});
