import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminSettingsPage } from "#templates/admin/settings.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { defaultSettingsState } from "./settings-state.ts";

describe("adminSettingsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the underline-links checkbox, unchecked by default", () => {
    const html = adminSettingsPage(OWNER_SESSION, defaultSettingsState());
    assertStringIncludes(html, "Underline links");
    const checkbox =
      html.match(/<input[^>]*name="underlineLinks"[^>]*>/)?.[0] ?? "";
    assertStringIncludes(checkbox, 'type="checkbox"');
    assert(!checkbox.includes("checked"));
  });

  it("checks the underline-links checkbox when enabled", () => {
    const html = adminSettingsPage(OWNER_SESSION, {
      ...defaultSettingsState(),
      underlineLinks: true,
    });
    const checkbox = html.match(/<input[^>]*name="underlineLinks"[^>]*>/);
    assertStringIncludes(checkbox?.[0] ?? "", "checked");
  });

  it("groups the settings forms by theme", () => {
    const html = adminSettingsPage(OWNER_SESSION, defaultSettingsState());
    expectIncludesAll(html, [
      '<h2 id="settings-group-offerings">What your site offers</h2>',
      '<h2 id="settings-group-money">Money and checkout</h2>',
      '<h2 id="settings-group-messages">Messages and tickets</h2>',
      '<h2 id="settings-group-look">Look and brand</h2>',
      '<h2 id="settings-group-address">Web address and reach</h2>',
      '<h2 id="settings-group-admin">Admin tools</h2>',
      '<h2 id="settings-group-care">Account and site care</h2>',
    ]);
  });

  it("shows settings sub-navigation", () => {
    const html = adminSettingsPage(OWNER_SESSION, defaultSettingsState());
    expectIncludesAll(html, [
      'href="/admin/settings-advanced"',
      'href="/admin/backup"',
      'href="/admin/debug"',
    ]);
  });

  it("renders the calendar feeds form as markup, not escaped HTML", () => {
    const html = adminSettingsPage(OWNER_SESSION, defaultSettingsState());
    expectIncludesAll(html, [
      'action="/admin/settings/calendar-feeds"',
      'name="calendarFeedsEnabled"',
      'name="calendarFeedsGroupBy"',
    ]);
    assert(!html.includes("&lt;form"));
  });

  it("checks the calendar feeds toggle when enabled", () => {
    const html = adminSettingsPage(OWNER_SESSION, {
      ...defaultSettingsState(),
      calendarFeedsEnabled: true,
    });
    expect(hasCheckedInput(html, "calendarFeedsEnabled", "true")).toBe(true);
  });

  it("hides the booking fee form until a payment provider is chosen", () => {
    const html = adminSettingsPage(OWNER_SESSION, defaultSettingsState());
    assert(!html.includes('action="/admin/settings/booking-fee"'));
  });

  it("asks for a booking fee percentage between 0 and 10", () => {
    const html = adminSettingsPage(OWNER_SESSION, {
      ...defaultSettingsState(),
      bookingFee: "2.5",
      paymentProvider: "stripe",
    });
    expectIncludesAll(html, [
      'action="/admin/settings/booking-fee"',
      'id="settings-booking-fee"',
    ]);
    const input = html.match(/<input[^>]*name="bookingFee"[^>]*>/)?.[0];
    assertStringIncludes(input ?? "", 'type="number"');
    assertStringIncludes(input ?? "", 'min="0"');
    assertStringIncludes(input ?? "", 'max="10"');
    assertStringIncludes(input ?? "", 'step="0.1"');
    assertStringIncludes(input ?? "", 'value="2.5"');
  });
});
