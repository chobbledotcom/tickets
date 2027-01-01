/**
 * The admin page shell: the layout and nav every admin page opens with, the
 * optional flash, action row and image picker it can carry, and the
 * staff/agent variant.
 */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { Flash } from "#shared/forms/flash.tsx";
import {
  AdminPage,
  dataPageRenderer,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withStorageDisabled, withStorageEnabled } from "#test-utils/mocks.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { withSetting } from "#test-utils/settings.ts";
import type { AdminLevel } from "#types";

const page = (props: Partial<Parameters<typeof AdminPage>[0]> = {}): string =>
  withOwnerRole(() =>
    String(
      AdminPage({
        active: "/admin/settings",
        children: <p>Body</p>,
        title: "Page title",
        ...props,
      }),
    ),
  );

const pickerTemplates = (html: string): string[] =>
  [...html.matchAll(/<template id="md-image-picker">/g)].map(
    (match) => match[0],
  );

describe("the admin page shell", () => {
  beforeAll(setupAdminPageTest);

  it("titles the page and puts the body inside it", () => {
    const html = page();

    expectIncludesAll(html, ["<title>Page title</title>", "<p>Body</p>"]);
  });

  it("names the content admin-page unless the caller names it", () => {
    assertStringIncludes(page(), 'class="page-regions admin-page"');
    assertStringIncludes(
      page({ contentClassName: "wide-page" }),
      'class="page-regions wide-page"',
    );
  });

  it("leaves the body class alone unless a class is given", () => {
    assertStringIncludes(page(), '<body data-page-family="admin">');
    assertStringIncludes(
      page({ bodyClass: "ticket-body" }),
      '<body class="ticket-body" data-page-family="admin">',
    );
  });

  it("shows the flash between the nav and the body", () => {
    const html = page({ flash: <Flash success="Saved" /> });

    assertStringIncludes(html, "Saved");
    expect(html.indexOf("Saved")).toBeLessThan(html.indexOf("<p>Body</p>"));
    expect(html.indexOf("</nav>")).toBeLessThan(html.indexOf("Saved"));
  });

  it("wraps an action row, and renders none when there is none", () => {
    assertStringIncludes(
      page({ actions: <a href="/admin/new">Add</a> }),
      '<p class="actions"><a href="/admin/new">Add</a></p>',
    );
    assert(!page().includes('<p class="actions">'));
  });

  it("carries one image picker only when storage is on", () => {
    expect(pickerTemplates(withStorageEnabled(page))).toEqual([
      '<template id="md-image-picker">',
    ]);
    expect(pickerTemplates(withStorageDisabled(page))).toEqual([]);
  });

  it("carries the shared modal and preview templates", () => {
    expectIncludesAll(page(), [
      '<template id="admin-modal">',
      '<template id="markdown-preview">',
    ]);
  });
});

describe("rendering an admin page to a string", () => {
  beforeAll(setupAdminPageTest);

  it("marks the nav link the page belongs to", () => {
    const html = withOwnerRole(() =>
      renderAdminPageSpec({
        body: <p>Plain body</p>,
        route: "settings",
        title: "Plain page",
      }),
    );

    expectIncludesAll(html, [
      "<title>Plain page</title>",
      '<a class="active" href="/admin/settings">',
      "<p>Plain body</p>",
    ]);
  });

  it("renders the configured theme from settings", async () => {
    const html = await withSetting({ theme: "dark" }, () =>
      withOwnerRole(() =>
        renderAdminPageSpec({
          body: <p>Dark body</p>,
          route: "settings",
          title: "Dark page",
        }),
      ),
    );

    assertStringIncludes(html, 'data-theme="dark"');
  });
});

