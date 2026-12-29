/**
 * Deleting an attendee status, and the reasons it is refused.
 *
 * A status the site depends on cannot go: the last one, and either default.
 * A status an attendee currently holds is retired, not deleted: the delete
 * page moves every held attendee to the status the operator picks first.
 */

import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import {
  attendeeStatuses,
  attendeeStatusWrites,
} from "#features/statuses/db.ts";
import { statusRecord } from "#features/statuses/record.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { setupListingAndAttendee } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { arrangeBusy, create, statusIdOf } from "./held.ts";

const PATH = "/admin/settings/statuses";

const remove = (id: number, name: string, extra: Record<string, string> = {}) =>
  adminFormPost(`${PATH}/${id}/delete`, { confirmIdentifier: name, ...extra });

const names = async (): Promise<string[]> =>
  (await attendeeStatuses.getAll()).map((one) => one.name);

const attendeeStatusCount = async (statusId: number): Promise<number> => {
  const rows = await execute(
    sql`SELECT COUNT(*) AS held FROM attendees WHERE status_id = ${statusId}`,
  );
  return Number(rows.rows[0]!.held);
};

describeWithEnv("deleting a status", { db: true }, () => {
  it("the record's delete command answers not-found for an unknown id", async () => {
    expect(await statusRecord.remove(999_999)).toEqual({ kind: "not-found" });
  });

  it("removes one nothing depends on", async () => {
    const id = await create("Spare");

    const { response } = await remove(id, "Spare");

    await expectFlashRedirect(PATH, "Status deleted")(response);
    assert(!(await names()).includes("Spare"));
  });

  it("writes the removal to the activity log by its full name", async () => {
    // The log says "Customer status", not the shorter word the page uses, so
    // an entry read months later is not mistaken for a listing's status.
    const id = await create("Logged Removal");

    await remove(id, "Logged Removal");

    assertArrayIncludes(await activityMessages(), [
      "Customer status 'Logged Removal' deleted",
    ]);
  });

  it("refuses the last one left", async () => {
    const only = (await attendeeStatuses.getAll())[0]!;

    const { response } = await remove(only.id, only.name);

    await expectFlashRedirect(
      `${PATH}/${only.id}/delete`,
      "You must keep at least one status",
      false,
    )(response);
    assertArrayIncludes(await names(), [only.name]);
  });

  it("refuses the one new public bookings get", async () => {
    const only = (await attendeeStatuses.getAll())[0]!;
    await create("Somewhere Else To Go");

    const { response } = await remove(only.id, only.name);

    await expectFlashRedirect(
      `${PATH}/${only.id}/delete`,
      "Choose another public default before deleting this status",
      false,
    )(response);
  });

  it("refuses the one a paid booking gets", async () => {
    const only = (await attendeeStatuses.getAll())[0]!;
    const spare = await create("Public Instead", { isPublicDefault: "1" });
    expect(spare).toBeGreaterThan(0);

    const { response } = await remove(only.id, only.name);

    await expectFlashRedirect(
      `${PATH}/${only.id}/delete`,
      "Choose another paid default before deleting this status",
      false,
    )(response);
  });

  it("a held status refuses a delete with no target, and everything stays", async () => {
    const { attendee } = await setupListingAndAttendee({ name: "On It" });
    const id = await create("In Use");
    await execute(
      sql`UPDATE attendees SET status_id = ${id} WHERE id = ${attendee.id}`,
    );

    const { response } = await remove(id, "In Use");

    await expectFlashRedirect(
      `${PATH}/${id}/delete`,
      "Choose another status for its customers before deleting",
      false,
    )(response);
    assertArrayIncludes(await names(), ["In Use"]);
    expect(await attendeeStatusCount(id)).toBe(1);
  });
});

describeWithEnv("the delete confirmation", { db: true }, () => {
  it("asks the operator to type the status name", async () => {
    const id = await create("Type Me");

    const html = await (await adminGet(`${PATH}/${id}/delete`)).text();

    expectIncludesAll(html, ["Name", "Type Me"]);
  });

  it("refuses a name that does not match", async () => {
    const id = await create("Exact");

    const { response } = await remove(id, "Not Exact");

    await expectFlashRedirect(
      `${PATH}/${id}/delete`,
      "Name does not match. Please type the exact name to confirm deletion.",
      false,
    )(response);
    assertArrayIncludes(await names(), ["Exact"]);
  });
});

