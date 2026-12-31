import { assert } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { AdvancedSettingsPageState } from "#features/settings/advanced-state.ts";
import { adminSettingsPage } from "#features/settings/pages.tsx";
import { signCsrfToken } from "#shared/csrf.ts";
import { defaultSettingsState } from "#test/features/settings/templates/state.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";
import { advancedDefaultState } from "./state.ts";

describe("admin settings page rendering contracts", () => {
  beforeAll(async () => {
    setupTestEncryptionKey();
    await signCsrfToken();
  });

  const render = (updates: Partial<AdvancedSettingsPageState> = {}): string =>
    withOwnerRole(() =>
      adminSettingsPage("advanced", {
        advanced: { ...advancedDefaultState, ...updates },
        settings: defaultSettingsState(),
      }),
    );

  it("marks the settings and advanced routes as active", () => {
    expectIncludesAll(render(), [
      '<a class="active" href="/admin/settings">',
      '<a class="active" href="/admin/settings/advanced">',
    ]);
  });

  it("omits the removed scheduled maintenance panel", () => {
    assert(!render().includes("Scheduled maintenance"));
  });

  it("renders the reset form with its exact action and id", () => {
    expectIncludesAll(render(), [
      'action="/admin/settings/reset-database"',
      'id="settings-reset-database"',
    ]);
  });
});
