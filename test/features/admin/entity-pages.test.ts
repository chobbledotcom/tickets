import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  type ActionDef,
  defineEntityPage,
  deleteActionTab,
  type EntityPageDef,
  panelPart,
} from "#features/admin/entity-pages.ts";
import { defineEditEntityPage } from "#features/admin/entity-write-tab.ts";
import type { AuthSession } from "#features/auth.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { FormParams } from "#shared/form-data.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupTestEncryptionKey, withEnv } from "#test-utils/env.ts";
import {
  createTestManagerSession,
  withTestSession,
} from "#test-utils/session.ts";

type Fixture = { id: number; name: string; paid: boolean };

const SESSION: AuthSession = {
  adminLevel: "owner",
  token: "t",
  userId: 1,
  wrappedDataKey: null,
};

const ACTIONS: readonly ActionDef<Fixture>[] = [
  {
    destination: "attendeeRefund",
    href: (entity, ctx) =>
      `/admin/holidays/${entity.id}/refund?return_url=${encodeURIComponent(ctx.returnUrl)}`,
    labelKey: "attendee_form.action_refund",
    visible: (entity) => entity.paid,
  },
  {
    danger: true,
    destination: "holidayDelete",
    labelKey: "attendee_form.action_delete",
  },
];

/** A minimal def with no banner, exercising every non-DB section kind. It
 * names a real owner-only record page, because a page takes both its URLs and
 * its auth floor from the route it declares. */
const def: EntityPageDef<Fixture> = {
  destination: "holiday",
  load: (id) =>
    Promise.resolve(id === 404 ? null : { id, name: "Widget", paid: false }),
  navRoute: "attendees",
  tabs: [
    {
      labelKey: "entity.tab.overview",
      sections: [
        {
          kind: "summary",
          rows: (entity) =>
            Promise.resolve([{ labelKey: "common.name", value: entity.name }]),
        },
      ],
      slug: "",
    },
    {
      labelKey: "entity.tab.actions",
      sections: [
        { actions: ACTIONS, kind: "actions", titleKey: "entity.tab.actions" },
        {
          kind: "custom",
          load: (entity, ctx) =>
            Promise.resolve(
              Raw({
                html: `<p data-from="${ctx.query.get("from") ?? ""}">${entity.name} @ ${ctx.returnUrl} from ${ctx.baseUrl}</p>`,
              }),
            ),
        },
      ],
      slug: "actions",
    },
    {
      intent: "write-form",
      labelKey: "entity.tab.edit",
      sections: [],
      slug: "edit",
    },
    {
      labelKey: "entity.tab.ledger",
      sections: [],
      slug: "hidden",
      visible: () => false,
    },
  ],
  titleOf: (entity) => `Widget: ${entity.name}`,
};

const page = defineEntityPage(def);