describe("the page staff and agents share", () => {
  beforeAll(setupAdminPageTest);

  const staffPage = (adminLevel: AdminLevel): string =>
    ensureAdminSurface(adminLevel, () =>
      renderAdminPageSpec({
        body: <p>Run sheet</p>,
        route: "deliveries",
        staff: { heading: <h1>For staff</h1> },
        title: "Deliveries",
      }),
    );

  it("gives staff the heading the caller passed", () => {
    const html = staffPage("owner");

    assertStringIncludes(html, "<h1>For staff</h1>");
    assert(!html.includes('<header class="agent-header">'));
    assertStringIncludes(html, "<p>Run sheet</p>");
  });

  it("gives an agent the bare agent header instead", () => {
    const html = staffPage("agent");

    assert(!html.includes("<h1>For staff</h1>"));
    expectIncludesAll(html, [
      '<header class="agent-header"><h1>Deliveries</h1></header>',
      "<p>Run sheet</p>",
    ]);
  });
  it("shows an unconsumed request flash once below the nav", async () => {
    const html = await withRequestContext(() => page(), {
      flash: { success: "Saved once" },
    });

    expect((html.match(/Saved once/g) ?? []).length).toBe(1);
    expect(html.indexOf("Saved once")).toBeGreaterThan(html.indexOf("</nav>"));
    expect(html.indexOf("Saved once")).toBeLessThan(
      html.indexOf("<p>Body</p>"),
    );
  });

  it("does not duplicate a request flash claimed by a targeted CsrfForm", async () => {
    const html = await withRequestContext(
      () =>
        page({
          children: (
            <CsrfForm action="/admin/save" id="target">
              <p>Fields</p>
            </CsrfForm>
          ),
        }),
      { flash: { error: "Fix field" }, formId: "target" },
    );

    expect((html.match(/Fix field/g) ?? []).length).toBe(1);
    expect(html.indexOf("Fix field")).toBeGreaterThan(
      html.indexOf('id="target"'),
    );
  });

  it("prefers explicit spec flash without duplicating request flash", async () => {
    const html = await withRequestContext(
      () =>
        withOwnerRole(() =>
          renderAdminPageSpec({
            body: <p>Body</p>,
            flash: { error: "Explicit error" },
            route: "settings",
            title: "Settings",
          }),
        ),
      { flash: { success: "Request success" } },
    );

    expectIncludesAll(html, ["Explicit error"]);
    assert(!html.includes("Request success"));
    expect((html.match(/Explicit error/g) ?? []).length).toBe(1);
  });

  it("gives staff and agents an unconsumed request flash once after the heading", async () => {
    const html = await withRequestContext(() => staffPage("agent"), {
      flash: { info: "Staff notice" },
    });

    expect((html.match(/Staff notice/g) ?? []).length).toBe(1);
    expect(html.indexOf("Staff notice")).toBeGreaterThan(
      html.indexOf('<header class="agent-header">'),
    );
    expect(html.indexOf("Staff notice")).toBeLessThan(
      html.indexOf("<p>Run sheet</p>"),
    );
  });

  it("does not duplicate a staff request flash claimed by a targeted CsrfForm", async () => {
    const html = await withRequestContext(
      () =>
        ensureAdminSurface("agent", () =>
          renderAdminPageSpec({
            body: (
              <CsrfForm action="/admin/deliveries" id="run-sheet">
                <p>Run sheet</p>
              </CsrfForm>
            ),
            route: "deliveries",
            staff: {},
            title: "Deliveries",
          }),
        ),
      { flash: { success: "Marked done" }, formId: "run-sheet" },
    );

    expect((html.match(/Marked done/g) ?? []).length).toBe(1);
    expect(html.indexOf("Marked done")).toBeGreaterThan(
      html.indexOf('id="run-sheet"'),
    );
  });
});

