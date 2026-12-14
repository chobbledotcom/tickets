// Behaviour pins for the site-pages resource: what each surface answers
// today, one test per fact. The page posts to /admin/site/pages (SITE_FORM);
// the JSON API posts to /api/admin/site-pages (SITE_API). The fixed pages
// (home, contact and terms) post to the home/contact page editors and the
// terms setting, and to the API by name.
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { settings } from "#db/settings.ts";
import { getSitePageBySlugIndex } from "#db/site-pages.ts";
import { t } from "#i18n";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { describeWithSitePages } from "#test-utils/feature-suites.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { settingsAsStored } from "#test-utils/settings.ts";
import {
  apiGetAs,
  apiPostAs,
  apiPutAs,
  expectNonStringNameRefused,
  ownerApiDelete,
  ownerApiPost,
  ownerApiPut,
  ownerPagePost,
  pagePostAs,
} from "./helpers.ts";

describeWithSitePages("Site page parity pins", { db: true }, () => {
  const pageBySlug = async (slug: string) => {
    const row = await getSitePageBySlugIndex(await hmacHash(slug));
    if (!row) throw new Error(`no page was stored for slug ${slug}`);
    return row;
  };

  it("page create stores the posted fields", async () => {
    const response = await ownerPagePost("/admin/site/pages", {
      content: "Pack light.",
      hidden: "1",
      metaDescription: "Before you come",
      metaTitle: "Plan",
      name: "Plan your weekend",
      slug: "plan-your-weekend",
    });
    const row = await pageBySlug("plan-your-weekend");
    expectRedirectWithFlash(
      `/admin/site/pages/${row.id}/edit`,
      "Page created",
    )(response);
    expect(row).toMatchObject({
      content: "Pack light.",
      hidden: true,
      metaDescription: "Before you come",
      metaTitle: "Plan",
      name: "Plan your weekend",
      slug: "plan-your-weekend",
    });
  });

  it("api create stores the posted fields the same way", async () => {
    await assertJson(
      ownerApiPost("/api/admin/site-pages", {
        content: "Pack light.",
        hidden: true,
        meta_description: "Before you come",
        meta_title: "Plan",
        name: "Plan api weekend",
        slug: "plan-api-weekend",
      }),
      201,
      (body) => {
        expect(body.page.name).toBe("Plan api weekend");
        expect(body.page.slug).toBe("plan-api-weekend");
        expect(body.page.hidden).toBe(true);
        expect(body.page.content).toBe("Pack light.");
        expect(body.page.meta_title).toBe("Plan");
        expect(body.page.meta_description).toBe("Before you come");
      },
    );
    const row = await pageBySlug("plan-api-weekend");
    expect(row.metaTitle).toBe("Plan");
    expect(row.metaDescription).toBe("Before you come");
  });

  it("page update unticks the Hidden box the way the form posts it", async () => {
    const page = await createTestSitePage("visit", {
      hidden: true,
      name: "Visit",
    });
    // An unticked checkbox never reaches the form: the field is absent.
    const response = await ownerPagePost(`/admin/site/pages/${page.id}/edit`, {
      content: "Still here",
      metaDescription: "",
      metaTitle: "",
      name: "Visit",
      slug: "visit",
    });
    expectRedirectWithFlash(
      `/admin/site/pages/${page.id}/edit`,
      "Page updated",
    )(response);
    const row = await pageBySlug("visit");
    expect(row.hidden).toBe(false);
    expect(row.content).toBe("Still here");
  });

  it("api update keeps a silent Hidden flag and stores a supplied one", async () => {
    const page = await createTestSitePage("api-visit", {
      hidden: true,
      name: "Api visit",
    });
    // No hidden in the body: the stored flag stays.
    await assertJson(
      ownerApiPut(`/api/admin/site-pages/${page.id}`, {
        content: "Rewritten",
      }),
      200,
      (body) => {
        expect(body.page.hidden).toBe(true);
        expect(body.page.content).toBe("Rewritten");
      },
    );
    // A supplied false unticks it.
    await assertJson(
      ownerApiPut(`/api/admin/site-pages/${page.id}`, {
        hidden: false,
      }),
      200,
      (body) => {
        expect(body.page.hidden).toBe(false);
      },
    );
  });

  /** Pin one create body's refusal on both surfaces: the JSON API answers the
   *  message as a 400, the page form answers it as a flash redirect. */
  const expectCreateRefusedOnBothSurfaces = async (
    body: Record<string, string>,
    message: string,
  ): Promise<void> => {
    const api = await ownerApiPost("/api/admin/site-pages", body);
    expect(api.status).toBe(400);
    expect((await api.json()).error).toBe(message);
    expectRedirectWithFlash(
      "/admin/site/pages/new",
      message,
      false,
    )(await ownerPagePost("/admin/site/pages", body));
  };

  const expectSlugRefusedOnBothSurfaces = (
    slug: string,
    message: string,
  ): Promise<void> =>
    expectCreateRefusedOnBothSurfaces({ name: "Refused page", slug }, message);

  it("both surfaces refuse a reserved slug with the same message", async () => {
    await expectSlugRefusedOnBothSurfaces(
      "home",
      t("site.pages.error.reserved"),
    );
  });

  it("both surfaces refuse a taken slug with the same message", async () => {
    const listing = await createTestListing({ name: "Kayak" });
    await expectSlugRefusedOnBothSurfaces(
      listing.slug,
      t("site.pages.error.slug_taken"),
    );
  });

  it("both surfaces refuse a slug past the input cap with the same message", async () => {
    await expectSlugRefusedOnBothSurfaces(
      "a".repeat(MAX_INPUT_LENGTH + 1),
      t("fields.validation.max_length", {
        label: t("common.slug"),
        max: MAX_INPUT_LENGTH,
      }),
    );
  });

  it("both surfaces refuse a page name past the input cap with the same message", async () => {
    const message = t("fields.validation.max_length", {
      label: t("site.pages.field.name"),
      max: MAX_INPUT_LENGTH,
    });
    await expectCreateRefusedOnBothSurfaces(
      { name: "n".repeat(MAX_INPUT_LENGTH + 1), slug: "long-name" },
      message,
    );
    expect(await getSitePageBySlugIndex(await hmacHash("long-name"))).toBe(
      null,
    );
  });

  it("api update refuses a non-string name with the field message", async () => {
    await expectNonStringNameRefused("site-pages", "page", {
      name: "Pinned guard page",
      slug: "pinned-guard-page",
    });
  });

  it("an editor writes pages on both surfaces", async () => {
    const { cookie } = await createTestEditorSession();

    // The page form admits an editor (SITE_FORM), and so does the API.
    const page = await pagePostAs(
      "/admin/site/pages",
      { name: "Editor page", slug: "editor-page" },
      cookie,
    );
    expect(page.status).toBe(302);
    const api = await apiPostAs(
      "/api/admin/site-pages",
      { name: "Editor api page", slug: "editor-api-page" },
      cookie,
    );
    expect(api.status).toBe(201);
  });

  it("a manager is refused on both surfaces", async () => {
    const managerCookie = await createTestManagerSession();
    const api = await apiPostAs(
      "/api/admin/site-pages",
      { name: "Manager page", slug: "manager-page" },
      managerCookie,
    );
    expect(api.status).toBe(403);
    const page = await pagePostAs(
      "/admin/site/pages",
      { name: "Manager page", slug: "manager-page" },
      managerCookie,
    );
    expect(page.status).toBe(403);
  });

  // ─── Fixed pages (home, contact, terms) ─────────────────────

  /** The three fixed pages the site serves from settings. */
  type FixedPage = "contact" | "home" | "terms";

  /** The setting each fixed page's content lands in. */
  const fixedPageText: Record<FixedPage, () => string> = {
    contact: () => settings.contactPageText,
    home: () => settings.homepageText,
    terms: () => settings.terms,
  };

  /** Pin one fixed page's content on both surfaces: the page editor (or the
   *  terms setting) and the API by name both write the same setting, and the
   *  stored value reads back the same. */
  const expectPageTextStoredAlike = async (
    page: FixedPage,
    formPath: string,
    formField: string,
    redirectPath: string,
    flash: string,
  ): Promise<void> => {
    const content = `${page} body text`;
    expectRedirectWithFlash(
      redirectPath,
      flash,
    )(await ownerPagePost(formPath, { [formField]: content }));
    await settingsAsStored();
    expect(fixedPageText[page]()).toBe(content);

    await assertJson(
      ownerApiPut(`/api/admin/site-pages/${page}`, { content }),
      200,
    );
    await settingsAsStored();
    expect(fixedPageText[page]()).toBe(content);
  };

  /** Register the parity test for one fixed page. The form redirects to its
   *  own path unless `redirect` names another. */
  const fixedPageTest = (
    page: FixedPage,
    title: string,
    formField: string,
    flash: string,
    formPath: string,
    redirect: string = formPath,
  ): void => {
    it(title, async () => {
      await expectPageTextStoredAlike(
        page,
        formPath,
        formField,
        redirect,
        flash,
      );
    });
  };

  fixedPageTest(
    "home",
    "the home form and the api store the same homepage text",
    "homepageText",
    "Homepage updated",
    "/admin/site",
  );
  fixedPageTest(
    "contact",
    "the contact form and the api store the same contact text",
    "contactPageText",
    "Contact page updated",
    "/admin/site/contact",
  );
  fixedPageTest(
    "terms",
    "the terms setting and the api store the same terms",
    "termsAndConditions",
    "Terms and conditions updated",
    "/admin/settings/terms",
    "/admin/settings/terms?form=settings-terms#settings-terms",
  );

  it("both surfaces refuse fixed-page content past the textarea cap", async () => {
    const long = "x".repeat(MAX_TEXTAREA_LENGTH + 1);

    // The home form refuses over-length homepage text as a flash redirect.
    expectRedirectWithFlash(
      "/admin/site",
      expect.stringContaining("Homepage text"),
      false,
    )(await ownerPagePost("/admin/site", { homepageText: long }));

    // The API refuses the same content over the same cap with a 400.
    await assertJson(
      ownerApiPut("/api/admin/site-pages/home", { content: long }),
      400,
      (body) => {
        expect(body.error).toBe(
          t("fields.validation.max_length", {
            label: t("fields.content"),
            max: MAX_TEXTAREA_LENGTH,
          }),
        );
      },
    );
    await settingsAsStored();
    expect(settings.homepageText).toBe("");
  });

  it("the api refuses to create, delete, or hide a fixed page", async () => {
    const created = await ownerApiPost("/api/admin/site-pages/home", {
      content: "A new home",
    });
    expect(created.status).toBe(400);
    expect((await created.json()).error).toBe("fixed pages cannot be created");

    const deleted = await ownerApiDelete("/api/admin/site-pages/home", {
      confirm_identifier: "home",
    });
    expect(deleted.status).toBe(400);
    expect((await deleted.json()).error).toBe("fixed pages cannot be deleted");

    const hidden = await ownerApiPut("/api/admin/site-pages/home", {
      content: "New",
      hidden: true,
    });
    expect(hidden.status).toBe(400);
    expect((await hidden.json()).error).toBe(
      "hidden cannot change on a fixed page",
    );

    await settingsAsStored();
    expect(settings.homepageText).toBe("");
  });

  it("an editor reads and updates a fixed page through the api", async () => {
    const { cookie } = await createTestEditorSession();
    const read = await apiGetAs("/api/admin/site-pages/home", cookie);
    expect(read.status).toBe(200);

    const updated = await apiPutAs(
      "/api/admin/site-pages/home",
      { content: "Editor home" },
      cookie,
    );
    expect(updated.status).toBe(200);
    await settingsAsStored();
    expect(settings.homepageText).toBe("Editor home");
  });

  it("a manager is refused on the fixed-page routes", async () => {
    const managerCookie = await createTestManagerSession();
    const read = await apiGetAs("/api/admin/site-pages/home", managerCookie);
    expect(read.status).toBe(403);
    const updated = await apiPutAs(
      "/api/admin/site-pages/home",
      { content: "No" },
      managerCookie,
    );
    expect(updated.status).toBe(403);
    await settingsAsStored();
    expect(settings.homepageText).toBe("");
  });
});
