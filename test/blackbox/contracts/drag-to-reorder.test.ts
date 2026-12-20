/**
 * A drop on a served admin page submits the same form as the arrow buttons.
 * Read the page again to check the stored order.
 */

import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import {
  CATEGORIES,
  childOf,
  shopWithCategory,
  topLevel,
} from "#test/blackbox/categories/support.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addGroup, addListing, openShop } from "#test/blackbox/seed.ts";
import { redirectOf, refusedPage } from "#test/blackbox/settings.ts";
import { fieldsOf, openSortablePage } from "#test/blackbox/sortable-page.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDomInstaller,
  fireEvent,
  requireElement,
  requireElements,
} from "#test-utils/happy-dom.ts";

const LIST = "/admin/settings/statuses";

/** The row ids in the order the list shows them, read off the handles. */
const shownIds = (html: string): string[] =>
  [...html.matchAll(/data-sortable-anchor="(\d+)"/g)].map((match) => match[1]!);

/** A logged-in owner with three statuses: the first status, then two more. */
const openStatuses = async (): Promise<App> => {
  const app = createApp(inProcess);
  await app.logIn();
  await app.submit(LIST, { name: "Second" }, LIST);
  await app.submit(LIST, { name: "Third" }, LIST);
  return app;
};

/** The list in the browser, with the drag script running. */
const inBrowser = (
  dom: ReturnType<typeof createDomInstaller>,
  html: string,
) => {
  const page = openSortablePage(dom, html, {
    selector: "tbody[data-sortable]",
  });
  return {
    ...page,
    ids: (): string[] => shownIds(page.document.body.innerHTML),
    rows: page.items,
  };
};

