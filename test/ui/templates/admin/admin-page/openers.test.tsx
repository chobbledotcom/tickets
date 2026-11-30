/**
 * The curried admin-page openers: what each one puts in the flash slot, which
 * nav link it lights up, and where the body it is handed ends up.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  errorAdminPage,
  flashFormPage,
  flashOptsPage,
  successListPage,
} from "#templates/admin/admin-page.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("the single-form page", () => {
  beforeAll(setupAdminPageTest);

  const page = flashFormPage(
    "admin.seeds.title",
    "/admin/settings",
    (session) => <p>{session.adminLevel}</p>,
  );

  test("hands the body the viewer and titles itself from the catalog", () => {
    const html = page(OWNER_SESSION);

    expectIncludesAll(html, [
      "<p>owner</p>",
      `<title>${t("admin.seeds.title")}</title>`,
    ]);
    assert(!html.includes("guide-footer"));
  });

  test("links the guide section it names under the form", () => {
    const html = flashFormPage(
      "admin.seeds.title",
      "/admin/settings",
      () => <p>Form</p>,
      "import-export",
    )(OWNER_SESSION);

    assertStringIncludes(html, 'href="/admin/guide#import-export"');
  });

  test("shows the notices its route passes back", () => {
    assertStringIncludes(page(OWNER_SESSION, "It broke"), "It broke");
    assertStringIncludes(
      page(OWNER_SESSION, undefined, "It worked"),
      "It worked",
    );
  });
});

describe("the other opener families", () => {
  beforeAll(setupAdminPageTest);

  const seedsListPage = successListPage(
    "admin.seeds.title",
    "/admin/settings",
    "packages",
    () => ({ columns: [], empty: <p>Body</p>, items: [] }),
  );

  test("the opts-bag page shows the bag's notices in their channels", () => {
    const html = flashOptsPage(
      "admin.seeds.title",
      "/admin/settings",
      "user-classes",
    )(OWNER_SESSION, { error: "Name is taken", success: "Saved" }, <p>Body</p>);

    expectIncludesAll(html, [
      '<div class="success" role="alert">Saved</div>',
      'class="error"',
      "Name is taken",
      'href="/admin/guide#user-classes"',
    ]);
  });

  test("the error page shows its rejection over the body", () => {
    const html = errorAdminPage("admin.seeds.title", "/admin/settings")(
      OWNER_SESSION,
      "Date clashes",
    )(<p>Body</p>);

    expectIncludesAll(html, ['class="error"', "Date clashes", "<p>Body</p>"]);
    assert(!html.includes("guide-footer"));
  });

  test("the error page links the guide section it names", () => {
    const html = errorAdminPage(
      "admin.seeds.title",
      "/admin/settings",
      "questions",
    )(
      OWNER_SESSION,
      undefined,
    )(<p>Body</p>);

    assertStringIncludes(html, 'href="/admin/guide#questions"');
  });

  test("the list page shows only a write's success notice", () => {
    const html = seedsListPage([], OWNER_SESSION, "Invited");

    expectIncludesAll(html, [
      '<div class="success" role="alert">Invited</div>',
      'href="/admin/guide#packages"',
    ]);
    assert(!html.includes('class="error"'));
  });

  test("a family with no notices renders none", () => {
    const html = seedsListPage([], OWNER_SESSION);

    assert(!html.includes('role="alert"'));
  });
});