describe("the guide link of a route's area", () => {
  beforeAll(setupAdminPageTest);

  it("links the guide section of the area when the page asks for it", () => {
    const html = withOwnerRole(() =>
      renderAdminPageSpec({
        body: <p>Body</p>,
        guide: true,
        route: "calendar",
        title: "Calendar",
      }),
    );

    assertStringIncludes(html, 'href="/admin/guide#calendar"');
  });

  it("refuses to derive a guide for an area that has none", () => {
    expect(() =>
      withOwnerRole(() =>
        renderAdminPageSpec({
          body: <p>Body</p>,
          guide: true,
          route: "home",
          title: "Home",
        }),
      ),
    ).toThrow('Admin route "home" is in an area that has no guide section');
  });
});

describe("the guide link a page names", () => {
  beforeAll(setupAdminPageTest);

  const guidePage = (guide?: "import-export"): string =>
    withOwnerRole(() =>
      renderAdminPageSpec({
        body: <p>Body</p>,
        guide,
        route: "settings",
        title: "Settings",
      }),
    );

  it("links the section it names under the body", () => {
    const html = guidePage("import-export");

    assertStringIncludes(html, 'href="/admin/guide#import-export"');
    expect(html.indexOf("<p>Body</p>")).toBeLessThan(
      html.indexOf('href="/admin/guide#import-export"'),
    );
  });

  it("shows no guide footer when it names none", () => {
    assert(!guidePage().includes("guide-footer"));
  });
});

describe("the notices of a page", () => {
  beforeAll(setupAdminPageTest);

  const noticePage = (
    flash?: { error?: string; success?: string },
    route: "backup" | "images" = "backup",
  ): string =>
    withOwnerRole(() =>
      renderAdminPageSpec({
        body: <p>Snapshot</p>,
        ...(flash === undefined ? {} : { flash }),
        guide: true,
        route,
        title: "Database backup",
      }),
    );

  it("shows an error and a success in their own channels", () => {
    const html = noticePage({ error: "Restore failed", success: "Saved" });

    expectIncludesAll(html, [
      '<div class="success" role="alert">Saved</div>',
      'class="error"',
      "Restore failed",
    ]);
  });

  it("puts the notices before the body and the body before the guide link", () => {
    const html = noticePage({ error: "Restore failed" });

    expect(html.indexOf("Restore failed")).toBeLessThan(
      html.indexOf("<p>Snapshot</p>"),
    );
    expect(html.indexOf("<p>Snapshot</p>")).toBeLessThan(
      html.indexOf('href="/admin/guide#backups"'),
    );
  });

  it("an empty bag renders no notice", () => {
    assert(!noticePage({}).includes('role="alert"'));
    assert(!noticePage().includes('role="alert"'));
  });

  it("a route that the nav does not link marks nothing", () => {
    const html = noticePage(undefined, "images");

    assert(!html.includes('class="active"'));
    assertStringIncludes(html, "<p>Snapshot</p>");
  });
});

describe("the page that shows loaded data", () => {
  beforeAll(setupAdminPageTest);

  const dataPage = dataPageRenderer(
    "backup",
    "backup.page_title",
    ({ note }: { note: string }) => <p>{note}</p>,
    true,
  );

  it("titles itself from the catalog and builds the body from the data", () => {
    const html = withOwnerRole(() => dataPage({ note: "Snapshot" }));

    expectIncludesAll(html, [
      "<title>Database backup</title>",
      '<a class="active" href="/admin/settings">',
      '<a class="active" href="/admin/backup">',
      "<p>Snapshot</p>",
      'href="/admin/guide#backups"',
    ]);
    assert(!html.includes('role="alert"'));
  });

  it("renders request flash messages when present", async () => {
    const html = await withRequestContext(
      () => withOwnerRole(() => dataPage({ note: "Snapshot" })),
      { flash: { error: "Restore failed", success: "Backup saved" } },
    );

    expectIncludesAll(html, [
      "Restore failed",
      '<div class="success" role="alert">Backup saved</div>',
    ]);
  });

  it("links no guide when the page asks for none", () => {
    const html = withOwnerRole(() =>
      dataPageRenderer("backup", "backup.page_title", () => <p>Plain</p>)(
        undefined,
      ),
    );

    assert(!html.includes("guide-footer"));
  });
});
