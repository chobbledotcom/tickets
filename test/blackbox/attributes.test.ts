/**
 * Admin attributes HTML surface: empty state, create with feature auto-enable,
 * edit/empty-scope/scope-refusal/404 handling, attribute reordering, read-only
 * rendering, and delete confirmation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ADMIN_ATTRIBUTES,
  ATTRIBUTES,
  AttributeEnvelope,
  addAttribute,
  attributeIdFrom,
} from "#test/blackbox/attributes.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  formToken,
  loggedIn,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv("blackbox > admin attributes", { db: true }, () => {
  it("runs HTML list, create with feature auto-enable, edit, reorder, read-only, and delete", async () => {
    const app = await loggedIn();
    const api = await openApi(app);
    const listing = await addListing(api, { max_attendees: 5, name: "Hike" });
    const listingTab = `/admin/listing/${listing.id}/attributes`;

    // Feature starts off: listing tab 404s on GET and POST, empty list has guide link & no inline create form.
    expect((await app.get(listingTab)).status).toBe(404);
    const csrfToken = await formToken(app);
    expect(
      (await app.postRaw(listingTab, { csrfToken, optionIds: "1" })).status,
    ).toBe(404);

    const emptyList = await app.get(ADMIN_ATTRIBUTES);
    expect(emptyList.status).toBe(200);
    expectIncludesAll(emptyList.html, [
      "Listing Attributes",
      "No listing attributes yet.",
      '<a class="guide-link" href="/admin/guide#listings">',
    ]);
    expect(emptyList.html).not.toContain('<form action="/admin/attributes"');

    // Create form labels/placeholders; blank create refuses and leaves attributes feature OFF.
    const newPage = await app.get(`${ADMIN_ATTRIBUTES}/new`);
    expect(newPage.html).toContain("Attribute name");
    expect(inputNamed(newPage.html, "name")).toContain(
      'placeholder="e.g. Difficulty"',
    );
    const blankCreate = await app.submit(
      `${ADMIN_ATTRIBUTES}/new`,
      { name: "" },
      ADMIN_ATTRIBUTES,
    );
    expect(redirectOf(blankCreate)).toContain(`${ADMIN_ATTRIBUTES}/new?`);
    expect((await followed(app, blankCreate)).html).toContain(
      "Attribute name is required",
    );
    expect((await app.get(listingTab)).status).toBe(404);

    // Valid create auto-enables attributes feature, renders detail shell, and logs activity.
    const createdSent = await app.submit(
      `${ADMIN_ATTRIBUTES}/new`,
      { name: "Difficulty" },
      ADMIN_ATTRIBUTES,
    );
    const firstId = attributeIdFrom(redirectOf(createdSent));
    const firstUrl = `${ADMIN_ATTRIBUTES}/${firstId}`;
    const detail = await followed(app, createdSent);
    expectIncludesAll(detail.html, [
      "<title>Attribute: Difficulty</title>",
      "Attribute created",
      'class="active" href="/admin/settings"',
      "<legend>Attribute</legend>",
      "Update",
      "<h2>Options</h2>",
      'id="new-attribute-option" class="inline"',
      "Option text",
      "Add option",
      "No options yet.",
      "No listings have this attribute set yet.",
      `<a class="danger" href="${firstUrl}/delete">Delete attribute</a>`,
    ]);
    expect(inputNamed(detail.html, "text")).toContain(
      'placeholder="e.g. Beginner"',
    );
    expect(detail.html).not.toContain(`href="${ADMIN_ATTRIBUTES}/new"`);
    expect(detail.html).not.toContain('href="/admin/listing/');
    expect((await app.get(listingTab)).status).toBe(200);

    // Second attribute -> list shows columns, nav active, option counts, and reorder controls.
    const secondSent = await app.submit(
      `${ADMIN_ATTRIBUTES}/new`,
      { name: "Format" },
      ADMIN_ATTRIBUTES,
    );
    const secondId = attributeIdFrom(redirectOf(secondSent));
    const listPage = await app.get(ADMIN_ATTRIBUTES);
    expectIncludesAll(listPage.html, [
      `class="active" href="${ADMIN_ATTRIBUTES}"`,
      `href="${ADMIN_ATTRIBUTES}/new"`,
      "<th>Attribute</th>",
      '<th class="col-quantity">Options</th>',
      '<th class="col-reorder"></th>',
      `href="${firstUrl}"`,
      '<td class="col-quantity">0</td>',
      `action="${firstUrl}/move-after"`,
      `action="${ADMIN_ATTRIBUTES}/${secondId}/move-before"`,
    ]);
    expectOrder(listPage.html, ["Difficulty", "Format"]);

    // Attribute reorder: move-before, move-after, missing id 404, stale anchor error flash.
    const beforeSent = await app.submit(
      ADMIN_ATTRIBUTES,
      { anchor: String(firstId) },
      `${ADMIN_ATTRIBUTES}/${secondId}/move-before`,
    );
    expect(redirectOf(beforeSent)).toContain(`${ADMIN_ATTRIBUTES}?`);
    const movedBefore = await followed(app, beforeSent);
    expect(movedBefore.html).toContain("Attribute moved");
    expectOrder(movedBefore.html, ["Format", "Difficulty"]);

    const afterSent = await app.submit(
      ADMIN_ATTRIBUTES,
      { anchor: String(firstId) },
      `${ADMIN_ATTRIBUTES}/${secondId}/move-after`,
    );
    expect(redirectOf(afterSent)).toContain(`${ADMIN_ATTRIBUTES}?`);
    const movedAfter = await followed(app, afterSent);
    expect(movedAfter.html).toContain("Attribute moved");
    expectOrder(movedAfter.html, ["Difficulty", "Format"]);

    expect(
      (
        await app.postRaw(`${ADMIN_ATTRIBUTES}/999999/move-before`, {
          anchor: String(firstId),
          csrfToken,
        })
      ).status,
    ).toBe(404);
    const badAnchor = await app.postRaw(`${firstUrl}/move-before`, {
      anchor: "999999",
      csrfToken,
    });
    expect(redirectOf(badAnchor)).toContain(`${ADMIN_ATTRIBUTES}?`);
    const afterBadAnchor = await followed(app, badAnchor);
    expect(afterBadAnchor.html).toContain(
      "That list changed since you opened it. Please try the move again.",
    );
    expectOrder(afterBadAnchor.html, ["Difficulty", "Format"]);

    // Edit: rename preserves sort order; empty scope keeps stored scope; empty name / scope refusal / missing 404s.
    const renamedSent = await app.submit(
      firstUrl,
      { name: "Level" },
      `${firstUrl}/edit`,
    );
    expect(redirectOf(renamedSent)).toContain(`${firstUrl}?`);
    expect((await followed(app, renamedSent)).html).toContain(
      "Attribute updated",
    );
    expectOrder((await app.get(ADMIN_ATTRIBUTES)).html, ["Level", "Format"]);

    const stockAttr = await addAttribute(api, "Power", "Mains", "stock");
    const emptyScopeEdit = await app.postRaw(
      `${ADMIN_ATTRIBUTES}/${stockAttr.id}/edit`,
      { csrfToken, name: "Volts", scope: "" },
    );
    expect(redirectOf(emptyScopeEdit)).toContain(
      `${ADMIN_ATTRIBUTES}/${stockAttr.id}?`,
    );
    expect((await followed(app, emptyScopeEdit)).html).toContain(
      "Attribute updated",
    );
    expect(
      v.parse(
        AttributeEnvelope,
        (await api.get(`${ATTRIBUTES}/${stockAttr.id}`)).body,
      ).attribute,
    ).toMatchObject({ name: "Volts", scope: "stock" });

    const emptyName = await app.submit(
      firstUrl,
      { name: "" },
      `${firstUrl}/edit`,
    );
    expect(emptyName.status).toBe(400);
    expect(emptyName.html).toContain("Attribute name is required");
    expect(inputNamed(emptyName.html, "name")).not.toContain('value="Level"');
    expect(boxText((await app.get(firstUrl)).html, "name")).toBe("Level");

    // Narrowing scope while a listing uses it renders 400 and preserves the typed name.
    const addedOpt = await api.post(`${ATTRIBUTES}/${firstId}/options`, {
      text: "Easy",
    });
    const optId = (
      addedOpt.body as { attribute: { options: { id: number }[] } }
    ).attribute.options[0]!.id;
    expect(
      (
        await api.put(`/api/admin/listings/${listing.id}`, {
          attribute_option_ids: [optId],
        })
      ).status,
    ).toBe(200);
    const scopeRefused = await app.submit(
      firstUrl,
      { name: "Typed but not saved", scope: "stock" },
      `${firstUrl}/edit`,
    );
    expect(scopeRefused.status).toBe(400);
    expect(scopeRefused.html).toContain(
      "Something your new choice leaves out still uses this attribute. Remove the attribute from it first.",
    );
    expect(inputNamed(scopeRefused.html, "name")).toContain(
      'value="Typed but not saved"',
    );
    expect(inputNamed(scopeRefused.html, "name")).not.toContain(
      'value="Level"',
    );

    // Missing attribute POST edit returns 404 for both valid and invalid bodies.
    for (const name of ["Missing", ""]) {
      expect(
        (
          await app.postRaw(`${ADMIN_ATTRIBUTES}/999999/edit`, {
            csrfToken,
            name,
          })
        ).status,
      ).toBe(404);
    }

    // Add a second option so writable list shows count 2 and detail renders option move controls before read-only check.
    expect(
      (await api.post(`${ATTRIBUTES}/${firstId}/options`, { text: "Hard" }))
        .status,
    ).toBe(201);
    expect((await app.get(ADMIN_ATTRIBUTES)).html).toContain(
      `href="${firstUrl}">Level</a></td><td class="col-quantity">2</td>`,
    );
    expect((await app.get(firstUrl)).html).toContain(
      `action="${firstUrl}/options/${optId}/move-after"`,
    );

    // Read-only mode hides create, edit, delete, and reorder controls on list and detail pages.
    using _ro = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const roList = await app.get(ADMIN_ATTRIBUTES);
    expect(roList.html).toContain(
      `href="${firstUrl}">Level</a></td><td class="col-quantity">2</td>`,
    );
    for (const hidden of [
      `href="${ADMIN_ATTRIBUTES}/new"`,
      '<th class="col-reorder"></th>',
      `${firstUrl}/move-`,
    ]) {
      expect(roList.html).not.toContain(hidden);
    }
    const roDetail = await app.get(firstUrl);
    expectIncludesAll(roDetail.html, [
      "Easy",
      "Hard",
      '<td class="col-quantity">1</td>',
    ]);
    for (const hidden of [
      `action="${firstUrl}/edit"`,
      'id="new-attribute-option"',
      `${firstUrl}/options/${optId}/edit`,
      `${firstUrl}/delete`,
      `/options/${optId}/move-`,
      '<th class="col-reorder"></th>',
    ]) {
      expect(roDetail.html).not.toContain(hidden);
    }
    _ro[Symbol.dispose]();

    // Delete page confirmation, wrong confirmation, exact confirmation, and activity log.
    const secondUrl = `${ADMIN_ATTRIBUTES}/${secondId}`;
    const delPage = await app.get(`${secondUrl}/delete`);
    expect(delPage.status).toBe(200);
    expectIncludesAll(delPage.html, [
      'class="active" href="/admin/settings"',
      `action="${secondUrl}/delete"`,
      "Delete attribute",
      "To delete this attribute, type its name &quot;Format&quot;",
    ]);
    const wrongDel = await app.submit(`${secondUrl}/delete`, {
      confirmIdentifier: "Nope",
    });
    expect(redirectOf(wrongDel)).toContain(`${secondUrl}/delete?`);
    expect((await followed(app, wrongDel)).html).toContain("does not match");
    expect((await app.get(secondUrl)).status).toBe(200);

    const deletedSent = await app.submit(`${secondUrl}/delete`, {
      confirmIdentifier: "Format",
    });
    expect(redirectOf(deletedSent)).toContain(`${ADMIN_ATTRIBUTES}?`);
    expect((await followed(app, deletedSent)).html).toContain(
      "Attribute deleted",
    );
    expect((await app.get(secondUrl)).status).toBe(404);

    expectIncludesAll(await activityLog(app), [
      "Attribute 'Difficulty' created",
      "Attribute 'Level' updated",
      "Attribute 'Format' deleted",
    ]);
  });
});