describeWithEnv("drag to reorder", { db: true }, () => {
  const dom = createDomInstaller();
  afterEach(() => dom.cleanup());

  it("moves a child inside its own table without changing the roots", async () => {
    const { app, category } = await shopWithCategory("Shows");
    const other = await topLevel(app, "Classes");
    const first = await childOf(app, category.id, "Day");
    const last = await childOf(app, category.id, "Night");
    const page = inBrowser(dom, (await app.get(CATEGORIES)).html);
    expect(page.ids()).toEqual(
      [category.id, other.id, first.id, last.id].map(String),
    );
    page.drag({ item: 3, steps: [["pointermove", 45], ["pointerup"]] });
    const [drop] = page.sent;
    expect(drop?.action).toBe(`${CATEGORIES}/${last.id}/move-before`);
    expect(drop?.fields.anchor).toBe(String(first.id));
    await app.submit(CATEGORIES, drop!.fields, drop!.action);
    expect(shownIds((await app.get(CATEGORIES)).html)).toEqual(
      [category.id, other.id, last.id, first.id].map(String),
    );
  });

  for (const [title, drag, order] of [
    [
      "a drop at the top stores the row first",
      { item: 2, steps: [["pointermove", 5], ["pointerup"]] },
      [2, 0, 1],
    ],
    [
      "a drop lower down stores the row after the one now above it",
      { item: 0, steps: [["pointermove", 35], ["pointerup"]] },
      [1, 0, 2],
    ],
  ] as const) {
    it(title, async () => {
      const app = await openStatuses();
      const page = inBrowser(dom, (await app.get(LIST)).html);
      const before = page.ids();

      page.drag(drag);
      const { action, fields } = page.sent[0]!;
      const stored = await app.submit(LIST, fields, action);

      expect(stored.status).toBe(303);
      expect(shownIds((await app.get(LIST)).html)).toEqual(
        order.map((index) => before[index]),
      );
    });
  }

  for (const [title, drag] of [
    [
      "a cancelled drag",
      { item: 0, steps: [["pointermove", 45], ["pointercancel"]] },
    ],
    [
      "a release in the same place",
      {
        item: 1,
        steps: [["pointermove", 25], ["pointermove", 500], ["pointerup"]],
      },
    ],
    [
      "a pointer off the list",
      { item: 2, steps: [["pointermove", -10], ["pointerup"]] },
    ],
    [
      "a move after the drag ended",
      { item: 1, steps: [["pointercancel"], ["pointermove", 5]] },
    ],
    [
      "a press with another button",
      { button: 2, item: 0, steps: [["pointermove", 45]] },
    ],
  ] as const) {
    it(`${title} keeps the rows and sends nothing`, async () => {
      const page = inBrowser(
        dom,
        (await (await openStatuses()).get(LIST)).html,
      );
      const before = page.ids();

      page.drag(drag);

      expect({ ids: page.ids(), sent: page.sent }).toEqual({
        ids: before,
        sent: [],
      });
    });
  }

  it("the drop sends every field the row's arrow form carries, and the page to come back to", async () => {
    const page = inBrowser(dom, (await (await openStatuses()).get(LIST)).html);
    window.history.replaceState(null, "", `${LIST}?shown=all`);
    const arrow = requireElement<HTMLFormElement>(page.rows[2]!, "form");
    const carried = fieldsOf(arrow);

    page.drag({ item: 2, steps: [["pointermove", 5], ["pointerup"]] });

    const posted = requireElement<HTMLFormElement>(
      page.document,
      "body > form:last-child",
    );
    expect({
      fields: page.sent[0]!.fields,
      posted: [posted.tagName, posted.hidden],
    }).toEqual({
      fields: {
        ...carried,
        anchor: page.ids()[1],
        returnUrl: `${LIST}?shown=all`,
      },
      posted: ["FORM", true],
    });
  });

  it("retries a stale drag from the POST address and returns to the filtered list", async () => {
    const { api, app } = await openShop();
    const group = await addGroup(api, "Shows");
    const member = { group_ids: [group], max_attendees: 10 };
    const first = await addListing(api, { ...member, name: "Alpha" });
    const last = await addListing(api, { ...member, name: "Bravo" });
    await addListing(api, { max_attendees: 10, name: "Other" });
    const list = `/admin/listings?type=standard&group=${group}&attribute_42=7`;
    const action = `/admin/listing/${last.id}/move-before`;
    const conflict = refusedPage(
      await app.submit(
        list,
        {
          anchor: "999999",
          returnUrl: `${list}&form=other&token=private-value&attribute_7=bad`,
        },
        action,
      ),
      409,
    );
    expect(conflict.html).not.toContain("private-value");
    const page = inBrowser(dom, conflict.html);
    window.history.replaceState(null, "", action);
    expect(page.ids()).toEqual([String(first.id), String(last.id)]);

    page.drag({ item: 1, steps: [["pointermove", 5], ["pointerup"]] });

    const urls = requireElements<HTMLInputElement>(
      page.document,
      'body > form:last-child input[name="returnUrl"]',
    );
    expect(urls.map((field) => field.value)).toEqual([list]);
    const [drop] = page.sent;
    const saved = await app.postRaw(drop!.action, drop!.fields);
    const location = redirectOf(saved);
    expect(location).toContain(`${list}&flash=`);
    const result = await app.get(location);
    expect(result.status).toBe(200);
    expect(shownIds(result.html)).toEqual([String(last.id), String(first.id)]);
  });

  for (const [title, address, expected] of [
    ["a POST address", `${LIST}/1/move-after`, LIST],
    ["another site", `https://example.com${LIST}?iframe=true`, LIST],
    ["private data", `${LIST}?token=secret&group=invalid&iframe=no`, LIST],
    ["listing filters", `${LIST}?type=daily&group=1&attribute_2=3`, LIST],
    ["a frame", `${LIST}?iframe=true`, `${LIST}?iframe=true`],
  ] as const) {
    it(`returns to the list when the move form names ${title}`, async () => {
      const app = await openStatuses();
      const page = await app.get(LIST);
      const [first, second, third] = shownIds(page.html);
      const saved = await app.submitPage(page, `${LIST}/${third}/move-before`, {
        returnUrl: address,
      });
      const location = redirectOf(saved);
      expect(location.replace(/[?&]flash=[^&]+$/, "")).toBe(expected);
      const result = await app.get(location);
      expect(result.status).toBe(200);
      expect(shownIds(result.html)).toEqual([first, third, second]);
    });
  }

  it("a drop ends the drag, so a later release or cancel changes nothing", async () => {
    const page = inBrowser(dom, (await (await openStatuses()).get(LIST)).html);
    const before = page.ids();

    page.drag({
      item: 2,
      steps: [
        ["pointermove", 5],
        ["pointerup"],
        ["pointerup"],
        ["pointercancel"],
      ],
    });

    expect({
      dragging: page.rows[2]!.classList.contains("is-dragging"),
      ids: page.ids(),
      sent: page.sent.length,
    }).toEqual({
      dragging: false,
      ids: [before[2], before[0], before[1]],
      sent: 1,
    });
  });

  it("marks the list ready, which shows the handles in place of the arrows, and marks the row while it is dragged", async () => {
    const page = inBrowser(dom, (await (await openStatuses()).get(LIST)).html);

    page.drag({ item: 1, steps: [] });

    expect({
      dragging: page.rows[1]!.classList.contains("is-dragging"),
      ready: requireElement<HTMLElement>(page.document, "tbody[data-sortable]")
        .dataset.sortableReady,
    }).toEqual({ dragging: true, ready: "" });
  });

  it("a press on the handle starts a drag and stops the browser's own action, and a press beside it does neither", async () => {
    const page = inBrowser(dom, (await (await openStatuses()).get(LIST)).html);
    const row = page.rows[1]!;
    const handle = requireElement<HTMLElement>(row, "[data-sortable-handle]");
    const cell = requireElements<HTMLElement>(row, "td").find(
      (each) => each.querySelector("[data-sortable-handle]") === null,
    )!;
    const press = (target: HTMLElement) => {
      const down = new page.window.PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
      });
      fireEvent(target, down);
      return [down.defaultPrevented, row.classList.contains("is-dragging")];
    };

    expect([press(cell), press(handle)]).toEqual([
      [false, false],
      [true, true],
    ]);
  });
});
