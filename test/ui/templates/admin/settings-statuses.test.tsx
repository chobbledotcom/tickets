import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import { t } from "#i18n";
import { FormParams } from "#shared/form-data.ts";
import {
  AttendeeStatusEditPanel,
  retireStatusDeletePage,
  type StatusRetire,
  statusPages,
} from "#templates/admin/settings/statuses.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";

const RESERVED_STATUS: AttendeeStatus = {
  id: 7,
  isPaidDefault: true,
  isPublicDefault: true,
  isReservation: true,
  name: "Reserved",
  reservationAmount: "25%",
  sortOrder: 0,
};

const PLAIN_STATUS: AttendeeStatus = {
  id: 8,
  isPaidDefault: false,
  isPublicDefault: false,
  isReservation: false,
  name: "Checked in",
  reservationAmount: "0",
  sortOrder: 1,
};

describe("attendee status templates", () => {
  beforeAll(setupAdminPageTest);

  it("renders writable status rows with flags and boundary-aware moves", () => {
    using _env = withEnv({ READ_ONLY_FROM: undefined });
    const html = statusPages.listPage(
      [RESERVED_STATUS, PLAIN_STATUS],
      OWNER_SESSION,
    );

    expectIncludesAll(html, [
      "<title>Customer statuses</title>",
      'class="settings-status-columns"',
      'href="/admin/settings/statuses/7"',
      '<span class="badge">Public default</span><span class="badge">Paid</span><span class="badge">Reservation: 25%</span>',
      'action="/admin/settings/statuses"',
      "Add customer status",
      "Create status",
    ]);
    assert(!html.includes("Reservation: 0"));
    assertStringIncludes(
      html,
      'action="/admin/settings/statuses/7/move-after"',
    );
    assert(!html.includes('action="/admin/settings/statuses/7/move-before"'));
    assertStringIncludes(
      html,
      'action="/admin/settings/statuses/8/move-before"',
    );
    assert(!html.includes('action="/admin/settings/statuses/8/move-after"'));
    expectIncludesAll(html, ['title="Move down"', 'title="Move up"']);
  });

  it("keeps status data but removes write controls in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = statusPages.listPage([RESERVED_STATUS], OWNER_SESSION);

    expectIncludesAll(html, [
      "Reserved",
      "Reservation: 25%",
      "settings-status-columns--single",
    ]);
    assert(!html.includes('href="/admin/settings/statuses/7"'));
    assert(!html.includes("/move-"));
    assert(!html.includes('action="/admin/settings/statuses"'));
  });

  it("renders blank create fields with the reservation default", () => {
    const html = statusPages.listPage([], OWNER_SESSION);

    assertStringIncludes(html, 'action="/admin/settings/statuses"');
    expect(inputNamed(html, "name")).not.toContain("value=");
    assertStringIncludes(html, 'type="checkbox" name="isReservation"');
    // A bare `checked name=` substring cannot prove the flag is off, so read
    // the whole tag and look for the checked attribute.
    expect(inputNamed(html, "isReservation")).not.toContain("checked");
    expect(inputNamed(html, "isPublicDefault")).not.toContain("checked");
    expect(inputNamed(html, "isPaidDefault")).not.toContain("checked");
    expect(html).toMatch(/name="reservationAmount"[^>]*value="0"/);
    expectIncludesAll(html, [
      "<title>Customer statuses</title>",
      "Add customer status",
      "Create status",
    ]);
  });

  it("prefills every stored edit field", () => {
    const html = String(AttendeeStatusEditPanel({ status: RESERVED_STATUS }));

    assertStringIncludes(html, 'action="/admin/settings/statuses/7/edit"');
    expect(html).toMatch(/name="name"[^>]*value="Reserved"/);
    expect(html.match(/type="checkbox"[^>]* checked/g)).toHaveLength(3);
    expect(html).toMatch(/name="reservationAmount"[^>]*value="25%"/);
    assertStringIncludes(html, "Save status");
  });

  it("uses rejected values instead of restoring stored edit fields", () => {
    const values = new FormParams({
      isPublicDefault: "1",
      reservationAmount: "lots",
    });
    const html = String(
      AttendeeStatusEditPanel({
        error: "Invalid reservation amount",
        status: RESERVED_STATUS,
        values,
      }),
    );

    assertStringIncludes(html, "Invalid reservation amount");
    expect(inputNamed(html, "name")).not.toContain("value=");
    assert(!html.includes('value="Reserved"'));
    expect(inputNamed(html, "isReservation")).not.toContain("checked");
    expect(inputNamed(html, "isPublicDefault")).toContain("checked");
    expect(inputNamed(html, "isPaidDefault")).not.toContain("checked");
    expect(html).toMatch(/name="reservationAmount"[^>]*value="lots"/);
  });

  it("gives every field the shape the browser needs", () => {
    const html = statusPages.listPage([], OWNER_SESSION);

    expectIncludesAll(html, [
      '<input maxlength="250" name="name" required type="text"',
      '<input maxlength="250" name="reservationAmount" type="text"',
      '<fieldset><div class="checkboxes">',
      '<label><input type="checkbox"',
    ]);
  });

  it("pairs the paid-default and reservation checkboxes so only one can hold", () => {
    // Checking either one disables the other and shows why; the server
    // refusal stays the authority for a stale or tampered submit.
    const html = statusPages.listPage([], OWNER_SESSION);

    expect(html).toMatch(
      /name="isPaidDefault"[^>]*data-exclusive-with="isReservation"/,
    );
    expect(html).toMatch(
      /name="isReservation"[^>]*data-exclusive-with="isPaidDefault"/,
    );
    assertStringIncludes(html, t("statuses.error_paid_default_reservation"));
  });

  it("points its guide footer at the statuses part of the guide", () => {
    const html = statusPages.listPage([PLAIN_STATUS], OWNER_SESSION);

    assertStringIncludes(html, 'href="/admin/guide#attendee-statuses"');
  });

  it("keeps every rejected value, not only the ones the stored row had", () => {
    // The stored status has none of the three flags, so a checkbox that shows
    // as ticked can only have come from what the operator submitted.
    const values = new FormParams({
      isPaidDefault: "1",
      isReservation: "1",
      name: "Typed Instead",
    });

    const html = String(
      AttendeeStatusEditPanel({ status: PLAIN_STATUS, values }),
    );

    expect(html).toMatch(/name="name"[^>]*value="Typed Instead"/);
    expect(inputNamed(html, "isReservation")).toContain("checked");
    expect(inputNamed(html, "isPaidDefault")).toContain("checked");
    expect(inputNamed(html, "isPublicDefault")).not.toContain("checked");
  });

  it("renders a non-dangerous typed-name delete form", () => {
    const html = retireStatusDeletePage(
      RESERVED_STATUS,
      null,
      OWNER_SESSION,
      "Status is still in use",
    );

    expectIncludesAll(html, [
      "Status is still in use",
      'action="/admin/settings/statuses/7/delete"',
      "<h1>Delete customer status</h1>",
      "<title>Delete customer status</title>",
      '<p>Type the status name "Reserved" to confirm deletion:</p>',
      'name="confirmIdentifier"',
      "Delete status",
    ]);
    assert(!html.includes('<button class="danger"'));
  });
});