describeWithEnv("retiring a status attendees hold", { db: true }, () => {
  it("the delete page shows the count and a required picker of other statuses", async () => {
    const { busyId } = await arrangeBusy();

    const html = await (await adminGet(`${PATH}/${busyId}/delete`)).text();

    expectIncludesAll(html, [
      "Busy",
      "1 customer holds this status.",
      'name="reassignStatusId"',
      "Landing Status",
    ]);
  });

  it("the picker is absent from a free status's delete page", async () => {
    const id = await create("Free To Go");

    const html = await (await adminGet(`${PATH}/${id}/delete`)).text();

    assert(!html.includes('name="reassignStatusId"'));
  });

  it("a lone status attendees hold shows the prerequisite instead of an empty picker", async () => {
    const { attendee } = await setupListingAndAttendee({ name: "Lonely" });
    const only = (await attendeeStatuses.getAll())[0]!;
    await execute(
      sql`UPDATE attendees SET status_id = ${only.id} WHERE id = ${attendee.id}`,
    );

    const html = await (await adminGet(`${PATH}/${only.id}/delete`)).text();

    // No target exists to move them to, so the page says what the save will
    // refuse on instead of rendering a picker with nothing to pick.
    assertStringIncludes(html, "You must keep at least one status");
    assert(!html.includes('name="reassignStatusId"'));
  });

  it("a default status's delete page names the prerequisite instead of a picker", async () => {
    // A second status, so the default is not also the last one left.
    await create("Elsewhere");
    const defaulted = (await attendeeStatuses.getAll()).find(
      (one) => one.isPublicDefault,
    )!;

    const html = await (
      await adminGet(`${PATH}/${defaulted.id}/delete`)
    ).text();

    assertStringIncludes(
      html,
      "Choose another public default before deleting this status",
    );
    assert(!html.includes('name="reassignStatusId"'));
    assertStringIncludes(html, "Delete status");
  });

  it("a paid default's delete page names the paid prerequisite", async () => {
    await create("Own Public Default", { isPublicDefault: "1" });
    const paid = (await attendeeStatuses.getAll()).find(
      (one) => one.isPaidDefault && !one.isPublicDefault,
    )!;

    const html = await (await adminGet(`${PATH}/${paid.id}/delete`)).text();

    assertStringIncludes(
      html,
      "Choose another paid default before deleting this status",
    );
    assert(!html.includes('name="reassignStatusId"'));
    assertStringIncludes(html, "Delete status");
  });

  it("moves its attendees to the chosen status, then deletes the status", async () => {
    const { attendeeId, busyId, otherId } = await arrangeBusy();

    const { response } = await remove(busyId, "Busy", {
      reassignStatusId: String(otherId),
    });

    await expectFlashRedirect(PATH, "Status deleted")(response);
    expect(await statusIdOf(attendeeId)).toBe(otherId);
    assertArrayIncludes(await names(), ["Landing Status"]);
    assert(!(await names()).includes("Busy"));
    assertArrayIncludes(await activityMessages(), [
      "1 customer(s) moved from status 'Busy' to 'Landing Status'",
    ]);
  });

  it("a missing target status refuses the delete and keeps everything", async () => {
    const { busyId } = await arrangeBusy();

    const { response } = await remove(busyId, "Busy", {
      reassignStatusId: "999999",
    });

    await expectFlashRedirect(
      `${PATH}/${busyId}/delete`,
      "Choose another status for its customers before deleting",
      false,
    )(response);
    assertArrayIncludes(await names(), ["Busy"]);
    expect(await attendeeStatusCount(busyId)).toBe(1);
  });

  it("a failed reassign rolls the whole delete back", async () => {
    const { attendeeId, busyId, otherId } = await arrangeBusy();
    const faultName = "test_status_reassign_fault";

    const fault = withDbFault(
      sql`CREATE TRIGGER ${sqlName(faultName)}
         BEFORE UPDATE ON attendees
         WHEN NEW.status_id = ${sqlLiteral(otherId)}
       BEGIN SELECT RAISE(ABORT, 'reassign unavailable'); END`,
      faultName,
      () => attendeeStatusWrites.remove(busyId, otherId),
    );
    await expect(fault).rejects.toThrow("reassign unavailable");

    assertArrayIncludes(await names(), ["Busy"]);
    expect(await attendeeStatusCount(busyId)).toBe(1);
    expect(await statusIdOf(attendeeId)).toBe(busyId);
  });
});
