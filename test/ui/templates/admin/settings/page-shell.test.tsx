import { beforeAll, describe, it as test } from "@std/testing/bdd";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

/** The page of the owner, named by its title and its route. */
const pageOf = (title: string, route: "debug" | "settings"): string =>
  settingsPage(title, route)(OWNER_SESSION, "light")(<p>Page body line</p>);

describe("settingsPage", () => {
  beforeAll(setupAdminPageTest);

  test("renders the title, the body, and the settings guide footer", () => {
    expectIncludesAll(pageOf("Site settings", "settings"), [
      "<title>Site settings</title>",
      "Page body line",
      'href="/admin/guide#settings"',
      "Settings overview guide",
    ]);
  });

  test("marks the settings nav link active on the settings route", () => {
    expectIncludesAll(pageOf("Site settings", "settings"), [
      '<a class="active" href="/admin/settings">',
    ]);
  });

  test("marks the page's own nav link active when it names one", () => {
    expectIncludesAll(pageOf("Debug", "debug"), [
      '<a class="active" href="/admin/debug">',
    ]);
  });
});