describe("the delete page of a status attendees hold", () => {
  beforeAll(setupAdminPageTest);

  const BUSY_STATUS: AttendeeStatus = {
    id: 9,
    isPaidDefault: false,
    isPublicDefault: false,
    isReservation: false,
    name: "Busy",
    reservationAmount: "0",
    sortOrder: 2,
  };
  const OTHER_STATUS: AttendeeStatus = { ...PLAIN_STATUS, id: 8 };

  const render = (
    retire: StatusRetire | null,
    error?: string,
  ): ReturnType<typeof String> =>
    String(retireStatusDeletePage(BUSY_STATUS, retire, OWNER_SESSION, error));

  it("shows the count, a warning, and a required picker of the other statuses", () => {
    const html = render({ count: 1, others: [OTHER_STATUS] });

    expectIncludesAll(html, [
      "1 customer holds this status.",
      t("statuses.delete.warning"),
    ]);
    expect(html).toMatch(/<select[^>]*name="reassignStatusId"[^>]*required/);
    // The empty prompt stays preselected, so a save without a real pick
    // cannot slip through the browser's own required check.
    expectIncludesAll(html, [
      '<option selected value="">',
      t("statuses.delete_reassign_prompt"),
      'value="8"',
      "Checked in",
    ]);
  });

  it("keeps the picker off a status nobody holds", () => {
    const html = render(null);

    assert(!html.includes('name="reassignStatusId"'));
    assert(!html.includes(t("statuses.delete.warning")));
  });

  it("renders a non-dangerous delete button for every kind of retire", () => {
    for (const retire of [
      null,
      { count: 1, others: [OTHER_STATUS] },
      { blocked: "Choose another paid default before deleting this status" },
    ]) {
      const html = render(retire);
      assertStringIncludes(html, "Delete status");
      assert(!html.includes('class="danger"'));
    }
  });

  it("renders a rejected submit's error", () => {
    const html = render(null, "No one may hold nothing");

    assertStringIncludes(html, "No one may hold nothing");
  });

  it("leaves the error box out when the operator just opened the page", () => {
    assert(!render(null).includes("error"));
  });

  it("says the save's prerequisite beside the confirmation for a default status", () => {
    const html = render({
      blocked: "Choose another paid default before deleting this status",
    });

    assertStringIncludes(
      html,
      "Choose another paid default before deleting this status",
    );
    assert(!html.includes('name="reassignStatusId"'));
    expectIncludesAll(html, [
      'action="/admin/settings/statuses/9/delete"',
      "Delete status",
    ]);
  });
});