describe("defineEntityPage", () => {
  beforeAll(() => {
    setupTestEncryptionKey();
  });

  it("path mints the base and tab URLs", () => {
    expect(page.path(7)).toBe("/admin/holidays/7");
    expect(page.path(7, "actions")).toBe("/admin/holidays/7/actions");
  });

  it("renderPage 404s for an unknown id", async () => {
    const response = await page.renderPage(SESSION, 404, "");
    expect(response.status).toBe(404);
  });

  it("renderPage 404s for an unknown tab slug", async () => {
    const response = await page.renderPage(SESSION, 7, "nonsense");
    expect(response.status).toBe(404);
  });

  it("renderPage 404s for a hidden tab named directly", async () => {
    const response = await page.renderPage(SESSION, 7, "hidden");
    expect(response.status).toBe(404);
  });

  it("the default tab renders title, strip, and only its own sections", async () => {
    const response = await page.renderPage(SESSION, 7, "");
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "<h1>Widget: Widget</h1>",
      '<th scope="row">Name</th>',
      'href="/admin/holidays/7/actions"',
    ]);
    // The hidden tab is absent from the strip; the actions tab's content is
    // not rendered on this tab (per-tab loading).
    assert(!html.includes("/admin/holidays/7/hidden"));
    assert(!html.includes("/admin/holidays/7/refund"));
  });

  it("active sections load concurrently without changing their declared order", async () => {
    const first = Promise.withResolvers<ReturnType<typeof Raw>>();
    const second = Promise.withResolvers<ReturnType<typeof Raw>>();
    const firstStarted = Promise.withResolvers<void>();
    const started: string[] = [];
    const concurrentPage = defineEntityPage({
      ...def,
      tabs: [
        {
          labelKey: "entity.tab.overview",
          sections: [
            {
              kind: "custom",
              load: () => {
                started.push("first");
                firstStarted.resolve();
                return first.promise;
              },
            },
            {
              kind: "custom",
              load: () => {
                started.push("second");
                return second.promise;
              },
            },
          ],
          slug: "",
        },
      ],
    });

    const rendering = concurrentPage.renderPage(SESSION, 7, "");
    await firstStarted.promise;
    const startedBeforeAnyResolve = [...started];
    second.resolve(Raw({ html: "<p>section-beta-marker</p>" }));
    first.resolve(Raw({ html: "<p>section-alpha-marker</p>" }));
    const html = await (await rendering).text();

    expect(startedBeforeAnyResolve).toEqual(["first", "second"]);
    expect(html.indexOf("section-alpha-marker")).toBeLessThan(
      html.indexOf("section-beta-marker"),
    );
  });

  it("actions filter on their visible predicate and custom sections get ctx", async () => {
    const html = await (await page.renderPage(SESSION, 7, "actions")).text();
    // paid=false hides the refund action but keeps the danger delete.
    assert(!html.includes("/admin/holidays/7/refund"));
    expectIncludesAll(html, [
      'href="/admin/holidays/7/delete"',
      "entity-danger-zone",
      // The custom section received the tab's canonical URL as returnUrl.
      '<p data-from="">Widget @ /admin/holidays/7/actions from </p>',
    ]);
  });

  it("read-only mode hides write-form tabs and actions", async () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const actions = await page.renderPage(SESSION, 7, "actions");
    assert(!(await actions.text()).includes("/admin/holidays/7/delete"));
    expect((await page.renderPage(SESSION, 7, "edit")).status).toBe(404);
  });

  it("a panel override replaces the tab's content at the given status", async () => {
    const loaded: string[] = [];
    const panelPage = defineEntityPage({
      ...def,
      tabs: [
        {
          labelKey: "entity.tab.actions",
          sections: [
            {
              kind: "custom",
              load: () => {
                loaded.push("section");
                return Promise.resolve(Raw({ html: "<p>section</p>" }));
              },
            },
          ],
          slug: "actions",
        },
      ],
    });
    const response = await panelPage.renderPage(SESSION, 7, "actions", {
      panel: () => {
        loaded.push("panel");
        return Promise.resolve(Raw({ html: "<p>override</p>" }));
      },
      status: 400,
    });
    expect(response.status).toBe(400);
    const html = await response.text();
    assertStringIncludes(html, "<p>override</p>");
    assert(!html.includes("<p>section</p>"));
    expect(loaded).toEqual(["panel"]);
    // The shell (title + strip) still renders around the override.
    assertStringIncludes(html, "<h1>Widget: Widget</h1>");
  });

  it("an invalid response status fails instead of becoming a success", async () => {
    await expect(
      page.renderPage(SESSION, 7, "actions", { status: 0 }),
    ).rejects.toThrow();
  });

  it("tab labels render translated, never as raw locale keys", async () => {
    const html = await (await page.renderPage(SESSION, 7, "")).text();
    expectIncludesAll(html, [">Overview</a>", ">Actions</a>", ">Edit</a>"]);
    assert(!html.includes("entity.tab."));
  });

  it("deleteActionTab renders one write-only danger action", async () => {
    const deletePage = defineEntityPage({
      ...def,
      tabs: [deleteActionTab<Fixture>("common.delete", "holidayDelete")],
    });
    const html = await (await deletePage.renderPage(SESSION, 7, "")).text();
    expectIncludesAll(html, [
      'href="/admin/holidays/7/delete"',
      "Delete",
      "entity-danger-zone",
    ]);
    expect((await deletePage.renderPage(SESSION, 7, "actions")).status).toBe(
      200,
    );

    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    expect((await deletePage.renderPage(SESSION, 7, "")).status).toBe(404);
  });

  it("an edit page preserves the submitted form at status 400", async () => {
    const editPage = defineEditEntityPage({
      deleteDestination: "holidayDelete",
      deleteLabelKey: "common.delete",
      destination: def.destination,
      edit: (entity, ctx, rejected) =>
        Promise.resolve(
          Raw({
            html: `<p>${entity.name}|${ctx.returnUrl}|${rejected?.form.get("name")}|${rejected?.error}</p>`,
          }),
        ),
      editSlug: "",
      load: def.load,
    });
    const response = await editPage.renderEditError(
      7,
      SESSION,
      new FormParams({ name: "Submitted" }),
      "Invalid",
    );
    expect(response.status).toBe(400);
    assertStringIncludes(
      await response.text(),
      "<p>Widget|/admin/holidays/7|Submitted|Invalid</p>",
    );
  });
});

describeWithEnv("an entity page serving a request", { db: true }, () => {
  it("passes the request origin and query to the active section", async () => {
    // renderTab is the route-facing entry: it runs the page's auth floor, then
    // hands the section the origin and query string off the real request.
    const response = await withTestSession(() =>
      page.renderTab(
        new Request(
          "https://tickets.example/admin/holidays/7/actions?from=queue",
        ),
        7,
        "actions",
      ),
    );
    expect(response.status).toBe(200);
    assertStringIncludes(
      await response.text(),
      '<p data-from="queue">Widget @ /admin/holidays/7/actions from https://tickets.example</p>',
    );
  });

  it("refuses a role the page does not admit", async () => {
    // The floor comes from the declaration, so a role outside it never gets
    // as far as loading the record.
    const cookie = await createTestManagerSession("entity-page-manager");
    const response = await page.renderTab(
      new Request("https://tickets.example/admin/holidays/7", {
        headers: { cookie },
      }),
      7,
      "",
    );
    expect(response.status).toBe(403);
  });
});

