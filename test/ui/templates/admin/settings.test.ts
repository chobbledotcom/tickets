import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { settingsForm } from "#templates/admin/settings/schema-form.tsx";
import type { SettingsPageState } from "#templates/admin/settings/state.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasCheckedInput } from "#test-utils/csrf.ts";
import { defaultSettingsState } from "./settings-state.ts";

const stateWith = (
  updates: Partial<SettingsPageState> = {},
): SettingsPageState => ({
  ...defaultSettingsState(),
  ...updates,
});

describe("settings forms", () => {
  beforeAll(setupAdminPageTest);

  it("renders the underline-links checkbox, unchecked by default", () => {
    const html = String(settingsForm(SETTINGS_FORMS.theme, stateWith()));
    assertStringIncludes(html, "Underline links");
    const checkbox =
      html.match(/<input[^>]*name="underlineLinks"[^>]*>/)?.[0] ?? "";
    assertStringIncludes(checkbox, 'type="checkbox"');
    assert(!checkbox.includes("checked"));
  });

  it("checks the underline-links checkbox when enabled", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.theme, stateWith({ underlineLinks: true })),
    );
    const checkbox = html.match(/<input[^>]*name="underlineLinks"[^>]*>/);
    assertStringIncludes(checkbox?.[0] ?? "", "checked");
  });

  it("renders the calendar feeds form as markup, not escaped HTML", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.calendarFeeds, stateWith()),
    );
    expectIncludesAll(html, [
      'action="/admin/settings/calendar-feeds"',
      'name="calendarFeedsEnabled"',
      'name="calendarFeedsGroupBy"',
    ]);
    assert(!html.includes("&lt;form"));
  });

  it("checks the calendar feeds toggle when enabled", () => {
    const html = String(
      settingsForm(
        SETTINGS_FORMS.calendarFeeds,
        stateWith({ calendarFeedsEnabled: true }),
      ),
    );
    expect(hasCheckedInput(html, "calendarFeedsEnabled", "true")).toBe(true);
  });

  it("asks for a booking fee percentage between 0 and 10", () => {
    const html = String(
      settingsForm(
        SETTINGS_FORMS.bookingFee,
        stateWith({ bookingFee: "2.5", paymentProvider: "stripe" }),
      ),
    );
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
