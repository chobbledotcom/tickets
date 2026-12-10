import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { signCsrfToken } from "#shared/csrf.ts";
import type { AdvancedSettingsPageState } from "#templates/admin/settings-advanced.tsx";
import { adminSettingsThemePage } from "#templates/admin/settings-theme.tsx";
import { defaultSettingsState } from "#test/ui/templates/admin/settings-state.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";
import { advancedDefaultState } from "./state.ts";

describe("admin settings theme rendering contracts", () => {
  beforeAll(async () => {
    setupTestEncryptionKey();
    await signCsrfToken();
  });

  const render = (updates: Partial<AdvancedSettingsPageState> = {}): string =>
    adminSettingsThemePage({ adminLevel: "owner" }, "care", {
      advanced: { ...advancedDefaultState, ...updates },
      settings: defaultSettingsState(),
    });

  it("marks the settings route as active", () => {
    assertStringIncludes(render(), '<a class="active" href="/admin/settings">');
  });

  it("renders the scheduled maintenance section with its prose class", () => {
    assertStringIncludes(
      render(),
      '<article class="prose"><h2>Scheduled maintenance</h2>',
    );
  });

  it("shows the configured scheduled maintenance key as code", () => {
    const html = render({ scheduledTaskKey: "scheduled-secret" });

    assertStringIncludes(html, "<code>scheduled-secret</code>");
    assert(!html.includes("No scheduled maintenance key is set on this site."));
  });

  it("shows the unset message when no scheduled maintenance key exists", () => {
    const html = render();

    assertStringIncludes(
      html,
      "No scheduled maintenance key is set on this site.",
    );
  });

  it("renders the reset form with its exact action and id", () => {
    const html = render();

    expectIncludesAll(html, [
      'action="/admin/settings/reset-database"',
      'id="settings-reset-database"',
    ]);
  });
});
