import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  type ActionDef,
  defineEntityPage,
  deleteActionTab,
  type EntityPageDef,
  overviewTab,
  panelPart,
  postPanelPart,
  twoStagePanelPart,
} from "#features/admin/entity-pages.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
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
  entityPart: (id) => ({
    reads: [],
    rows: () => (id === 404 ? null : { id, name: "Widget", paid: false }),
  }),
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
  const recorder = () => {
    const calls: string[] = [];
    // single-assignment-ignore: records batched call order
    return { calls, record: (entry: string) => calls.push(entry) };
  };
  const batchedPage = () => {
    const { calls, record } = recorder();
    const built = defineEntityPage<Fixture>({
      bannerPart: (id) => {
        record(`banner:${id}`);
        return staticPart((e) => Raw({ html: `<p>B:${e.name}</p>` }));
      },
      destination: "holiday",
      entityPart: (id) => {
        record(`entity:${id}`);
        return staticPart(
          id === 404 ? null : { id, name: "Item", paid: false },
        );
      },
      tabs: [
        overviewTab(
          panelPart<Fixture, string>(
            (id) => {
              record(`tab:${id}`);
              return staticPart(`data-${id}`);
            },
            (data, e) => Raw({ html: `<p>${e.name}:${data}</p>` }),
          ),
        ),
        {
          labelKey: "entity.tab.actions",
          sections: [
            {
              kind: "summary",
              rows: (e) =>
                Promise.resolve([{ labelKey: "common.name", value: e.name }]),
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
        { labelKey: "entity.tab.activity", sections: [], slug: "empty" },
        {
          labelKey: "entity.tab.edit",
          sections: [],
          slug: "data-hidden",
          visible: () => false,
        },
      ],
      titleNavPart: (id) => {
        record(`nav:${id}`);
        return staticPart(() => ({
          after: Raw({ html: "<span>Next</span>" }),
          before: null,
        }));
      },
      titleOf: (e) => e.name,
    });
    return { calls, page: built };
  };

  it("batches Stage 1, skips hidden/unknown tabs, and handles 404/overrides", async () => {
    setupTestEncryptionKey();
    const { calls, page: batched } = batchedPage();
    const ok = await batched.renderPage(SESSION, 7, "");
    expect(ok.status).toBe(200);
    expectIncludesAll(await ok.text(), [
      "<p>B:Item</p>",
      "<p>Item:data-7</p>",
      "<span>Next</span>",
    ]);
    expect(calls).toEqual(["entity:7", "banner:7", "tab:7", "nav:7"]);

    const { calls: skipCalls, page: skip } = batchedPage();
    expect((await skip.renderPage(SESSION, 7, "nope")).status).toBe(404);
    expect((await skip.renderPage(SESSION, 7, "staff")).status).toBe(404);
    expect(skipCalls).toEqual([]);
    expect((await skip.renderPage(SESSION, 404, "")).status).toBe(404);
    expect((await skip.renderPage(SESSION, 7, "data-hidden")).status).toBe(404);

    const summary = await skip.renderPage(SESSION, 7, "actions");
    expect(summary.status).toBe(200);
    expectIncludesAll(await summary.text(), ['<th scope="row">Name</th>']);
    expect((await skip.renderPage(SESSION, 7, "empty")).status).toBe(200);
    const override = await skip.renderPage(SESSION, 7, "actions", {
      panel: postPanelPart(
        (e) => staticPart(`err-${e.id}`),
        (err, e) => Raw({ html: `<p>${e.name}:${err}</p>` }),
      ),
      status: 400,
    });
    expect(override.status).toBe(400);
    assertStringIncludes(await override.text(), "<p>Item:err-7</p>");
  });

  it("batches Stage 2 parts and handles missing banners", async () => {
    const p = (text: string) => Raw({ html: `<p>${text}</p>` });
    const bare = defineEntityPage<Fixture>({
      destination: "holiday",
      entityPart: () => staticPart({ id: 1, name: "Bare", paid: false }),
      tabs: [{ labelKey: "entity.tab.overview", sections: [], slug: "" }],
      titleOf: (e) => e.name,
    });
    expect((await bare.renderPage(SESSION, 1, "")).status).toBe(200);
    const { calls, record } = recorder();
    const rec = <T>(key: string, value: T) => {
      record(key);
      return staticPart(value);
    };
    const staged = defineEntityPage<Fixture>({
      destination: "holiday",
      entityPart: (id) =>
        rec(`entity:${id}`, { id, name: "Staged", paid: false }),
      postBannerPart: (e) => rec(`postBanner:${e.name}`, p(`PB:${e.name}`)),
      tabs: [
        overviewTab(
          postPanelPart(
            (e) => rec(`after:${e.id}`, `post-${e.id}`),
            (data, e) => p(`${e.name}:${data}`),
          ),
        ),
        {
          labelKey: "entity.tab.edit",
          slug: "edit",
          ...twoStagePanelPart<Fixture, string, string>({
            render: (data, e) => p(`${e.name}:${data}`),
            stage1: (id) => rec(`s1:${id}`, `first-${id}`),
            stage2: (e, _ctx, first) =>
              rec(`s2:${e.name}:${first}`, `${first}-second`),
          }),
        },
        { labelKey: "entity.tab.activity", sections: [], slug: "plain" },
      ],
      titleOf: (e) => e.name,
    });
    const textOf = async (tab: string) =>
      (await staged.renderPage(SESSION, 9, tab)).text();
    expectIncludesAll(await textOf(""), [
      "<p>PB:Staged</p>",
      "<p>Staged:post-9</p>",
    ]);
    expect(calls).toEqual(["entity:9", "postBanner:Staged", "after:9"]);
    expectIncludesAll(await textOf("edit"), [
      "<p>PB:Staged</p>",
      "<p>Staged:first-9-second</p>",
    ]);
    expect(calls.slice(3)).toEqual([
      "entity:9",
      "s1:9",
      "postBanner:Staged",
      "s2:Staged:first-9",
    ]);
    assertStringIncludes(await textOf("plain"), "<p>PB:Staged</p>");
    const fallback = defineEntityPage<Fixture>({
      destination: "holiday",
      entityPart: (id) => staticPart({ id, name: "Fallback", paid: false }),
      tabs: [
        {
          labelKey: "entity.tab.overview",
          slug: "hidden-first",
          visible: (e) => e.paid,
          ...panelPart(() => staticPart("WRONG"), p),
        },
        {
          labelKey: "entity.tab.edit",
          slug: "next",
          visible: (e) => e.id === 7,
          ...panelPart((id) => staticPart(`RIGHT-${id}`), p),
        },
        { labelKey: "entity.tab.activity", sections: [], slug: "plain" },
      ],
      titleOf: (e) => e.name,
    });
    const html = await (await fallback.renderPage(SESSION, 7, "")).text();
    expectIncludesAll(html, ["<p>RIGHT-7</p>"]);
    expect(html.includes("WRONG")).toBe(false);
    const plain = await (await fallback.renderPage(SESSION, 8, "")).text();
    expect(plain.includes("WRONG")).toBe(false);
    expect(plain.includes("RIGHT-")).toBe(false);
  });
});
