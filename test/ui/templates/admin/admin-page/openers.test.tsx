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

  test("the opts-bag page shows the bag's notices in their channels", () => {
    const html = flashOptsPage("admin.seeds.title", "/admin/settings")(
      OWNER_SESSION,
      { error: "Name is taken", success: "Saved" },
      <p>Body</p>,
    );

    expectIncludesAll(html, [
      '<div class="success" role="alert">Saved</div>',
      'class="error"',
      "Name is taken",
    ]);
  });

  test("the error page shows its rejection over the body", () => {
    const html = errorAdminPage("admin.seeds.title", "/admin/settings")(
      OWNER_SESSION,
      "Date clashes",
    )(<p>Body</p>);

    expectIncludesAll(html, ['class="error"', "Date clashes", "<p>Body</p>"]);
  });

  test("a family with no notices renders none", () => {
    const html = flashOptsPage("admin.seeds.title", "/admin/settings")(
      OWNER_SESSION,
      {},
      <p>Body</p>,
    );

    assert(!html.includes('role="alert"'));
  });
});
