import { beforeAll, describe, it } from "@std/testing/bdd";
import { settingsPage } from "#features/settings/page-shell.tsx";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

/** The page of the owner, named by its title and its route. */
const pageOf = (title: string, route: "settings" | "settingsPayment"): string =>
  withOwnerRole(() =>
    settingsPage(title, route)("light")(<p>Page body line</p>),
  );

describe("settingsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the title, the body, and the settings guide footer", () => {
    expectIncludesAll(pageOf("Site settings", "settings"), [
      "<title>Site settings</title>",
      "Page body line",
      'href="/admin/guide#settings"',
      "Settings overview guide",
    ]);
  });

  it("marks the settings nav link active on the settings route", () => {
    expectIncludesAll(pageOf("Site settings", "settings"), [
      '<a class="active" href="/admin/settings">',
    ]);
  });

  it("marks the page's own nav link active when it names one", () => {
    expectIncludesAll(pageOf("Payment", "settingsPayment"), [
      '<a class="active" href="/admin/settings/payment">',
    ]);
  });

  it("runs a deferred body inside the active admin surface scope", () => {
    const html = withOwnerRole(() =>
      settingsPage("Site settings", "settings")("light")(() => {
        const surface = currentAdminSurface();
        return <p>{`${surface.adminLevel}:${surface.mode}`}</p>;
      }),
    );
    expectIncludesAll(html, ["<p>owner:normal</p>"]);
  });
});
