/**
 * Admin attributes HTML surface: empty state, create with feature auto-enable,
 * edit/empty-scope/scope-refusal/404 handling, and delete confirmation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ADMIN_ATTRIBUTES,
  ATTRIBUTES,
  AttributeEnvelope,
  addAttribute,
} from "#test/blackbox/attributes/support.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  formToken,
  idFromRedirect,
  loggedIn,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > admin attributes", { db: true }, () => {
  it("runs HTML feature gate, list, create, edit, and delete", async () => {
    const app = await loggedIn();
    const api = await openApi(app);
    const listing = await addListing(api, { max_attendees: 5, name: "Hike" });
    const listingTab = `/admin/listing/${listing.id}/attributes`;

    // Feature starts off: list, create form, POST, and listing tab all answer 404.
    const csrfToken = await formToken(app);
    expect((await app.get(ADMIN_ATTRIBUTES)).status).toBe(404);
    expect((await app.get(`${ADMIN_ATTRIBUTES}/new`)).status).toBe(404);
    expect(
      (await app.postRaw(ADMIN_ATTRIBUTES, { csrfToken, name: "Blocked" }))
        .status,
    ).toBe(404);
    expect((await app.get(listingTab)).status).toBe(404);
    expect(
      (await app.postRaw(listingTab, { csrfToken, optionIds: "1" })).status,
    ).toBe(404);

    // Enable Attributes: empty list has guide link & no inline create form.
    await app.submit("/admin/features/attributes", { enabled: "true" });
    const emptyList = await app.get(ADMIN_ATTRIBUTES);
    expect(emptyList.status).toBe(200);
    expectIncludesAll(emptyList.html, [
      "Listing Attributes",
      "No listing attributes yet.",
      '<a class="guide-link" href="/admin/guide#listings">',
    ]);
    expect(emptyList.html).not.toContain('<form action="/admin/attributes"');

    // Create form labels/placeholders; blank create refuses.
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

    // Valid create renders detail shell and logs activity.
    const createdSent = await app.submit(
      `${ADMIN_ATTRIBUTES}/new`,
      { name: "Difficulty" },
      ADMIN_ATTRIBUTES,
    );
    const firstId = idFromRedirect(createdSent, ADMIN_ATTRIBUTES);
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

    // Second attribute -> list shows columns, nav active, option counts, and order.
    const secondSent = await app.submit(
      `${ADMIN_ATTRIBUTES}/new`,
      { name: "Format" },
      ADMIN_ATTRIBUTES,
    );
    const secondId = idFromRedirect(secondSent, ADMIN_ATTRIBUTES);
    const listPage = await app.get(ADMIN_ATTRIBUTES);
    expectIncludesAll(listPage.html, [
      `class="active" href="${ADMIN_ATTRIBUTES}"`,
      `href="${ADMIN_ATTRIBUTES}/new"`,
      "<th>Attribute</th>",
      '<th class="col-quantity">Options</th>',
      '<th class="col-reorder"></th>',
      `href="${firstUrl}"`,
      '<td class="col-quantity">0</td>',
    ]);
    expectOrder(listPage.html, ["Difficulty", "Format"]);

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

    // Add a second option and confirm option count updates on the list page.
    expect(
      (await api.post(`${ATTRIBUTES}/${firstId}/options`, { text: "Hard" }))
        .status,
    ).toBe(201);
    expect((await app.get(ADMIN_ATTRIBUTES)).html).toContain(
      `href="${firstUrl}">Level</a></td><td class="col-quantity">2</td>`,
    );

    // Delete page confirmation, exact confirmation, and activity log.
    const secondUrl = `${ADMIN_ATTRIBUTES}/${secondId}`;
    const delPage = await app.get(`${secondUrl}/delete`);
    expect(delPage.status).toBe(200);
    expectIncludesAll(delPage.html, [
      'class="active" href="/admin/settings"',
      `action="${secondUrl}/delete"`,
      "Delete attribute",
      "To delete this attribute, type its name &quot;Format&quot;",
    ]);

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
