/**
 * The admin-page spec: what the flash bag renders, which nav link it lights
 * up, where the body lands, and the form, list, and staff facets — the one
 * surface every admin page opens through.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import {
  type AdminPageListPart,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import type { AdminLevel } from "#types";

const BODY = <p>Opener body</p>;

const renderOwnerSpec = <TItem = unknown, TContext = undefined>(
  spec: Parameters<typeof renderAdminPageSpec<TItem, TContext>>[0],
): string => withOwnerRole(() => renderAdminPageSpec(spec));

describe("the spec's flash bag", () => {
  beforeAll(setupAdminPageTest);

  it("shows the error it was given", () => {
    const html = renderOwnerSpec({
      body: BODY,
      flash: { error: "Name is taken" },
      route: "settings",
      title: "Holiday",
    });

    assertStringIncludes(html, "Name is taken");
  });

  it("shows the success notice only when there is one", () => {
    const withNotice = renderOwnerSpec({
      body: BODY,
      flash: { success: "Holiday saved" },
      route: "settings",
      title: "Holidays",
    });
    const without = renderOwnerSpec({
      body: BODY,
      route: "settings",
      title: "Holidays",
    });

    assertStringIncludes(withNotice, "Holiday saved");
    assert(!without.includes("flash"));
  });

  it("shows either notice, or neither", () => {
    const spec = (flash: { error?: string; success?: string }): string =>
      renderOwnerSpec({
        body: BODY,
        flash,
        route: "settings",
        title: "Update",
      });

    assertStringIncludes(spec({ error: "It broke" }), "It broke");
    assertStringIncludes(spec({ success: "It worked" }), "It worked");
    assert(!spec({}).includes("flash"));
  });
});

describe("the spec's shell", () => {
  beforeAll(setupAdminPageTest);

  it("lights the nav link it names and places the body inside", () => {
    const html = renderOwnerSpec({
      body: BODY,
      route: "users",
      title: "Holidays",
    });

    expectIncludesAll(html, [
      '<a class="active" href="/admin/users">',
      "<p>Opener body</p>",
    ]);
  });

  it("renders the action row it is handed", () => {
    const html = renderOwnerSpec({
      actions: <a href="/admin/holidays/new">Add</a>,
      body: BODY,
      route: "settings",
      title: "Holidays",
    });

    assertStringIncludes(
      html,
      '<p class="actions"><a href="/admin/holidays/new">Add</a></p>',
    );
  });

  it("previews the theme it is given", () => {
    const html = renderOwnerSpec({
      body: BODY,
      route: "settings",
      theme: "dark",
      title: "Advanced",
    });

    assertStringIncludes(html, 'data-theme="dark"');
  });

  it("forwards custom shell and body classes", () => {
    const html = renderOwnerSpec({
      body: BODY,
      bodyClass: "custom-body",
      contentClassName: "custom-shell",
      route: "settings",
      title: "Advanced",
    });

    expectIncludesAll(html, [
      '<body class="custom-body"',
      'class="page-regions custom-shell"',
    ]);
    assert(!html.includes('class="page-regions admin-page"'));
  });
});

describe("the spec's form facet", () => {
  beforeAll(setupAdminPageTest);

  const formSpec = (flash?: {
    error?: string;
    info?: string;
    success?: string;
  }): string =>
    renderOwnerSpec({
      form: {
        action: "/admin/recalculate",
        fields: BODY,
        ...(flash !== undefined ? { flash } : {}),
      },
      route: "settings",
      title: "Recalculate",
    });

  it("posts the whole body to the action it was given", () => {
    const html = formSpec();

    expectIncludesAll(html, [
      '<form action="/admin/recalculate"',
      "<h1>Recalculate</h1>",
      "<legend>Recalculate</legend>",
      "<p>Opener body</p>",
    ]);
    expect(html.indexOf("<h1>Recalculate</h1>")).toBeLessThan(
      html.indexOf("<p>Opener body</p>"),
    );
  });

  it("shows the reason for refusal before the fields", () => {
    const html = formSpec({ error: "Nothing to do" });

    assertStringIncludes(html, "Nothing to do");
    expect(html.indexOf("Nothing to do")).toBeLessThan(
      html.indexOf("<p>Opener body</p>"),
    );
  });

  it("heads the form with its title, then any notice", () => {
    const html = formSpec({ success: "Saved" });

    assertStringIncludes(html, "<h1>Recalculate</h1>");
    expect(html.indexOf("<h1>Recalculate</h1>")).toBeLessThan(
      html.indexOf("Saved"),
    );
  });

  it("shows an info-only notice between the heading and the fields", () => {
    const html = formSpec({ info: "Copied the key" });

    assertStringIncludes(html, "Copied the key");
    expect(html.indexOf("<h1>Recalculate</h1>")).toBeLessThan(
      html.indexOf("Copied the key"),
    );
    expect(html.indexOf("Copied the key")).toBeLessThan(
      html.indexOf("<p>Opener body</p>"),
    );
  });
});

describe("the spec's list facet", () => {
  beforeAll(setupAdminPageTest);

  const listSpec = (
    items: string[],
    reorder?: AdminPageListPart<string>["reorder"],
  ): string =>
    renderOwnerSpec({
      guide: "packages",
      list: {
        columns: [{ cell: (name) => <p>{name}</p>, header: () => "Name" }],
        empty: <p>Nothing yet</p>,
        intro: <h2>Groups</h2>,
        items,
        ...(reorder !== undefined ? { reorder } : {}),
      },
      route: "groups",
      title: "Groups",
    });

  it("renders the table when items exist and the empty note when not", () => {
    const full = listSpec(["one", "two"]);

    expectIncludesAll(full, [
      "<h2>Groups</h2>",
      "<p>one</p>",
      'href="/admin/guide#packages"',
    ]);
    assert(!full.includes("Nothing yet"));
    expect(full.indexOf("<p>two</p>")).toBeLessThan(
      full.indexOf('href="/admin/guide#packages"'),
    );

    const empty = listSpec([]);

    expectIncludesAll(empty, ["Nothing yet", 'href="/admin/guide#packages"']);
  });

  it("renders the table for a single item, not the empty note", () => {
    const solo = listSpec(["only"]);

    assertStringIncludes(solo, "<p>only</p>");
    assert(!solo.includes("Nothing yet"));
  });

  it("adds the move column to a reorderable list", () => {
    using _writable = withEnv({ READ_ONLY_FROM: undefined });
    const html = listSpec(["one", "two"], {
      anchor: (name) => name,
      path: (name) => `/admin/groups/${name}`,
    });

    expectIncludesAll(html, [
      '<th class="col-reorder">',
      "/admin/groups/one/move-after",
      "/admin/groups/two/move-before",
    ]);
    assert(!html.includes("/admin/groups/one/move-before"));
    assert(!html.includes("/admin/groups/two/move-after"));
    expectIncludesAll(html, ["▲", "▼"]);
  });

  it("omits the move column when the site is read-only", () => {
    using _readOnly = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = listSpec(["one", "two"], {
      anchor: (name) => name,
      path: (name) => `/admin/groups/${name}`,
    });

    assert(!html.includes('class="col-reorder"'));
    assert(!html.includes("/admin/groups/one/move-before"));
    assert(!html.includes("/admin/groups/one/move-after"));
    assert(!html.includes("/admin/groups/two/move-before"));
    assert(!html.includes("/admin/groups/two/move-after"));
    assert(!html.includes("▲"));
    assert(!html.includes("▼"));
    assertStringIncludes(html, "<p>one</p>");
  });
});

describe("the spec's guide link", () => {
  beforeAll(setupAdminPageTest);

  const guidePage = (adminLevel: AdminLevel, staff?: boolean): string =>
    ensureAdminSurface(adminLevel, () =>
      renderAdminPageSpec({
        body: BODY,
        guide: "data-privacy",
        route: "calendar",
        title: "Calendar",
        ...(staff === true ? { staff: {} } : {}),
      }),
    );

  const FOOTER = `<p class="guide-footer"><a class="guide-link" href="/admin/guide#data-privacy">`;

  it("links the section under the body, labelled with the section heading", () => {
    const html = guidePage("owner");
    const label = t("guide.footer_link", {
      section: t("guide.sections.data_and_privacy"),
    });

    expect(label).toBe("Data & privacy guide");
    expectIncludesAll(html, [FOOTER, "<span>Data &amp; privacy guide</span>"]);
    expect(html.indexOf("<p>Opener body</p>")).toBeLessThan(
      html.indexOf(FOOTER),
    );
  });

  it("shows the link to every role the guide route lets in", () => {
    assertStringIncludes(guidePage("manager"), FOOTER);
  });

  it("hides the link from a role that the guide route refuses", () => {
    const html = guidePage("editor");

    assertStringIncludes(html, "<p>Opener body</p>");
    assert(!html.includes("guide-footer"));
  });

  it("puts the link under the body of a staff page too", () => {
    const html = guidePage("owner", true);

    expect(html.indexOf("<p>Opener body</p>")).toBeLessThan(
      html.indexOf(FOOTER),
    );
    assert(!guidePage("agent", true).includes("guide-footer"));
  });

  it("renders no link when the page names no section", () => {
    const html = renderOwnerSpec({
      body: BODY,
      route: "calendar",
      title: "Calendar",
    });

    assert(!html.includes("guide-footer"));
  });
});

describe("pages built on the spec", () => {
  beforeAll(setupAdminPageTest);

  /** The data-bound shape: the page binds its body to the loaded data and
   *  carries the notices its route passes back (backup, builder, update). */
  const dataPage = (
    adminLevel: AdminLevel,
    rows: string[],
    error?: string,
    success?: string,
  ): string =>
    ensureAdminSurface(adminLevel, () =>
      renderAdminPageSpec({
        body: <p>{rows.join(", ")}</p>,
        flash: { error, success },
        route: "backup",
        title: t("backup.page_title"),
      }),
    );

  it("titles itself from the message catalog and renders its data", () => {
    const html = dataPage("owner", ["first", "second"]);

    expectIncludesAll(html, [
      `<title>${t("backup.page_title")}</title>`,
      "<p>first, second</p>",
      '<a class="active" href="/admin/settings">',
      '<a class="active" href="/admin/backup">',
    ]);
  });

  it("carries the notices its route passes back", () => {
    assertStringIncludes(dataPage("owner", [], "It broke"), "It broke");
    assertStringIncludes(
      dataPage("owner", [], undefined, "It worked"),
      "It worked",
    );
  });

  /** The opts-bag shape: the page takes its notices in one object
   *  (users, site). */
  const optsPage = (
    adminLevel: AdminLevel,
    opts: { error?: string; success?: string },
  ): string =>
    ensureAdminSurface(adminLevel, () =>
      renderAdminPageSpec({
        body: BODY,
        flash: { error: opts.error, success: opts.success },
        route: "users",
        title: "Users",
      }),
    );

  it("reads the error and the success out of the bag", () => {
    assertStringIncludes(optsPage("owner", { error: "It broke" }), "It broke");
    assertStringIncludes(
      optsPage("owner", { success: "It worked" }),
      "It worked",
    );
    assertStringIncludes(
      optsPage("owner", {}),
      '<a class="active" href="/admin/users">',
    );
  });

  /** The collection shape: the body receives both the items and the viewer
   *  (groups, logistics). */
  const collectionPage = (
    items: string[],
    adminLevel: AdminLevel,
    successMessage?: string,
  ): string =>
    ensureAdminSurface(adminLevel, () =>
      renderAdminPageSpec({
        body: (
          <p>
            {items.length} for {adminLevel}
          </p>
        ),
        flash: { success: successMessage },
        route: "groups",
        title: t("terms.groups"),
      }),
    );

  it("hands the body both the items and the viewer", () => {
    const html = collectionPage(["one", "two"], "owner");

    expectIncludesAll(html, [
      "<p>2 for owner</p>",
      `<title>${t("terms.groups")}</title>`,
      '<a class="active" href="/admin/groups">',
    ]);
  });

  it("shows the notice a write left behind", () => {
    assertStringIncludes(
      collectionPage([], "owner", "Group deleted"),
      "Group deleted",
    );
  });

  /** The single-form shape: the page binds its body to the viewer and its
   *  notices come back from the route (settings, catalog import). */
  const formPage = (
    adminLevel: AdminLevel,
    error?: string,
    success?: string,
  ): string =>
    ensureAdminSurface(adminLevel, () =>
      renderAdminPageSpec({
        body: <p>{adminLevel}</p>,
        flash: { error, success },
        route: "settings",
        title: t("settings.title"),
      }),
    );

  it("hands the body the viewer and titles itself from the catalog", () => {
    const html = formPage("owner");

    expectIncludesAll(html, [
      "<p>owner</p>",
      `<title>${t("settings.title")}</title>`,
    ]);
  });

  it("shows the notices its route passes back", () => {
    assertStringIncludes(formPage("owner", "It broke"), "It broke");
    assertStringIncludes(
      formPage("owner", undefined, "It worked"),
      "It worked",
    );
  });
});
