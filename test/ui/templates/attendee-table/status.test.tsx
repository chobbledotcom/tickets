import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { AttendeeTableRow } from "#shared/attendee-table-rows.ts";
import { getCurrentCsrfToken } from "#shared/csrf.ts";
import {
  createStatusRenderer,
  noQuantityIndicator,
} from "#templates/attendee-table/status.tsx";
import type { AttendeeTableOptions } from "#templates/attendee-table/types.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testAttendee } from "#test-utils/factories.ts";
import type { Attendee } from "#types";
import { makeOpts, makeRow } from "./shared.ts";

const renderStatus = (
  attendee: Partial<Attendee> = {},
  options: Partial<AttendeeTableOptions> = {},
  listings: AttendeeTableRow["listings"] = [{ id: 9, name: "Show" }],
): string =>
  String(
    createStatusRenderer(makeOpts(options))(
      makeRow({ attendee: testAttendee(attendee), listings }),
    ),
  );

describe("attendee status cells", () => {
  beforeAll(setupAdminPageTest);

  it("renders the no-quantity indicator exactly", () => {
    expect(String(noQuantityIndicator())).toBe(
      '<span class="muted small">No quantity</span>',
    );
  });

  it("gives servicing status precedence over ticket state", () => {
    expect(
      renderStatus({ kind: "servicing", quantity: 0, refunded: true }),
    ).toBe(
      '<span class="servicing-event" data-servicing="true">Service</span>',
    );
  });

  it("gives no quantity precedence over refund and check-in actions", () => {
    const html = renderStatus({ quantity: 0, refunded: true });

    expect(html).toBe('<span class="muted small">No quantity</span>');
    assert(!html.includes("Refunded"));
    assert(!html.includes("/checkin"));
  });

  it("renders refunded tickets as an alert without a form", () => {
    const html = renderStatus({ refunded: true });

    expect(html).toBe('<span class="badge-alert">Refunded</span>');
    assert(!html.includes("<form"));
  });

  it("renders read-only state badges when the toggle form is refused", () => {
    const checked = renderStatus(
      { checked_in: 1 },
      { showCheckin: false, showCheckinState: true },
    );
    expect(checked).toBe('<span class="badge-ok">Checked in</span>');
    assert(!checked.includes("<form"));

    const unchecked = renderStatus(
      { checked_in: 0 },
      { showCheckin: false, showCheckinState: true },
    );
    expect(unchecked).toBe('<span class="muted small">Not checked in</span>');
    assert(!unchecked.includes("<form"));
  });

  it("a part-admitted booking's badge says how many are in", () => {
    const html = renderStatus(
      { checked_in: 1, quantity: 3 },
      { showCheckin: false, showCheckinState: true },
    );
    expect(html).toBe('<span class="badge-ok">Checked in (1 of 3)</span>');
  });

  it("gives the refunded badge precedence over the state badge", () => {
    const html = renderStatus(
      { checked_in: 1, refunded: true },
      { showCheckin: false, showCheckinState: true },
    );

    expect(html).toBe('<span class="badge-alert">Refunded</span>');
  });

  it("keeps the toggle form when showCheckinState is not requested", () => {
    const html = renderStatus({ checked_in: 1, id: 8 });

    assertStringIncludes(html, 'class="link-button checkout"');
    assert(!html.includes("badge-ok"));
  });

  it("keeps the toggle form when the state badge is also available", () => {
    // A staff session's check-in page sets both flags: the toggle form is
    // what the operator acts on, never a read-only badge.
    const html = renderStatus(
      { checked_in: 1, id: 8 },
      { showCheckin: true, showCheckinState: true },
    );

    assertStringIncludes(html, 'class="link-button checkout"');
    assert(!html.includes("badge-ok"));
    assert(!html.includes('<span class="muted small"'));
  });

  it("keeps a supplied empty active filter instead of the default", () => {
    const html = renderStatus({ checked_in: 1, id: 8 }, { activeFilter: "" });

    assertStringIncludes(
      html,
      '<input name="returnFilter" type="hidden" value="">',
    );
  });

  it("renders an unchecked attendee with default return state", () => {
    const token = getCurrentCsrfToken();

    expect(renderStatus({ checked_in: 0, id: 7 })).toBe(
      '<form action="/admin/listing/9/attendee/7/checkin" autocomplete="off" method="POST" class="inline">' +
        `<input name="csrfToken" type="hidden" value="${token}">` +
        '<input name="checkIn" type="hidden" value="true">' +
        '<input name="quantity" type="hidden" value="1">' +
        '<input name="returnFilter" type="hidden" value="all">' +
        '<button class="link-button checkin" type="submit">Check in</button></form>',
    );
  });

  it("renders a checked-in attendee with supplied return state", () => {
    const html = renderStatus(
      { checked_in: 1, id: 8 },
      { activeFilter: "in", returnUrl: "/admin/checkin/today" },
    );

    expectIncludesAll(html, [
      'action="/admin/listing/9/attendee/8/checkin"',
      '<input name="checkIn" type="hidden" value="false">',
      '<input name="returnFilter" type="hidden" value="in">',
      '<input name="returnUrl" type="hidden" value="/admin/checkin/today">',
      '<button class="link-button checkout" type="submit">Check out</button>',
    ]);
  });

  it("links a multi-ticket line to the quantity page", () => {
    const html = renderStatus(
      { checked_in: 0, id: 11, quantity: 3 },
      { activeFilter: "out", returnUrl: "/admin/checkin/today" },
    );

    expectIncludesAll(html, [
      'href="/admin/listing/9/attendee/11/checkin' +
        '?return_url=%2Fadmin%2Fcheckin%2Ftoday&amp;return_filter=out"',
      'class="link-button checkin" href="/admin/listing/9/attendee/11/checkin' +
        '?return_url=%2Fadmin%2Fcheckin%2Ftoday&amp;return_filter=out">Check in</a>',
    ]);
    assert(!html.includes("Check out"));
  });

  it("a partly admitted multi-ticket line offers one Check in/out link", () => {
    const html = renderStatus({ checked_in: 1, id: 12, quantity: 3 });

    // Both directions open the same page, so one link names both.
    expect(html).toBe(
      '<a class="link-button checkin" href="/admin/listing/9/attendee/12/checkin">Check in/out</a>',
    );
  });

  it("a multi-ticket line with exactly one ticket left still says Check in/out", () => {
    const html = renderStatus({ checked_in: 2, id: 16, quantity: 3 });

    // One place remains, so both directions still open the quantity page.
    expect(html).toBe(
      '<a class="link-button checkin" href="/admin/listing/9/attendee/16/checkin">Check in/out</a>',
    );
  });

  it("a fully admitted multi-ticket line offers Check out", () => {
    const html = renderStatus({ checked_in: 3, id: 12, quantity: 3 });

    expect(html).toBe(
      '<a class="link-button checkout" href="/admin/listing/9/attendee/12/checkin">Check out</a>',
    );
  });

  it("picks the control from the pair's booking, not the row's line", () => {
    // One qty-1 line of a two-line pair: the check-in write moves the pair,
    // so the row links to the quantity page instead.
    const html = String(
      createStatusRenderer(makeOpts())(
        makeRow({
          attendee: testAttendee({ checked_in: 0, id: 13, quantity: 1 }),
          booking: { checked_in: 0, quantity: 2 },
          listings: [{ id: 9, name: "Show" }],
        }),
      ),
    );

    assertStringIncludes(html, '<a class="link-button checkin"');
    assert(!html.includes("<form"));
  });

  it("a pair holding one ticket keeps the direct toggle", () => {
    const html = String(
      createStatusRenderer(makeOpts())(
        makeRow({
          attendee: testAttendee({ checked_in: 0, id: 14, quantity: 1 }),
          booking: { checked_in: 0, quantity: 1 },
          listings: [{ id: 9, name: "Show" }],
        }),
      ),
    );

    assertStringIncludes(html, '<button class="link-button checkin"');
  });

  it("a none-in multi-ticket line reads Check in, not Check in/out", () => {
    const html = renderStatus({ checked_in: 0, id: 15, quantity: 3 });

    expect(html).toBe(
      '<a class="link-button checkin" href="/admin/listing/9/attendee/15/checkin">Check in</a>',
    );
  });

  it("a checked-in single booking posts check_in=false", () => {
    const html = renderStatus({ checked_in: 1, id: 16 });

    assertStringIncludes(
      html,
      '<input name="checkIn" type="hidden" value="false">',
    );
  });

  it("a badge with one ticket left still says how many are in", () => {
    const html = renderStatus(
      { checked_in: 2, quantity: 3 },
      { showCheckin: false, showCheckinState: true },
    );

    expect(html).toBe('<span class="badge-ok">Checked in (2 of 3)</span>');
  });

  it("keeps the toggle form when showCheckinState is explicitly false", () => {
    const html = renderStatus(
      { checked_in: 1, id: 17 },
      { showCheckin: false, showCheckinState: false },
    );

    assert(html.includes("<form"));
    assertStringIncludes(
      html,
      '<input name="checkIn" type="hidden" value="false">',
    );
    assert(!html.includes("badge-ok"));
  });

  it("renders the state badge when check-in is blocked by surface mode", () => {
    const html = renderStatus(
      { checked_in: 1, id: 18 },
      { surface: { ...surfaceCtx("owner", true), isUpdating: true } },
    );

    expect(html).toBe('<span class="badge-ok">Checked in</span>');
    assert(!html.includes("<form"));
  });

  it("throws when a check-in row has no listing", () => {
    expect(() => renderStatus({ id: 42 }, {}, [])).toThrow(
      "Attendee 42 has no listing",
    );
  });
});
