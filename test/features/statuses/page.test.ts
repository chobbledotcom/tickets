/**
 * The attendee-status record page: its two tabs, and what a rejected edit
 * keeps. The page is a declaration over the shared entity-page framework, so
 * these ask the routes it produces rather than the fields it sets.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeStatuses } from "#features/statuses/db.ts";
import { FormParams } from "#shared/forms/data.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminGet, getTestAuthSession } from "#test-utils/session.ts";

const PATH = "/admin/settings/statuses";

/** The seed status the migration creates. */
const seedStatus = async () => (await attendeeStatuses.getAll())[0]!;

describeWithEnv("the attendee status page", { db: true }, () => {
  it("opens on the edit form for the status named in the path", async () => {
    const status = await seedStatus();

    const response = await adminGet(`${PATH}/${status.id}`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      `action="${PATH}/${status.id}/edit"`,
      status.name,
    ]);
  });

  it("marks Settings without the Add link on a status detail page", async () => {
    const status = await seedStatus();

    const html = await (await adminGet(`${PATH}/${status.id}`)).text();

    assertStringIncludes(html, '<a class="active" href="/admin/settings">');
    expect(html).not.toContain(`href="${PATH}/new"`);
  });

  it("offers deleting the status on its actions tab", async () => {
    const status = await seedStatus();

    const response = await adminGet(`${PATH}/${status.id}/actions`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      `href="${PATH}/${status.id}/delete"`,
      "Delete status",
    ]);
  });

  it("answers 404 for a status that is not there", async () => {
    expect((await adminGet(`${PATH}/99999`)).status).toBe(404);
  });

  it("keeps a rejected edit's values and says why it was rejected", async () => {
    // A failed save re-renders the form in place rather than redirecting, so
    // the operator does not lose what they typed.
    const status = await seedStatus();
    const { attendeeStatusPage } = await import(
      "#features/statuses/admin-page.ts"
    );

    const session = await getTestAuthSession();
    const response = await withOwnerRole(() =>
      attendeeStatusPage.renderEditError(
        status.id,
        session,
        new FormParams({
          isReservation: "1",
          name: "Half typed",
          reservationAmount: "12",
        }),
        "Name is already taken",
      ),
    );
    const html = await response.text();

    expect(response.status).toBe(400);
    expectIncludesAll(html, [
      "Half typed",
      "Name is already taken",
      'value="12"',
    ]);
    expect(inputNamed(html, "isReservation")).toContain("checked");
  });
});