describe("batched entityPage", () => {
  const staticPart = <T>(value: T) => ({ reads: [], rows: () => value });
  const batchedPage = () => {
    const calls: string[] = [];
    const built = defineEntityPage<Fixture>({
      bannerPart: (id) => {
        // single-assignment-ignore: records batched call order
        calls.push(`banner:${id}`);
        return staticPart((entity) => Raw({ html: `<p>B:${entity.name}</p>` }));
      },
      destination: "holiday",
      entityPart: (id) => {
        // single-assignment-ignore: records batched call order
        calls.push(`entity:${id}`);
        return staticPart(
          id === 404 ? null : { id, name: "Item", paid: false },
        );
      },
      tabs: [
        {
          labelKey: "entity.tab.overview",
          slug: "",
          ...panelPart<Fixture, string>(
            (id) => {
              // single-assignment-ignore: records batched call order
              calls.push(`tab:${id}`);
              return staticPart(`data-${id}`);
            },
            (data, entity) => Raw({ html: `<p>${entity.name}:${data}</p>` }),
          ),
        },
        {
          labelKey: "entity.tab.actions",
          sections: [
            {
              kind: "summary",
              rows: (entity) =>
                Promise.resolve([
                  { labelKey: "common.name", value: entity.name },
                ]),
            },
          ],
          slug: "actions",
        },
        {
          labelKey: "entity.tab.ledger",
          sections: [],
          slug: "staff",
          visibleWhen: () => false,
        },
        {
          labelKey: "entity.tab.activity",
          sections: [],
          slug: "empty",
        },
        {
          labelKey: "entity.tab.edit",
          sections: [],
          slug: "data-hidden",
          visible: () => false,
        },
      ],
      titleNavPart: (id) => {
        // single-assignment-ignore: records batched call order
        calls.push(`nav:${id}`);
        return staticPart(() => ({
          after: Raw({ html: "<span>Next</span>" }),
          before: null,
        }));
      },
      titleOf: (entity) => entity.name,
    });
    return { calls, page: built };
  };

  it("batches entity, banner, titleNav, and active tab part in Stage 1", async () => {
    setupTestEncryptionKey();
    const { calls, page: batched } = batchedPage();
    const res = await batched.renderPage(SESSION, 7, "");
    expect(res.status).toBe(200);
    expectIncludesAll(await res.text(), [
      "<p>B:Item</p>",
      "<p>Item:data-7</p>",
      "<span>Next</span>",
    ]);
    expect(calls).toEqual(["entity:7", "banner:7", "tab:7", "nav:7"]);
  });

  it("skips all SQL for unknown or visibleWhen-hidden tabs", async () => {
    const { calls, page: batched } = batchedPage();
    expect((await batched.renderPage(SESSION, 7, "nope")).status).toBe(404);
    expect((await batched.renderPage(SESSION, 7, "staff")).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("returns 404 when entity is missing or fails entity-dependent visible check", async () => {
    const { page: batched } = batchedPage();
    expect((await batched.renderPage(SESSION, 404, "")).status).toBe(404);
    expect((await batched.renderPage(SESSION, 7, "data-hidden")).status).toBe(
      404,
    );
  });

  it("renders summary sections, empty sections, and 400 panelPart overrides", async () => {
    const { page: batched } = batchedPage();
    const summary = await batched.renderPage(SESSION, 7, "actions");
    expect(summary.status).toBe(200);
    expectIncludesAll(await summary.text(), ['<th scope="row">Name</th>']);
    expect((await batched.renderPage(SESSION, 7, "empty")).status).toBe(200);
    const override = await batched.renderPage(SESSION, 7, "actions", {
      panel: panelPart(
        () => staticPart("err"),
        (err, entity) => Raw({ html: `<p>${entity.name}:${err}</p>` }),
      ),
      status: 400,
    });
    expect(override.status).toBe(400);
    assertStringIncludes(await override.text(), "<p>Item:err</p>");
  });

  it("handles batched pages with no bannerPart or titleNavPart", async () => {
    const bare = defineEntityPage<Fixture>({
      destination: "holiday",
      entityPart: () => staticPart({ id: 1, name: "Bare", paid: false }),
      tabs: [{ labelKey: "entity.tab.overview", sections: [], slug: "" }],
      titleOf: (entity) => entity.name,
    });
    const res = await bare.renderPage(SESSION, 1, "");
    expect(res.status).toBe(200);
    assertStringIncludes(await res.text(), "<h1>Bare</h1>");
  });
});
