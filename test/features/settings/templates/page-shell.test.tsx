import { beforeAll, describe, it } from "@std/testing/bdd";
import { settingsPage } from "#features/settings/page-shell.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

/** The page of the owner, named by its title and its route. */
const pageOf = (title: string, route: "settings" | "settingsPayment"): string =>
  settingsPage(title, route)(OWNER_SESSION, "light")(<p>Page body line</p>);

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

  it("passes the resolved admin surface to a function body", () => {
    const html = settingsPage("Site settings", "settings")(
      OWNER_SESSION,
      "light",
    )((surface) => <p>{`${surface.adminLevel}:${surface.mode}`}</p>);
    expectIncludesAll(html, ["<p>owner:normal</p>"]);
  });
});
